// doctor 的测试：用临时策略 / 设置 / 日志，验证「体检结论」和退出码。
// 它不该写任何文件；测试也顺带盯住这一点（跑完对比目录快照）。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runDoctor, formatDoctor } from '../src/doctor.js';
import { AuditLog } from '../src/audit/log.js';
import { eventFromToolCall } from '../src/kernel/event.js';
import { decide } from '../src/kernel/decide.js';
import { parsePolicy } from '../src/policy/parse.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const example = fs.readFileSync(path.join(root, 'examples', 'guard.policy'), 'utf8');
const cliPath = path.join(root, 'src', 'cli.js').replace(/\\/g, '/');
const HOME = 'C:/Users/tester';
const FULL_MATCHER = 'Bash|Read|Write|Edit|MultiEdit|NotebookEdit|Glob|Grep|WebFetch|WebSearch|mcp__.*';

function sandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-doctor-'));
  const policyPath = path.join(dir, 'guard.policy');
  const settingsPath = path.join(dir, 'settings.json');
  const logPath = path.join(dir, 'audit.jsonl');
  fs.writeFileSync(policyPath, example, 'utf8');
  const command = `"${process.execPath.replace(/\\/g, '/')}" "${cliPath}" run --harness claude-code --policy "${policyPath.replace(/\\/g, '/')}"`;
  fs.writeFileSync(settingsPath, JSON.stringify({
    hooks: { PreToolUse: [{ matcher: FULL_MATCHER, hooks: [{ type: 'command', command, timeout: 30 }] }] },
  }), 'utf8');
  return { dir, policyPath, settingsPath, logPath, command };
}

function run(box) {
  return runDoctor({ policyPath: box.policyPath, settingsPath: box.settingsPath, logPath: box.logPath, home: HOME, cwd: path.join(box.dir, 'project') });
}

test('健康配置：全部通过，退出码 0', () => {
  const box = sandbox();
  const report = run(box);
  const text = formatDoctor(report);
  assert.equal(report.level, 'ok', text);
  assert.equal(report.exitCode, 0);
  for (const item of report.sections.flatMap((section) => section.items)) {
    assert.equal(item.level, 'ok', `${item.title}: ${item.detail}`);
  }
});

test('策略是旧写法时体检出声：工作区外 rm -rf 落到 ask，退出码 2', () => {
  const box = sandbox();
  // 只保留 Unix 口味的旧规则，模拟 v0.4 之前装到机器上的那类策略
  const stale = example
    .replace('commands = ["rm -f -r", ', 'commands = ["rm /tmp* -f -r", ')
    .replace(/\nexcept_paths = \["\$\{PROJECT\}\/\*\*"\]/g, '');
  fs.writeFileSync(box.policyPath, stale, 'utf8');

  const report = run(box);
  assert.equal(report.exitCode, 2);
  const failing = report.sections.flatMap((section) => section.items).find((item) => item.id === 'rm-outside');
  assert.equal(failing.level, 'fail');
  assert.match(failing.detail, /ask/);
  assert.deepEqual(failing.action, { presetId: 'rm-recursive', state: 'deny' }, '缺一条就直接给出在界面上点哪一格');
  assert.equal(report.fixes[0].action?.presetId, 'rm-recursive', '修正建议要带着动作传给界面');
  assert.match(report.fixes.map((item) => item.fix).join(' '), /递归强制删除/);
  assert.equal(fs.readFileSync(box.policyPath, 'utf8'), stale, '体检不能改策略');
});

test('钩子没挂 / 钩子里的 node 不存在都会报出来', () => {
  const box = sandbox();
  fs.writeFileSync(box.settingsPath, JSON.stringify({}), 'utf8');
  const noHook = run(box);
  assert.equal(noHook.exitCode, 2);
  assert.match(formatDoctor(noHook), /钩子没挂上/);

  const broken = `"C:/no/such/node.exe" "${cliPath}" run --harness claude-code --policy "${box.policyPath.replace(/\\/g, '/')}"`;
  fs.writeFileSync(box.settingsPath, JSON.stringify({
    hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: broken }] }] },
  }), 'utf8');
  const missingNode = run(box);
  assert.equal(missingNode.level, 'warn');
  assert.match(formatDoctor(missingNode), /钩子里的 node 不存在/);
});

test('matcher 漏工具会被点出来：漏了 Write，写操作就完全不进 guard', () => {
  const box = sandbox();
  const narrow = `"${process.execPath.replace(/\\/g, '/')}" "${cliPath}" run --harness claude-code --policy "${box.policyPath.replace(/\\/g, '/')}"`;
  fs.writeFileSync(box.settingsPath, JSON.stringify({
    hooks: { PreToolUse: [{ matcher: 'Bash|Read', hooks: [{ type: 'command', command: narrow, timeout: 30 }] }] },
  }), 'utf8');
  const report = run(box);
  const hook = report.sections.find((section) => section.name === '钩子').items[0];
  assert.equal(hook.level, 'warn');
  assert.match(hook.detail, /matcher 漏了这些工具/);
  assert.match(hook.detail, /Write/);
});

test('审计链被改过：报 fail 并指出第几条', () => {
  const box = sandbox();
  const parsed = parsePolicy(example).policy;
  const event = eventFromToolCall({ tool: 'Bash', input: { command: 'git status' }, cwd: box.dir, home: HOME });
  const verdict = decide(event, parsed, { home: HOME });
  const log = new AuditLog(box.logPath);
  log.append(event, verdict);

  const report = run(box);
  assert.equal(report.sections.find((section) => section.name === '审计').items[0].level, 'ok');

  const record = JSON.parse(fs.readFileSync(box.logPath, 'utf8').trim());
  record.verdict.ruleId = 'something-else';
  fs.writeFileSync(box.logPath, `${JSON.stringify(record)}\n`, 'utf8');

  const tampered = run(box);
  assert.equal(tampered.exitCode, 2);
  assert.match(formatDoctor(tampered), /审计链断了/);
});

test('死规则：放行规则未命中的只提示、不报警；该拦没拦过的才警告', () => {
  const box = sandbox();
  const parsed = parsePolicy(example).policy;
  const event = eventFromToolCall({ tool: 'Bash', input: { command: 'git status' }, cwd: box.dir, home: HOME });
  new AuditLog(box.logPath).append(event, decide(event, parsed, { home: HOME }));
  const report = run(box);
  const dead = report.sections.find((section) => section.name === '规则').items[0];
  // repo-read / net-allow 是放行规则：没命中过不削弱防护，不该让整个体检变成警告。
  assert.equal(dead.level, 'ok');
  assert.match(dead.detail, /net-allow/);
  assert.match(dead.detail, /不影响安全/);
  assert.match(dead.detail, /只在体检探针里命中/);
  // secret-read 在探针里真命中过（读私钥被拒），不该被劝删
  assert.ok(!/^secret-read/.test(dead.detail), '探针命中过的规则不能算死规则');
  assert.match(dead.detail, /secret-read/);

  // 一条从没拦过的 deny 规则仍然要出声
  fs.writeFileSync(box.policyPath, `${example}
[[rule]]
id = "never-used-deny"
effect = "read"
verdict = "deny"
paths = ["/nowhere/**"]
`, 'utf8');
  const warnReport = run(box);
  const warned = warnReport.sections.find((section) => section.name === '规则').items[0];
  assert.equal(warned.level, 'warn');
  assert.match(warned.detail, /never-used-deny/);
  assert.equal(warnReport.exitCode, 1, '警告级退出码是 1（2 留给缺口）');
});

test('体检纯只读：跑完目录里没有新文件', () => {
  const box = sandbox();
  const before = fs.readdirSync(box.dir).sort();
  run(box);
  assert.deepEqual(fs.readdirSync(box.dir).sort(), before);
});

test('策略还是旧版（没保护钩子配置）时，体检给 warn 而不是判红', () => {
  const box = sandbox();
  const stale = example
    .replace(', "~/.claude/settings.json", "~/.claude/settings.local.json", "~/.codex/config.toml"', '');
  fs.writeFileSync(box.policyPath, stale, 'utf8');
  const report = run(box);
  assert.equal(report.exitCode, 1, '旧策略只该降级成警告，不该把装好的机器判成缺口');
  const hook = report.sections.flatMap((section) => section.items).find((item) => item.id === 'hook-protect');
  assert.ok(hook, '应该有「不能自己摘掉钩子配置」这条探针');
  assert.equal(hook.level, 'warn');
  assert.equal(hook.detail.includes('默认态') || hook.detail.includes('实际裁决'), true);
  assert.match(hook.fix, /settings\.json/);
});
