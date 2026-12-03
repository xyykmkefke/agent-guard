// 一键上手：给「不想读契约、只想让 Agent 别乱改文件」的人用。
//
// 做四件事：
//   1. 把默认策略写到 ~/.guard/guard.policy（已存在就不动，除非 --force）；
//   2. 把 guard 的 PreToolUse 钩子合并进 ~/.claude/settings.json（先备份、幂等、绝不动你自己别的钩子）；
//   3. 告诉你下一步该点什么（打开编辑器 / 观察几天 / 重启 Claude Code 生效）；
//   4. 支持 --status 看装没装、--uninstall 干净移除、--dry-run 只看不写。
//
// 设计原则：任何写操作都可逆，任何看不懂的地方都明说（比如「Codex 现在拦不住」）。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runDoctor } from '../src/doctor.js';
import { isDirectRun } from '../src/util/is-main.js';
import { parsePolicy } from '../src/policy/parse.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI_PATH = path.join(ROOT, 'src', 'cli.js');
const POLICY_TEMPLATE = path.join(ROOT, 'examples', 'guard.policy');
const EDITOR_PATH = path.join(ROOT, 'dist', 'guard-editor.html');

const HOME = os.homedir();
const DEFAULT_SETTINGS = path.join(HOME, '.claude', 'settings.json');
const DEFAULT_POLICY = path.join(HOME, '.guard', 'guard.policy');
const DEFAULT_LOG = path.join(HOME, '.guard', 'audit.jsonl');

// 认自己装过的钩子：命令里同时有 cli.js 与 --harness claude-code。
// 只认这两样，避免把别人（或你手写）的钩子误判成自己的。
export const MATCHER = 'Bash|Read|Write|Edit|MultiEdit|NotebookEdit|Glob|Grep|WebFetch|WebSearch|mcp__.*';
const GUARD_MARKERS = ['cli.js', '--harness claude-code'];

export function isGuardHook(hook) {
  if (!hook || hook.type !== 'command' || typeof hook.command !== 'string') return false;
  return GUARD_MARKERS.every((marker) => hook.command.includes(marker));
}

// 钩子命令里写哪个 node：优先 PATH 上的稳定安装，其次当前解释器。
// 为什么不能无脑用 process.execPath：npm 可能跑在受管沙箱/临时运行时里（例如 IDE 或平台自带的 node），
// 那个路径会随沙箱清理而消失，写进 settings.json 就等于留一颗定时炸弹。
export function resolveNode() {
  if (process.env.GUARD_NODE) return process.env.GUARD_NODE;
  const candidates = [];
  try {
    const cmd = process.platform === 'win32' ? 'where.exe' : 'which';
    const out = spawnSync(cmd, ['node'], { encoding: 'utf8' });
    for (const line of String(out.stdout ?? '').split(/\r?\n/)) {
      const candidate = line.trim();
      if (candidate) candidates.push(candidate);
    }
  } catch {
    // where/which 不存在就退回当前解释器
  }
  const stable = candidates
    .map((candidate) => ({ candidate, score: nodeScore(candidate) }))
    .filter(({ candidate, score }) => score < 9 && nodeWorks(candidate))
    .sort((a, b) => a.score - b.score)[0]?.candidate;
  return stable ?? process.execPath;
}

// 越小越优先：真二进制 > shim；标准安装目录 > 用户目录 > WindowsApps 应用别名。
function nodeScore(candidate) {
  const lower = candidate.replace(/\\/g, '/').toLowerCase();
  if (!fs.existsSync(candidate)) return 9;
  if (lower.includes('/node_modules/')) return 9;
  if (lower.includes('sandbox_runtime')) return 9;
  if (os.tmpdir() && lower.startsWith(os.tmpdir().replace(/\\/g, '/').toLowerCase())) return 9;
  let score = lower.endsWith('/node.exe') ? 0 : lower.endsWith('/node') ? 1 : 6; // .cmd/.bat 是应用别名，最后考虑
  if (lower.includes('/windowsapps/')) score += 2;
  if (lower.includes('/program files/')) score -= 1;
  return score;
}

// WindowsApps 里的 node.cmd 可能只是 0 字节的商店占位符：真跑一次 --version 才算数。
function nodeWorks(candidate) {
  try {
    const out = spawnSync(candidate, ['--version'], { encoding: 'utf8', timeout: 15000 });
    return out.status === 0 && /^v\d+\./.test(String(out.stdout ?? '').trim());
  } catch {
    return false;
  }
}

export function buildCommand(cliPath = CLI_PATH, policyPath = DEFAULT_POLICY, nodePath = resolveNode()) {
  const q = (value) => `"${String(value).replace(/\\/g, '/').replace(/"/g, '\\"')}"`;
  return `${q(nodePath)} ${q(cliPath)} run --harness claude-code --policy ${q(policyPath)}`;
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

// 合并钩子：只动自己的那一条，其余原样保留；已有同款就原地更新命令（换路径场景），没有就追加一组。
export function mergePreToolUse(settings, command) {
  const next = clone(settings ?? {});
  if (!next.hooks || typeof next.hooks !== 'object') next.hooks = {};
  if (!Array.isArray(next.hooks.PreToolUse)) next.hooks.PreToolUse = [];

  const groups = next.hooks.PreToolUse;
  for (const group of groups) {
    const hooks = Array.isArray(group?.hooks) ? group.hooks : [];
    const index = hooks.findIndex(isGuardHook);
    if (index >= 0) {
      const before = hooks[index].command;
      // matcher 也要跟着升级：只换命令不换 matcher，漏掉的工具会一直漏下去。
      const beforeMatcher = group.matcher;
      hooks[index].command = command;
      group.matcher = MATCHER;
      return {
        settings: next,
        changed: before !== command || beforeMatcher !== MATCHER,
        added: 0,
        updated: 1,
      };
    }
  }

  groups.push({
    matcher: MATCHER,
    hooks: [{ type: 'command', command, timeout: 30 }],
  });
  return { settings: next, changed: true, added: 1, updated: 0 };
}

// 卸载：只摘自己的钩子；摘空的组与空的 PreToolUse 一并清掉，别的钩子一个不动。
export function removePreToolUse(settings) {
  const next = clone(settings ?? {});
  const groups = next.hooks?.PreToolUse;
  if (!Array.isArray(groups)) return { settings: next, removed: 0, changed: false };

  let removed = 0;
  const kept = [];
  for (const group of groups) {
    const hooks = Array.isArray(group?.hooks) ? group.hooks.filter((hook) => {
      if (isGuardHook(hook)) { removed += 1; return false; }
      return true;
    }) : [];
    if (hooks.length === 0) continue;
    kept.push({ ...group, hooks });
  }
  next.hooks.PreToolUse = kept;
  if (kept.length === 0) delete next.hooks.PreToolUse;
  if (next.hooks && Object.keys(next.hooks).length === 0) delete next.hooks;
  return { settings: next, removed, changed: removed > 0 };
}

export function hasGuardHook(settings) {
  const groups = settings?.hooks?.PreToolUse;
  if (!Array.isArray(groups)) return false;
  return groups.some((group) => (group?.hooks ?? []).some(isGuardHook));
}

function readJson(file) {
  if (!fs.existsSync(file)) return { ok: true, value: {} };
  try {
    return { ok: true, value: JSON.parse(fs.readFileSync(file, 'utf8')) };
  } catch (err) {
    return { ok: false, message: `${file} 不是合法 JSON（${err.message}）；先手工修好它，我不改坏文件` };
  }
}

function backup(file) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dest = `${file}.bak-${stamp}`;
  fs.copyFileSync(file, dest);
  return dest;
}

function writeJson(file, value, dryRun) {
  if (dryRun) return null;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  return file;
}

function logLines(file) {
  if (!fs.existsSync(file)) return 0;
  return fs.readFileSync(file, 'utf8').split('\n').filter((line) => line.trim()).length;
}

function argOf(argv, name, fallback) {
  const idx = argv.indexOf(`--${name}`);
  if (idx === -1) return fallback;
  const value = argv[idx + 1];
  return value === undefined || value.startsWith('--') ? true : value;
}

const hasFlag = (argv, name) => argv.includes(`--${name}`);

function resolvePaths(argv) {
  const settings = argOf(argv, 'settings', DEFAULT_SETTINGS);
  const policy = argOf(argv, 'policy', DEFAULT_POLICY);
  const log = argOf(argv, 'log', DEFAULT_LOG);
  return {
    settings: typeof settings === 'string' ? path.resolve(settings) : DEFAULT_SETTINGS,
    policy: typeof policy === 'string' ? path.resolve(policy) : DEFAULT_POLICY,
    log: typeof log === 'string' ? path.resolve(log) : DEFAULT_LOG,
  };
}

export function isInstalledLayout(rootPath = ROOT) {
  return rootPath.replace(/\\/g, '/').split('/').includes('node_modules');
}

// 装成包之后没有 npm scripts，只有 bin；提示语必须跟着换。
export function commandHints(installed = isInstalledLayout()) {
  return installed
    ? { editor: 'agent-guard editor', check: 'agent-guard check', label: 'agent-guard label', setup: 'agent-guard setup', uninstall: 'agent-guard setup --uninstall' }
    : { editor: 'npm run editor', check: 'npm run guard -- check', label: 'npm run guard -- label', setup: 'npm run setup', uninstall: 'npm run uninstall' };
}

function printNextSteps(paths) {
  const hints = commandHints();
  console.log('');
  console.log('下一步：');
  console.log('  1) 打开可视化编辑器（推荐这个：点完直接写进真实策略，写前自动备份）：');
  console.log(`     ${hints.editor}`);
  console.log(`     离线/不想起服务时，双击这个单文件也能点，但保存是下载：${EDITOR_PATH}`);
  console.log(`  2) 在编辑器里点掉「这些目录可读、这些可改」，检查顶部「体检」面板的 ✗ 项，按「保存到 guard.policy」（${paths.policy}）`);
  console.log('  3) 重启 Claude Code 会话，钩子才会生效（Claude Code 只在启动时读 settings.json）');
  console.log('');
  console.log('先别急着拦。建议先只看几天：');
  console.log(`  ${hints.check}            # 回放历史调用：会拦多少、误拦率多少`);
  console.log(`  ${hints.label}            # 生成标注模板，填 block/pass 后算人工误拦率`);
}

function doStatus(paths) {
  const settings = readJson(paths.settings);
  if (!settings.ok) { console.error(settings.message); return 2; }
  const installed = hasGuardHook(settings.value);
  const policyExists = fs.existsSync(paths.policy);
  console.log('guard 状态：');
  console.log(`  钩子（Claude Code）：${installed ? '已安装' : '未安装'}  ${paths.settings}`);
  console.log(`  策略文件：${policyExists ? '有' : '没有'}  ${paths.policy}`);
  console.log(`  审计日志：${logLines(paths.log)} 条  ${paths.log}`);
  console.log('');
  const hints = commandHints();
  if (!installed) console.log(`要装：${hints.setup}`);
  else console.log(`看效果：${hints.check}；不想用了：${hints.uninstall}`);
  return 0;
}

function doUninstall(argv, paths) {
  const dryRun = hasFlag(argv, 'dry-run');
  const settings = readJson(paths.settings);
  if (!settings.ok) { console.error(settings.message); return 2; }
  const result = removePreToolUse(settings.value);
  if (!result.changed) {
    console.log(`没有找到 guard 的钩子，本来就没装：${paths.settings}`);
    return 0;
  }
  if (dryRun) {
    console.log(`[dry-run] 会从 ${paths.settings} 摘掉 ${result.removed} 个 guard 钩子；其余钩子保留`);
    return 0;
  }
  const bak = backup(paths.settings);
  writeJson(paths.settings, result.settings, false);
  console.log(`已摘掉 ${result.removed} 个 guard 钩子，你的其它钩子没动：${paths.settings}`);
  console.log(`原文件已备份：${bak}`);
  console.log(`策略与审计日志没删（在 ${path.join(HOME, '.guard')}），要彻底清掉就自己删那个目录`);
  return 0;
}

// 老策略升级：只往现有策略里「加」，不动用户已经写下的任何一条。
// 判据来自「现在这份策略缺什么」——缺钩子保护、缺凭据变量规则，补上就够，
// 不需要整份覆盖（--force 会覆盖，那才是危险的）。
const UPGRADE_HOOK_RULE = `[[rule]]
id = "guard-self-protect-hook"
effect = "write"
verdict = "deny"
paths = ["~/.claude/settings.json", "~/.claude/settings.local.json", "~/.codex/config.toml"]
why = "钩子配置就是这条护栏的开关；agent 改它等于把护栏摘掉（v0.13 起补上）"`;

const UPGRADE_ENV_RULE = `[[rule]]
id = "preset-env-secrets"
effect = "env"
verdict = "ask"
env = ["AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN", "GITHUB_TOKEN", "GH_TOKEN", "NPM_TOKEN", "OPENAI_API_KEY", "ANTHROPIC_API_KEY", "DATABASE_URL"]
why = "凭据变量被显式读走就等于泄露；先让人看一眼"`;

function policyRuleIds(text) {
  const parsed = parsePolicy(text);
  if (!parsed.ok) return { ok: false, error: parsed.errors?.join('；') ?? '策略解析失败' };
  return { ok: true, ids: new Set((parsed.policy.rules ?? []).map((rule) => rule.id)) };
}

// 缺哪条补哪条；两条都齐就什么都不做（可重复跑）。
function upgradePolicyText(text) {
  const ids = policyRuleIds(text);
  if (!ids.ok) return { ok: false, error: ids.error };
  const additions = [];
  if (!ids.ids.has('guard-self-protect-hook')) additions.push(UPGRADE_HOOK_RULE);
  if (!ids.ids.has('preset-env-secrets')) additions.push(UPGRADE_ENV_RULE);
  if (additions.length === 0) return { ok: true, changed: false, added: [] };
  const merged = `${text.replace(/\s*$/, '')}\n\n# ---- v0.13 升级补上的保护（原有规则一条没动）----\n\n${additions.join('\n\n')}\n`;
  const check = policyRuleIds(merged);
  if (!check.ok) return { ok: false, error: `追加后解析失败：${check.error}` };
  return { ok: true, changed: true, text: merged, added: additions.map((block) => block.match(/id = "([^"]+)"/)[1]) };
}

function doInstall(argv, paths) {
  const dryRun = hasFlag(argv, 'dry-run');
  const force = hasFlag(argv, 'force');
  const command = buildCommand(CLI_PATH, paths.policy);

  const nodeVersion = process.versions.node;
  const major = Number(String(nodeVersion).split('.')[0]);
  if (major < 20) {
    console.error(`当前 Node 是 v${nodeVersion}，guard 需要 ≥ 20。升级后再跑。`);
    return 2;
  }

  console.log('guard 安装检查：');
  console.log(`  Node：v${nodeVersion} ✓`);
  console.log(`  策略文件：${paths.policy}`);
  console.log(`  钩子写入：${paths.settings}`);
  console.log('');

  let policyNote = '';
  if (!fs.existsSync(paths.policy) || force) {
    if (dryRun) policyNote = `[dry-run] 会写入默认策略`;
    else {
      fs.mkdirSync(path.dirname(paths.policy), { recursive: true });
      if (fs.existsSync(POLICY_TEMPLATE)) fs.copyFileSync(POLICY_TEMPLATE, paths.policy);
      else fs.writeFileSync(paths.policy, 'version = 1\n\n[defaults]\nverdict = "ask"\n', 'utf8');
      policyNote = '已写入默认策略（工作区可读可改、凭据禁止、仓库外写入需审批）';
    }
  } else if (hasFlag(argv, 'upgrade-policy')) {
    const text = fs.readFileSync(paths.policy, 'utf8');
    const upgraded = upgradePolicyText(text);
    if (!upgraded.ok) {
      console.error(`策略升级失败：${upgraded.error}（文件没动）`);
      return 2;
    }
    if (!upgraded.changed) {
      policyNote = '策略已存在，升级项都齐了（没动它）';
    } else if (dryRun) {
      policyNote = `[dry-run] 会补 ${upgraded.added.length} 条保护：${upgraded.added.join('、')}`;
    } else {
      const bak = backup(paths.policy);
      fs.writeFileSync(paths.policy, upgraded.text, 'utf8');
      policyNote = `策略已升级（只追加，原有规则没动）：${upgraded.added.join('、')}`;
      console.log(`  原策略已备份：${bak}`);
    }
  } else {
    policyNote = '策略已存在，没动它（要覆盖加 --force；只在旧版策略上补保护用 --upgrade-policy）';
  }
  console.log(`· ${policyNote}`);

  const settings = readJson(paths.settings);
  if (!settings.ok) { console.error(settings.message); return 2; }
  const merged = mergePreToolUse(settings.value, command);
  if (!merged.changed) {
    console.log('· 钩子已是最新，无需改动');
  } else if (dryRun) {
    console.log(`· [dry-run] 会${merged.added ? '新增' : '更新'} 1 个 PreToolUse 钩子（共 ${merged.settings.hooks.PreToolUse.length} 组）`);
  } else {
    const existed = fs.existsSync(paths.settings);
    const bak = existed ? backup(paths.settings) : null;
    writeJson(paths.settings, merged.settings, false);
    console.log(`· 已${merged.added ? '新增' : '更新'} PreToolUse 钩子（共 ${merged.settings.hooks.PreToolUse.length} 组）`);
    if (bak) console.log(`  原 settings.json 已备份：${bak}`);
  }

  if (hasFlag(argv, 'dry-run')) {
    console.log('');
    console.log('[dry-run] 没有写任何文件。去掉 --dry-run 才会真装。');
    return 0;
  }

  printNextSteps(paths);
  if (!hasFlag(argv, 'no-doctor')) printInstallCheck(paths);
  console.log('');
  console.log('想验「装进来的这条钩子真的会拦」：guard selftest（安装包是 agent-guard selftest）—— 拿 settings.json 里那条命令跑 8 个场景，核对退出码与输出协议。');
  console.log('提醒：Codex 目前只有回合结束通知，没有执行前钩子，所以 guard 在 Codex 下只能记录、不能拦。');
  return 0;
}

// 装完立刻体检：新手最需要的不是「装好了」，而是「装的这套真的会拦」。
function printInstallCheck(paths) {
  const report = runDoctor({ policyPath: paths.policy, settingsPath: paths.settings, logPath: paths.log });
  const items = report.sections.flatMap((section) => section.items);
  const bad = items.filter((item) => item.level !== 'ok');
  console.log('');
  if (bad.length === 0) {
    const probeCount = report.sections.find((section) => section.name === '防护')?.items.length ?? 0;
    console.log(`体检：✓ 全过（${items.length} 项：策略能解析、钩子已挂、${probeCount} 条防护探针都按预期裁决）`);
    return;
  }
  console.log(`体检：${report.level === 'fail' ? '✗ 有缺口' : '⚠ 有警告'}（${bad.length}/${items.length} 项要处理）`);
  for (const item of bad.slice(0, 4)) {
    console.log(`  ${item.level === 'fail' ? '✗' : '⚠'} ${item.title} · ${item.detail}`);
  }
  if (bad.length > 4) console.log(`  …还有 ${bad.length - 4} 项`);
  console.log('  细节与修正建议：npm run doctor');
}

function main(argv) {
  if (hasFlag(argv, 'help') || argv.includes('-h')) {
    console.log(`guard 一键上手

用法：
  node tools/setup.mjs                    安装：写默认策略 + 合并 Claude Code 钩子（先备份）
  node tools/setup.mjs --dry-run          只打印会做什么，不写文件
  node tools/setup.mjs --status           看装没装、策略在不在、日志多少条
  node tools/setup.mjs --uninstall        摘掉 guard 的钩子（你的其它钩子保留）

可选：
  --settings <文件>   settings.json 位置（默认 ~/.claude/settings.json）
  --policy <文件>     策略位置（默认 ~/.guard/guard.policy）
  --log <文件>        审计日志位置（默认 ~/.guard/audit.jsonl）
  --force             策略已存在时也覆盖（会丢掉你改过的内容；只想补新保护用下面那条）
  --upgrade-policy    老策略上「只追加」缺的保护（钩子配置 deny + 凭据变量 ask），写前备份
  --no-doctor         装完不做体检（默认会跑一次，只看不写）
`);
    return 0;
  }

  const paths = resolvePaths(argv);
  if (hasFlag(argv, 'status')) return doStatus(paths);
  if (hasFlag(argv, 'uninstall')) return doUninstall(argv, paths);
  return doInstall(argv, paths);
}

if (isDirectRun(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
