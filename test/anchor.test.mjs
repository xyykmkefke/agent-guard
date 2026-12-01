import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { AuditLog, anchorHead, readAnchors, verifyAgainstAnchor, hashRecord, verifyChain } from '../src/audit/log.js';
import { eventFromToolCall } from '../src/kernel/event.js';

const LOG_URL = pathToFileURL(fileURLToPath(new URL('../src/audit/log.js', import.meta.url))).href;
const EVENT_URL = pathToFileURL(fileURLToPath(new URL('../src/kernel/event.js', import.meta.url))).href;

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'guard-anchor-'));
}

function seed(logFile, count) {
  const log = new AuditLog(logFile);
  for (let i = 0; i < count; i += 1) {
    const event = eventFromToolCall({ tool: 'Bash', input: { command: `echo ${i}` }, cwd: 'C:/w' });
    log.append(event, { verdict: 'allow', ruleId: 'read-only-exec', reason: '只读', byDefault: false });
  }
  return log;
}

test('锚点吻合：锚定后没有新记录时校验通过', () => {
  const dir = tmpDir();
  const logFile = path.join(dir, 'audit.jsonl');
  const anchorFile = path.join(dir, 'anchors.jsonl');
  seed(logFile, 3);
  const anchor = anchorHead({ logFile, anchorFile, note: '基线' });
  assert.equal(anchor.count, 3);
  const result = verifyAgainstAnchor(new AuditLog(logFile).readAll(), readAnchors(anchorFile));
  assert.equal(result.ok, true);
  assert.equal(result.extra, 0);
});

test('锚点之后新增记录仍算通过，并报告新增条数', () => {
  const dir = tmpDir();
  const logFile = path.join(dir, 'audit.jsonl');
  const anchorFile = path.join(dir, 'anchors.jsonl');
  seed(logFile, 2);
  anchorHead({ logFile, anchorFile });
  const log = seed(logFile, 4);
  const result = verifyAgainstAnchor(log.readAll(), readAnchors(anchorFile));
  assert.equal(result.ok, true);
  assert.equal(result.extra, 4, '锚点时 2 条，之后又追加 4 条');
});

test('截断历史：日志条数少于锚点，锚点校验失败', () => {
  const dir = tmpDir();
  const logFile = path.join(dir, 'audit.jsonl');
  const anchorFile = path.join(dir, 'anchors.jsonl');
  seed(logFile, 5);
  anchorHead({ logFile, anchorFile });

  const records = new AuditLog(logFile).readAll().slice(0, 3);
  fs.writeFileSync(logFile, records.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
  const result = verifyAgainstAnchor(new AuditLog(logFile).readAll(), readAnchors(anchorFile));
  assert.equal(result.ok, false);
  assert.match(result.reason, /截断/);
});

test('整体重写：连 hash 全部重算，链自洽但锚点对不上', () => {
  const dir = tmpDir();
  const logFile = path.join(dir, 'audit.jsonl');
  const anchorFile = path.join(dir, 'anchors.jsonl');
  seed(logFile, 4);
  anchorHead({ logFile, anchorFile });

  // 攻击者把第 1 条从 allow 改成 deny（即「根本没发生过」），并把后续每条的 hash 都重算一遍
  const records = new AuditLog(logFile).readAll();
  assert.equal(records[0].verdict.verdict, 'allow', '前置条件：第一条本来就是 allow');
  records[0].verdict.verdict = 'deny';
  records[0].verdict.ruleId = 'danger-exec';
  let prev = '0'.repeat(64);
  for (const record of records) {
    record.prev_hash = prev;
    record.hash = hashRecord(record);
    prev = record.hash;
  }
  fs.writeFileSync(logFile, records.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');

  const rewritten = new AuditLog(logFile).readAll();
  assert.equal(verifyChain(rewritten).ok, true, '整体重写后链本身是自洽的');
  const result = verifyAgainstAnchor(rewritten, readAnchors(anchorFile));
  assert.equal(result.ok, false);
  assert.match(result.reason, /锚点/);
});

test('没有锚点就校验，明确报「先跑 guard anchor」', () => {
  const dir = tmpDir();
  const logFile = path.join(dir, 'audit.jsonl');
  seed(logFile, 2);
  const result = verifyAgainstAnchor(new AuditLog(logFile).readAll(), []);
  assert.equal(result.ok, false);
  assert.match(result.reason, /没有锚点/);
});

test('并发追加：8 个进程各写 5 条，40 条序号连续、链完整', async () => {
  const dir = tmpDir();
  const logFile = path.join(dir, 'audit.jsonl');
  const worker = path.join(dir, 'worker.mjs');
  fs.writeFileSync(worker, [
    `import { AuditLog } from ${JSON.stringify(LOG_URL)};`,
    `import { eventFromToolCall } from ${JSON.stringify(EVENT_URL)};`,
    'const log = new AuditLog(process.argv[2]);',
    'for (let i = 0; i < 5; i += 1) {',
    "  const event = eventFromToolCall({ tool: 'Bash', input: { command: `echo ${i}` }, cwd: 'C:/w' });",
    "  log.append(event, { verdict: 'allow', ruleId: 'read-only-exec', reason: '并发写', byDefault: false });",
    '}',
  ].join('\n'), 'utf8');

  const runs = await Promise.all(Array.from({ length: 8 }, () => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [worker, logFile], { stdio: 'ignore' });
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`worker exit ${code}`))));
    child.on('error', reject);
  })));
  assert.equal(runs.length, 8);

  const log = new AuditLog(logFile);
  const records = log.readAll();
  assert.equal(records.length, 40, '一条都不能丢');
  const seqs = records.map((record) => record.seq);
  assert.deepEqual(seqs, Array.from({ length: 40 }, (_, i) => i + 1), '序号必须连续无重复');
  const chain = log.verify();
  assert.equal(chain.ok, true, chain.reason);
});
