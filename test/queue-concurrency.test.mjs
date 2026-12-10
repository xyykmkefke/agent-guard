import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ReviewQueue } from '../src/review/queue.js';

const QUEUE_URL = pathToFileURL(fileURLToPath(new URL('../src/review/queue.js', import.meta.url))).href;

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'guard-queue-'));
}

function writeWorker(dir, name, lines) {
  const file = path.join(dir, name);
  fs.writeFileSync(file, lines.join('\n'), 'utf8');
  return file;
}

function runWorker(worker, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [worker, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (chunk) => { out += chunk; });
    child.stderr.on('data', (chunk) => { err += chunk; });
    child.on('error', reject);
    child.on('exit', (code) => resolve({ code, out, err }));
  });
}

const askVerdict = { verdict: 'ask', ruleId: null, reason: '并发' };

test('并发 enqueue：4 进程各 10 条，40 条一条不丢', async () => {
  const dir = tmpDir();
  const queueFile = path.join(dir, 'review.json');
  const worker = writeWorker(dir, 'enqueue-worker.mjs', [
    `import { ReviewQueue } from ${JSON.stringify(QUEUE_URL)};`,
    'const q = new ReviewQueue({ file: process.argv[2], timeoutSeconds: 600 });',
    'for (let i = 0; i < 10; i += 1) {',
    "  q.enqueue({ tool: 'Bash', kind: 'exec', command: `echo ${i}` }, { verdict: 'ask', ruleId: null, reason: '并发' });",
    '}',
  ]);

  const results = await Promise.all(Array.from({ length: 4 }, () => runWorker(worker, [queueFile])));
  for (const result of results) assert.equal(result.code, 0, result.err);

  const items = new ReviewQueue({ file: queueFile }).load().items;
  assert.equal(items.length, 40, '40 条一条都不能丢');
  assert.equal(new Set(items.map((item) => item.id)).size, 40, 'id 不能重复');
});

test('并发 decide 同一条：只有一个成功，另一个抛「已处理」', async () => {
  const dir = tmpDir();
  const queueFile = path.join(dir, 'review.json');
  const item = new ReviewQueue({ file: queueFile })
    .enqueue({ tool: 'Bash', kind: 'exec', command: 'echo x' }, askVerdict);
  const worker = writeWorker(dir, 'decide-worker.mjs', [
    `import { ReviewQueue } from ${JSON.stringify(QUEUE_URL)};`,
    'const queue = new ReviewQueue({ file: process.argv[2] });',
    'setTimeout(() => {',
    '  try {',
    "    queue.decide(process.argv[3], 'approved', { by: 'test' });",
    "    console.log('OK');",
    '  } catch (err) {',
    '    console.error(err.message);',
    '    process.exit(3);',
    '  }',
    '}, 100);',
  ]);

  const results = await Promise.all([
    runWorker(worker, [queueFile, item.id]),
    runWorker(worker, [queueFile, item.id]),
  ]);
  const ok = results.filter((result) => result.code === 0);
  const failed = results.filter((result) => result.code !== 0);
  assert.equal(ok.length, 1, '只能有一个成功');
  assert.equal(failed.length, 1, '另一个必须失败');
  assert.match(failed[0].err, /已处理/);
  assert.equal(new ReviewQueue({ file: queueFile }).get(item.id).status, 'approved');
});

test('expire 与 enqueue 并发：不重复、不丢失，过期只碰 pending', async () => {
  const dir = tmpDir();
  const queueFile = path.join(dir, 'review.json');
  const seed = new ReviewQueue({ file: queueFile, timeoutSeconds: 1 });
  for (let i = 0; i < 10; i += 1) {
    seed.enqueue({ tool: 'Bash', kind: 'exec', command: `echo seed ${i}` }, askVerdict, { timeoutSeconds: 0 });
  }
  // 让已有条目的 deadline 严格早于随后 expire 的 now
  await new Promise((resolve) => { setTimeout(resolve, 20); });

  const expireWorker = writeWorker(dir, 'expire-worker.mjs', [
    `import { ReviewQueue } from ${JSON.stringify(QUEUE_URL)};`,
    'const q = new ReviewQueue({ file: process.argv[2] });',
    'setTimeout(() => { q.expire(); }, 50);',
  ]);
  const enqueueWorker = writeWorker(dir, 'enqueue-more.mjs', [
    `import { ReviewQueue } from ${JSON.stringify(QUEUE_URL)};`,
    'const q = new ReviewQueue({ file: process.argv[2], timeoutSeconds: 600 });',
    'setTimeout(() => {',
    '  for (let i = 0; i < 10; i += 1) {',
    "    q.enqueue({ tool: 'Bash', kind: 'exec', command: `echo new ${i}` }, { verdict: 'ask', ruleId: null, reason: '新增' }, { timeoutSeconds: 600 });",
    '  }',
    '}, 50);',
  ]);

  const results = await Promise.all([
    runWorker(expireWorker, [queueFile]),
    runWorker(enqueueWorker, [queueFile]),
  ]);
  for (const result of results) assert.equal(result.code, 0, result.err);

  const state = new ReviewQueue({ file: queueFile }).load();
  assert.equal(state.items.length, 20, '10 旧 + 10 新，不丢不重');
  assert.equal(new Set(state.items.map((item) => item.id)).size, 20, 'id 不重复');
  assert.equal(state.items.filter((item) => item.status === 'rejected').length, 10, '旧的 10 条全部超时拒绝');
  assert.equal(state.items.filter((item) => item.status === 'pending').length, 10, '新的 10 条仍在 pending');
});