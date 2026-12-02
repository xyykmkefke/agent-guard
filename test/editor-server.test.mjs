// 本地编辑器服务的测试：真起服务、真发请求、真落盘。全部指向临时目录。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer, writePolicy, countLines } from '../tools/editor-server.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const distPath = path.join(root, 'dist', 'guard-editor.html');
// 用固定的最小页面做被测对象，而不是 dist：editor.test 会删掉再重建 dist，
// 两个测试文件并行跑时会撞上「文件刚好不在」的空窗，那是测试编排问题，不是服务问题。
const htmlPath = (() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-page-'));
  const file = path.join(dir, 'page.html');
  fs.writeFileSync(file,
    '<!doctype html><html><head><meta charset="utf-8"><title>t</title></head>'
    + '<body><p>policy</p><script>window.PAGE_SCRIPT_RAN = true;</script></body></html>', 'utf8');
  return file;
})();
const samplePolicy = fs.readFileSync(path.join(root, 'examples', 'guard.policy'), 'utf8');

function tmpFile(name, content) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-srv-'));
  const file = path.join(dir, name);
  if (content !== undefined) fs.writeFileSync(file, content, 'utf8');
  return file;
}

async function withServer(run, extra = {}) {
  const policyPath = tmpFile('guard.policy', samplePolicy);
  const auditPath = path.join(path.dirname(policyPath), 'audit.jsonl');
  const app = createServer({ policyPath, auditPath, htmlPath, token: 'test-token', ...extra });
  const { url } = await app.listen(0);
  try {
    await run({ app, url: url.replace(/\/$/, ''), policyPath, auditPath });
  } finally {
    await app.close();
  }
}

test('页面注入 bridge：token 与策略路径进页面，且桥必须在页面脚本之前', async () => {
  await withServer(async ({ url, policyPath }) => {
    const response = await fetch(`${url}/`);
    assert.equal(response.status, 200);
    const page = await response.text();
    assert.ok(page.includes('GUARD_BRIDGE_CONFIG'), '页面应带 bridge 配置');
    assert.ok(page.includes('test-token'), 'token 应注入到页面');
    assert.ok(page.includes(policyPath.replace(/\\/g, '\\\\')) || page.includes(policyPath.replace(/\\/g, '/')) || page.includes('guard.policy'), '页面应知道策略路径');
    assert.ok(page.includes('GuardBridge'), '应注入 bridge 实现');
    const bridgeAt = page.indexOf('window.GuardBridge');
    const scriptAt = page.indexOf('PAGE_SCRIPT_RAN');
    assert.ok(bridgeAt > 0 && scriptAt > bridgeAt, 'bridge 必须早于页面脚本，否则编辑器启动时 window.GuardBridge 还不存在');
  });
});

test('dist 若存在，产物本身不含网络调用与外链', () => {
  if (!fs.existsSync(distPath)) return;
  const dist = fs.readFileSync(distPath, 'utf8');
  assert.ok(!dist.includes('fetch('), 'dist 产物本身不能有网络调用');
  assert.ok(!dist.includes('https://') && !dist.includes('http://'), 'dist 不应引用外部地址');
});

test('读策略：带 token 返回正文与审计条数，不带 token 401', async () => {
  await withServer(async ({ url }) => {
    const denied = await fetch(`${url}/api/policy`);
    assert.equal(denied.status, 401);

    const ok = await fetch(`${url}/api/policy`, { headers: { 'x-guard-token': 'test-token' } });
    assert.equal(ok.status, 200);
    const body = await ok.json();
    assert.equal(body.ok, true);
    assert.equal(body.exists, true);
    assert.equal(body.text, samplePolicy);
    assert.deepEqual(body.errors, []);
    assert.equal(body.auditLines, 0);
  });
});

test('保存策略：先备份旧版、再原子替换；非法策略 400 且不落盘', async () => {
  await withServer(async ({ url, policyPath }) => {
    const next = `${samplePolicy}\n[[rule]]\nid = "net-deny"\neffect = "net"\nverdict = "deny"\ndomains = ["*.ru"]\nwhy = "演示"\n`;
    const saved = await fetch(`${url}/api/policy`, {
      method: 'PUT',
      headers: { 'x-guard-token': 'test-token', 'content-type': 'text/plain;charset=utf-8' },
      body: next,
    });
    assert.equal(saved.status, 200, await saved.clone().text());
    const result = await saved.json();
    assert.equal(result.ok, true);
    assert.equal(result.rules, 11, '样例 10 条 + 新增 1 条');
    assert.ok(result.backup && fs.existsSync(result.backup), '写前必须留下备份');
    assert.equal(fs.readFileSync(policyPath, 'utf8'), next);

    const before = fs.readFileSync(policyPath, 'utf8');
    const bad = await fetch(`${url}/api/policy`, {
      method: 'PUT',
      headers: { 'x-guard-token': 'test-token', 'content-type': 'text/plain;charset=utf-8' },
      body: 'version = 1\n[[rule]]\nid = "x"\neffect = "read"\nverdict = "maybe"\npaths = ["a"]\n',
    });
    assert.equal(bad.status, 400, '非法策略必须拒绝写入');
    const payload = await bad.json();
    assert.ok(Array.isArray(payload.errors) && payload.errors.length > 0, '应返回可定位的错误');
    assert.equal(fs.readFileSync(policyPath, 'utf8'), before, '拒绝时不能动原文件');
  });
});

test('跨源写入被拒：带别的 Origin 的 PUT 即使 token 对也 403', async () => {
  await withServer(async ({ url, policyPath }) => {
    const before = fs.readFileSync(policyPath, 'utf8');
    const response = await fetch(`${url}/api/policy`, {
      method: 'PUT',
      headers: { 'x-guard-token': 'test-token', 'content-type': 'text/plain', origin: 'http://evil.example' },
      body: 'version = 1\n',
    });
    assert.equal(response.status, 403);
    assert.equal(fs.readFileSync(policyPath, 'utf8'), before);
  });
});

test('status 接口报策略大小、审计条数与路径', async () => {
  await withServer(async ({ url, auditPath }) => {
    fs.writeFileSync(auditPath, '{"a":1}\n\n{"b":2}\n', 'utf8');
    const response = await fetch(`${url}/api/status`, { headers: { 'x-guard-token': 'test-token' } });
    const body = await response.json();
    assert.equal(body.policyExists, true);
    assert.equal(body.auditLines, 2);
    assert.ok(body.policyBytes > 0);
    assert.equal(body.auditPath, auditPath);
  });
});

test('doctor 接口：只读、要 token、返回分节结论与 10 条防护探针', async () => {
  await withServer(async ({ url, policyPath }) => {
    const denied = await fetch(`${url}/api/doctor`);
    assert.equal(denied.status, 401);

    const before = fs.readFileSync(policyPath, 'utf8');
    const response = await fetch(`${url}/api/doctor`, { headers: { 'x-guard-token': 'test-token' } });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.ok, true);
    assert.ok(body.level === 'ok' || body.level === 'warn' || body.level === 'fail');

    const sections = new Map(body.sections.map((section) => [section.name, section.items]));
    assert.ok(sections.get('策略'), '应有策略分节');
    assert.ok(sections.get('钩子'), '应有钩子分节');
    assert.equal(sections.get('防护').length, 10, '十条防护探针');
    for (const item of sections.get('防护')) {
      assert.ok(item.title && item.detail, '每条探针都要能解释实际裁决');
      assert.ok(!('policy' in item) && !('text' in item), '接口不该把策略正文和内核对象塞回页面');
    }
    for (const item of sections.get('防护')) {
      assert.ok(item.id, '探针要有稳定 id，页面才能定位');
    }
    assert.equal(fs.readFileSync(policyPath, 'utf8'), before, '体检必须只读');
  });
});

test('selftest 接口：要 token、真起 settings.json 里那条钩子命令、返回 8 行', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-st-'));
  const settingsPath = path.join(dir, 'settings.json');
  await withServer(async ({ url, policyPath }) => {
    const command = `"${process.execPath}" "${path.join(root, 'src', 'cli.js')}" run --harness claude-code --policy "${policyPath}"`;
    fs.writeFileSync(settingsPath, JSON.stringify({
      hooks: { PreToolUse: [{ matcher: 'Bash|Write', hooks: [{ type: 'command', command }] }] },
    }, null, 2), 'utf8');

    const denied = await fetch(`${url}/api/selftest`, { method: 'POST' });
    assert.equal(denied.status, 401);

    const policyBefore = fs.readFileSync(policyPath, 'utf8');
    const response = await fetch(`${url}/api/selftest`, { method: 'POST', headers: { 'x-guard-token': 'test-token' } });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.ok, true);
    const report = body.report;
    assert.equal(report.code, 0);
    assert.equal(report.results.length, 8);
    for (const row of report.results) assert.equal(row.ok, true, `${row.title} 实际 ${row.actual}`);
    assert.equal(report.audit.chainOk, true, '自测写进去的审计也要接得上链');
    assert.equal(fs.readFileSync(policyPath, 'utf8'), policyBefore, '自测必须只读');
  }, { settingsPath });
});

test('writePolicy 与 countLines：无文件时不留备份，有文件时备份可读', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-wp-'));
  const file = path.join(dir, 'guard.policy');
  const first = writePolicy(file, 'version = 1\n');
  assert.equal(first.backup, null, '第一次写不该产生备份');
  assert.equal(fs.readFileSync(file, 'utf8'), 'version = 1\n');

  const second = writePolicy(file, 'version = 1\n# changed\n');
  assert.ok(second.backup && fs.existsSync(second.backup));
    assert.equal(fs.readFileSync(second.backup, 'utf8'), 'version = 1\n');
  assert.equal(countLines(file), 2, '只数非空行');
  assert.equal(countLines(path.join(dir, 'missing.jsonl')), 0);
});



