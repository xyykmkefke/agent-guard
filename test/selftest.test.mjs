// 自测（selftest）的验收：真的起进程、真的喂载荷、真的看退出码与协议。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { runSelftest, findHookCommand, policyFromCommand } from '../src/selftest.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'src', 'cli.js');
const POLICY = path.join(ROOT, 'examples', 'guard.policy');
const NODE = process.execPath;

function tempHome() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-selftest-home-'));
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  fs.mkdirSync(path.join(home, '.guard'), { recursive: true });
  return home;
}

function writeSettings(home, command) {
  const settingsPath = path.join(home, '.claude', 'settings.json');
  fs.writeFileSync(settingsPath, JSON.stringify({
    hooks: { PreToolUse: [{ matcher: 'Bash|Read|Write', hooks: [{ type: 'command', command, timeout: 30 }] }] },
  }, null, 2), 'utf8');
  return settingsPath;
}

const goodCommand = `"${NODE}" "${CLI}" run --harness claude-code --policy "${POLICY}"`;

test('从 settings.json 里认出钩子命令与它带的策略路径', () => {
  const settings = { hooks: { PreToolUse: [{ hooks: [{ command: goodCommand }] }] } };
  assert.equal(findHookCommand(settings), goodCommand);
  assert.equal(policyFromCommand(goodCommand), POLICY);
  assert.equal(policyFromCommand(`node cli.js run --harness claude-code`), null);
});

test('没装钩子时自测退 2 并给下一步', () => {
  const home = tempHome();
  const report = runSelftest({ home, settingsPath: path.join(home, '.claude', 'settings.json') });
  assert.equal(report.code, 2);
  assert.match(report.error, /没找到|没有 guard/);
});

test('真钩子命令：八个场景全部符合预期，审计照常落链', () => {
  const home = tempHome();
  const settingsPath = writeSettings(home, goodCommand);
  const report = runSelftest({ home, settingsPath });
  assert.equal(report.code, 0);
  assert.equal(report.ok, true);
  assert.equal(report.results.length, 8);
  for (const row of report.results) {
    assert.equal(row.ok, true, `${row.title} 期望 ${row.want.join('/')}，实际 ${row.actual}（${row.reason}）`);
  }
  assert.equal(report.policyPath, POLICY);
  assert.equal(report.audit.chainOk, true, '自测写进去的审计也必须接得上链');
  assert.ok(report.audit.count >= 8, '每个场景都该留一条审计');
});

test('钩子命令写坏了（一律 allow）时自测必须红，而不是照绿', () => {
  const home = tempHome();
  // 一条永远说 allow 的假钩子：内核再好也没用，装进去的才是真的执行的那条。
  const fakePath = path.join(home, 'fake-hook.mjs');
  fs.writeFileSync(fakePath, `process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow' } }))\n`, 'utf8');
  const settingsPath = writeSettings(home, `"${NODE}" "${fakePath}" run --harness claude-code`);
  const report = runSelftest({ home, settingsPath });
  assert.equal(report.code, 1);
  assert.equal(report.ok, false);
  const failed = report.results.filter((row) => !row.ok);
  assert.ok(failed.length >= 5, `危险场景都该红，实际红 ${failed.length} 条`);
  assert.ok(failed.some((row) => row.id === 'rm-outside'), '工作区外强删被 allow 必须被抓住');
  assert.ok(failed.some((row) => row.id === 'hook-protect'), '允许改 settings.json 必须被抓住');
});
