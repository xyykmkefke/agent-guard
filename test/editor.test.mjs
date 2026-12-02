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

// 默认策略不再手抄在模板里，模板只留注入点；真源是 examples/guard.policy。
function defaultPolicyText() {
  const policyPath = path.join(root, 'examples', 'guard.policy');
  assert.ok(fs.existsSync(policyPath), `缺少默认策略：${policyPath}`);
  return fs.readFileSync(policyPath, 'utf8');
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

test('目录权限矩阵面板：表格骨架、三态循环控件、写入按钮齐全', () => {
  const text = readTemplate();
  assert.ok(text.includes('id="matrix-pane"') || text.includes('class="pane matrix-pane"'), '模板缺少矩阵面板容器');
  assert.ok(text.includes('id="matrix-body"'), '矩阵缺少表格体 #matrix-body');
  assert.ok(text.includes('id="btn-matrix-apply"'), '矩阵缺少「应用到策略并模拟」按钮');
  assert.ok(text.includes('id="btn-matrix-revert"'), '矩阵缺少撤销按钮');
  assert.ok(text.includes('id="btn-matrix-reload"'), '矩阵缺少从策略重读按钮');
  assert.ok(text.includes('id="matrix-snippet"'), '矩阵缺少规则预览区');
  for (const state of ['allow', 'ask', 'deny']) {
    assert.ok(text.includes(`data-state="${state}"`), `模板缺少状态 ${state} 的样式挂钩`);
  }
  assert.ok(text.includes('class="matrix-cell'), '矩阵单元格应由 button.matrix-cell 渲染');
  assert.ok(text.includes('Matrix.impactCounts(impactEvents()'), '影响统计必须先经 buildEvent 把样例转成事件，否则内置样例永远统计为 0');
  assert.ok(text.includes('function impactEvents()'), '模板缺少 impactEvents 辅助函数');
  assert.ok(text.includes('<!--__KERNEL__-->'), '占位符不应被改动');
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
    assert.ok(sandbox.GuardMatrix, 'globalThis.GuardMatrix 未挂载');
    for (const name of ['MATRIX_ROWS', 'readStates', 'changedCells', 'blocksFor', 'mergeRules', 'impactCounts']) {
      assert.ok(sandbox.GuardMatrix[name] !== undefined, `GuardMatrix.${name} 未导出`);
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

  test('dist 注入的默认策略与 examples/guard.policy 完全一致（不许各写一份）', () => {
    const html = fs.readFileSync(distPath, 'utf8');
    const match = html.match(/globalThis\.__GUARD_DEFAULT_POLICY__ = (".*?");\n/s);
    assert.ok(match, 'dist 里没找到注入的默认策略');
    const injected = JSON.parse(match[1]);
    assert.equal(injected, defaultPolicyText(), '页面草案与 setup 写下去的草案必须逐字一致');
  });

  test('三态真裁决：deny / ask / allow 各至少一条，ruleId 与 reason 有效', async () => {
    const { parsePolicy } = await import(pathToFileURL(path.join(root, 'src/policy/parse.js')).href);
    const { eventFromToolCall } = await import(pathToFileURL(path.join(root, 'src/kernel/event.js')).href);
    const { decide } = await import(pathToFileURL(path.join(root, 'src/kernel/decide.js')).href);

    const template = readTemplate();
    assert.ok(template.includes('globalThis.__GUARD_DEFAULT_POLICY__'), '模板应从注入点取默认策略，而不是手抄一份');
    assert.ok(template.includes('const DEFAULT_POLICY = globalThis.__GUARD_DEFAULT_POLICY__'), '模板缺少 DEFAULT_POLICY 注入');
    const policyText = defaultPolicyText();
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

  test('矩阵行清单：覆盖项目根/凭据/.env/兜底，且兜底行排在最后（统计取第一个命中行）', async () => {
    const Matrix = await import(pathToFileURL(path.join(root, 'web', 'matrix.js')).href);
    const ids = Matrix.MATRIX_ROWS.map((row) => row.id);
    for (const id of ['project', 'dotenv', 'ssh', 'cloud', 'desktop', 'downloads', 'temp', 'other']) {
      assert.ok(ids.includes(id), `矩阵缺少目录行：${id}`);
    }
    assert.equal(ids[ids.length - 1], 'other', '兜底行必须排最后，否则会吃掉其他行的影响统计');
    assert.equal(Matrix.MATRIX_ROWS[Matrix.MATRIX_ROWS.length - 1].glob, '**', '兜底行 glob 应为 **');
    for (const row of Matrix.MATRIX_ROWS) {
      assert.ok(row.label && row.glob && row.probe, `行 ${row.id} 缺少 label / glob / probe`);
    }
    assert.deepEqual(Matrix.MATRIX_STATES, ['allow', 'ask', 'deny'], '三态顺序决定点击循环');
  });

  test('矩阵初始状态来自当前策略的真实裁决，不是写死的默认值', async () => {
    const { parsePolicy } = await import(pathToFileURL(path.join(root, 'src/policy/parse.js')).href);
    const { matchPath } = await import(pathToFileURL(path.join(root, 'src/kernel/glob.js')).href);
    const { decide } = await import(pathToFileURL(path.join(root, 'src/kernel/decide.js')).href);
    const Matrix = await import(pathToFileURL(path.join(root, 'web', 'matrix.js')).href);

    const policyText = defaultPolicyText();
    const parsed = parsePolicy(policyText);
    assert.ok(parsed.ok, `默认策略解析失败：${JSON.stringify(parsed.errors)}`);

    const ctx = { project: 'C:/Users/ASUS/Desktop/git sample/Agent护栏/agent-guard', home: 'C:/Users/ASUS' };
    const states = Matrix.readStates(parsed.policy, ctx, { decide, matchPath });
    const state = (id) => states.find((item) => item.id === id);

    assert.deepEqual([state('project').read, state('project').write], ['allow', 'allow'], '项目根默认读写都放行');
    assert.equal(state('ssh').write, 'deny', 'SSH 目录写入应被 secret-write 拒绝');
    assert.equal(state('dotenv').read, 'deny', '.env 读取应被 secret-read 拒绝');
    assert.equal(state('cloud').read, 'deny', '云凭据读取应被拒绝');
    assert.equal(state('desktop').write, 'ask', '桌面写入走 outside-repo-write 的 ask');
  });

  test('矩阵→策略：生成的规则可解析，合并后状态生效，重复合并幂等', async () => {
    const { parsePolicy } = await import(pathToFileURL(path.join(root, 'src/policy/parse.js')).href);
    const { matchPath } = await import(pathToFileURL(path.join(root, 'src/kernel/glob.js')).href);
    const { decide } = await import(pathToFileURL(path.join(root, 'src/kernel/decide.js')).href);
    const Matrix = await import(pathToFileURL(path.join(root, 'web', 'matrix.js')).href);

    const policyText = defaultPolicyText();
    const ctx = { project: 'C:/Users/ASUS/Desktop/git sample/Agent护栏/agent-guard', home: 'C:/Users/ASUS' };
    const kernel = { decide, matchPath };

    const row = Matrix.rowById('desktop');
    const single = parsePolicy(`version = 1\n\n[defaults]\nverdict = "ask"\n\n${Matrix.policyBlock(row, 'write', 'allow')}\n`);
    assert.ok(single.ok, `矩阵生成的规则块本身必须可解析：${JSON.stringify(single.errors)}`);
    assert.equal(single.policy.rules[0].id, 'matrix-desktop-write', '规则 id 应可预测，便于同 id 覆盖');
    assert.equal(single.policy.rules[0].effect, 'write');
    assert.equal(single.policy.rules[0].paths[0], '~/Desktop/**');

    const changed = [
      { id: 'desktop', effect: 'write', from: 'ask', to: 'allow' },
      { id: 'project', effect: 'read', from: 'allow', to: 'ask' },
    ];
    const blocks = Matrix.blocksFor(changed);
    assert.equal(blocks.length, 2);

    const merged = Matrix.mergeRules(policyText, blocks);
    assert.equal(merged.added, 2, '新 id 应追加');
    assert.equal(merged.replaced, 0);
    const parsedMerged = parsePolicy(merged.text);
    assert.ok(parsedMerged.ok, `合并后策略必须可解析：${JSON.stringify(parsedMerged.errors)}`);

    const after = Matrix.readStates(parsedMerged.policy, ctx, kernel);
    assert.equal(after.find((item) => item.id === 'desktop').write, 'allow', '桌面写入应变为 allow');
    assert.equal(after.find((item) => item.id === 'project').read, 'ask', '项目根读取应变为 ask');

    const again = Matrix.mergeRules(merged.text, blocks);
    assert.equal(again.added, 0, '重复合并不应重复追加');
    assert.equal(again.replaced, 2, '同 id 应整块替换');
    assert.equal(again.text, merged.text, '重复合并结果应完全一致（幂等，不制造 diff 噪声）');
  });

  test('影响统计按「第一个命中的行」计数，兜底行不会把所有样例都吞掉', async () => {
    const { matchPath } = await import(pathToFileURL(path.join(root, 'src/kernel/glob.js')).href);
    const Matrix = await import(pathToFileURL(path.join(root, 'web', 'matrix.js')).href);
    const ctx = { project: 'C:/Users/ASUS/Desktop/git sample/Agent护栏/agent-guard', home: 'C:/Users/ASUS' };

    const counts = Matrix.impactCounts([
      { event: { kind: 'read', paths: [`${ctx.project}/README.md`] } },
      { event: { kind: 'read', paths: [`${ctx.project}/src/a.js`] } },
      { event: { kind: 'write', paths: ['~/Desktop/notes.txt'] } },
      { event: { kind: 'read', paths: ['~/.ssh/id_rsa'] } },
      { event: { kind: 'exec', paths: [], command: 'rm -rf /tmp/x' } },
    ], ctx, { matchPath });

    assert.equal(counts.get('project').read, 2, '项目根两条读');
    assert.equal(counts.get('desktop').write, 1, '桌面一条写');
    assert.equal(counts.get('ssh').read, 1, 'SSH 一条读');
    assert.equal(counts.get('other').read + counts.get('other').write, 0, '兜底行不该再重复计入已归行的样例');
    assert.equal(counts.get('dotenv').read, 0);
  });

  test('重叠行必须可见：桌面包含项目根，兜底行覆盖全部，且 deny 会连带一票否决', async () => {
    const { parsePolicy } = await import(pathToFileURL(path.join(root, 'src/policy/parse.js')).href);
    const { matchPath } = await import(pathToFileURL(path.join(root, 'src/kernel/glob.js')).href);
    const { decide } = await import(pathToFileURL(path.join(root, 'src/kernel/decide.js')).href);
    const Matrix = await import(pathToFileURL(path.join(root, 'web', 'matrix.js')).href);

    const ctx = { project: 'C:/Users/ASUS/Desktop/git sample/Agent护栏/agent-guard', home: 'C:/Users/ASUS' };
    const kernel = { decide, matchPath };

    const desktop = Matrix.rowById('desktop');
    const project = Matrix.rowById('project');
    const other = Matrix.rowById('other');

    const desktopOverlaps = Matrix.overlapRows(desktop, ctx, kernel).map((row) => row.id);
    assert.ok(desktopOverlaps.includes('project'), '桌面这一行天然包含项目根（项目就建在桌面上），必须显式提示');
    const projectOverlaps = Matrix.overlapRows(project, ctx, kernel).map((row) => row.id);
    assert.deepEqual(projectOverlaps, ['dotenv'], '项目根包含 .env 这一行（.env 就在项目里），但压不到桌面');
    assert.ok(!projectOverlaps.includes('desktop'), '项目根不该反过来覆盖桌面');
    assert.equal(
      Matrix.overlapRows(other, ctx, kernel).length,
      Matrix.MATRIX_ROWS.length - 1,
      '兜底行覆盖其余所有行，界面必须提示「改兜底等于全局生效」',
    );

    // 重叠 + deny 一票否决：给桌面设禁止，项目文件也跟着禁止——这不是 bug，是事实，界面必须让它显形。
    const policyText = defaultPolicyText();
    const merged = Matrix.mergeRules(policyText, Matrix.blocksFor([{ id: 'desktop', effect: 'write', from: 'ask', to: 'deny' }]));
    const parsed = parsePolicy(merged.text);
    assert.ok(parsed.ok, JSON.stringify(parsed.errors));
    const states = Matrix.readStates(parsed.policy, ctx, kernel);
    assert.equal(states.find((item) => item.id === 'project').write, 'deny', '桌面写禁止必须连带把项目根写变成禁止');
    assert.equal(states.find((item) => item.id === 'project').read, 'allow', '读不受影响：这一条只写了 write');
  });

  test('G1：十组等价写法裁决 verdict 与命中规则彼此一致，归一 canonical 相同', async () => {
    const { parsePolicy } = await import(pathToFileURL(path.join(root, 'src/policy/parse.js')).href);
    const { eventFromToolCall } = await import(pathToFileURL(path.join(root, 'src/kernel/event.js')).href);
    const { decide } = await import(pathToFileURL(path.join(root, 'src/kernel/decide.js')).href);

    const template = readTemplate();
    const policyText = defaultPolicyText();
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

test('编辑器提供「下载策略文件」入口，且产物仍零外部请求', () => {
  const template = fs.readFileSync(path.join(root, 'web', 'editor.template.html'), 'utf8');
  assert.ok(template.includes('id="btn-download-policy"'), '模板应有下载按钮');
  assert.ok(template.includes('new Blob('), '下载走 Blob + createObjectURL，file:// 下可用');
  assert.ok(template.includes("link.download = 'guard.policy'"), '下载文件名固定为 guard.policy，方便直接覆盖 ~/.guard/');
  if (!fs.existsSync(distPath)) return;
  const dist = fs.readFileSync(distPath, 'utf8');
  assert.ok(dist.includes('btn-download-policy') && dist.includes('new Blob('), 'dist 必须内联下载逻辑');
  for (const marker of ['http://', 'https://', '<script src=']) {
    assert.ok(!dist.includes(marker), `dist 不应出现外部引用：${marker}`);
  }
});

