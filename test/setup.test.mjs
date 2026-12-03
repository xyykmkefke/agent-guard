// 一键上手脚本测试：纯合并/卸载逻辑 + 真 CLI 端到端（全部指向临时目录，绝不碰真实 ~ 下的文件）。

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildCommand, isGuardHook, mergePreToolUse, removePreToolUse, hasGuardHook, MATCHER, resolveNode } from '../tools/setup.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const setupScript = path.join(root, 'tools', 'setup.mjs');
const cliPath = path.join(root, 'src', 'cli.js');

function run(args) {
  return spawnSync(process.execPath, [setupScript, ...args], { encoding: 'utf8', cwd: root });
}

function tmpPaths() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-setup-'));
  return {
    dir,
    settings: path.join(dir, 'settings.json'),
    policy: path.join(dir, 'guard.policy'),
    log: path.join(dir, 'audit.jsonl'),
  };
}

test('生成的钩子命令带引号、用正斜杠，含 --harness claude-code 与策略路径', () => {
  const command = buildCommand('C:\\Users\\ASUS\\Desktop\\git sample\\Agent护栏\\agent-guard\\src\\cli.js', 'C:\\Users\\ASUS\\.guard\\guard.policy');
  assert.match(command, /^"[^"]*node(\.exe)?"/, '必须用引号包住 node 可执行文件');
  assert.ok(command.includes('"C:/Users/ASUS/Desktop/git sample'), `路径应转成正斜杠且整体加引号：${command}`);
  assert.ok(command.includes('--harness claude-code'), '必须走 claude-code 适配器');
  assert.ok(command.includes('--policy "C:/Users/ASUS/.guard/guard.policy"'), '策略路径也要带引号');
});

test('合并钩子：空 settings 新增一组，matcher 覆盖常用工具', () => {
  const { settings, added, updated, changed } = mergePreToolUse({}, buildCommand());
  assert.equal(added, 1);
  assert.equal(updated, 0);
  assert.equal(changed, true);
  assert.equal(settings.hooks.PreToolUse.length, 1);
  assert.equal(settings.hooks.PreToolUse[0].matcher, MATCHER);
  assert.ok(settings.hooks.PreToolUse[0].matcher.includes('Bash'));
  const hook = settings.hooks.PreToolUse[0].hooks[0];
  assert.equal(hook.type, 'command');
  assert.equal(hook.timeout, 30);
  assert.ok(isGuardHook(hook), '自己装的钩子必须能被认出来');
});

test('合并钩子幂等：同一份命令重复合并，内容完全不变', () => {
  const command = buildCommand();
  const first = mergePreToolUse({}, command);
  const second = mergePreToolUse(first.settings, command);
  assert.equal(second.changed, false, '第二次不应报告改动');
  assert.equal(second.added, 0);
  assert.equal(second.updated, 1);
  assert.equal(JSON.stringify(second.settings), JSON.stringify(first.settings), '重复合并不应制造 diff 噪声');
});

test('合并钩子不动用户自己的钩子：自定义组原样保留，顺序不变', () => {
  const userSettings = {
    model: 'opus',
    hooks: {
      PreToolUse: [
        { matcher: 'Bash', hooks: [{ type: 'command', command: 'echo user-hook', timeout: 5 }] },
      ],
    },
  };
  const { settings } = mergePreToolUse(userSettings, buildCommand());
  assert.equal(settings.model, 'opus', '顶层其它配置必须保留');
  const groups = settings.hooks.PreToolUse;
  assert.equal(groups.length, 2);
  assert.equal(groups[0].hooks[0].command, 'echo user-hook', '用户的钩子应保持原位置、原内容');
  assert.ok(isGuardHook(groups[1].hooks[0]));
});

test('换路径时原地更新，不重复追加（claude 换到别处或仓库搬家）', () => {
  const oldCommand = buildCommand('C:/old/cli.js', 'C:/old/guard.policy');
  const seeded = mergePreToolUse({}, oldCommand).settings;
  const newCommand = buildCommand(cliPath, 'C:/new/guard.policy');
  const { settings, added, updated } = mergePreToolUse(seeded, newCommand);
  assert.equal(added, 0, '不能多出一组');
  assert.equal(updated, 1);
  assert.equal(settings.hooks.PreToolUse.length, 1);
  assert.ok(settings.hooks.PreToolUse[0].hooks[0].command.includes('C:/new/guard.policy'));
});

test('matcher 也会跟着升级：只换命令不换 matcher，漏掉的工具会一直漏', () => {
  const command = buildCommand();
  const seeded = {
    hooks: {
      PreToolUse: [{ matcher: 'Bash|Read', hooks: [{ type: 'command', command, timeout: 30 }] }],
    },
  };
  const { settings, changed, updated } = mergePreToolUse(seeded, command);
  assert.equal(changed, true, '命令没变但 matcher 要升级，必须算改动');
  assert.equal(updated, 1);
  assert.equal(settings.hooks.PreToolUse[0].matcher, MATCHER);
  assert.ok(MATCHER.includes('MultiEdit'), 'matcher 要覆盖多行编辑');
  assert.ok(MATCHER.includes('NotebookEdit'), 'matcher 要覆盖 notebook 编辑');
});

test('卸载只摘自己的钩子：用户的钩子和无关配置都还在，重复卸载无副作用', () => {
  const userSettings = {
    model: 'opus',
    hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo user-hook', timeout: 5 }] }] },
  };
  const installed = mergePreToolUse(userSettings, buildCommand()).settings;
  assert.equal(hasGuardHook(installed), true);

  const first = removePreToolUse(installed);
  assert.equal(first.removed, 1);
  assert.equal(hasGuardHook(first.settings), false, 'guard 钩子应被摘掉');
  assert.equal(first.settings.hooks.PreToolUse.length, 1, '用户的钩子组必须留下');
  assert.equal(first.settings.hooks.PreToolUse[0].hooks[0].command, 'echo user-hook');
  assert.equal(first.settings.model, 'opus');

  const second = removePreToolUse(first.settings);
  assert.equal(second.changed, false, '重复卸载不应再改动');
});

test('端到端：--dry-run 不落盘；真装写策略与钩子；再装幂等；--status 报状态；--uninstall 清干净', () => {
  const paths = tmpPaths();

  const dry = run(['--dry-run', '--settings', paths.settings, '--policy', paths.policy, '--log', paths.log]);
  assert.equal(dry.status, 0, dry.stdout + dry.stderr);
  assert.match(dry.stdout, /\[dry-run\]/);
  assert.ok(!fs.existsSync(paths.settings), 'dry-run 不能写 settings.json');
  assert.ok(!fs.existsSync(paths.policy), 'dry-run 不能写策略');

  const install = run(['--settings', paths.settings, '--policy', paths.policy, '--log', paths.log]);
  assert.equal(install.status, 0, install.stdout + install.stderr);
  assert.match(install.stdout, /已写入默认策略/);
  assert.match(install.stdout, /重启 Claude Code/);
  assert.match(install.stdout, /体检：✓ 全过/, '装完要立刻给出体检结论，不能只说"装好了"');
  assert.match(install.stdout, /10 条防护探针都按预期裁决/, '结论里的探针条数必须跟着 doctor 实际条数走，不能写死旧数字');
  assert.ok(!install.stdout.includes('体检：✗'), '默认策略自身不该有缺口');
  assert.ok(fs.existsSync(paths.policy), '策略应落盘');
  const policyText = fs.readFileSync(paths.policy, 'utf8');
  assert.match(policyText, /repo-read/, '默认策略来自 examples/guard.policy');

  const settings = JSON.parse(fs.readFileSync(paths.settings, 'utf8'));
  assert.equal(settings.hooks.PreToolUse.length, 1);
  const command = settings.hooks.PreToolUse[0].hooks[0].command;
  assert.ok(command.includes(paths.policy.replace(/\\/g, '/')), `hook 应指向刚写的策略：${command}`);

  const again = run(['--settings', paths.settings, '--policy', paths.policy, '--log', paths.log, '--no-doctor']);
  assert.equal(again.status, 0, again.stdout + again.stderr);
  assert.match(again.stdout, /钩子已是最新/);
  assert.match(again.stdout, /策略已存在/);
  assert.ok(!again.stdout.includes('体检：'), '--no-doctor 时不该跑体检');
  const after = fs.readFileSync(paths.settings, 'utf8');
  assert.equal(JSON.parse(after).hooks.PreToolUse.length, 1, '二次安装不能多出钩子');

  const status = run(['--status', '--settings', paths.settings, '--policy', paths.policy, '--log', paths.log]);
  assert.equal(status.status, 0, status.stderr);
  assert.match(status.stdout, /已安装/);
  assert.match(status.stdout, /策略文件：有/);

  const uninstall = run(['--uninstall', '--settings', paths.settings, '--policy', paths.policy, '--log', paths.log]);
  assert.equal(uninstall.status, 0, uninstall.stdout + uninstall.stderr);
  assert.match(uninstall.stdout, /已摘掉 1 个 guard 钩子/);
  const cleaned = JSON.parse(fs.readFileSync(paths.settings, 'utf8'));
  assert.equal(cleaned.hooks, undefined, '摘干净后不该留空 hooks 对象');
  const backups = fs.readdirSync(paths.dir).filter((name) => name.includes('.bak-'));
  assert.ok(backups.length >= 1, '写 settings.json 前必须留下备份');
  assert.ok(fs.existsSync(paths.policy), '卸载不删策略与日志，避免误伤证据');
});

test('钩子里的 node 优先取 PATH 上的稳定安装，避开沙箱/临时运行时', () => {
  const saved = process.env.GUARD_NODE;
  try {
    process.env.GUARD_NODE = 'C:/custom/node.exe';
    assert.equal(resolveNode(), 'C:/custom/node.exe', 'GUARD_NODE 应可强制指定');
  } finally {
    if (saved === undefined) delete process.env.GUARD_NODE; else process.env.GUARD_NODE = saved;
  }
  const resolved = resolveNode().replace(/\\/g, '/').toLowerCase();
  assert.ok(!resolved.includes('sandbox_runtime'), `不该把沙箱运行时写进钩子：${resolved}`);
  if (process.platform === 'win32' && /node\.exe$/.test(resolved) && !resolved.includes('/program files')) {
    assert.ok(!resolved.startsWith(os.tmpdir().replace(/\\/g, '/').toLowerCase()), `不该用临时目录里的解释器：${resolved}`);
  }
  const command = buildCommand('C:/repo/src/cli.js', 'C:/repo/guard.policy', 'C:/node/node.exe');
  assert.ok(command.startsWith('"C:/node/node.exe"'), '显式传入时以传入为准');
});



test('--upgrade-policy：老策略上只追加缺的保护，写前备份、可重复跑', () => {
  const paths = tmpPaths();
  const template = fs.readFileSync(path.join(root, 'examples', 'guard.policy'), 'utf8');
  // 还原成 v0.13 之前的策略：guard-self-protect 只护策略文件本身，没有钩子配置。
  const old = template.replace('"~/.claude/settings.json", "~/.claude/settings.local.json", "~/.codex/config.toml"', '');
  fs.writeFileSync(paths.policy, old, 'utf8');

  const dry = run(['--dry-run', '--upgrade-policy', '--policy', paths.policy, '--settings', paths.settings, '--log', paths.log]);
  assert.equal(dry.status, 0, dry.stdout + dry.stderr);
  assert.match(dry.stdout, /会补 1 条保护：guard-self-protect-hook/);
  assert.equal(fs.readFileSync(paths.policy, 'utf8'), old, 'dry-run 不写策略');

  const real = run(['--upgrade-policy', '--policy', paths.policy, '--settings', paths.settings, '--log', paths.log, '--no-doctor']);
  assert.equal(real.status, 0, real.stdout + real.stderr);
  assert.match(real.stdout, /策略已升级（只追加，原有规则没动）：guard-self-protect-hook/);
  const upgraded = fs.readFileSync(paths.policy, 'utf8');
  assert.match(upgraded, /id = "guard-self-protect-hook"/);
  assert.match(upgraded, /~\/\.claude\/settings\.json/);
  assert.ok(fs.readdirSync(paths.dir).some((name) => name.startsWith('guard.policy.bak-')), '改用户策略前必须备份');

  const again = run(['--upgrade-policy', '--policy', paths.policy, '--settings', paths.settings, '--log', paths.log, '--no-doctor']);
  assert.match(again.stdout, /升级项都齐了（没动它）/, '重复跑必须幂等');
  assert.equal(fs.readFileSync(paths.policy, 'utf8'), upgraded, '幂等时不该再改文件');
});
