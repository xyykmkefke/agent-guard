#!/usr/bin/env node
// 给 npx / 全局安装用的统一入口：把子命令转给已有的脚本，不另造一套实现。
//
//   agent-guard setup [--dry-run|--status|--uninstall]   → tools/setup.mjs
//   agent-guard editor [--policy …] [--port n]          → tools/editor-server.mjs
//   agent-guard check|run|observe|…                      → src/cli.js
//
// 用子进程转发而不是 import：两个脚本都有「直接运行才执行」的保护，转发能原样保留 stdio 与退出码。

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SETUP = path.join(ROOT, 'tools', 'setup.mjs');
const EDITOR = path.join(ROOT, 'tools', 'editor-server.mjs');
const CLI = path.join(ROOT, 'src', 'cli.js');

function readVersion() {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

const HELP = `agent-guard —— Agent 执行前的边界层（v${readVersion()}）

用法：
  agent-guard setup [--dry-run] [--status] [--uninstall]   装/看/撤（写 ~/.guard 与 ~/.claude/settings.json）
  agent-guard editor [--policy <path>] [--port <n>] [--no-open]   起本地编辑器，直接读写真实策略
  agent-guard selftest [--settings <path>] [--json]                拿真钩子命令跑 8 个场景（只读）
  agent-guard check|observe|draft|run|review|verify|anchor|label|init …   直接转发给 guard CLI
  agent-guard version|--version|-v                         打印版本号

第一次用建议顺序：setup → editor（点格子、保存）→ 重开会话 → check 回放历史
不想装了：agent-guard setup --uninstall（只摘掉自己的钩子，策略与日志保留）
`;

function usage() {
  process.stdout.write(HELP);
  return 0;
}

function forward(script, args) {
  const result = spawnSync(process.execPath, [script, ...args], { stdio: 'inherit' });
  if (result.error) {
    process.stderr.write(`转发出错：${result.error.message}\n`);
    return 1;
  }
  return typeof result.status === 'number' ? result.status : 1;
}

function main(argv) {
  const args = argv.slice(2);
  const command = args[0];
  if (!command || command === '--help' || command === '-h' || command === 'help') return usage();
  if (command === 'version' || command === '--version' || command === '-v') {
    process.stdout.write(`${readVersion()}\n`);
    return 0;
  }
  if (command === 'setup') return forward(SETUP, args.slice(1));
  if (command === 'editor' || command === 'ui') return forward(EDITOR, args.slice(1));
  // 其余一律当 guard CLI 的子命令，参数原样透传（退出码 0/2/3/4 的语义不变）。
  return forward(CLI, args);
}

process.exitCode = main(process.argv);
