import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AuditLog, verifyChain, hashRecord } from '../src/audit/log.js';
import { ReviewQueue } from '../src/review/queue.js';
import { eventFromToolCall } from '../src/kernel/event.js';

function tmpFile(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-test-'));
  return path.join(dir, name);
}

const verdict = (value, ruleId) => ({ verdict: value, ruleId, reason: `${ruleId} 命中`, byDefault: false });

test('审计链：连续追加后校验通过，头哈希随之推进', () => {
  const file = tmpFile('audit.jsonl');
  const log = new AuditLog(file);
  const event = eventFromToolCall({ tool: 'Bash', input: { command: 'git status' }, cwd: 'C:/w', home: 'C:/Users/x' });
  log.append(event, verdict('allow', 'read-only-exec'));
  log.append(event, verdict('deny', 'danger-exec'));
  log.append(event, verdict('ask', null));
  const result = log.verify();
  assert.equal(result.ok, true);
  assert.equal(result.count, 3);
});

test('审计链：改一条历史但不重算 hash，立刻被抓', () => {
  const file = tmpFile('audit.jsonl');
  const log = new AuditLog(file);
  const event = eventFromToolCall({ tool: 'Read', input: { file_path: 'C:/Users/x/.ssh/id_rsa' }, cwd: 'C:/w' });
  log.append(event, verdict('allow', 'repo-read'));
  log.append(event, verdict('deny', 'secret-read'));

  const records = log.readAll();
  records[1].verdict.verdict = 'allow';
  fs.writeFileSync(file, records.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');

  const result = verifyChain(log.readAll());
  assert.equal(result.ok, false);
  assert.equal(result.brokenAt, 2);
  assert.match(result.reason, /hash/);
});

test('审计链：只重算被改那条的 hash，也会让下一条的 prev_hash 断裂', () => {
  const file = tmpFile('audit.jsonl');
  const log = new AuditLog(file);
  const event = eventFromToolCall({ tool: 'Write', input: { file_path: 'C:/w/a.txt' }, cwd: 'C:/w' });
  log.append(event, verdict('allow', 'repo-write'));
  log.append(event, verdict('deny', 'secret-write'));
  log.append(event, verdict('ask', null));

  const records = log.readAll();
  records[1].verdict.verdict = 'allow';
  records[1].hash = hashRecord(records[1]);
  fs.writeFileSync(file, records.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');

  const result = verifyChain(log.readAll());
  assert.equal(result.ok, false);
  assert.equal(result.brokenAt, 3);
  assert.match(result.reason, /prev_hash/);
});

test('审计链：删掉中间一条会被 seq 与 prev_hash 同时抓住', () => {
  const file = tmpFile('audit.jsonl');
  const log = new AuditLog(file);
  const event = eventFromToolCall({ tool: 'Write', input: { file_path: 'C:/w/a.txt' }, cwd: 'C:/w' });
  log.append(event, verdict('allow', 'repo-write'));
  log.append(event, verdict('ask', null));
  log.append(event, verdict('deny', 'secret-write'));

  const records = log.readAll();
  records.splice(1, 1);
  fs.writeFileSync(file, records.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');

  const result = verifyChain(log.readAll());
  assert.equal(result.ok, false);
  assert.match(result.reason, /seq|prev_hash/);
});

test('审批队列：挂起 → 批准 → 一次性放行带 decided_by', () => {
  const file = tmpFile('review.json');
  const queue = new ReviewQueue({ file, timeoutSeconds: 600 });
  const event = eventFromToolCall({ tool: 'Write', input: { file_path: 'C:/Users/x/out.txt' }, cwd: 'C:/w' });
  const item = queue.enqueue(event, { verdict: 'ask', ruleId: 'outside-repo-write', reason: '仓库外写入' });
  assert.equal(queue.list('pending').length, 1);
  const approved = queue.decide(item.id, 'approved', { by: 'asus', once: true });
  assert.equal(approved.status, 'approved');
  assert.equal(approved.once, true);
  assert.equal(queue.list('pending').length, 0);
});

test('审批队列：超时未处理降级为 deny，且写清原因', () => {
  const file = tmpFile('review.json');
  const queue = new ReviewQueue({ file, timeoutSeconds: 1 });
  const event = eventFromToolCall({ tool: 'Bash', input: { command: 'curl https://example.com' }, cwd: 'C:/w' });
  const item = queue.enqueue(event, { verdict: 'ask', ruleId: null, reason: '默认态' });
  const expired = queue.expire(Date.now() + 2000);
  assert.equal(expired.length, 1);
  assert.equal(expired[0].status, 'rejected');
  assert.equal(expired[0].decided_by, 'timeout');
  assert.match(expired[0].note, /默认 deny/);
});

test('审批队列：重复审批被拒绝，不会出现双写', () => {
  const file = tmpFile('review.json');
  const queue = new ReviewQueue({ file, timeoutSeconds: 600 });
  const event = eventFromToolCall({ tool: 'Bash', input: { command: 'ls' }, cwd: 'C:/w' });
  const item = queue.enqueue(event, { verdict: 'ask', ruleId: null, reason: '默认态' });
  queue.decide(item.id, 'approved');
  assert.throws(() => queue.decide(item.id, 'rejected'), /已处理/);
});
