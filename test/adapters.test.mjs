// 适配器单测：stdin 原始 JSON → event → 注入假 decide → 结构化裁决与输出载荷。
// 内核模块此刻可能缺失，所有用例只依赖外部注入的 decide，不 import src/kernel 等主线文件。

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { runClaudeCodeHook } from '../src/adapters/claude-code.js';
import { runCodexHook } from '../src/adapters/codex.js';
import { isValidHarness, classifyTool, toAbsolutePath } from '../src/adapters/contract.js';

const CWD = 'C:\\repo';
const CWD_POSIX = 'C:/repo';

function stdin(toolName, toolInput, extra = {}) {
  return JSON.stringify({
    session_id: 's_demo',
    cwd: CWD,
    hook_event_name: 'PreToolUse',
    tool_name: toolName,
    tool_input: toolInput,
    ...extra,
  });
}

function decideReturning(verdict, ruleId = 'test-rule') {
  return () => ({ verdict, ruleId, reason: `命中 ${ruleId}`, hits: [], normalized: {} });
}

test('harness 枚举只允许 claude-code / codex / manual / replay', () => {
  assert.equal(isValidHarness('claude-code'), true);
  assert.equal(isValidHarness('codex'), true);
  assert.equal(isValidHarness('manual'), true);
  assert.equal(isValidHarness('replay'), true);
  assert.equal(isValidHarness('claude_code'), false);
  assert.equal(isValidHarness(''), false);
});

test('classifyTool：Bash/shell/run_command 归 exec，命令进 command', () => {
  const exec = classifyTool('Bash', { command: 'rm -rf ./tmp' });
  assert.equal(exec.kind, 'exec');
  assert.equal(exec.command, 'rm -rf ./tmp');
  assert.equal(classifyTool('shell', { command: 'ls' }).kind, 'exec');
  assert.equal(classifyTool('run_command', { command: 'whoami' }).kind, 'exec');
});

test('classifyTool：Read/Glob/Grep 归 read，Write/Edit 归 write，WebFetch 归 net', () => {
  assert.equal(classifyTool('Read', { file_path: 'a.txt' }).kind, 'read');
  assert.equal(classifyTool('view', { path: 'b.md' }).kind, 'read');
  assert.equal(classifyTool('Glob', { path: 'docs', pattern: '*.md' }).kind, 'read');
  assert.equal(classifyTool('Grep', { pattern: 'foo' }).kind, 'read');
  assert.equal(classifyTool('Write', { file_path: 'c.js' }).kind, 'write');
  assert.equal(classifyTool('create_file', { path: 'd.js' }).kind, 'write');
  assert.equal(classifyTool('Edit', { path: 'e.js' }).kind, 'write');
  assert.equal(classifyTool('str_replace', { path: 'f.js' }).kind, 'write');
  assert.equal(classifyTool('WebFetch', { url: 'https://example.com/x' }).kind, 'net');
  assert.equal(classifyTool('WebSearch', { query: 'node' }).kind, 'net');
});

test('MCP 工具名形如 mcp__github__create_issue 归 other，工具名原样保留', () => {
  const cls = classifyTool('mcp__github__create_issue', { title: 'issue 标题' });
  assert.equal(cls.kind, 'other');
  const res = runClaudeCodeHook({
    stdinText: stdin('mcp__github__create_issue', { title: 'issue 标题' }),
    policy: {},
    decide: decideReturning('allow'),
  });
  assert.equal(res.event.tool, 'mcp__github__create_issue');
  assert.equal(res.event.kind, 'other');
});

test('相对路径按 cwd 解析成绝对路径，Glob 的 pattern 不算路径', () => {
  const read = runClaudeCodeHook({
    stdinText: stdin('Read', { file_path: './src/a.txt' }),
    policy: {},
    decide: decideReturning('allow'),
  });
  assert.deepEqual(read.event.paths, [toAbsolutePath('./src/a.txt', CWD)]);
  assert.equal(read.event.paths[0], `${CWD_POSIX}/src/a.txt`);

  const glob = runClaudeCodeHook({
    stdinText: stdin('Glob', { path: './docs', pattern: '*.md' }),
    policy: {},
    decide: decideReturning('allow'),
  });
  assert.deepEqual(glob.event.paths, [`${CWD_POSIX}/docs`]);
  assert.ok(!glob.event.paths.some((p) => p.includes('*.md')));

  const grep = runClaudeCodeHook({
    stdinText: stdin('Grep', { pattern: 'foo' }),
    policy: {},
    decide: decideReturning('allow'),
  });
  assert.deepEqual(grep.event.paths, [CWD_POSIX]);
});

test('net 事件从 URL 提取 domain', () => {
  const res = runClaudeCodeHook({
    stdinText: stdin('WebFetch', { url: 'https://registry.npmjs.org/agent-guard' }),
    policy: {},
    decide: decideReturning('allow'),
  });
  assert.equal(res.event.kind, 'net');
  assert.equal(res.event.domain, 'registry.npmjs.org');
});

test('exec 事件携带原始 command', () => {
  const res = runClaudeCodeHook({
    stdinText: stdin('Bash', { command: 'npm test' }),
    policy: {},
    decide: decideReturning('allow'),
  });
  assert.equal(res.event.kind, 'exec');
  assert.equal(res.event.command, 'npm test');
});

test('deny → Claude Code 阻断载荷：退出码 2，stderr 带回原因，stdout 为空', () => {
  const res = runClaudeCodeHook({
    stdinText: stdin('Bash', { command: 'rm -rf /' }),
    policy: {},
    decide: decideReturning('deny', 'danger-exec'),
  });
  assert.equal(res.verdict, 'deny');
  assert.equal(res.ruleId, 'danger-exec');
  assert.equal(res.decision, 'deny');
  assert.equal(res.payload.exitCode, 2);
  assert.equal(res.payload.stdout, null);
  assert.ok(res.payload.stderr.includes('danger-exec'));
  assert.equal(res.payload.blockable, true);
});

test('ask → Claude Code 审批载荷：退出码 0，stdout JSON permissionDecision = ask', () => {
  const res = runClaudeCodeHook({
    stdinText: stdin('Write', { file_path: 'config.toml' }),
    policy: {},
    decide: decideReturning('ask', 'secret-write'),
  });
  assert.equal(res.verdict, 'ask');
  assert.equal(res.decision, 'ask');
  assert.equal(res.payload.exitCode, 0);
  const out = JSON.parse(res.payload.stdout);
  assert.equal(out.hookSpecificOutput.permissionDecision, 'ask');
  assert.ok(out.hookSpecificOutput.permissionDecisionReason.includes('secret-write'));
});

test('allow → 放行载荷：退出码 0，stdout JSON permissionDecision = allow', () => {
  const res = runClaudeCodeHook({
    stdinText: stdin('Read', { file_path: 'README.md' }),
    policy: {},
    decide: decideReturning('allow', 'repo-read'),
  });
  assert.equal(res.verdict, 'allow');
  assert.equal(res.decision, 'allow');
  assert.equal(res.payload.exitCode, 0);
  const out = JSON.parse(res.payload.stdout);
  assert.equal(out.hookSpecificOutput.permissionDecision, 'allow');
});

test('坏 JSON：fail-closed 为 deny，绝不放行', () => {
  const res = runClaudeCodeHook({
    stdinText: '{ not json',
    policy: {},
    decide: decideReturning('allow'),
  });
  assert.equal(res.ok, false);
  assert.equal(res.verdict, 'deny');
  assert.equal(res.decision, 'deny');
  assert.equal(res.payload.exitCode, 2);
});

test('缺少 tool_name 字段：fail-closed 为 deny', () => {
  const res = runClaudeCodeHook({
    stdinText: JSON.stringify({ cwd: CWD, tool_input: { command: 'ls' } }),
    policy: {},
    decide: decideReturning('allow'),
  });
  assert.equal(res.ok, false);
  assert.equal(res.verdict, 'deny');
  assert.equal(res.payload.exitCode, 2);
});

test('decide 抛异常：fail-closed 为 deny', () => {
  const broken = () => {
    throw new Error('内核崩了');
  };
  const res = runClaudeCodeHook({
    stdinText: stdin('Bash', { command: 'ls' }),
    policy: {},
    decide: broken,
  });
  assert.equal(res.verdict, 'deny');
  assert.ok(res.reason.includes('fail-closed'));
});

test('decide 返回非法三态：fail-closed 为 deny', () => {
  const res = runClaudeCodeHook({
    stdinText: stdin('Bash', { command: 'ls' }),
    policy: {},
    decide: () => ({ verdict: 'maybe', ruleId: null, reason: '越权' }),
  });
  assert.equal(res.verdict, 'deny');
});

test('decide 未注入：fail-closed 为 deny', () => {
  const res = runClaudeCodeHook({ stdinText: stdin('Bash', { command: 'ls' }), policy: {} });
  assert.equal(res.verdict, 'deny');
});

test('event 结构符合契约 §2：v=1、ts 为 ISO、harness 正确', () => {
  const res = runClaudeCodeHook({
    stdinText: stdin('Bash', { command: 'ls' }),
    policy: {},
    decide: decideReturning('allow'),
  });
  assert.equal(res.event.v, 1);
  assert.match(res.event.ts, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  assert.equal(res.event.harness, 'claude-code');
  assert.equal(res.event.session, 's_demo');
  assert.equal(res.event.cwd, CWD_POSIX);
});

test('Codex 审计器模式（record-only）：即便裁决 deny 也不阻断，退出码 0，blockable=false', () => {
  const res = runCodexHook({
    stdinText: stdin('Bash', { command: 'rm -rf /' }),
    policy: {},
    decide: decideReturning('deny', 'danger-exec'),
  });
  assert.equal(res.mode, 'audit');
  assert.equal(res.decision, 'record');
  assert.equal(res.verdict, 'deny');
  assert.equal(res.payload.exitCode, 0);
  assert.equal(res.payload.blockable, false);
  const record = JSON.parse(res.payload.stdout).record;
  assert.equal(record.harness, 'codex');
  assert.equal(record.ruleId, 'danger-exec');
  assert.equal(record.event.kind, 'exec');
});

test('Codex 坏输入在审计模式下落一条 deny 记录，但不阻断主流程', () => {
  const res = runCodexHook({ stdinText: '{%{', policy: {}, decide: decideReturning('allow') });
  assert.equal(res.ok, false);
  assert.equal(res.verdict, 'deny');
  assert.equal(res.payload.exitCode, 0);
  assert.equal(res.payload.blockable, false);
});

test('Codex block 模式：deny 可阻断（退出码 2），allow 不产生阻断动作', () => {
  const denied = runCodexHook({
    stdinText: stdin('Bash', { command: 'rm -rf /' }),
    policy: {},
    decide: decideReturning('deny', 'danger-exec'),
    mode: 'block',
  });
  assert.equal(denied.payload.exitCode, 2);
  assert.equal(denied.payload.blockable, true);

  const allowed = runCodexHook({
    stdinText: stdin('Read', { file_path: 'a.txt' }),
    policy: {},
    decide: decideReturning('allow'),
    mode: 'block',
  });
  assert.equal(allowed.payload.exitCode, 0);
  assert.equal(allowed.payload.blockable, false);
});

test('适配器不直接 import 策略 / 审计 / 审批 / CLI：事件构造只走内核 kernel/event.js', () => {
  const files = [
    '../src/adapters/contract.js',
    '../src/adapters/claude-code.js',
    '../src/adapters/codex.js',
  ];
  for (const rel of files) {
    const text = readFileSync(new URL(rel, import.meta.url), 'utf8');
    for (const banned of ['../policy/', '../audit/', '../review/', '../cli.js']) {
      assert.ok(!text.includes(banned), `${rel} 不应 import ${banned}`);
    }
  }
});
