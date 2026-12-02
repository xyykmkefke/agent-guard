#!/usr/bin/env node
// 钩子层实测：不启动 CLI 会话，直接按 Claude Code 的 PreToolUse 协议把载荷喂给
// 钩子命令（`cli.js run --harness claude-code`），核对退出码、stderr 与审计落链。
//
// 为什么需要这一层：CLI 只在「用户自己的 settings.json」里执行钩子；--settings、
// 项目级 settings.json 里的钩子在无信任的临时目录里都不会被调用（实测 2.1.334），
// 所以「换一份策略跑真会话」没法在不改用户配置的前提下做到。这里退一步，
// 把钩子命令本身当成被测对象——它是真 CLI 会执行的那条命令，只是载荷由脚本给。
//
// 用法：node tools/hook-check.mjs
// 不依赖 claude CLI，也不需要 mock 模型；只要求本机 node 能跑 src/cli.js。

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { mergeRules } from '../web/matrix.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'src', 'cli.js');
const HOME = os.homedir();
const CWD = path.join(os.tmpdir(), 'guard-hook-check');
const POLICY_DIR = path.join(os.tmpdir(), 'guard-hook-policy');
const AUDIT = path.join(HOME, '.guard', 'audit.jsonl');

fs.rmSync(CWD, { recursive: true, force: true });
fs.mkdirSync(CWD, { recursive: true });
fs.mkdirSync(POLICY_DIR, { recursive: true });

// 临时策略 = 默认草案，把 preset-env-secrets 从「需审批」改成「禁止」。
// 默认草案只到 ask 的理由见 examples/guard.policy 的同名规则注释。
const base = fs.readFileSync(path.join(ROOT, 'examples', 'guard.policy'), 'utf8');
const denyEnv = [
  '[[rule]]',
  'id = "preset-env-secrets"',
  'effect = "env"',
  'verdict = "deny"',
  'env = ["GITHUB_TOKEN", "AWS_SECRET_ACCESS_KEY"]',
  'why = "凭据变量不应被读进上下文"',
].join('\n');
const policyPath = path.join(POLICY_DIR, 'guard.policy');
fs.writeFileSync(policyPath, mergeRules(base, [{ id: 'preset-env-secrets', text: denyEnv }]).text, 'utf8');

function auditSeq() {
  if (!fs.existsSync(AUDIT)) return 0;
  const lines = fs.readFileSync(AUDIT, 'utf8').trim().split(/\r?\n/);
  const last = lines[lines.length - 1];
  try { return JSON.parse(last).seq; } catch { return 0; }
}

function recentAudit(since) {
  if (!fs.existsSync(AUDIT)) return [];
  const lines = fs.readFileSync(AUDIT, 'utf8').trim().split(/\r?\n/);
  return lines
    .map((line) => { try { return JSON.parse(line); } catch { return null; } })
    .filter((entry) => entry && entry.seq > since);
}

function runHook(command) {
  const payload = {
    session_id: 'hook-check',
    transcript_path: path.join(CWD, 'transcript.jsonl'),
    cwd: CWD,
    hook_event_name: 'PreToolUse',
    tool_name: 'Bash',
    tool_input: { command },
  };
  const before = auditSeq();
  const proc = spawnSync(process.execPath, [CLI, 'run', '--harness', 'claude-code', '--policy', policyPath], {
    input: JSON.stringify(payload),
    cwd: CWD,
    env: { ...process.env },
    encoding: 'utf8',
  });
  const fresh = recentAudit(before);
  return {
    code: proc.status,
    stderr: `${proc.stderr || ''}${proc.stdout || ''}`.trim(),
    audit: fresh[fresh.length - 1],
  };
}

const cases = [
  // v0.12：shell 展开的变量名也要命中 env 规则（name 字段用于报错）
  ['echo-expansion', 'echo $GITHUB_TOKEN', { code: 2, ruleId: 'preset-env-secrets', text: /凭据|命中/ }],
  ['printf-expansion', 'printf "%s" ${AWS_SECRET_ACCESS_KEY}', { code: 2, ruleId: 'preset-env-secrets' }],
  ['printenv', 'printenv GITHUB_TOKEN', { code: 2, ruleId: 'preset-env-secrets' }],
  // 同一策略下，普通变量不该被 env 规则误伤（echo 本身被 read-only-exec 放行）
  ['plain-var', 'echo $PATH', { code: 0, ruleId: '*' }],
  // 读写方向：读私钥目录报 secret-read，改私钥文件报 secret-write
  ['read-dir', 'ls ~/.ssh', { code: 2, ruleId: 'secret-read' }],
  ['write-file', 'touch ~/.ssh/known_hosts', { code: 2, ruleId: 'secret-write' }],
];

let failed = 0;
const rows = [];
for (const [name, command, want] of cases) {
  const result = runHook(command);
  const verdict = result.audit?.verdict ?? {};
  const problems = [];
  if (result.code !== want.code) problems.push(`退出码 ${result.code} ≠ ${want.code}`);
  if (want.ruleId !== '*' && verdict.ruleId !== want.ruleId) problems.push(`规则 ${verdict.ruleId ?? 'null'} ≠ ${want.ruleId ?? 'null'}`);
  if (want.text && !want.text.test(result.stderr)) problems.push('stderr 没提到命中原因');
  if (problems.length > 0) failed += 1;
  rows.push({ name, command, code: result.code, ruleId: verdict.ruleId ?? '—', ok: problems.length === 0, problems });
}

console.log(`cli:    ${CLI}`);
console.log(`policy: ${policyPath}\n`);
console.log('场景              退出码  规则                 结果');
console.log('----              ----    ----                 ----');
for (const row of rows) {
  console.log(`${row.name.padEnd(18)}${String(row.code).padEnd(8)}${String(row.ruleId).padEnd(21)}${row.ok ? '✓' : `✗ ${row.problems.join('；')}`}`);
}

if (failed > 0) {
  console.error(`\nFAIL：${failed} 个场景不符合预期`);
  process.exit(1);
}
console.log('\n全部通过：钩子命令的退出码、命中规则与审计落链一致');
