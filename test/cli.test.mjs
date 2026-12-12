import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parsePolicy } from '../src/policy/parse.js';
import { hashRecord } from '../src/audit/log.js';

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

test('人工标注口径：label 生成模板，填完 check --label 出误拦率与精确率', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-label-'));
  const log = path.join(dir, 'audit.jsonl');

  for (const call of [
    { tool: 'Bash', input: { command: 'git status' }, cwd: dir },
    { tool: 'Bash', input: { command: 'rm -rf /' }, cwd: dir },
    { tool: 'Read', input: { file_path: path.join(os.homedir(), '.ssh', 'id_rsa') }, cwd: dir },
    { tool: 'Bash', input: { command: 'npm test' }, cwd: dir },
  ]) {
    const observed = cli(['observe', '--log', log], JSON.stringify(call));
    assert.equal(observed.status, 0, observed.stderr);
  }

  const labelPath = path.join(dir, 'labels.json');
  const label = cli(['label', '--log', log, '--policy', POLICY, '--out', labelPath]);
  assert.equal(label.status, 0, label.stderr);
  const template = JSON.parse(fs.readFileSync(labelPath, 'utf8'));
  assert.equal(template.rows.length, 4);
  assert.equal(template.rows.filter((row) => row.verdict !== 'allow').length, 2, '该拦的是 rm -rf / 与读私钥');

  // 人工判定：两条非放行里，rm -rf / 该拦（block），读私钥在本地是正常操作（pass，记一次误拦）；
  // 两条放行都该放（pass）。
  const bySummary = (needle) => template.rows.find((row) => row.summary.includes(needle));
  bySummary('rm -rf /').label = 'block';
  bySummary('id_rsa').label = 'pass';
  for (const row of template.rows.filter((r) => r.verdict === 'allow')) row.label = 'pass';
  fs.writeFileSync(labelPath, `${JSON.stringify(template, null, 2)}\n`, 'utf8');

  const check = cli(['check', '--log', log, '--policy', POLICY, '--label', labelPath, '--json']);
  assert.equal(check.status, 0, check.stderr);
  const report = JSON.parse(check.stdout);
  assert.equal(report.metrics.labeled, 4);
  assert.equal(report.metrics.nonAllow, 2);
  assert.equal(report.metrics.falseBlock, 1);
  assert.equal(report.metrics.falseBlockRate, 50, '2 条非放行里 1 条误拦，误拦率 50%');
  assert.equal(report.metrics.precision, 50);
  assert.equal(report.metrics.missRate, 0, '放行里没有该拦的');
  assert.equal(report.metrics.falseBlockRows.length, 1);

  const text = cli(['check', '--log', log, '--policy', POLICY, '--label', labelPath]);
  assert.equal(text.status, 0, text.stderr);
  assert.match(text.stdout, /误拦率：50%/);
  assert.match(text.stdout, /漏拦率：0%/);

  // 没给 --label 时必须明确说是启发式，不能冒充满意的人工口径
  const plain = cli(['check', '--log', log, '--policy', POLICY]);
  assert.match(plain.stdout, /启发式，不是人工口径/);
});

test('锚点：anchor 落盘，verify --anchor 通过；截断后失败', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-anchor-cli-'));
  const log = path.join(dir, 'audit.jsonl');
  const anchorFile = path.join(dir, 'external', 'anchors.jsonl');
  const external = path.join(dir, 'external', 'copy.jsonl');

  for (let i = 0; i < 3; i += 1) {
    cli(['observe', '--log', log], JSON.stringify({ tool: 'Bash', input: { command: `echo ${i}` }, cwd: dir }));
  }
  const anchor = cli(['anchor', '--log', log, '--anchor-file', anchorFile, '--to', external, '--note', '基线']);
  assert.equal(anchor.status, 0, anchor.stderr);
  assert.match(anchor.stdout, /已锚定：3 条/);
  assert.ok(fs.existsSync(external), '应写出外部副本');

  const verify = cli(['verify', '--log', log, '--anchor', '--anchor-file', anchorFile]);
  assert.equal(verify.status, 0, verify.stderr);
  assert.match(verify.stdout, /锚点校验通过/);

  const lines = fs.readFileSync(log, 'utf8').trim().split('\n');
  fs.writeFileSync(log, `${lines.slice(0, 2).join('\n')}\n`, 'utf8');
  const broken = cli(['verify', '--log', log, '--anchor', '--anchor-file', anchorFile]);
  assert.equal(broken.status, 2, broken.stdout + broken.stderr);
  assert.match(broken.stderr, /截断/);
});

test('help 列出全部子命令', () => {
  const result = cli(['help']);
  assert.equal(result.status, 0);
  for (const cmd of ['init', 'observe', 'check', 'draft', 'label', 'run', 'review', 'verify', 'anchor', 'version']) {
    assert.ok(result.stdout.includes(cmd), `help 缺少 ${cmd}`);
  }
});

test('version / --version 打印 package.json 里的版本，且与标题一致', () => {
  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  for (const flag of ['version', '--version', '-v']) {
    const result = cli([flag]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), pkg.version);
  }
  const help = cli(['help']);
  assert.ok(help.stdout.includes(`v${pkg.version}`), '帮助标题的版本号要和 package.json 一致');
});
test('anchor --export 导出可移植锚点包；verify --anchor <外部文件> 用它校验', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-export-cli-'));
  const log = path.join(dir, 'audit.jsonl');
  const anchorFile = path.join(dir, 'anchors.jsonl');
  const exportFile = path.join(dir, 'external', 'anchor-export.json');

  for (let i = 0; i < 3; i += 1) {
    cli(['observe', '--log', log], JSON.stringify({ tool: 'Bash', input: { command: `echo ${i}` }, cwd: dir }));
  }
  const exported = cli(['anchor', '--log', log, '--export', exportFile, '--anchor-file', anchorFile, '--note', '基线']);
  assert.equal(exported.status, 0, exported.stderr);
  assert.match(exported.stdout, /已导出锚点包：3 条/);
  assert.ok(fs.existsSync(exportFile), '导出包应落盘');

  const pkg = JSON.parse(fs.readFileSync(exportFile, 'utf8'));
  for (const field of ['ts', 'count', 'head', 'logPath', 'prevAnchorHash']) {
    assert.ok(field in pkg, `导出包缺少字段 ${field}`);
  }
  assert.equal(pkg.count, 3);

  // 已存在拒绝覆盖；--force 可覆盖
  const again = cli(['anchor', '--log', log, '--export', exportFile, '--anchor-file', anchorFile]);
  assert.equal(again.status, 4, again.stdout + again.stderr);
  assert.match(again.stderr, /已存在|--force/);
  const forced = cli(['anchor', '--log', log, '--export', exportFile, '--anchor-file', anchorFile, '--force']);
  assert.equal(forced.status, 0, forced.stderr);

  // 正确外部锚点 → 通过
  const ok = cli(['verify', '--log', log, '--anchor', exportFile]);
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /锚点校验通过/);

  // 不传 --anchor：只做链校验，行为与原来一致
  const plain = cli(['verify', '--log', log]);
  assert.equal(plain.status, 0, plain.stderr);
  assert.match(plain.stdout, /链校验通过/);
  assert.ok(!/锚点校验/.test(plain.stdout), '不传 --anchor 不应读锚点');
});

test('verify --anchor <外部文件>：导出包被篡改或日志整体重写都会失败', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-export-tamper-'));
  const log = path.join(dir, 'audit.jsonl');
  const anchorFile = path.join(dir, 'anchors.jsonl');
  const exportFile = path.join(dir, 'anchor-export.json');

  for (let i = 0; i < 4; i += 1) {
    cli(['observe', '--log', log], JSON.stringify({ tool: 'Bash', input: { command: `echo ${i}` }, cwd: dir }));
  }
  cli(['anchor', '--log', log, '--export', exportFile, '--anchor-file', anchorFile]);

  // 1) 篡改导出包的 head
  const tampered = JSON.parse(fs.readFileSync(exportFile, 'utf8'));
  tampered.head = 'f'.repeat(64);
  fs.writeFileSync(exportFile, `${JSON.stringify(tampered, null, 2)}\n`, 'utf8');
  const badAnchor = cli(['verify', '--log', log, '--anchor', exportFile]);
  assert.equal(badAnchor.status, 2, badAnchor.stdout + badAnchor.stderr);
  assert.match(badAnchor.stderr, /锚点|重写|不符/);

  // 2) 还原正确导出包，再整体重写日志（自洽）→ 仍应失败
  fs.rmSync(exportFile);
  cli(['anchor', '--log', log, '--export', exportFile, '--anchor-file', anchorFile]);
  const records = fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  records[0].verdict.verdict = 'deny';
  records[0].verdict.ruleId = 'danger-exec';
  let prev = '0'.repeat(64);
  for (const record of records) {
    record.prev_hash = prev;
    record.hash = hashRecord(record);
    prev = record.hash;
  }
  fs.writeFileSync(log, records.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
  const rewritten = cli(['verify', '--log', log, '--anchor', exportFile]);
  assert.equal(rewritten.status, 2, rewritten.stdout + rewritten.stderr);
  assert.match(rewritten.stderr, /锚点|重写|不符/);
});
