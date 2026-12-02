// 「命令 / 网络 / 环境变量」预设：既要生成合法策略，也要真被内核认账（否则界面点了没用）。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parsePolicy } from '../src/policy/parse.js';
import { decide } from '../src/kernel/decide.js';
import { eventFromToolCall } from '../src/kernel/event.js';
import * as Matrix from '../web/matrix.js';
import * as Presets from '../web/presets.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const basePolicy = fs.readFileSync(path.join(root, 'examples', 'guard.policy'), 'utf8');
const HOME = 'C:/Users/tester';
const CWD = 'C:/Users/tester/project';

function judge(policyText, call) {
  const parsed = parsePolicy(policyText);
  assert.equal(parsed.ok, true, JSON.stringify(parsed.errors));
  const event = eventFromToolCall({ cwd: CWD, home: HOME, session: 'test', ...call });
  return decide(event, parsed.policy, { home: HOME });
}

const apply = (text, states) => Presets.applyStates(text, states, Matrix, parsePolicy);

test('每条预设生成的规则都能被策略解析器接受', () => {
  for (const item of Presets.PRESET_ITEMS) {
    for (const state of ['allow', 'ask', 'deny']) {
      const block = Presets.presetBlock(item, state);
      assert.ok(block, `${item.id} 的 ${state} 应生成规则块`);
      const parsed = parsePolicy(Matrix.mergeRules(basePolicy, [{ id: Presets.presetRuleId(item), text: block }]).text);
      assert.equal(parsed.ok, true, `${item.id}/${state} 解析失败：${JSON.stringify(parsed.errors)}`);
      const rule = parsed.policy.rules.find((candidate) => candidate.id === Presets.presetRuleId(item));
      assert.ok(rule, `${item.id} 的规则没进策略`);
      assert.equal(rule.verdict, state);
      assert.equal(rule.effect, item.effect);
    }
    assert.equal(Presets.presetBlock(item, 'default'), null, '默认态不该生成规则');
  }
});

test('命令预设真的命中内核：工作区外 rm -rf / 强推 / 关机', () => {
  const text = apply(basePolicy, { 'rm-recursive': 'deny', 'git-force': 'deny', 'shutdown-format': 'deny' }).text;

  const outside = judge(text, { tool: 'Bash', input: { command: 'rm -rf C:/Users/tester/Desktop/old-build' } });
  assert.equal(outside.verdict, 'deny');
  assert.ok(['preset-rm-recursive', 'danger-exec'].includes(outside.ruleId), `工作区外应拒：${outside.ruleId}`);

  // 工作区内部的 rm -rf 不算「危险命令」，但也不静默放行——落到默认 ask
  const inside = judge(text, { tool: 'Bash', input: { command: 'rm -rf build' } });
  assert.equal(inside.verdict, 'ask', 'except_paths 生效后，项目内清理由默认态兜住');
  assert.notEqual(inside.ruleId, 'preset-rm-recursive');

  const force = judge(text, { tool: 'Bash', input: { command: 'git push -f origin main' } });
  assert.equal(force.verdict, 'deny');
  assert.ok(['preset-git-force', 'danger-exec'].includes(force.ruleId), 'deny 已由草案的 danger-exec 覆盖，不该重复写');

  const shut = judge(text, { tool: 'Bash', input: { command: 'shutdown /s /t 0' } });
  assert.equal(shut.verdict, 'deny');
  assert.ok(['preset-shutdown-format', 'danger-exec'].includes(shut.ruleId), `关机命令应被拒：${shut.ruleId}`);

  const plain = judge(text, { tool: 'Bash', input: { command: 'git status' } });
  assert.equal(plain.ruleId, 'read-only-exec', '无关命令不受影响');
});

test('包装器会被剥掉：sudo rm -rf 归一到 rm -rf 再命中，规则看不到 sudo', () => {
  const text = apply(basePolicy, { 'rm-recursive': 'deny' }).text;
  const sudoRm = judge(text, { tool: 'Bash', input: { command: 'sudo rm -rf /var/log/app' } });
  assert.equal(sudoRm.verdict, 'deny');
  assert.ok(['preset-rm-recursive', 'danger-exec'].includes(sudoRm.ruleId));
  const normalized = sudoRm.normalized.segments.join(' | ');
  assert.ok(!normalized.includes('sudo'), `归一段里不该留 sudo：${normalized}`);
});

test('网络预设：其余外网访问被挂起；白名单在已有等价规则时不重复写', () => {
  const on = apply(basePolicy, { 'net-trusted': 'allow', 'net-ask': 'ask' });
  assert.equal(on.text.includes('preset-net-trusted'), false, '默认草案已有等价 net-allow，不该写第二份');
  assert.ok(on.text.includes('preset-net-ask'), '没有等价规则的那条要写进去');

  const npm = judge(on.text, { tool: 'WebFetch', input: { url: 'https://registry.npmjs.org/left-pad' } });
  assert.equal(npm.verdict, 'allow');

  const other = judge(on.text, { tool: 'WebFetch', input: { url: 'https://example.com/data.json' } });
  assert.equal(other.verdict, 'ask');
  assert.equal(other.ruleId, 'preset-net-ask');

  const off = apply(basePolicy, { 'net-trusted': 'default', 'net-ask': 'default' }).text;
  assert.equal(off.includes('preset-net-'), false);
  const npmWithout = judge(off, { tool: 'WebFetch', input: { url: 'https://registry.npmjs.org/left-pad' } });
  assert.equal(npmWithout.ruleId, 'net-allow', '关掉预设后仍由草案自带的 net-allow 放行——这正是面板要标「已有等价规则」的原因');
});

test('等价规则提示：告诉界面哪条预设已被别的规则覆盖', () => {
  const notes = Presets.equivalentRules(parsePolicy(basePolicy).policy);
  assert.equal(notes['net-trusted']?.ruleId, 'net-allow');
  assert.equal(notes['net-trusted']?.verdict, 'allow');
  assert.equal(notes['rm-recursive']?.ruleId, 'danger-exec', '草案的 danger-exec 已经覆盖任意平台的重删');
  assert.equal(notes['git-force']?.ruleId, 'danger-exec');
  assert.equal(notes['net-ask'], undefined, '草案里没有覆盖任意域名的规则');
});

test('默认草案把凭据变量预设显式写成「需审批」：面板读回 ask，不是「没配」', () => {
  const parsed = parsePolicy(basePolicy).policy;
  assert.equal(Presets.statesFromPolicy(parsed)['env-secrets'], 'ask');
  assert.equal(Presets.equivalentRules(parsed)['env-secrets'], undefined, '同 id 不算「被别的规则覆盖」');
});

test('环境变量预设：printenv 与 echo $K 都按变量名命中（值看不见，但名字在命令行上）', () => {
  const text = apply(basePolicy, { 'env-secrets': 'deny' }).text;

  const explicit = judge(text, { tool: 'Bash', input: { command: 'printenv GITHUB_TOKEN' } });
  assert.equal(explicit.verdict, 'deny');
  assert.equal(explicit.ruleId, 'preset-env-secrets');

  const indirect = judge(text, { tool: 'Bash', input: { command: 'echo $GITHUB_TOKEN' } });
  assert.equal(indirect.verdict, 'deny', 'shell 展开的值看不见，但变量名写在命令里，照样算显式读凭据');
  assert.equal(indirect.ruleId, 'preset-env-secrets');

  const envTool = judge(text, { tool: 'printenv', input: { keys: ['OPENAI_API_KEY'] } });
  assert.equal(envTool.verdict, 'deny');
  assert.equal(envTool.ruleId, 'preset-env-secrets');
});

test('statesFromPolicy 读回状态；apply 幂等且能从默认态删除，删多少报多少', () => {
  const once = apply(basePolicy, { 'shutdown-format': 'deny' });
  assert.equal(once.removed, 0, '没有可删的规则时报 0，不能把「默认态数量」当成删除数');
  const states = Presets.statesFromPolicy(parsePolicy(once.text).policy);
  assert.equal(states['shutdown-format'], 'deny');
  assert.equal(states['rm-recursive'], 'default');

  const twice = apply(once.text, { 'shutdown-format': 'deny' });
  assert.equal(twice.added, 0);
  assert.equal(twice.replaced, 1);
  assert.equal(twice.text, once.text, '重复应用不该产生 diff');

  const removed = apply(once.text, { 'shutdown-format': 'default' });
  assert.equal(removed.removed, 1, '真删掉一条就报 1');
  assert.equal(removed.text.includes('preset-shutdown-format'), false);
  assert.equal(parsePolicy(removed.text).ok, true, '删除后仍是合法策略');
});

test('预览只包含非默认态，状态标签齐全', () => {
  const preview = Presets.presetPreview({ 'rm-recursive': 'deny', 'net-ask': 'ask' });
  assert.ok(preview.includes('preset-rm-recursive'));
  assert.ok(preview.includes('preset-net-ask'));
  assert.ok(!preview.includes('preset-net-trusted'), '默认态不进预览');
  for (const state of Presets.PRESET_STATES) {
    assert.ok(Presets.PRESET_STATE_LABELS[state], `${state} 缺少中文标签`);
  }
});

test('构建产物注册了预设模块，界面才拿得到 GuardPresets', () => {
  const distPath = path.join(root, 'dist', 'guard-editor.html');
  // editor.test 里「真构建」会先删 dist 再重建，两个测试文件并行跑时会撞上；这里容忍它暂时不在。
  if (!fs.existsSync(distPath)) return;
  const dist = fs.readFileSync(distPath, 'utf8');
  assert.ok(dist.includes('globalThis.GuardPresets'), 'dist 应挂 GuardPresets');
  assert.ok(dist.includes('rm-recursive'), 'dist 应包含预设条目 id');
  assert.ok(dist.includes('printenv'), 'dist 应带上环境变量的显式读取说明');
});

test('自定义规则：三种类型都能生成合法策略，域名会被收敛，重复会被拦住', () => {
  const start = parsePolicy(basePolicy).policy;

  const cmd = Presets.customBlock({ type: 'exec', value: '  curl  ', verdict: 'deny' }, Presets.nextCustomId(start, 'exec'));
  const net = Presets.customBlock({ type: 'net', value: 'https://Tracker.Example.com/x?a=1', verdict: 'ask' }, Presets.nextCustomId({ rules: [...start.rules, { id: cmd && 'custom-exec-1' }] }, 'net'));
  const env = Presets.customBlock({ type: 'env', value: 'CI_DEPLOY_TOKEN', verdict: 'allow' }, 'custom-env-1');
  assert.ok(cmd.includes('commands = ["curl"]'), '命令类型要写进 commands，多余空白被压掉');
  assert.ok(net.includes('domains = ["tracker.example.com"]'), '域名要去协议/路径并转小写');
  assert.ok(env.includes('env = ["CI_DEPLOY_TOKEN"]'));

  const text = `${basePolicy}\n${cmd}\n${net}\n${env}\n`;
  const parsed = parsePolicy(text);
  assert.equal(parsed.ok, true, JSON.stringify(parsed.errors));

  const curl = judge(text, { tool: 'Bash', input: { command: 'curl https://example.com' } });
  assert.equal(curl.verdict, 'deny');
  assert.equal(curl.ruleId, 'custom-exec-1');

  const netHit = judge(text, { tool: 'WebFetch', input: { url: 'https://tracker.example.com/x' } });
  assert.equal(netHit.verdict, 'ask');
  assert.equal(netHit.ruleId, 'custom-net-1');

  const envHit = judge(text, { tool: 'Bash', input: { command: 'printenv CI_DEPLOY_TOKEN' } });
  assert.equal(envHit.verdict, 'allow');

  const readBack = Presets.customRules(parsed.policy);
  assert.equal(readBack.length, 3);
  assert.deepEqual(readBack.map((rule) => rule.value), ['curl', 'tracker.example.com', 'CI_DEPLOY_TOKEN']);

  assert.equal(Presets.findDuplicate(parsed.policy, { type: 'exec', value: 'curl', verdict: 'deny' }), 'custom-exec-1');
  assert.equal(Presets.findDuplicate(parsed.policy, { type: 'exec', value: 'curl', verdict: 'allow' }), null, '同一命令但裁决不同不算重复');

  const afterRemove = Presets.removeRules(text, ['custom-net-1'], Matrix);
  assert.equal(afterRemove.removed, 1);
  assert.equal(afterRemove.text.includes('custom-net-1'), false);
  assert.equal(parsePolicy(afterRemove.text).ok, true);
});

test('自定义规则 id 按类型递增，不会覆盖已有的', () => {
  const policy = { rules: [{ id: 'custom-exec-1' }, { id: 'custom-exec-3' }, { id: 'custom-net-2' }] };
  assert.equal(Presets.nextCustomId(policy, 'exec'), 'custom-exec-4');
  assert.equal(Presets.nextCustomId(policy, 'net'), 'custom-net-3');
  assert.equal(Presets.nextCustomId(policy, 'env'), 'custom-env-1');
});
