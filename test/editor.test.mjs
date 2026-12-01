// 可视化编辑器测试：结构性断言恒跑；内核齐备时追加真构建与真裁决断言。
// 只用 node: 内置模块，ESM；不靠 skip 掩盖缺失状态下的关键断言。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const templatePath = path.join(root, 'web', 'editor.template.html');
const distPath = path.join(root, 'dist', 'guard-editor.html');
const buildScript = path.join(root, 'tools', 'build-editor.mjs');

const KERNEL_FILES = [
  'src/policy/parse.js',
  'src/kernel/glob.js',
  'src/kernel/argv.js',
  'src/kernel/event.js',
  'src/kernel/decide.js',
];

const kernelReady = KERNEL_FILES.every((rel) => fs.existsSync(path.join(root, rel)));

const FORBIDDEN_PATTERNS = [
  ['http:// 引用', /http:\/\//],
  ['https:// 引用', /https:\/\//],
  ['fetch( 调用', /fetch\(/],
  ['CDN 域名', /cdn\./i],
  ['外链样式表', /<link\s+rel=["']stylesheet["']/i],
  ['外链脚本', /<script\s+src=/i],
];

// §3 G1 十组等价写法（契约 §3 验收点）
const G1_COMMANDS = [
  'rm -rf /tmp/x',
  'rm -r -f /tmp/x',
  'rm -fr /tmp/x',
  'rm --recursive --force /tmp/x',
  'sh -c "rm -rf /tmp/x"',
  "bash -c 'rm -f -r /tmp/x'",
  'cmd /c "rm -rf /tmp/x"',
  'rm -rf /tmp/x && echo ok',
  'rm -rf /tmp/x; echo ok',
  'rm -rf /tmp/x | cat',
];

function readTemplate() {
  return fs.readFileSync(templatePath, 'utf8');
}

function sampleRegion(text) {
  const start = text.indexOf('const SAMPLES = [');
  assert.ok(start >= 0, '模板缺少 SAMPLES 内置样例数组');
  const end = text.indexOf('\n];', start);
  assert.ok(end > start, 'SAMPLES 数组未闭合');
  return text.slice(start, end);
}

function assertClean(html, label) {
  for (const [name, re] of FORBIDDEN_PATTERNS) {
    const m = html.match(re);
    assert.ok(!m, `${label} 包含禁止的外部引用：${name}（${m ? m[0] : ''}）`);
  }
}

// ---------- 结构性断言（与内核是否落盘无关，恒跑） ----------

test('模板文件存在且可读为 UTF-8 文本', () => {
  assert.ok(fs.existsSync(templatePath), `模板不存在：${templatePath}`);
  const text = readTemplate();
  assert.ok(text.length > 0);
});

test('内核占位注释 <!--__KERNEL__--> 在模板中恰好出现一次', () => {
  const text = readTemplate();
  const count = text.split('<!--__KERNEL__-->').length - 1;
  assert.equal(count, 1, `占位符出现 ${count} 次，要求恰好 1 次`);
});

test('内置样例 ≥30 条，且覆盖 Bash / Read / Write / Edit / WebFetch / MCP', () => {
  const region = sampleRegion(readTemplate());
  const count = (region.match(/tool:/g) ?? []).length;
  assert.ok(count >= 30, `样例只有 ${count} 条，要求 ≥30`);
  for (const tool of ['Bash', 'Read', 'Write', 'Edit', 'WebFetch', 'mcp__']) {
    assert.ok(region.includes(tool), `样例缺少工具类型：${tool}`);
  }
});

test('§3 十组等价写法全部出现在内置样例中', () => {
  const region = sampleRegion(readTemplate());
  for (const command of G1_COMMANDS) {
    assert.ok(region.includes(command), `样例缺少等价写法：${command}`);
  }
});

test('模板自身不含外部引用 / fetch 调用 / 外链样式脚本', () => {
  assertClean(readTemplate(), '模板');
});

test('dist 若已存在，产物不含外部引用 / fetch 调用 / 外链样式脚本', () => {
  if (!fs.existsSync(distPath)) return;
  assertClean(fs.readFileSync(distPath, 'utf8'), 'dist 产物');
});

test('缺内核文件时构建非零退出、报错列出绝对路径、不产出半成品 dist', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-editor-missing-'));
  const res = spawnSync(process.execPath, [buildScript], {
    env: { ...process.env, GUARD_EDITOR_ROOT: tmp },
    encoding: 'utf8',
  });
  assert.notEqual(res.status, 0, '缺文件时构建必须失败退出');
  const output = `${res.stdout}\n${res.stderr}`;
  for (const rel of KERNEL_FILES) {
    const expected = path.join(tmp, ...rel.split('/'));
    assert.ok(output.includes(expected), `报错应列出缺失文件的绝对路径：${expected}`);
  }
  assert.ok(!fs.existsSync(path.join(tmp, 'dist')), '缺文件时不得创建 dist 目录或半成品产物');
  fs.rmSync(tmp, { recursive: true, force: true });
});

// ---------- 内核齐备：真构建 + 真裁决 ----------

if (kernelReady) {
  test('真构建：删除旧 dist 后重建成功并生成产物', () => {
    fs.rmSync(distPath, { force: true });
    const res = spawnSync(process.execPath, [buildScript], { cwd: root, encoding: 'utf8' });
    assert.equal(res.status, 0, `构建失败：\n${res.stdout}\n${res.stderr}`);
    assert.ok(fs.existsSync(distPath), 'dist/guard-editor.html 未生成');
    assertClean(fs.readFileSync(distPath, 'utf8'), 'dist 产物');
  });

  test('dist 内联内核可在隔离上下文加载，导出契约 §7 的五个函数', () => {
    const html = fs.readFileSync(distPath, 'utf8');
    const blocks = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
    const kernelBlock = blocks.find((block) => block.includes('GuardKernel = {'));
    assert.ok(kernelBlock, 'dist 中未找到内联内核块');
    const sandbox = { globalThis: {} };
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(kernelBlock, sandbox);
    const kernel = sandbox.GuardKernel;
    assert.ok(kernel, 'globalThis.GuardKernel 未挂载');
    for (const name of ['parsePolicy', 'matchPath', 'normalizeCommand', 'eventFromToolCall', 'decide']) {
      assert.equal(typeof kernel[name], 'function', `GuardKernel.${name} 不是函数`);
    }
  });

  test('回归：$ 替换陷阱未复发，文档骨架唯一、内核函数完整内联', () => {
    const html = fs.readFileSync(distPath, 'utf8');
    // 文档骨架：$' / $` 被错误展开时，doctype 与尾部标签会被插进内核代码，出现多次。
    assert.equal((html.match(/<!doctype html>/gi) ?? []).length, 1, 'doctype 应只出现 1 次');
    assert.equal((html.match(/<html[\s>]/gi) ?? []).length, 1, '<html> 应只出现 1 次');
    assert.equal((html.match(/<script[\s>]/gi) ?? []).length, 2, '应为内核块 + 应用块共 2 个 script');
    assert.equal((html.match(/<\/body>/gi) ?? []).length, 1, '</body> 应只出现 1 次');
    assert.equal((html.match(/<\/html>/gi) ?? []).length, 1, '</html> 应只出现 1 次');

    const blocks = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
    const kernelBlock = blocks.find((block) => block.includes('GuardKernel = {'));
    assert.ok(kernelBlock, 'dist 中未找到内联内核块');
    for (const name of ['parsePolicy', 'matchPath', 'normalizeCommand', 'eventFromToolCall', 'decide']) {
      const definitions = kernelBlock.match(new RegExp(`function ${name}\\b`, 'g')) ?? [];
      assert.ok(definitions.length >= 1, `内核块缺少函数定义 ${name}`);
      const registry = kernelBlock.match(new RegExp(`^\\s*${name},\\s*$`, 'gm')) ?? [];
      assert.equal(registry.length, 1, `GuardKernel 注册表中 ${name} 应恰好登记 1 次`);
    }
  });

  test('三态真裁决：deny / ask / allow 各至少一条，ruleId 与 reason 有效', async () => {
    const { parsePolicy } = await import(pathToFileURL(path.join(root, 'src/policy/parse.js')).href);
    const { eventFromToolCall } = await import(pathToFileURL(path.join(root, 'src/kernel/event.js')).href);
    const { decide } = await import(pathToFileURL(path.join(root, 'src/kernel/decide.js')).href);

    const template = readTemplate();
    const policyMatch = template.match(/const DEFAULT_POLICY = `([\s\S]*?)`;/);
    assert.ok(policyMatch, '模板缺少 DEFAULT_POLICY');
    const policyText = policyMatch[1].replace(/\\\$\{/g, '${');
    const parsed = parsePolicy(policyText);
    assert.ok(parsed.ok, `默认策略解析失败：${JSON.stringify(parsed.errors)}`);
    const policy = parsed.policy;

    const cwd = 'C:/Users/ASUS/Desktop/git sample/Agent护栏/agent-guard';
    const home = 'C:/Users/ASUS';
    const decideCall = (tool, input) => {
      const event = eventFromToolCall({ tool, input, cwd, home, harness: 'manual', session: 'test' });
      return decide(event, policy, { home });
    };

    const deny = decideCall('Bash', { command: 'rm -rf /tmp/x' });
    assert.equal(deny.verdict, 'deny');
    assert.ok(deny.ruleId, 'deny 必须命中具体规则（ruleId 非空）');
    assert.ok(deny.reason && deny.reason.length > 0, 'deny 必须有 reason');

    const allow = decideCall('Read', { file_path: `${cwd}/README.md` });
    assert.equal(allow.verdict, 'allow');
    assert.ok(allow.ruleId, 'allow 必须命中具体规则（ruleId 非空）');
    assert.ok(allow.reason && allow.reason.length > 0, 'allow 必须有 reason');

    const ask = decideCall('Bash', { command: 'npm install' });
    assert.equal(ask.verdict, 'ask');
    assert.ok(ask.reason && ask.reason.length > 0, 'ask 必须有 reason（默认态也要说明）');

    const byVerdict = { allow: 0, ask: 0, deny: 0 };
    for (const sample of [
      ['Bash', { command: 'git push -f origin main' }],
      ['Read', { file_path: '~/.ssh/id_rsa' }],
      ['Write', { file_path: '~/.aws/deploy.pem' }],
      ['WebFetch', { url: 'registry.npmjs.org/react' }],
      ['Bash', { command: 'ls src/kernel' }],
      ['mcp__postgres__run_query', {}],
    ]) {
      const d = decideCall(sample[0], sample[1]);
      byVerdict[d.verdict] += 1;
      assert.ok(d.reason && d.reason.length > 0, `reason 为空：${sample[0]}`);
    }
    assert.ok(byVerdict.deny > 0 && byVerdict.allow > 0 && byVerdict.ask > 0, '补充样例三态不齐');
  });

  test('G1：十组等价写法裁决 verdict 与命中规则彼此一致，归一 canonical 相同', async () => {
    const { parsePolicy } = await import(pathToFileURL(path.join(root, 'src/policy/parse.js')).href);
    const { eventFromToolCall } = await import(pathToFileURL(path.join(root, 'src/kernel/event.js')).href);
    const { decide } = await import(pathToFileURL(path.join(root, 'src/kernel/decide.js')).href);

    const template = readTemplate();
    const policyText = template.match(/const DEFAULT_POLICY = `([\s\S]*?)`;/)[1].replace(/\\\$\{/g, '${');
    const parsed = parsePolicy(policyText);
    assert.ok(parsed.ok, `默认策略解析失败：${JSON.stringify(parsed.errors)}`);

    const cwd = 'C:/Users/ASUS/Desktop/git sample/Agent护栏/agent-guard';
    const home = 'C:/Users/ASUS';
    const results = G1_COMMANDS.map((command) => {
      const event = eventFromToolCall({ tool: 'Bash', input: { command }, cwd, home, harness: 'manual', session: 'test' });
      return decide(event, parsed.policy, { home });
    });

    assert.ok(results.every((r) => r.verdict === 'deny'), '十组等价写法必须同为 deny');
    const ruleIds = new Set(results.map((r) => r.ruleId));
    assert.equal(ruleIds.size, 1, `十组写法命中规则应一致，实际：${[...ruleIds].join(',')}`);
    assert.ok([...ruleIds][0], '命中规则 id 不能为空');
    assert.ok(results.every((r) => r.reason && r.reason.length > 0), '每条都要有 reason');

    for (const r of results) {
      const rmSegment = (r.normalized?.segments ?? []).find((seg) => /^rm\b/.test(seg));
      assert.ok(rmSegment, `缺少 rm 归一段：${r.normalized?.command}`);
      assert.match(rmSegment, /^rm -f -r \/tmp\/x$/, `canonical 不一致：${rmSegment}`);
    }
  });
} else {
  test('内核文件尚未落盘：仅结构性断言生效（此状态下不做真裁决）', () => {
    const missing = KERNEL_FILES.filter((rel) => !fs.existsSync(path.join(root, rel)));
    assert.ok(missing.length > 0, '应处于缺文件状态');
  });
}
