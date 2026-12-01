import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parsePolicy } from '../src/policy/parse.js';

const CLI = fileURLToPath(new URL('../src/cli.js', import.meta.url));
const POLICY = fileURLToPath(new URL('../examples/guard.policy', import.meta.url));

function cli(args, input) {
  return spawnSync(process.execPath, [CLI, ...args], {
    input,
    encoding: 'utf8',
    cwd: path.dirname(CLI),
  });
}

test('端到端：观察 → 回放 → 归纳草案 → 裁决 → 校验链', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-cli-'));
  const log = path.join(dir, 'audit.jsonl');

  for (const call of [
    { tool: 'Read', input: { file_path: path.join(dir, 'a.txt') }, cwd: dir },
    { tool: 'Bash', input: { command: 'git status' }, cwd: dir },
    { tool: 'Write', input: { file_path: path.join(dir, 'b.txt') }, cwd: dir },
  ]) {
    const observed = cli(['observe', '--log', log], JSON.stringify(call));
    assert.equal(observed.status, 0, observed.stderr);
  }

  const check = cli(['check', '--log', log, '--policy', POLICY, '--json']);
  assert.equal(check.status, 0, check.stderr);
  const report = JSON.parse(check.stdout);
  assert.equal(report.total, 3);
  assert.ok(report.counts.allow >= 1);
  assert.ok(report.byRule['read-only-exec'] >= 1);

  const draftPath = path.join(dir, 'draft.policy');
  const draft = cli(['draft', '--log', log, '--min-count', '1', '--out', draftPath]);
  assert.equal(draft.status, 0, draft.stderr);
  const parsedDraft = parsePolicy(fs.readFileSync(draftPath, 'utf8'));
  assert.equal(parsedDraft.ok, true, JSON.stringify(parsedDraft.errors));

  const denyRun = cli(['run', '--policy', POLICY, '--log', log], JSON.stringify({ tool: 'Bash', input: { command: 'rm -rf /' }, cwd: dir }));
  assert.equal(denyRun.status, 2, denyRun.stdout + denyRun.stderr);
  assert.match(denyRun.stdout, /"verdict":"deny"/);

  const allowRun = cli(['run', '--policy', POLICY, '--log', log], JSON.stringify({ tool: 'Bash', input: { command: 'git diff' }, cwd: dir }));
  assert.equal(allowRun.status, 0, allowRun.stdout + allowRun.stderr);

  const verify = cli(['verify', '--log', log]);
  assert.equal(verify.status, 0, verify.stderr);
  assert.match(verify.stdout, /链校验通过：5 条/);
});

test('策略语法错误时 run 退出码为 4 并指出行号', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-bad-'));
  const bad = path.join(dir, 'guard.policy');
  fs.writeFileSync(bad, 'version = 1\n\n[defaults]\nverdict = "maybe"\n\n[[rule]]\nid = "x"\neffect = "read"\nverdict = "allow"\npaths = ["a"]\n', 'utf8');
  const result = cli(['run', '--policy', bad, '--log', path.join(dir, 'audit.jsonl')], JSON.stringify({ tool: 'Read', input: { file_path: path.join(dir, 'a') } }));
  assert.equal(result.status, 4, result.stdout + result.stderr);
  assert.match(result.stderr, /第 4 行/);
});

test('Claude Code 钩子：deny 走退出码 2 + stderr，allow 走 JSON permissionDecision', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-hook-'));
  const log = path.join(dir, 'audit.jsonl');

  const deny = cli(
    ['run', '--harness', 'claude-code', '--policy', POLICY, '--log', log],
    JSON.stringify({ session_id: 's1', cwd: dir, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'rm -rf /' } }),
  );
  assert.equal(deny.status, 2, deny.stdout + deny.stderr);
  assert.equal(deny.stdout.trim(), '');
  assert.match(deny.stderr, /danger-exec|破坏性/);

  const allow = cli(
    ['run', '--harness', 'claude-code', '--policy', POLICY, '--log', log],
    JSON.stringify({ session_id: 's1', cwd: dir, hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: 'a.txt' } }),
  );
  assert.equal(allow.status, 0, allow.stdout + allow.stderr);
  const payload = JSON.parse(allow.stdout);
  assert.equal(payload.hookSpecificOutput.permissionDecision, 'allow');

  const ask = cli(
    ['run', '--harness', 'claude-code', '--policy', POLICY, '--log', log],
    JSON.stringify({ session_id: 's1', cwd: dir, hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: path.join(os.tmpdir(), 'outside.txt') } }),
  );
  assert.equal(ask.status, 0, ask.stdout + ask.stderr);
  assert.equal(JSON.parse(ask.stdout).hookSpecificOutput.permissionDecision, 'ask');

  const bad = cli(['run', '--harness', 'claude-code', '--policy', POLICY, '--log', log], '{ 坏 JSON');
  assert.equal(bad.status, 2, '坏输入必须 fail-closed');
});

test('Codex 当前只有 notify：run --harness codex 只记录不阻断', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-codex-'));
  const log = path.join(dir, 'audit.jsonl');
  const result = cli(
    ['run', '--harness', 'codex', '--policy', POLICY, '--log', log],
    JSON.stringify({ cwd: dir, tool_name: 'Bash', tool_input: { command: 'rm -rf /' } }),
  );
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const record = JSON.parse(result.stdout).record;
  assert.equal(record.mode, 'audit');
  assert.equal(record.blockable, false);
  assert.equal(record.verdict, 'deny');
});

test('help 列出全部子命令', () => {
  const result = cli(['help']);
  assert.equal(result.status, 0);
  for (const cmd of ['init', 'observe', 'check', 'draft', 'run', 'review', 'verify']) {
    assert.ok(result.stdout.includes(cmd), `help 缺少 ${cmd}`);
  }
});
