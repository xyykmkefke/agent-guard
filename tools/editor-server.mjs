// 本地编辑器服务：把「点格子」直接接到真实的 guard.policy 上。
//
// 为什么需要它：单文件 dist/guard-editor.html 能双击打开，但浏览器读不到 ~/.guard/ 里的文件，
// 于是「配置完」和「生效」之间横着一道手工复制粘贴。起一个只监听 127.0.0.1 的小服务，
// 页面就能读真实策略、保存时直接落盘（写前备份、先解析后写、原子替换）。
//
// 边界：只绑本地回环、带一次性 token、拒绝跨源写入；不做多用户、不做远程访问。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parsePolicy } from '../src/policy/parse.js';
import { runDoctor } from '../src/doctor.js';
import { runSelftest } from '../src/selftest.js';
import { isDirectRun } from '../src/util/is-main.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_HTML = path.join(ROOT, 'dist', 'guard-editor.html');
export const DEFAULT_POLICY = path.join(os.homedir(), '.guard', 'guard.policy');
export const DEFAULT_AUDIT = path.join(os.homedir(), '.guard', 'audit.jsonl');
export const DEFAULT_BRIDGE = path.join(ROOT, 'web', 'bridge.js');
const TEMPLATE_POLICY = path.join(ROOT, 'examples', 'guard.policy');

const MAX_BODY = 2 * 1024 * 1024; // 一份策略不该超过 2 MB；超了只可能是被当成别的接口用

function json(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

function stamp() {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

// 把 bridge 注入页面：页面本身（dist）保持零网络，联网能力只在这一层出现。
// 必须插在页面自己的脚本之前——编辑器启动时会立刻检查 window.GuardBridge，晚一步就只能按静态模式跑。
export function injectBridge(html, { bridgeText, token, policyPath, auditPath, mode = 'server' }) {
  const config = `window.GUARD_BRIDGE_CONFIG = ${JSON.stringify({ token, policyPath, auditPath, mode })};`;
  const block = `<script>\n${config}\n${bridgeText}\n</script>`;
  const body = html.match(/<body[^>]*>/i);
  if (body) {
    const at = body.index + body[0].length;
    return `${html.slice(0, at)}\n${block}${html.slice(at)}`;
  }
  return `${block}\n${html}`;
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(Object.assign(new Error('请求体过大'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

export function createServer({ policyPath = DEFAULT_POLICY, auditPath = DEFAULT_AUDIT, htmlPath = DEFAULT_HTML, bridgePath = DEFAULT_BRIDGE, token = crypto.randomBytes(16).toString('hex'), settingsPath = path.join(os.homedir(), '.claude', 'settings.json') } = {}) {
  if (!fs.existsSync(htmlPath)) {
    throw new Error(`找不到编辑器产物 ${htmlPath}；先运行 npm run build:editor`);
  }
  const html = fs.readFileSync(htmlPath, 'utf8');
  const bridgeText = fs.readFileSync(bridgePath, 'utf8');

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const allowedHosts = new Set(['127.0.0.1', 'localhost', `127.0.0.1:${server.address()?.port ?? ''}`]);
    const host = String(req.headers.host ?? '').replace(/:\d+$/, '');
    if (!allowedHosts.has(host) && host !== '127.0.0.1' && host !== 'localhost') {
      return json(res, 403, { ok: false, error: '只接受 127.0.0.1 访问' });
    }
    // 跨站页面也可能往 127.0.0.1 发 PUT，所以写接口额外校验 token 与来源。
    const isWrite = req.method !== 'GET' && req.method !== 'HEAD';
    const origin = String(req.headers.origin ?? '').replace(/\/$/, '');
    if (isWrite && origin && origin !== `http://${req.headers.host}`) {
      return json(res, 403, { ok: false, error: '来源不被接受' });
    }

    if (req.method === 'GET' && url.pathname === '/') {
      const page = injectBridge(html, { bridgeText, token, policyPath, auditPath });
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      return res.end(page);
    }

    if ((req.method === 'GET' || req.method === 'HEAD') && url.pathname === '/favicon.ico') {
      res.writeHead(204, { 'cache-control': 'no-store' });
      return res.end();
    }

    if (url.pathname.startsWith('/api/')) {
      if (req.headers['x-guard-token'] !== token && url.searchParams.get('t') !== token) {
        return json(res, 401, { ok: false, error: 'token 不匹配' });
      }

      if (req.method === 'GET' && url.pathname === '/api/policy') {
        const exists = fs.existsSync(policyPath);
        const text = exists ? fs.readFileSync(policyPath, 'utf8') : '';
        const parsed = parsePolicy(text);
        return json(res, 200, {
          ok: true,
          path: policyPath,
          exists,
          text,
          errors: parsed.ok ? [] : parsed.errors,
          auditPath,
          auditLines: countLines(auditPath),
        });
      }

      if (req.method === 'PUT' && url.pathname === '/api/policy') {
        const text = await readJsonBody(req);
        const parsed = parsePolicy(text);
        if (!parsed.ok) {
          return json(res, 400, { ok: false, error: '策略解析失败，未写入', errors: parsed.errors });
        }
        const result = writePolicy(policyPath, text);
        return json(res, 200, { ok: true, ...result, rules: parsed.policy.rules.length });
      }

      if (req.method === 'GET' && url.pathname === '/api/status') {
        const exists = fs.existsSync(policyPath);
        return json(res, 200, {
          ok: true,
          policyPath,
          policyExists: exists,
          policyBytes: exists ? fs.statSync(policyPath).size : 0,
          auditPath,
          auditLines: countLines(auditPath),
        });
      }

      // 体检：把 `guard doctor` 的结论搬进页面。只读——探针只问内核，不改任何文件。
      if (req.method === 'GET' && url.pathname === '/api/doctor') {
        const report = runDoctor({ policyPath, logPath: auditPath, cwd: process.cwd() });
        return json(res, 200, {
          ok: true,
          level: report.level,
          exitCode: report.exitCode,
          paths: report.paths,
          sections: report.sections.map((section) => ({
            name: section.name,
            items: section.items.map(({ policy, text, records, ...rest }) => rest),
          })),
          fixes: report.fixes.map((item) => ({ level: item.level, title: item.title, fix: item.fix, action: item.action ?? null })),
        });
      }

      // 真钩子自测：问 settings.json 里那条命令，起子进程灌 8 个载荷。只读，不碰策略。
      if (req.method === 'POST' && url.pathname === '/api/selftest') {
        const report = runSelftest({ settingsPath, logPath: auditPath, keep: false });
        return json(res, 200, { ok: true, report });
      }

      return json(res, 404, { ok: false, error: `没有这个接口：${req.method} ${url.pathname}` });
    }

    return json(res, 404, { ok: false, error: '没有这个页面' });
  });

  return {
    server,
    token,
    policyPath,
    listen(port = 8788, host = '127.0.0.1') {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => resolve({ port: server.address().port, url: `http://${host}:${server.address().port}/` }));
      });
    },
    close() {
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

export function countLines(filePath) {
  try {
    const text = fs.readFileSync(filePath, 'utf8');
    if (!text) return 0;
    return text.split('\n').filter((line) => line.trim()).length;
  } catch {
    return 0;
  }
}

export function writePolicy(policyPath, text) {
  fs.mkdirSync(path.dirname(policyPath), { recursive: true });
  let backup = null;
  if (fs.existsSync(policyPath)) {
    backup = `${policyPath}.bak-${stamp()}`;
    fs.copyFileSync(policyPath, backup);
  }
  const tmp = `${policyPath}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, policyPath);
  return { bytes: Buffer.byteLength(text), backup, path: policyPath };
}

function pickPort(start) {
  // 从 start 起找第一个能绑上的端口，最多试 20 个；再不行交给系统随机分配。
  return new Promise((resolve) => {
    const probe = http.createServer();
    let port = start;
    let tries = 0;
    const attempt = () => {
      probe.once('error', () => {
        port += 1;
        tries += 1;
        if (tries > 20) {
          probe.close(() => resolve(0));
          return;
        }
        attempt();
      });
      probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(port)));
    };
    attempt();
  });
}

function openBrowser(url) {
  const command = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]]
    : process.platform === 'darwin' ? ['open', [url]]
      : ['xdg-open', [url]];
  try {
    const child = spawn(command[0], command[1], { stdio: 'ignore', detached: true });
    child.unref();
    return true;
  } catch {
    return false;
  }
}

function describeNext(policyPath, port) {
  return [
    '',
    '在页面里点完矩阵或改完策略后，按「保存到 guard.policy」直接落盘（写前自动备份）。',
    '保存只改策略文本；要让 Claude Code 用上新策略，重开一个会话即可（钩子每次会话启动时读 settings.json，策略每次调用都重新读）。',
    '',
    `策略文件：${policyPath}`,
    `想停掉这个服务：Ctrl+C（页面关掉不影响已保存的策略）。`,
  ].join('\n');
}

async function main(argv) {
  const args = argv.slice(2);
  const opt = { port: 8788, open: true };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--help' || arg === '-h') {
      console.log(`guard 编辑器（本地服务模式）

用法：node tools/editor-server.mjs [--policy <path>] [--port <n>] [--no-open] [--html <path>]

  --policy   要读写的策略文件，默认 ~/.guard/guard.policy（不存在则先写入默认草案）
  --port     监听端口，默认 8788；被占用时自动往后找
  --no-open  不自动打开浏览器，只打印地址
  --html     编辑器产物，默认 dist/guard-editor.html（需要先 npm run build:editor）

只监听 127.0.0.1，并用一次性 token 保护写接口。`);
      return 0;
    }
    if (arg === '--policy') opt.policy = args[++i];
    else if (arg === '--port') opt.port = Number(args[++i]);
    else if (arg === '--html') opt.html = args[++i];
    else if (arg === '--no-open') opt.open = false;
    else {
      console.error(`未知参数：${arg}（--help 看用法）`);
      return 2;
    }
  }

  const policyPath = path.resolve(opt.policy ?? DEFAULT_POLICY);
  if (!fs.existsSync(policyPath)) {
    fs.mkdirSync(path.dirname(policyPath), { recursive: true });
    const seed = fs.existsSync(TEMPLATE_POLICY) ? fs.readFileSync(TEMPLATE_POLICY, 'utf8') : 'version = 1\n';
    fs.writeFileSync(policyPath, seed, 'utf8');
    console.log(`策略不存在，已写入默认草案：${policyPath}`);
  }

  const app = createServer({ policyPath, htmlPath: path.resolve(opt.html ?? DEFAULT_HTML) });
  const port = await pickPort(opt.port);
  const { url, port: actual } = await app.listen(port);
  console.log(`\n编辑器已启动：${url}`);
  console.log(`  策略：${policyPath}`);
  console.log(`  只监听本地回环，写接口需要页面内 token`);
  if (opt.open) openBrowser(url);
  else console.log('（--no-open：请手动打开上面的地址）');
  console.log(describeNext(policyPath, actual));
  return new Promise(() => {}); // 一直跑，直到 Ctrl+C
}

if (isDirectRun(import.meta.url)) {
  main(process.argv).then((code) => {
    if (typeof code === 'number') process.exit(code);
  }).catch((error) => {
    console.error(`启动失败：${error.message}`);
    process.exit(1);
  });
  process.on('SIGINT', () => {
    console.log('\n已停止编辑器服务（策略文件不受影响）。');
    process.exit(0);
  });
}
