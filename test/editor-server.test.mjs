// 本地编辑器服务的测试：真起服务、真发请求、真落盘。全部指向临时目录。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer, writePolicy, countLines } from '../tools/editor-server.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const htmlPath = path.join(root, 'dist', 'guard-editor.html');
const samplePolicy = fs.readFileSync(path.join(root, 'examples', 'guard.policy'), 'utf8');

function tmpFile(name, content) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-srv-'));
  const file = path.join(dir, name);
  if (content !== undefined) fs.writeFileSync(file, content, 'utf8');
  return file;
}

async function withServer(run) {
  const policyPath = tmpFile('guard.policy', samplePolicy);
  const auditPath = path.join(path.dirname(policyPath), 'audit.jsonl');
  const app = createServer({ policyPath, auditPath, htmlPath, token: 'test-token' });
  const { url } = await app.listen(0);
  try {
    await run({ app, url: url.replace(/\/$/, ''), policyPath, auditPath });
  } finally {
    await app.close();
  }
}

test('页面注入 bridge：token 与策略路径进页面，dist 本身仍不含网络调用', async () => {
  await withServer(async ({ url, policyPath }) => {
    const response = await fetch(`${url}/`);
    assert.equal(response.status, 200);
    const page = await response.text();
    assert.ok(page.includes('GUARD_BRIDGE_CONFIG'), '页面应带 bridge 配置');
    assert.ok(page.includes('test-token'), 'token 应注入到页面');
    assert.ok(page.includes(policyPath.replace(/\\/g, '\\\\')) || page.includes(policyPath.replace(/\\/g, '/')) || page.includes('guard.policy'), '页面应知道策略路径');
    assert.ok(page.includes('GuardBridge'), '应注入 bridge 实现');
    const dist = fs.readFileSync(htmlPath, 'utf8');
    assert.ok(!dist.includes('fetch('), 'dist 产物本身不能有网络调用');
    assert.ok(!dist.includes('https://') && !dist.includes('http://'), 'dist 不应引用外部地址');
  });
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
    assert.equal(result.rules, 10, '样例 9 条 + 新增 1 条');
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
