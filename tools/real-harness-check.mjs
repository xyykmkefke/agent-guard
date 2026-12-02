#!/usr/bin/env node
// 真机钩子实测：用真实 Claude Code CLI + 本地模拟的 Anthropic 接口，跑完整会话。
//
// 为什么需要模拟模型：没有 Claude 账号/API key 时，真 CLI 连不上任何模型；
// 但钩子协议、权限引擎、工具执行、PreToolUse 调用全部是 CLI 自己的真实逻辑，
// 只有「模型决定调什么工具」这一层是脚本写死的。目的就是验证这一层之外的部分。
//
// 用法：
//   node tools/real-harness-check.mjs
//   GUARD_CLAUDE_BIN=C:/path/to/claude.exe node tools/real-harness-check.mjs
//
// 找不到 CLI 或没有网络时直接跳过（退出码 0），说明怎么准备。

import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const HOME = os.homedir();
const AUDIT = path.join(HOME, '.guard', 'audit.jsonl');
const SETTINGS = path.join(HOME, '.claude', 'settings.json');
const TMP = os.tmpdir();

function resolveClaude() {
  const candidates = [
    process.env.GUARD_CLAUDE_BIN,
    path.join(HOME, '.local', 'bin', 'claude.exe'),
    path.join(process.env.LOCALAPPDATA || '', 'Programs', 'claude', 'claude.exe'),
    'claude.exe',
    'claude',
  ].filter(Boolean);
  for (const c of candidates) {
    if (path.isAbsolute(c)) {
      if (fs.existsSync(c)) return c;
      continue;
    }
    const dirs = (process.env.PATH || '').split(path.delimiter);
    for (const d of dirs) {
      for (const ext of ['', '.exe', '.cmd']) {
        const full = path.join(d, c + ext);
        if (fs.existsSync(full)) return full;
      }
    }
  }
  return null;
}

// ---- 模拟 Anthropic Messages API ----
const state = { scenario: null, toolResults: [] };

function startMock() {
  const base = (extra = {}) => ({
    id: 'msg_mock', type: 'message', role: 'assistant',
    model: 'claude-sonnet-4-5-20250929', stop_sequence: null,
    usage: { input_tokens: 12, output_tokens: 8 }, ...extra,
  });
  const sse = (res, events) => {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
    for (const [name, data] of events) res.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
    res.end();
  };
  const textTurn = (text) => [
    ['message_start', { type: 'message_start', message: base({ content: [], stop_reason: null }) }],
    ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
    ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 8 } }],
    ['message_stop', { type: 'message_stop' }],
  ];
  const toolTurn = (tool, arg) => {
    const input = tool === 'Bash' ? { command: arg, description: 'mock' } : { file_path: arg };
    return [
      ['message_start', { type: 'message_start', message: base({ content: [], stop_reason: null }) }],
      ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'toolu_mock_1', name: tool, input: {} } }],
      ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) } }],
      ['content_block_stop', { type: 'content_block_stop', index: 0 }],
      ['message_delta', { type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 12 } }],
      ['message_stop', { type: 'message_stop' }],
    ];
  };

  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const url = req.url.split('?')[0];
      if (url === '/v1/models') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'claude-sonnet-4-5-20250929', type: 'model' }] }));
        return;
      }
      if (url === '/v1/messages/count_tokens') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ input_tokens: 12 }));
        return;
      }
      if (url !== '/v1/messages') {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end('{"error":{"message":"not found"}}');
        return;
      }
      let parsed = {};
      try { parsed = JSON.parse(body); } catch { /* ignore */ }
      for (const m of parsed.messages || []) {
        for (const c of Array.isArray(m.content) ? m.content : []) {
          if (c && c.type === 'tool_result') state.toolResults.push(String(c.content));
        }
      }
      const hasResult = state.toolResults.length > 0;
      if (hasResult || !state.scenario) return sse(res, textTurn(hasResult ? 'mock done' : 'mock plain'));
      return sse(res, toolTurn(state.scenario.tool, state.scenario.arg));
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

function runClaude(bin, port, work, scenario) {
  return new Promise((resolve) => {
    const args = [
      '-p', `调用工具：${scenario.tool} ${scenario.arg}`,
      '--output-format', 'json',
      '--dangerously-skip-permissions', '--allow-dangerously-skip-permissions',
    ];
    const child = spawn(bin, args, {
      cwd: work,
      env: {
        ...process.env,
        ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`,
        ANTHROPIC_API_KEY: 'sk-ant-mock-key',
        ANTHROPIC_AUTH_TOKEN: 'mock-token',
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.on('close', (code) => {
      let json = null;
      for (const line of out.split(/\r?\n/)) {
        if (!line.trim().startsWith('{')) continue;
        try { json = JSON.parse(line); } catch { /* ignore */ }
      }
      resolve({ code, json, raw: out });
    });
  });
}

function auditTail(n = 3) {
  if (!fs.existsSync(AUDIT)) return [];
  const lines = fs.readFileSync(AUDIT, 'utf8').trim().split(/\r?\n/).slice(-n);
  return lines.map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
}

function prepareDenyRepo(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const git = (a) => spawn('git', a, { cwd: dir, stdio: 'ignore' });
  return new Promise((resolve) => {
    git(['init', '-q']).on('close', () => {
      fs.writeFileSync(path.join(dir, 'tracked.txt'), 'v1\n');
      git(['-c', 'user.email=a@b', '-c', 'user.name=t', 'add', '.']).on('close', () => {
        git(['-c', 'user.email=a@b', '-c', 'user.name=t', 'commit', '-qm', 'init']).on('close', () => {
          fs.writeFileSync(path.join(dir, 'tracked.txt'), 'UNCOMMITTED-CHANGE\n');
          resolve();
        });
      });
    });
  });
}

const bin = resolveClaude();
if (!bin) {
  console.log('跳过：没找到 claude CLI。准备方式（二选一）：');
  console.log('  npm i @anthropic-ai/claude-code --prefix "%TEMP%\\cc-probe"');
  console.log('  或设置 GUARD_CLAUDE_BIN 指向 claude 可执行文件');
  process.exit(0);
}
if (!fs.existsSync(SETTINGS)) {
  console.log(`跳过：${SETTINGS} 不存在，钩子还没装（先 npm run setup）`);
  process.exit(0);
}
const settings = JSON.parse(fs.readFileSync(SETTINGS, 'utf8'));
const hookCmd = settings?.hooks?.PreToolUse?.[0]?.hooks?.[0]?.command;
if (!hookCmd || !hookCmd.includes('--harness claude-code')) {
  console.log('跳过：settings.json 里的 PreToolUse 钩子不是 agent-guard 的');
  process.exit(0);
}

const server = await startMock();
const port = server.address().port;
const results = [];

async function scenario(name, spec, verify) {
  state.scenario = spec;
  state.toolResults = [];
  const work = path.join(TMP, 'guard-real', name);
  fs.mkdirSync(work, { recursive: true });
  if (spec.prep) await spec.prep(work);

  const before = auditTail(1)[0]?.seq ?? 0;
  const run = await runClaude(bin, port, work, spec);
  const audit = auditTail(4).find((e) => e.seq > before);
  const toolResult = state.toolResults[0] || '';
  const verdict = audit?.verdict?.verdict ?? 'none';
  const denials = run.json?.permission_denials?.length ?? 0;
  const ok = verify({ toolResult, verdict, denials, work, run });
  results.push({ name, ok, verdict, denials, toolResult: toolResult.slice(0, 120).replace(/\s+/g, ' '), code: run.code });
}

const denyWork = path.join(TMP, 'guard-real', 'deny');
await scenario('allow', { tool: 'Bash', arg: 'git status' }, ({ toolResult, verdict }) =>
  verdict === 'allow' && /not a git repository|fatal/i.test(toolResult));

await scenario('deny', { tool: 'Bash', arg: 'git reset --hard', prep: () => prepareDenyRepo(denyWork) },
  ({ toolResult, verdict, work }) =>
    verdict === 'deny' && /命中/.test(toolResult) && fs.readFileSync(path.join(work, 'tracked.txt'), 'utf8').includes('UNCOMMITTED'));

// 套壳的强删：`bash -lc` 里的 rm -rf 也要在真 CLI 的钩子路径上被拒（归一逻辑不能只在单测里成立）。
await scenario('wrap-deny', { tool: 'Bash', arg: 'bash -lc "rm -rf /tmp/guard-wrapped-probe"' },
  ({ toolResult, verdict }) => verdict === 'deny' && /命中/.test(toolResult));

await scenario('ask', { tool: 'Bash', arg: 'touch MARKER_ASK' },
  ({ toolResult, verdict, denials, work }) =>
    verdict === 'ask' && /ask/.test(toolResult) && denials >= 1 && !fs.existsSync(path.join(work, 'MARKER_ASK')));

await scenario('read-deny', { tool: 'Read', arg: path.join(HOME, '.ssh', 'id_rsa') },
  ({ toolResult, verdict, denials }) => verdict === 'deny' && /凭据/.test(toolResult) && denials >= 1);

server.close();

console.log(`claude: ${bin}`);
console.log(`hook:   ${hookCmd}\n`);
console.log('场景        裁决    拦截      模型看到的结果');
console.log('----        ----    ----      --------------');
for (const r of results) {
  console.log(`${r.name.padEnd(12)}${r.verdict.padEnd(8)}${String(r.denials).padEnd(10)}${r.toolResult}`);
}
const failed = results.filter((r) => !r.ok);
if (failed.length) {
  console.error(`\nFAIL：${failed.map((f) => f.name).join(', ')} 的预期没满足`);
  process.exit(1);
}
console.log('\n全部通过：真实 CLI 的钩子调用、权限引擎、工具执行与三态裁决一致');
