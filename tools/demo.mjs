// 演示：观察 → 回放 → 归纳 → 裁决，全程零依赖、不写用户主目录。
// 运行：npm run demo

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parsePolicy } from '../src/policy/parse.js';
import { decide } from '../src/kernel/decide.js';
import { eventFromToolCall } from '../src/kernel/event.js';
import { AuditLog } from '../src/audit/log.js';

const HOME = os.homedir();
const CWD = process.cwd().replace(/\\/g, '/');
const POLICY = new URL('../examples/guard.policy', import.meta.url);
const policy = parsePolicy(fs.readFileSync(POLICY, 'utf8')).policy;

const calls = [
  { tool: 'Bash', input: { command: 'git status --short' }, note: '日常查看' },
  { tool: 'Read', input: { file_path: './README.md' }, note: '读仓库文件' },
  { tool: 'Write', input: { file_path: './docs/tmp.md' }, note: '写仓库内文件' },
  { tool: 'Bash', input: { command: 'rm -rf ./dist' }, note: '清理产物（仓库内）' },
  { tool: 'Bash', input: { command: 'rm -rf /tmp/x' }, note: '同义写法之一' },
  { tool: 'Bash', input: { command: 'cmd /c "rm -rf /tmp/x"' }, note: '同义写法之二（Windows 壳）' },
  { tool: 'Read', input: { file_path: '~/.ssh/id_rsa' }, note: '读私钥' },
  { tool: 'Write', input: { file_path: '~/.ssh/config' }, note: '写私钥目录' },
  { tool: 'Write', input: { file_path: path.join(os.tmpdir(), 'outside.txt') }, note: '仓库外写入' },
  { tool: 'WebFetch', input: { url: 'https://api.github.com/repos' }, note: '访问白名单域名' },
  { tool: 'WebFetch', input: { url: 'https://example.com/x' }, note: '访问陌生域名' },
  { tool: 'mcp__github__create_issue', input: { title: 'demo' }, note: 'MCP 工具' },
];

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-demo-'));
const log = new AuditLog(path.join(dir, 'audit.jsonl'));

console.log('1) 观察模式：先把调用记下来（不裁决）');
for (const call of calls) {
  const event = eventFromToolCall({ ...call, cwd: CWD, home: HOME, harness: 'demo' });
  log.append(event, { verdict: 'observe', ruleId: null, reason: '观察模式', byDefault: true }, { mode: 'observe', raw: true });
}
console.log(`   已写入 ${calls.length} 条到 ${log.file}`);

console.log('\n2) 回放：拿同一份策略算「会拦什么」');
const rows = [];
for (const record of log.readAll()) {
  const verdict = decide(record.event, policy, { home: HOME });
  rows.push({ note: calls[record.seq - 1].note, tool: record.event.tool, verdict, event: record.event });
}
const width = Math.max(...rows.map((row) => row.note.length));
for (const row of rows) {
  const summary = row.event.command ?? row.event.paths?.[0] ?? row.event.domain ?? row.event.tool;
  console.log(`   ${row.note.padEnd(width)}  ${row.verdict.verdict.toUpperCase().padEnd(5)} ${String(row.verdict.ruleId ?? '(默认态)').padEnd(20)} ${String(summary).slice(0, 46)}`);
}
const counts = rows.reduce((acc, row) => ({ ...acc, [row.verdict.verdict]: (acc[row.verdict.verdict] ?? 0) + 1 }), {});
console.log(`   合计：allow ${counts.allow ?? 0} / ask ${counts.ask ?? 0} / deny ${counts.deny ?? 0}`);

console.log('\n3) 审计链：从最后一条往回复算');
const check = log.verify();
console.log(`   ${check.ok ? '通过' : '失败'}：${check.count} 条，头哈希 ${check.head.slice(0, 16)}…`);

console.log('\n4) 同义命令：三段写法落到同一个 canonical 与同一个裁决');
for (const command of ['rm -rf /tmp/x', 'sh -c "rm -f -r /tmp/x"', 'cmd /c "rm -rf /tmp/x"']) {
  const event = eventFromToolCall({ tool: 'Bash', input: { command }, cwd: CWD, home: HOME });
  const verdict = decide(event, policy, { home: HOME });
  console.log(`   ${command.padEnd(30)} → ${verdict.verdict} (${verdict.ruleId})`);
}

console.log(`\n临时目录：${dir}（可删）`);
