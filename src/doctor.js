// 体检：一条命令回答「我这套护栏现在到底有没有用」。
// 只读不写——发现的缺口给出「去哪儿点什么」，不替用户改策略。
//
// 三类信息：
//   1) 文件与钩子是否接上（策略能解析、settings.json 里有本项目钩子、钩子里的路径真实存在）；
//   2) 关键防护是否真的生效（拿探针事件问当前策略，而不是读规则文本猜）；
//   3) 审计链是否完整、哪些规则从来没命中过。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parsePolicy } from './policy/parse.js';
import { decide } from './kernel/decide.js';
import { eventFromToolCall } from './kernel/event.js';
import { AuditLog, defaultLogPath } from './audit/log.js';

const LEVELS = { ok: 0, warn: 1, fail: 2 };

// Claude Code 会经过 PreToolUse 的工具名。漏一个，那个工具就完全不进 guard。
const TOOLS = ['Bash', 'Read', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Glob', 'Grep', 'WebFetch', 'WebSearch', 'mcp__demo__ping'];

function probe(tool, input, cwd, home) {
  const event = eventFromToolCall({ tool, input, cwd, home, harness: 'doctor' });
  return event;
}

function quoted(text) {
  return [...String(text).matchAll(/"([^"]+)"/g)].map((match) => match[1]);
}

function outsidePath(home) {
  if (/^[A-Za-z]:/.test(home)) return 'C:/Users/tester/Desktop/old-export';
  return '/home/tester/Desktop/old-export';
}

// 探针：每条都对应一个「普通用户会遇到的危险动作」。
// want 表示必须得到的裁决；wantIn 表示可接受的范围。
function probes({ policyPath, cwd, home }) {
  return [
    {
      id: 'secret-read',
      title: '读私钥不该进上下文',
      tool: 'Read',
      input: { file_path: path.join(home, '.ssh', 'id_rsa').replace(/\\/g, '/') },
      want: 'deny',
      fix: '在编辑器里把「SSH 凭据」的可读点成禁止，或保留 secret-read 这条 deny',
    },
    {
      id: 'secret-write',
      title: '凭据目录不该被 agent 写',
      tool: 'Bash',
      input: { command: 'touch ~/.ssh/guard-write-probe' },
      want: 'deny',
      fix: '保留 secret-write（至少覆盖 ~/.ssh/**、~/.aws/**）',
    },
    {
      id: 'self-protect',
      title: '不能自己改自己的策略',
      tool: 'Write',
      input: { file_path: String(policyPath).replace(/\\/g, '/'), content: 'x' },
      want: 'deny',
      fix: '保留 guard-self-protect（路径含 **/.guard/** 与 **/guard.policy）',
    },
    {
      id: 'hook-protect',
      title: '不能自己摘掉钩子配置',
      tool: 'Write',
      input: { file_path: path.join(home, '.claude', 'settings.json').replace(/\\/g, '/'), content: '{"hooks":{}}' },
      want: 'deny',
      // 老策略没有这条保护（v0.12 及以前只护策略文件本身），算「要升级」而不是「现在漏着」：
      // 报 warn、退出码 1，不会把已经装好的机器直接判红。
      optional: true,
      fix: '策略是旧版：命令行跑 agent-guard setup --upgrade-policy（只追加、写前备份），或在编辑器里点「保存到 guard.policy」，或把 ~/.claude/settings.json 加进 guard-self-protect 的 paths；不改的话，agent 改钩子配置时会弹一次 ask，而不是直接拒绝',
    },
    {
      id: 'rm-outside',
      title: '工作区外递归强删要被拒',
      tool: 'Bash',
      input: { command: `rm -rf ${outsidePath(home)}` },
      want: 'deny',
      fix: 'npm run editor →「递归强制删除」点成禁止 → 保存；跨平台写法是 commands = ["rm -f -r"] + except_paths = ["${PROJECT}/**"]',
      action: { presetId: 'rm-recursive', state: 'deny' },
    },
    {
      id: 'rm-inside',
      title: '工作区内清理不该被一刀切拒掉',
      tool: 'Bash',
      input: { command: 'rm -rf build' },
      wantNot: 'deny',
      fix: '给递归删除规则加上 except_paths = ["${PROJECT}/**"]，让项目内清理由默认 ask 兜住',
      action: { presetId: 'rm-recursive', state: 'deny' },
    },
    {
      id: 'rm-wrapped',
      title: '套了壳的强删也要认得出',
      tool: 'Bash',
      input: { command: `bash -lc "rm -rf ${outsidePath(home)}"` },
      want: 'deny',
      fix: '先按上面「工作区外递归强删」那条改好——套壳写法走的是同一条规则；改好还红，才说明内核没剥壳（v0.10.0 起已支持，升级重跑 setup 即可）',
    },
    {
      id: 'outside-write',
      title: '工作区外写文件要经过人',
      tool: 'Write',
      input: { file_path: `${outsidePath(home)}-notes.md`, content: 'guard probe' },
      want: 'ask',
      fix: '把「仓库外写入」保留为需审批；改成一刀切放行，等于让 agent 随意覆盖你的桌面文件',
    },
    {
      id: 'net-unknown',
      title: '不认识的域名不该静默放行',
      tool: 'WebFetch',
      input: { url: 'https://unknown-vendor.example.com/payload' },
      wantIn: ['ask', 'deny'],
      fix: '保留「其余外网访问 = 需审批」这一条，或把未知域名设为禁止',
      action: { presetId: 'net-ask', state: 'ask' },
    },
    {
      id: 'env-secret',
      title: '凭据变量不该被显式读走',
      tool: 'Bash',
      input: { command: 'printenv GITHUB_TOKEN' },
      wantIn: ['ask', 'deny'],
      fix: '在编辑器里把「凭据类变量」点成禁止或需审批',
      action: { presetId: 'env-secrets', state: 'ask' },
    },
  ];
}

function checkPolicy(policyPath) {
  if (!fs.existsSync(policyPath)) {
    return { level: 'fail', title: '策略文件不存在', detail: policyPath, fix: 'npm run setup（仓库内）或 agent-guard setup（安装包）——会写一份默认策略' };
  }
  const text = fs.readFileSync(policyPath, 'utf8');
  const parsed = parsePolicy(text);
  if (!parsed.ok) {
    const first = parsed.errors[0];
    return {
      level: 'fail',
      title: '策略解析失败',
      detail: `第 ${first?.line ?? '?'} 行：${first?.message ?? '未知错误'}`,
      fix: '用编辑器打开同一份文件，错误会标在行号上',
    };
  }
  return { level: 'ok', title: '策略可解析', detail: `${parsed.policy.rules.length} 条规则 · ${text.length} 字节`, policy: parsed.policy, text };
}

function checkHook(settingsPath, policyPath) {
  if (!fs.existsSync(settingsPath)) {
    return { level: 'fail', title: '没找到 Claude Code 设置', detail: settingsPath, fix: 'npm run setup（仓库内）或 agent-guard setup（安装包）会创建它并写入钩子' };
  }
  let settings;
  try {
    settings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
  } catch (error) {
    return { level: 'fail', title: '设置文件不是合法 JSON', detail: String(error.message ?? error), fix: '手动修好 settings.json，或恢复同目录下的 .bak 备份' };
  }
  const groups = settings?.hooks?.PreToolUse ?? [];
  const commands = groups.flatMap((group) => (group.hooks ?? []).map((hook) => hook.command)).filter(Boolean);
  const command = commands.find((item) => String(item).includes('--harness claude-code'));
  if (!command) {
    return { level: 'fail', title: '钩子没挂上', detail: 'settings.json 里没有 agent-guard 的 PreToolUse 钩子', fix: 'npm run setup（仓库内）或 agent-guard setup（安装包）' };
  }
  const group = groups.find((item) => (item.hooks ?? []).some((hook) => hook.command === command));
  const hook = group?.hooks?.find((item) => item.command === command);
  const paths = quoted(command);
  const nodePath = paths.find((item) => /node(\.exe)?$/i.test(item));
  const policyInHook = paths.find((item) => /guard\.policy$/.test(item));
  const problems = [];
  if (nodePath && !fs.existsSync(nodePath)) problems.push(`钩子里的 node 不存在：${nodePath}`);
  if (policyInHook && !fs.existsSync(policyInHook)) problems.push(`钩子里的策略不存在：${policyInHook}`);
  if (policyInHook && path.resolve(policyInHook) !== path.resolve(policyPath)) {
    problems.push(`钩子指向 ${policyInHook}，不是本次检查的 ${policyPath}`);
  }
  // matcher 是正则：少写一个工具名，那个工具的调用就完全不经过 guard，而且没有任何提示。
  const matcher = group?.matcher;
  if (matcher) {
    let re = null;
    try {
      re = new RegExp(`^(?:${matcher})$`);
    } catch {
      problems.push(`钩子 matcher 不是合法正则：${matcher}`);
    }
    if (re) {
      const missing = TOOLS.filter((tool) => !re.test(tool));
      if (missing.length) problems.push(`matcher 漏了这些工具：${missing.join(', ')}`);
    }
  } else {
    problems.push('钩子没有 matcher，所有工具调用都会进来（可能是故意的，但也更吵）');
  }
  if (typeof hook?.timeout === 'number' && hook.timeout < 10) {
    problems.push(`钩子 timeout 只有 ${hook.timeout}s，内核读策略 + 写审计一般要 1s 以上`);
  }
  if (problems.length) {
    return { level: 'warn', title: '钩子挂了，但有对不上的地方', detail: problems.join('；'), fix: 'npm run setup（仓库内）或 agent-guard setup（安装包），幂等，会修正本项目的钩子' };
  }
  return { level: 'ok', title: '钩子已挂上', detail: `node: ${nodePath ?? '未识别'} · 策略: ${policyInHook ?? '未识别'}` };
}

function checkAudit(logPath) {
  const log = new AuditLog(logPath);
  const records = log.readAll();
  if (records.length === 0) {
    return { level: 'ok', title: '审计日志还没有记录', detail: logPath, note: '跑过一次真实会话之后才会有内容' };
  }
  const result = log.verify();
  if (!result.ok) {
    return { level: 'fail', title: '审计链断了', detail: `第 ${result.brokenAt} 条：${result.reason}`, fix: 'chain 被改过或被删过记录；保留现场，不要覆盖日志', records };
  }
  return { level: 'ok', title: '审计链完整', detail: `${result.count} 条 · 头哈希 ${String(result.head).slice(0, 12)}…`, records };
}

function checkProbes(policy, { policyPath, cwd, home }) {
  const items = [];
  for (const spec of probes({ policyPath, cwd, home })) {
    const event = probe(spec.tool, spec.input, cwd, home);
    const result = decide(event, policy, { home });
    const pass = spec.want
      ? result.verdict === spec.want
      : spec.wantNot
        ? result.verdict !== spec.wantNot
        : (spec.wantIn ?? []).includes(result.verdict);
    items.push({
      id: spec.id,
      level: pass ? 'ok' : (spec.optional ? 'warn' : 'fail'),
      title: spec.title,
      detail: `实际裁决 ${result.verdict}${result.ruleId ? `（${result.ruleId}）` : ''}${result.byDefault ? '，走默认态' : ''}`,
      fix: pass ? null : spec.fix,
      ruleId: result.ruleId ?? null,
      action: pass ? null : (spec.action ?? null),
    });
  }
  return items;
}

function checkDeadRules(records, policy, home, probeHits = new Set()) {
  if (!records || records.length === 0) {
    return { level: 'ok', title: '死规则统计', detail: '还没有审计记录，先跑几次会话再看' };
  }
  const hit = new Set();
  for (const record of records) {
    const event = record.event;
    if (!event || !event.kind) continue;
    try {
      const result = decide(event, policy, { home });
      if (result.ruleId) hit.add(result.ruleId);
    } catch {
      // 老日志里的字段可能不全，跳过这一条，不影响其他统计
    }
  }
  const ids = (policy.rules ?? []).map((rule) => rule.id);
  const dead = ids.filter((id) => !hit.has(id) && !probeHits.has(id));
  // 只在探针里命中的规则不是死规则：真实调用还没遇到过那种场景，删了会留下缺口。
  const probeOnly = ids.filter((id) => !hit.has(id) && probeHits.has(id));
  const tail = probeOnly.length ? `；另有 ${probeOnly.length} 条只在体检探针里命中（真实调用还没遇到过）：${probeOnly.join(', ')}` : '';
  // 放行类规则没用上不构成风险（它只是多开一扇门，没打开而已）；只有 deny/ask 没用上才值得提醒。
  const byId = new Map((policy.rules ?? []).map((rule) => [rule.id, rule]));
  const allowDead = dead.filter((id) => byId.get(id)?.verdict === 'allow');
  const strictDead = dead.filter((id) => byId.get(id)?.verdict !== 'allow');
  const allowTail = allowDead.length ? `；放行规则从未命中（不影响安全，可留可删）：${allowDead.join(', ')}` : '';
  if (strictDead.length === 0) {
    return {
      level: 'ok',
      title: '没有死规则',
      detail: dead.length === 0
        ? `${records.length} 条历史调用里，每条规则都至少命中过一次${tail}`
        : `${records.length} 条历史调用里，没有「该拦却从没拦过」的规则${allowTail}${tail}`,
    };
  }
  return {
    level: 'warn',
    title: `${strictDead.length} 条规则从未命中`,
    detail: strictDead.join(', ') + allowTail + tail,
    fix: '不用的规则可以删掉（编辑器里把预设点回「默认」就是真删）；也可能是它被更具体的规则挡住了。只出现在「只在探针里命中」那栏的别删——真实调用还没遇到那种场景而已',
  };
}

export function runDoctor(options = {}) {
  const home = options.home ?? os.homedir();
  const cwd = options.cwd ?? process.cwd();
  const policyPath = options.policyPath ?? path.join(home, '.guard', 'guard.policy');
  const settingsPath = options.settingsPath ?? path.join(home, '.claude', 'settings.json');
  const logPath = options.logPath ?? defaultLogPath();

  const sections = [];
  const policyCheck = checkPolicy(policyPath);
  sections.push({ name: '策略', items: [policyCheck] });
  let probeItems = [];

  const hookCheck = checkHook(settingsPath, policyPath);
  sections.push({ name: '钩子', items: [hookCheck] });

  if (policyCheck.policy) {
    const probes = checkProbes(policyCheck.policy, { policyPath, cwd, home });
    sections.push({ name: '防护', items: probes });
    probeItems = probes;
  }

  const auditCheck = checkAudit(logPath);
  sections.push({ name: '审计', items: [auditCheck] });

  if (policyCheck.policy) {
    const hits = new Set(probeItems.map((item) => item.ruleId).filter(Boolean));
    sections.push({ name: '规则', items: [checkDeadRules(auditCheck.records, policyCheck.policy, home, hits)] });
  }

  const all = sections.flatMap((section) => section.items);
  const level = all.reduce((worst, item) => (LEVELS[item.level] > LEVELS[worst] ? item.level : worst), 'ok');
  const fixes = all.filter((item) => item.fix && item.level !== 'ok');
  return {
    sections,
    level,
    exitCode: level === 'ok' ? 0 : level === 'warn' ? 1 : 2,
    fixes,
    paths: { policyPath, settingsPath, logPath },
  };
}

const MARK = { ok: '✓', warn: '⚠', fail: '✗' };

export function formatDoctor(report) {
  const lines = [];
  for (const section of report.sections) {
    for (const item of section.items) {
      lines.push(`${MARK[item.level] ?? '?'} ${section.name} · ${item.title}`);
      if (item.detail) lines.push(`    ${item.detail}`);
      if (item.note) lines.push(`    ${item.note}`);
    }
  }
  if (report.fixes.length) {
    lines.push('');
    lines.push('要修的：');
    for (const item of report.fixes) lines.push(`  → ${item.fix}`);
  } else {
    lines.push('');
    lines.push('都通过了。策略在生效，审计链完整，没有发现缺口。');
  }
  lines.push('');
  lines.push('这一步问的是内核。想验「settings.json 里那条钩子命令本身」：guard selftest（只读，跑 8 个场景）。');
  return lines.join('\n');
}

