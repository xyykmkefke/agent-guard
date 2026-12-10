import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'src', 'cli.js');
const POLICY = path.join(ROOT, 'examples', 'guard.policy');
const QUEUE_URL = pathToFileURL(path.join(ROOT, 'src', 'review', 'queue.js')).href;

test('审批超时竞态：decide 抛「已处理」时 hook 按 deny 收口（exit 2 + deny payload）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-review-race-'));
  const home = path.join(dir, 'home');
  fs.mkdirSync(home, { recursive: true });
  const shim = path.join(dir, 'race-mock.mjs');
  fs.writeFileSync(shim, [
    `import { ReviewQueue } from ${JSON.stringify(QUEUE_URL)};`,
    'ReviewQueue.prototype.decide = function decide(id) {',
    '  throw new Error(`审批条目已处理：${id}（approved）`);',
    '};',
    '',
  ].join('\n'), 'utf8');

  const result = spawnSync(process.execPath, [
    '--import', pathToFileURL(shim).href,
    CLI, 'run',
    '--policy', POLICY,
    '--log', path.join(dir, 'audit.jsonl'),
    '--wait', '0.05',
  ], {
    input: JSON.stringify({ tool: 'Bash', input: { command: 'curl https://example.com' }, cwd: dir }),
    encoding: 'utf8',
    env: { ...process.env, USERPROFILE: home, HOME: home },
    cwd: ROOT,
  });

  assert.equal(result.status, 2, `stdout=${result.stdout}\nstderr=${result.stderr}`);
  assert.equal(JSON.parse(result.stdout.trim()).verdict, 'deny');
});