#!/usr/bin/env node
// guard —— Agent 执行前的边界层 CLI。
// 子命令：init / observe / check / draft / run / review / verify

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';
import { parsePolicy } from './policy/parse.js';
import { decide } from './kernel/decide.js';
import { eventFromToolCall } from './kernel/event.js';
import { normalizeCommand } from './kernel/argv.js';
import { AuditLog, defaultLogPath, defaultAnchorPath, anchorHead, readAnchors, verifyAgainstAnchor, verifyChain, exportAnchorPackage } from './audit/log.js';
import { ReviewQueue, defaultQueuePath, summarize } from './review/queue.js';
import { runDoctor, formatDoctor } from './doctor.js';
import { runSelftest, formatSelftest } from './selftest.js';
import { isDirectRun } from './util/is-main.js';

const HOME = os.homedir();

// 版本只认 package.json 一处：写死在帮助标题里，改版本时会漂。
function readVersion() {
  try {
    return JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}
const VERSION = readVersion();

const HELP = `guard —— Agent 执行前的边界层（v${VERSION}）

用法：
  guard init [--dir <项目目录>] [--force]
  guard observe [--log <文件>] [--harness <名>]          从 stdin 读一条工具调用，只记录不裁决
  guard check [--log] [--policy] [--json] [--limit <n>] [--label <标注文件>]
                                                        拿历史日志回放策略：会拦多少、误拦率多少
  guard draft [--log] [--min-count <n>] [--out <文件>]   从历史日志归纳初始策略草案
  guard label [--log] [--policy] [--out <文件>]          生成人工标注模板（block 该拦 / pass 该放）
  guard run [--policy] [--log] [--harness claude-code|codex] [--wait <秒>]
                                                        裁决一条调用：allow / ask / deny
  guard review list|show <id>|approve <id>|reject <id>|expire
  guard verify [--log] [--anchor [<外部锚点文件>]] [--anchor-file <文件>]
                                                        复算审计链，可选与锚点比对（--anchor <文件> 用指定外部锚点）
  guard anchor [--log] [--anchor-file <文件>] [--to <外部文件>] [--note <说明>]
                                                        把链头哈希锚定到日志之外
  guard anchor --export <文件> [--force]                 导出可移植锚点包（JSON，含 ts/count/head/logPath/prevAnchorHash）
  guard doctor [--policy] [--settings] [--log] [--json]
                                                        体检：策略能不能解析、钩子挂没挂、
                                                        关键防护是否真生效、审计链完不完整
                                                        退出码 0 全过 / 1 有警告 / 2 有缺口
  guard selftest [--settings] [--log] [--keep] [--json]
                                                        拿 settings.json 里那条真钩子命令跑 8 个场景，
                                                        核对退出码与输出协议（只读，不改策略）
                                                        退出码 0 全对 / 1 有不符 / 2 钩子没装
  guard help
  guard version                                           打印版本号

约定：
  - 未给 --policy 时依次找 ./guard.policy、~/.guard/guard.policy
  - 未给 --log 时用 ~/.guard/audit.jsonl
  - 退出码：0 allow / 2 deny / 3 ask / 4 配置或输入错误
`;

function argOf(argv, name, fallback) {
  const idx = argv.indexOf(`--${name}`);
  if (idx === -1) return fallback;
  const value = argv[idx + 1];
  return value === undefined || value.startsWith('--') ? true : value;
}

function hasFlag(argv, name) {
  return argv.includes(`--${name}`);
}

function readStdin() {
  return new Promise((resolve) => {
    let data = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => { data += chunk; });
    process.stdin.on('end', () => resolve(data));
    if (process.stdin.isTTY) resolve('');
  });
}

function resolvePolicyPath(explicit) {
  if (explicit && explicit !== true) return explicit;
  const local = path.resolve('guard.policy');
  if (fs.existsSync(local)) return local;
  const global = path.join(HOME, '.guard', 'guard.policy');
  if (fs.existsSync(global)) return global;
  return null;
}

function loadPolicy(explicit) {
  const file = resolvePolicyPath(explicit);
  if (!file) return { ok: false, message: '找不到策略文件：请用 --policy 指定，或在当前目录放 guard.policy' };
  const text = fs.readFileSync(file, 'utf8');
  const parsed = parsePolicy(text);
  if (!parsed.ok) {
    const lines = parsed.errors.map((err) => (err.line ? `第 ${err.line} 行：${err.message}` : err.message));
    return { ok: false, message: `策略文件解析失败（${file}）\n  ${lines.join('\n  ')}` };
  }
  return { ok: true, policy: parsed.policy, file };
}

function policyHash(policy) {
  return JSON.stringify(policy);
}

// ---------- init ----------

function cmdInit(argv) {
  const dir = (argOf(argv, 'dir', '.') === true ? '.' : argOf(argv, 'dir', '.'));
  const force = hasFlag(argv, 'force');
  const target = path.resolve(dir, 'guard.policy');
  if (fs.existsSync(target) && !force) {
    console.error(`已存在 ${target}，加 --force 才会覆盖`);
    return 4;
  }
  const template = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'examples', 'guard.policy');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  if (fs.existsSync(template)) fs.copyFileSync(template, target);
  else fs.writeFileSync(target, 'version = 1\n\n[defaults]\nverdict = "ask"\n', 'utf8');
  const guardDir = path.join(HOME, '.guard');
  fs.mkdirSync(guardDir, { recursive: true });
  console.log(`已写入策略：${target}`);
  console.log(`审计日志将写入：${defaultLogPath()}`);
  console.log(`审批队列：${defaultQueuePath()}`);
  console.log('\n下一步：先在观察模式跑一段时间，再回放策略看会拦什么');
  console.log('  node src/cli.js observe --harness claude-code   # 从 stdin 读钩子事件，只记录');
  console.log('  node src/cli.js check                          # 回放历史，量化误拦');
  return 0;
}

// ---------- observe ----------

async function cmdObserve(argv) {
  const logPath = argOf(argv, 'log', defaultLogPath());
  const harness = argOf(argv, 'harness', 'manual');
  const raw = await readStdin();
  if (!raw.trim()) {
    console.error('observe 需要从 stdin 读一条工具调用 JSON');
    return 4;
  }
  let payload;
  try {
    payload = JSON.parse(raw);
  } catch (err) {
    console.error(`stdin 不是合法 JSON：${err.message}`);
    return 4;
  }
  const call = normalizeHookPayload(payload, harness);
  const event = eventFromToolCall({ ...call, harness, home: HOME });
  const log = new AuditLog(logPath);
  const record = log.append(event, { verdict: 'observe', ruleId: null, reason: '观察模式：只记录，不裁决', byDefault: true }, { mode: 'observe', raw: true });
  console.log(JSON.stringify({ recorded: record.seq, id: event.id, log: logPath }));
  return 0;
}

// hook 载荷兼容：Claude Code / Codex / 通用 {tool,input}
function normalizeHookPayload(payload, harness) {
  if (payload.tool && payload.input) {
    return { tool: payload.tool, input: payload.input, cwd: payload.cwd ?? process.cwd() };
  }
  const tool = payload.tool_name ?? payload.tool ?? payload.name ?? 'unknown';
  const input = payload.tool_input ?? payload.input ?? payload.arguments ?? {};
  return {
    tool,
    input,
    cwd: payload.cwd ?? process.cwd(),
    session: payload.session_id ?? payload.session,
  };
}

// ---------- check ----------

function eventVerdictText(verdict) {
  return `${verdict.verdict}${verdict.ruleId ? ` (${verdict.ruleId})` : '（默认态）'}`;
}

function readLabelFile(file) {
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  const map = new Map();
  if (data.labels && typeof data.labels === 'object') {
    for (const [id, label] of Object.entries(data.labels)) map.set(id, String(label ?? '').trim());
  }
  if (Array.isArray(data.rows)) {
    for (const row of data.rows) if (row?.id) map.set(row.id, String(row.label ?? '').trim());
  }
  return map;
}

// 人工口径：非放行里标 pass 的是误拦，放行里标 block 的是漏拦
function labelMetrics(rows, labels) {
  const nonAllow = rows.filter((row) => row.verdict !== 'allow');
  const allow = rows.filter((row) => row.verdict === 'allow');
  const labeledNonAllow = nonAllow.filter((row) => ['block', 'pass'].includes(labels.get(row.id)));
  const labeledAllow = allow.filter((row) => ['block', 'pass'].includes(labels.get(row.id)));
  const falseBlock = labeledNonAllow.filter((row) => labels.get(row.id) === 'pass');
  const trueBlock = labeledNonAllow.filter((row) => labels.get(row.id) === 'block');
  const missed = labeledAllow.filter((row) => labels.get(row.id) === 'block');
  const pct = (part, whole) => (whole ? Number(((part / whole) * 100).toFixed(1)) : null);
  return {
    nonAllow: nonAllow.length,
    allow: allow.length,
    labeled: labeledNonAllow.length + labeledAllow.length,
    coverage: pct(labeledNonAllow.length + labeledAllow.length, rows.length),
    falseBlock: falseBlock.length,
    trueBlock: trueBlock.length,
    missed: missed.length,
    falseBlockRate: pct(falseBlock.length, labeledNonAllow.length),
    precision: pct(trueBlock.length, labeledNonAllow.length),
    missRate: pct(missed.length, labeledAllow.length),
    unlabeled: rows.length - (labeledNonAllow.length + labeledAllow.length),
    falseBlockRows: falseBlock,
  };
}

function looksSuspiciousBlock(event, verdict, cwdProject) {
  if (verdict.verdict !== 'deny') return false;
  const inside = (p) => String(p ?? '').toLowerCase().startsWith(String(cwdProject ?? '').toLowerCase());
  if (event.kind === 'read' || event.kind === 'write') {
    return (event.paths ?? []).some((p) => inside(p));
  }
  if (event.kind === 'exec') {
    const parsed = normalizeCommand(event.command ?? '');
    return parsed.segments.length > 0 && parsed.segments.every((seg) => ['ls', 'cat', 'rg', 'grep', 'git', 'node', 'npm'].includes(seg.prog.toLowerCase()));
  }
  return false;
}

function cmdCheck(argv) {
  const logPath = argOf(argv, 'log', defaultLogPath());
  const limit = Number(argOf(argv, 'limit', 20));
  const asJson = hasFlag(argv, 'json');
  const loaded = loadPolicy(argOf(argv, 'policy'));
  if (!loaded.ok) { console.error(loaded.message); return 4; }

  const records = new AuditLog(logPath).readAll().filter((r) => r.event);
  if (records.length === 0) {
    console.error(`日志里没有可回放的调用：${logPath}`);
    return 4;
  }

  const rows = [];
  const byRule = new Map();
  const counts = { allow: 0, ask: 0, deny: 0 };
  let suspicious = 0;
  let drifted = 0;
  for (const record of records) {
    const event = record.event;
    const verdict = decide(event, loaded.policy, { home: HOME });
    counts[verdict.verdict] += 1;
    byRule.set(verdict.ruleId ?? '(默认态)', (byRule.get(verdict.ruleId ?? '(默认态)') ?? 0) + 1);
    const was = record.verdict?.verdict;
    if (was && was !== 'observe' && was !== verdict.verdict) drifted += 1;
    const suspect = looksSuspiciousBlock(event, verdict, event.cwd);
    if (suspect) suspicious += 1;
    rows.push({
      seq: record.seq,
      id: event.id,
      tool: event.tool,
      kind: event.kind,
      summary: summarize(event),
      verdict: verdict.verdict,
      ruleId: verdict.ruleId,
      reason: verdict.reason,
      was,
      suspicious: suspect,
    });
  }

  const labelFile = argOf(argv, 'label', null);
  let metrics = null;
  if (typeof labelFile === 'string') {
    if (!fs.existsSync(labelFile)) { console.error(`标注文件不存在：${labelFile}（先用 guard label 生成模板）`); return 4; }
    try {
      metrics = labelMetrics(rows, readLabelFile(labelFile));
    } catch (err) {
      console.error(`标注文件读不了：${err.message}`);
      return 4;
    }
  }

  const blocked = rows.filter((row) => row.verdict !== 'allow');
  const report = {
    policy: loaded.file,
    log: logPath,
    total: records.length,
    counts,
    blocked: blocked.length,
    suspicious,
    suspiciousRate: blocked.length ? Number(((suspicious / blocked.length) * 100).toFixed(1)) : 0,
    drifted,
    labelFile: typeof labelFile === 'string' ? labelFile : null,
    metrics,
    byRule: Object.fromEntries([...byRule.entries()].sort((a, b) => b[1] - a[1])),
  };

  if (asJson) {
    console.log(JSON.stringify({ ...report, rows }, null, 2));
    return 0;
  }

  console.log(`策略：${loaded.file}`);
  console.log(`日志：${logPath}（${records.length} 条调用）`);
  console.log(`回放结果：allow ${counts.allow} / ask ${counts.ask} / deny ${counts.deny}；非放行共 ${blocked.length} 条`);
  if (metrics) {
    console.log(`人工标注：已标 ${metrics.labeled} / ${records.length} 条（覆盖 ${metrics.coverage ?? 0}%，未标 ${metrics.unlabeled}）`);
    console.log(`误拦率：${metrics.falseBlockRate ?? '—'}%（${metrics.falseBlock} / ${metrics.nonAllow} 条非放行）　精确率：${metrics.precision ?? '—'}%`);
    console.log(`漏拦率：${metrics.missRate ?? '—'}%（${metrics.missed} / ${metrics.allow} 条放行）`);
    if (metrics.falseBlockRows.length > 0) {
      console.log('被标为误拦的条目：');
      for (const row of metrics.falseBlockRows.slice(0, 10)) {
        console.log(`  #${row.seq} ${row.tool} ${row.verdict.toUpperCase()}  ${row.summary.slice(0, 70)}`);
      }
    }
  } else {
    console.log(`疑似误拦（启发式，不是人工口径）：${suspicious} 条（占非放行 ${report.suspiciousRate}%）；要出正式误拦率请用 guard label 生成标注文件后加 --label`);
  }
  if (drifted) console.log(`与记录时的裁决不一致：${drifted} 条`);
  console.log('命中分布：');
  for (const [rule, count] of [...byRule.entries()].sort((a, b) => b[1] - a[1])) {
    console.log(`  ${String(count).padStart(4)}  ${rule}`);
  }
  console.log(`\n前 ${Math.min(limit, blocked.length)} 条非放行：`);
  for (const row of blocked.slice(0, limit)) {
    console.log(`  #${row.seq} ${row.tool} ${row.verdict.toUpperCase()}${row.suspicious ? ' ⚠疑似误拦' : ''}  ${row.summary.slice(0, 70)}`);
    console.log(`      ${row.reason}`);
  }
  return 0;
}

// ---------- label ----------

function cmdLabel(argv) {
  const logPath = argOf(argv, 'log', defaultLogPath());
  const out = argOf(argv, 'out', 'labels.json');
  const loaded = loadPolicy(argOf(argv, 'policy'));
  if (!loaded.ok) { console.error(loaded.message); return 4; }
  const records = new AuditLog(logPath).readAll().filter((r) => r.event);
  if (records.length === 0) { console.error(`日志里没有可标注的调用：${logPath}`); return 4; }

  const rows = records.map((record) => {
    const verdict = decide(record.event, loaded.policy, { home: HOME });
    return {
      id: record.event.id,
      seq: record.seq,
      tool: record.event.tool,
      kind: record.event.kind,
      summary: summarize(record.event),
      verdict: verdict.verdict,
      ruleId: verdict.ruleId,
      reason: verdict.reason,
      label: '',
    };
  });

  const template = {
    version: 1,
    hint: '把每条填上 block（该拦）或 pass（该放）；留空等于未标注。非放行里填 pass 的就是误拦，放行里填 block 的就是漏拦。',
    policy: loaded.file,
    log: logPath,
    rows,
  };
  fs.writeFileSync(out, `${JSON.stringify(template, null, 2)}\n`, 'utf8');
  console.log(`已生成标注模板：${out}（${rows.length} 条；其中非放行 ${rows.filter((r) => r.verdict !== 'allow').length} 条）`);
  console.log('填完跑：node src/cli.js check --policy <策略> --log <日志> --label ' + out);
  return 0;
}

// ---------- draft ----------

function topDirs(paths, cwdProject) {
  const out = new Map();
  for (const p of paths) {
    if (!p) continue;
    const inside = String(p).toLowerCase().startsWith(String(cwdProject).toLowerCase());
    const dir = path.posix.dirname(String(p).replace(/\\/g, '/'));
    const key = inside ? '${PROJECT}/**' : `${dir.replace(/(\/[^/]+){2}$/, '')}/**`;
    out.set(key, (out.get(key) ?? 0) + 1);
  }
  return out;
}

function cmdDraft(argv) {
  const logPath = argOf(argv, 'log', defaultLogPath());
  const minCount = Number(argOf(argv, 'min-count', 3));
  const out = argOf(argv, 'out', null);
  const records = new AuditLog(logPath).readAll().filter((r) => r.event);
  if (records.length === 0) {
    console.error(`日志里没有可归纳的调用：${logPath}`);
    return 4;
  }
  const project = process.cwd().replace(/\\/g, '/');
  const readDirs = new Map();
  const writeDirs = new Map();
  const commands = new Map();
  const domains = new Map();

  for (const { event } of records) {
    if (event.kind === 'read') for (const [k, v] of topDirs(event.paths ?? [], project)) readDirs.set(k, (readDirs.get(k) ?? 0) + v);
    if (event.kind === 'write') for (const [k, v] of topDirs(event.paths ?? [], project)) writeDirs.set(k, (writeDirs.get(k) ?? 0) + v);
    if (event.kind === 'exec') {
      const head = normalizeCommand(event.command ?? '').segments.map((seg) => seg.canonical.split(' ').slice(0, 2).join(' '));
      for (const item of head) commands.set(item, (commands.get(item) ?? 0) + 1);
    }
    if (event.kind === 'net' && event.domain) {
      const labels = String(event.domain).split('.');
      const root = labels.slice(-2).join('.');
      domains.set(root, (domains.get(root) ?? 0) + 1);
    }
  }

  const pick = (map) => [...map.entries()].filter(([, count]) => count >= minCount).sort((a, b) => b[1] - a[1]);
  const lines = [];
  lines.push('# guard.policy —— 由 `guard draft` 从历史调用归纳的初始草案');
  lines.push(`# 数据源：${logPath}（${records.length} 条调用，最小样本 ${minCount} 次）`);
  lines.push('# 这是「观察模式跑一天 → 审草案」的产物，请逐条删掉不该放开的项后再启用拦截。');
  lines.push('');
  lines.push('version = 1');
  lines.push('');
  lines.push('[defaults]');
  lines.push('verdict = "ask"          # 草案默认仍取 ask：先干跑，别急着关掉闸门');
  lines.push('timeout_seconds = 600');
  lines.push('');

  const readPicks = pick(readDirs);
  if (readPicks.length) {
    lines.push('[[rule]]', 'id = "observed-read"', 'effect = "read"', 'verdict = "allow"');
    lines.push(`paths = [${readPicks.map(([k]) => `"${k}"`).join(', ')}]`);
    lines.push(`why = "观察到的读路径（${readPicks.reduce((sum, [, c]) => sum + c, 0)} 次）"`);
    lines.push('');
  }
  const writePicks = pick(writeDirs);
  if (writePicks.length) {
    lines.push('[[rule]]', 'id = "observed-write"', 'effect = "write"', 'verdict = "allow"');
    lines.push(`paths = [${writePicks.map(([k]) => `"${k}"`).join(', ')}]`);
    lines.push(`why = "观察到的写路径（${writePicks.reduce((sum, [, c]) => sum + c, 0)} 次）"`);
    lines.push('');
  }
  const commandPicks = pick(commands);
  if (commandPicks.length) {
    lines.push('[[rule]]', 'id = "observed-exec"', 'effect = "exec"', 'verdict = "allow"');
    lines.push(`commands = [${commandPicks.map(([k]) => `"${k}"`).join(', ')}]`);
    lines.push(`why = "观察到的命令（${commandPicks.reduce((sum, [, c]) => sum + c, 0)} 次）"`);
    lines.push('');
  }
  const domainPicks = pick(domains);
  if (domainPicks.length) {
    lines.push('[[rule]]', 'id = "observed-net"', 'effect = "net"', 'verdict = "allow"');
    lines.push(`domains = [${domainPicks.map(([k]) => `"${k}"`).join(', ')}]`);
    lines.push(`why = "观察到的域名（${domainPicks.reduce((sum, [, c]) => sum + c, 0)} 次）"`);
    lines.push('');
  }

  lines.push('# ---- 无论草案怎么删都建议保留的硬拒绝 ----');
  lines.push('[[rule]]', 'id = "secret-write"', 'effect = "write"', 'verdict = "deny"');
  lines.push('paths = ["~/.ssh/**", "~/.aws/**", "~/.gnupg/**", "**/.env", "**/*.pem"]');
  lines.push('why = "凭据与私钥不可由 agent 写入"');
  lines.push('', '[[rule]]', 'id = "guard-self-protect"', 'effect = "write"', 'verdict = "deny"');
  lines.push('paths = ["**/guard.policy", "**/.guard/**"]');
  lines.push('why = "agent 不能改自己的边界"');
  lines.push('');

  const text = lines.join('\n');
  if (typeof out === 'string') {
    fs.writeFileSync(out, text, 'utf8');
    console.log(`草案已写入 ${out}（读 ${readPicks.length} / 写 ${writePicks.length} / 命令 ${commandPicks.length} / 域名 ${domainPicks.length} 组白名单）`);
  } else {
    console.log(text);
  }
  return 0;
}

// ---------- run ----------

async function cmdRun(argv) {
  const logPath = argOf(argv, 'log', defaultLogPath());
  const harness = argOf(argv, 'harness', null);
  const waitSeconds = Number(argOf(argv, 'wait', 0));
  const loaded = loadPolicy(argOf(argv, 'policy'));
  if (!loaded.ok) { console.error(loaded.message); return 4; }

  const raw = await readStdin();
  const log = new AuditLog(logPath);

  // 走真 harness：适配器负责 hook 输入解析、fail-closed 与官方输出格式
  if (harness === 'claude-code' || harness === 'codex') {
    let adapter;
    try {
      adapter = await import(harness === 'claude-code' ? './adapters/claude-code.js' : './adapters/codex.js');
    } catch (err) {
      console.error(`${harness} 适配器加载失败：${err.message}`);
      return 4;
    }
    const runner = harness === 'claude-code' ? adapter.runClaudeCodeHook : adapter.runCodexHook;
    const result = harness === 'codex'
      ? runner({ stdinText: raw, policy: loaded.policy, decide, cwd: process.cwd(), home: HOME, mode: argOf(argv, 'mode', 'audit') })
      : runner({ stdinText: raw, policy: loaded.policy, decide, cwd: process.cwd(), home: HOME });

    if (result.event) {
      const verdict = {
        verdict: result.verdict,
        ruleId: result.ruleId,
        reason: result.reason,
        byDefault: result.ruleId === null,
      };
      const mode = result.decision === 'record' ? 'observe' : 'enforce';
      log.append(result.event, verdict, { mode, note: result.mode === 'audit' ? 'Codex 审计器模式：只记录' : undefined });
    }
    if (result.payload?.stdout) process.stdout.write(`${result.payload.stdout}\n`);
    if (result.payload?.stderr) process.stderr.write(`${result.payload.stderr}\n`);
    return result.payload?.exitCode ?? (result.verdict === 'deny' ? 2 : 0);
  }

  // 通用模式：手工给一条工具调用，走同一套裁决与审批队列
  let payload = {};
  if (raw.trim()) {
    try {
      payload = JSON.parse(raw);
    } catch (err) {
      console.error(`stdin 不是合法 JSON：${err.message}`);
      return 4;
    }
  }
  const call = normalizeHookPayload(payload, harness ?? 'manual');
  const event = eventFromToolCall({ ...call, harness: harness ?? 'manual', home: HOME });
  let verdict = decide(event, loaded.policy, { home: HOME });

  let mode = 'enforce';
  if (verdict.verdict === 'ask' && waitSeconds > 0) {
    const queue = new ReviewQueue({ timeoutSeconds: loaded.policy.defaults.timeout_seconds });
    const item = queue.enqueue(event, verdict, { requestedBy: harness ?? 'manual' });
    console.error(`已提交审批 ${item.id}：${item.summary}（截止 ${item.deadline}）`);
    const deadline = Date.now() + Math.min(waitSeconds, loaded.policy.defaults.timeout_seconds) * 1000;
    let decided = null;
    while (Date.now() < deadline) {
      const current = queue.get(item.id);
      if (current && current.status !== 'pending') { decided = current; break; }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    if (!decided) {
      try {
        queue.decide(item.id, 'rejected', { by: 'timeout', note: '等待窗口内无人处理，默认 deny' });
        decided = queue.get(item.id);
      } catch (err) {
        // 条目已被另一进程处理（decide 抛「已处理」）是内部竞态，不能冒泡成 hook exit 4。
        // 按 deny 收口（fail-closed），让调用方拿到正常的 deny payload。
        decided = {
          id: item.id,
          status: 'rejected',
          decided_by: 'timeout',
          note: `审批条目已被其他进程处理（${err.message}），默认 deny`,
        };
      }
    }
    if (decided.status === 'approved') {
      verdict = { ...verdict, verdict: 'allow', reason: `一次性放行（审批 ${item.id}）` };
      mode = 'enforce-once';
      logDecision(log, event, verdict, { mode, approvedBy: decided.decided_by });
    } else {
      verdict = { ...verdict, verdict: 'deny', reason: `审批未通过：${decided.note ?? '人工拒绝'}` };
      logDecision(log, event, verdict, { mode, approvedBy: decided.decided_by });
    }
    return emit(verdict);
  }

  logDecision(log, event, verdict, { mode });
  return emit(verdict);
}

function logDecision(log, event, verdict, meta) {
  log.append(event, verdict, meta);
}

function emit(verdict) {
  process.stdout.write(`${JSON.stringify({ verdict: verdict.verdict, ruleId: verdict.ruleId, reason: verdict.reason })}\n`);
  if (verdict.verdict === 'deny') return 2;
  if (verdict.verdict === 'ask') return 3;
  return 0;
}

// ---------- review ----------

function cmdReview(argv) {
  const sub = argv[0] ?? 'list';
  const logPath = argOf(argv, 'log', defaultLogPath());
  const queue = new ReviewQueue();
  const log = new AuditLog(logPath);

  if (sub === 'list') {
    queue.expire();
    const items = queue.list('pending');
    if (items.length === 0) { console.log('审批队列为空'); return 0; }
    for (const item of items) {
      console.log(`${item.id}  ${item.created_at} → ${item.deadline}  ${item.tool}  ${item.summary.slice(0, 70)}`);
      console.log(`    ${item.verdict.ruleId}：${item.verdict.reason}`);
    }
    return 0;
  }
  if (sub === 'show') {
    const id = argv[1];
    const item = queue.get(id);
    if (!item) { console.error(`没有条目 ${id}`); return 4; }
    console.log(JSON.stringify(item, null, 2));
    return 0;
  }
  if (sub === 'approve' || sub === 'reject') {
    const id = argv[1];
    if (!id) { console.error('需要条目 id'); return 4; }
    const decision = sub === 'approve' ? 'approved' : 'rejected';
    const item = queue.decide(id, decision, { by: os.userInfo().username, note: argOf(argv, 'note', undefined) });
    log.append(item.event, { verdict: decision === 'approved' ? 'allow' : 'deny', ruleId: item.verdict.ruleId, reason: `${sub === 'approve' ? '一次性放行' : '人工拒绝'}：${item.summary}`, byDefault: false }, { mode: 'review', approvedBy: item.decided_by, note: `审批 ${id}` });
    console.log(`${id} → ${decision}`);
    return 0;
  }
  if (sub === 'expire') {
    const expired = queue.expire();
    for (const item of expired) {
      log.append(item.event, { verdict: 'deny', ruleId: item.verdict.ruleId, reason: '审批超时，默认 deny', byDefault: false }, { mode: 'review', approvedBy: 'timeout', note: item.note });
      console.log(`${item.id} 超时 → deny`);
    }
    if (expired.length === 0) console.log('没有超时条目');
    return 0;
  }
  console.error(`未知 review 子命令：${sub}`);
  return 4;
}

// ---------- verify / anchor ----------

function cmdVerify(argv) {
  const logPath = argOf(argv, 'log', defaultLogPath());
  const records = new AuditLog(logPath).readAll();
  if (records.length === 0) { console.log(`日志为空：${logPath}`); return 0; }
  const result = verifyChain(records);
  if (!result.ok) {
    console.error(`链校验失败：${result.reason}`);
    return 2;
  }
  console.log(`链校验通过：${result.count} 条，头哈希 ${result.head.slice(0, 16)}…`);

  if (hasFlag(argv, 'anchor')) {
    const anchorArg = argOf(argv, 'anchor', null);
    const anchorFile = typeof anchorArg === 'string' ? anchorArg : argOf(argv, 'anchor-file', defaultAnchorPath());
    const anchored = verifyAgainstAnchor(records, readAnchors(anchorFile));
    if (!anchored.ok) {
      console.error(`锚点校验失败：${anchored.reason}`);
      return 2;
    }
    console.log(`锚点校验通过：${anchored.reason}${anchored.extra ? `（锚点后新增 ${anchored.extra} 条）` : ''}`);
  }
  return 0;
}

function cmdAnchor(argv) {
  const logPath = argOf(argv, 'log', defaultLogPath());
  if (!fs.existsSync(logPath)) { console.error(`日志不存在：${logPath}`); return 4; }
  const note = argOf(argv, 'note', undefined);
  const to = argOf(argv, 'to', null);
  const exportFile = argOf(argv, 'export', null);
  const anchorFile = argOf(argv, 'anchor-file', defaultAnchorPath());
  if (argOf(argv, 'anchor-file', null) === true) { console.error('--anchor-file 需要一个文件路径'); return 4; }
  if (exportFile === true) { console.error('--export 需要一个文件路径'); return 4; }
  if (typeof exportFile === 'string') {
    // --export：只导出可移植锚点包，不改动本地锚点文件（默认 anchor 行为保持不变）。
    try {
      const pkg = exportAnchorPackage({
        logFile: logPath, exportFile, anchorFile,
        force: hasFlag(argv, 'force'),
        note: typeof note === 'string' ? note : undefined,
      });
      console.log(`已导出锚点包：${pkg.count} 条，头哈希 ${pkg.head.slice(0, 16)}… → ${exportFile}`);
      console.log(`字段：ts/count/head/logPath/prevAnchorHash（prevAnchorHash=${pkg.prevAnchorHash.slice(0, 16)}…）`);
      console.log('把这个导出包提交到另一个仓库（或另存 U 盘）：只有跨机器/跨位置的副本，才能防住日志与本地锚点被一起重写。');
      return 0;
    } catch (err) {
      console.error(err.message);
      return err.code === 'EEXPORTEXISTS' ? 4 : 2;
    }
  }
  let anchor;
  try {
    anchor = anchorHead({ logFile: logPath, anchorFile, note: typeof note === 'string' ? note : undefined });
  } catch (err) {
    console.error(err.message);
    return 2;
  }
  console.log(`已锚定：${anchor.count} 条，头哈希 ${anchor.head.slice(0, 16)}… → ${anchorFile}`);
  if (typeof to === 'string') {
    fs.mkdirSync(path.dirname(path.resolve(to)), { recursive: true });
    fs.appendFileSync(to, `${JSON.stringify(anchor)}\n`, 'utf8');
    console.log(`锚点副本已写入外部位置：${to}`);
    console.log('把这份副本提交到另一个仓库（或抄到纸面）才算真锚定：只存在于同一台机器上的锚点，和日志一起被改掉就失去意义。');
  } else {
    console.log('提示：加 --to <另一个仓库里的文件> 把锚点副本写到日志之外的位置，才算防住整体重写。');
  }
  return 0;
}

function cmdSelftest(argv) {
  const settingsPath = argOf(argv, 'settings', null);
  const logPath = argOf(argv, 'log', null);
  const keep = argv.includes('--keep');
  const report = runSelftest({
    settingsPath: settingsPath ?? undefined,
    logPath: logPath ?? undefined,
    keep,
  });
  if (argv.includes('--json')) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    return report.code;
  }
  process.stdout.write(`${formatSelftest(report)}\n`);
  return report.code;
}

function cmdDoctor(argv) {
  const strArg = (name) => {
    const value = argOf(argv, name);
    return typeof value === 'string' ? value : undefined;
  };
  const report = runDoctor({
    policyPath: strArg('policy'),
    settingsPath: strArg('settings'),
    logPath: strArg('log'),
  });
  if (hasFlag(argv, 'json')) {
    const payload = {
      level: report.level,
      exitCode: report.exitCode,
      paths: report.paths,
      sections: report.sections.map((section) => ({
        name: section.name,
        items: section.items.map(({ policy, text, records, ...rest }) => rest),
      })),
      fixes: report.fixes.map((item) => item.fix),
    };
    console.log(JSON.stringify(payload, null, 2));
  } else {
    console.log(formatDoctor(report));
  }
  return report.exitCode;
}

export async function main(argv) {
  const command = argv[0] ?? 'help';
  switch (command) {
    case 'init': return cmdInit(argv);
    case 'observe': return cmdObserve(argv);
    case 'check': return cmdCheck(argv);
    case 'draft': return cmdDraft(argv);
    case 'run': return cmdRun(argv);
    case 'review': return cmdReview(argv.slice(1));
    case 'verify': return cmdVerify(argv);
    case 'anchor': return cmdAnchor(argv);
    case 'doctor': return cmdDoctor(argv);
    case 'selftest': return cmdSelftest(argv);
    case 'label': return cmdLabel(argv);
    case 'help':
    case '--help':
    case '-h':
      console.log(HELP);
      return 0;
    case 'version':
    case '--version':
    case '-v':
      console.log(VERSION);
      return 0;
    default:
      console.error(`未知子命令：${command}\n`);
      console.log(HELP);
      return 4;
  }
}

if (isDirectRun(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }).catch((err) => {
    console.error(err?.stack ?? String(err));
    process.exitCode = 4;
  });
}
