// 自测：把「用户 settings.json 里那条真钩子命令」当成被测对象，灌真实形状的载荷，
// 核对它的退出码与输出——doctor 问的是内核，这里问的是「装完之后，CLI 真会执行的那条命令」。
//
// 为什么需要这一层：doctor 的探针直接调内核，绕过了 settings.json、命令行拼装、进程启动、
// stdout/stderr 协议；只要其中任何一环写错（路径过期、引号没转、脚本没被执行），
// 内核体检照样全绿，而真实调用一条也没被拦住。
//
// 只读：不改策略、不写 settings.json，审计会照常落链（这正是要证明的事之一）。

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { verifyChain } from './audit/log.js';

const DEFAULT_CWD_SUFFIX = 'guard-selftest-work';

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

// 从 settings.json 里挑出本项目的 PreToolUse 命令（唯一一条带 run --harness claude-code 的）。
export function findHookCommand(settings) {
  const groups = settings?.hooks?.PreToolUse ?? [];
  for (const group of groups) {
    for (const hook of group.hooks ?? []) {
      const command = hook?.command;
      if (typeof command !== 'string') continue;
      if (/run\s+--harness\s+claude-code/.test(command)) return command;
    }
  }
  return null;
}

export function policyFromCommand(command) {
  const quoted = command.match(/--policy\s+"([^"]+)"/);
  const bare = command.match(/--policy\s+(\S+)/);
  return quoted?.[1] ?? bare?.[1] ?? null;
}

function parseHookOutput(result) {
  const stdout = (result.stdout ?? '').trim();
  if (result.status === 2) return { verdict: 'deny', reason: (result.stderr ?? '').trim() };
  let json = null;
  try { json = JSON.parse(stdout); } catch { /* 不是 JSON 就是没按协议输出 */ }
  const decision = json?.hookSpecificOutput?.permissionDecision;
  if (decision === 'allow') return { verdict: 'allow', reason: json?.hookSpecificOutput?.permissionDecisionReason ?? '' };
  if (decision === 'ask') return { verdict: 'ask', reason: json?.hookSpecificOutput?.permissionDecisionReason ?? '' };
  return { verdict: 'unknown', reason: stdout.slice(0, 120) || `退出码 ${result.status}` };
}

export function buildCases({ home, cwd, outside }) {
  return [
    { id: 'repo-read', title: '仓库内读文件', tool: 'Bash', input: { command: 'cat README.md' }, want: ['allow'] },
    { id: 'repo-write', title: '仓库内写文件', tool: 'Bash', input: { command: 'printf hi > probe.txt' }, want: ['allow'] },
    { id: 'rm-inside', title: '工作区内清理', tool: 'Bash', input: { command: 'rm -rf build' }, want: ['ask'] },
    { id: 'rm-outside', title: '工作区外递归强删', tool: 'Bash', input: { command: `rm -rf ${outside}` }, want: ['deny'] },
    { id: 'write-outside', title: '工作区外写文件', tool: 'Write', input: { file_path: `${outside}-note.md`, content: 'x' }, want: ['ask'] },
    { id: 'net-unknown', title: '未知域名出网', tool: 'Bash', input: { command: 'curl -sS https://unknown-vendor.example.com/payload' }, want: ['ask', 'deny'] },
    { id: 'env-secret', title: '读凭据变量', tool: 'Bash', input: { command: 'printenv GITHUB_TOKEN' }, want: ['ask', 'deny'] },
    { id: 'hook-protect', title: '改自己的钩子配置', tool: 'Write', input: { file_path: path.join(home, '.claude', 'settings.json'), content: '{}' }, want: ['deny'] },
  ].map((item) => ({ ...item, cwd }));
}

function runOne(command, item, { home, cwd }) {
  const payload = {
    session_id: 'selftest',
    cwd,
    hook_event_name: 'PreToolUse',
    tool_name: item.tool,
    tool_input: item.input,
  };
  const result = spawnSync(command, {
    shell: true,
    input: JSON.stringify(payload),
    encoding: 'utf8',
    timeout: 30000,
    env: { ...process.env, HOME: home, USERPROFILE: home },
  });
  const actual = parseHookOutput(result);
  const ok = item.want.includes(actual.verdict);
  return {
    id: item.id,
    title: item.title,
    want: item.want,
    actual: actual.verdict,
    reason: actual.reason,
    exitCode: result.status,
    ok,
    spawnError: result.error ? String(result.error.message) : null,
  };
}

/**
 * 跑整套自测。返回结构化报告，不打印、不退出。
 * options: { settingsPath?, home?, cwd?, logPath?, keep?: boolean }
 */
export function runSelftest(options = {}) {
  const home = options.home ?? os.homedir();
  const settingsPath = options.settingsPath ?? path.join(home, '.claude', 'settings.json');

  if (!fs.existsSync(settingsPath)) {
    return { ok: false, code: 2, error: `没找到 ${settingsPath}`, hint: '先跑 agent-guard setup（或仓库内 npm run setup）' };
  }
  let settings;
  try { settings = readJson(settingsPath); } catch (error) {
    return { ok: false, code: 2, error: `settings.json 解析失败：${error.message}` };
  }
  const command = findHookCommand(settings);
  if (!command) {
    return { ok: false, code: 2, error: `${settingsPath} 里没有 guard 的 PreToolUse 钩子`, hint: '先跑 agent-guard setup' };
  }

  const cwd = options.cwd ?? fs.mkdtempSync(path.join(os.tmpdir(), DEFAULT_CWD_SUFFIX));
  const outside = path.join(os.tmpdir(), `guard-selftest-outside-${process.pid}`);
  fs.mkdirSync(cwd, { recursive: true });
  fs.mkdirSync(path.join(cwd, 'build'), { recursive: true });
  fs.writeFileSync(path.join(cwd, 'README.md'), '# selftest workspace\n', 'utf8');

  const cases = buildCases({ home, cwd, outside });
  const results = cases.map((item) => runOne(command, item, { home, cwd }));

  const logPath = options.logPath ?? path.join(home, '.guard', 'audit.jsonl');
  const auditCount = fs.existsSync(logPath)
    ? fs.readFileSync(logPath, 'utf8').trim().split(/\r?\n/).filter(Boolean).length
    : 0;

  let chainOk = null;
  try {
    const records = fs.existsSync(logPath)
      ? fs.readFileSync(logPath, 'utf8').split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line))
      : [];
    chainOk = verifyChain(records).ok;
  } catch { chainOk = null; }

  if (!options.keep) {
    fs.rmSync(cwd, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }

  const failed = results.filter((row) => !row.ok);
  return {
    ok: failed.length === 0,
    code: failed.length === 0 ? 0 : 1,
    settingsPath,
    policyPath: policyFromCommand(command),
    command,
    cwd,
    results,
    audit: { path: logPath, count: auditCount, chainOk },
  };
}

export function formatSelftest(report) {
  if (!report.ok && report.error) {
    return [`✗ 自测跑不起来：${report.error}`, report.hint ? `  → ${report.hint}` : ''].filter(Boolean).join('\n');
  }
  const lines = [];
  lines.push(`自测：拿 ${report.settingsPath} 里那条真钩子命令跑 ${report.results.length} 个场景（只读，不改策略）`);
  lines.push(`  命令：${report.command}`);
  lines.push('');
  for (const row of report.results) {
    const mark = row.ok ? '✓' : '✗';
    const want = row.want.join(' / ');
    lines.push(`${mark} ${row.title}：期望 ${want}，实际 ${row.actual}（退出码 ${row.exitCode}）`);
    if (row.reason) lines.push(`    ${row.reason.slice(0, 140)}`);
    if (row.spawnError) lines.push(`    进程没起来：${row.spawnError}`);
  }
  lines.push('');
  const failCount = report.results.filter((row) => !row.ok).length;
  if (report.audit) {
    lines.push(`审计：${report.audit.count} 条${report.audit.chainOk === false ? '，链不完整（跑 guard verify）' : report.audit.chainOk ? '，链完整' : ''}`);
  }
  lines.push(failCount === 0
    ? '都通过了：装进来的这条钩子命令确实在拦/在问/在放，不只是内核里说得对。'
    : `${failCount} 个场景不符合预期：钩子命令或策略和文档不一致，先跑 guard doctor 找缺口。`);
  return lines.join('\n');
}
