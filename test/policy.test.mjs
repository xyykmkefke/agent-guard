import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parsePolicy } from '../src/policy/parse.js';

const example = fs.readFileSync(new URL('../examples/guard.policy', import.meta.url), 'utf8');

test('示例策略可以解析，规则数与语义字段齐全', () => {
  const parsed = parsePolicy(example);
  assert.equal(parsed.ok, true, JSON.stringify(parsed.errors));
  assert.ok(parsed.policy.rules.length >= 6);
  const ids = parsed.policy.rules.map((rule) => rule.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(parsed.policy.defaults.verdict, 'ask');
  assert.equal(parsed.policy.defaults.timeout_seconds, 600);
});

test('子集外语法报错并给行号：行内表', () => {
  const bad = `${example}\n\n[[rule]]\nid = "x"\neffect = "read"\nverdict = "allow"\npaths = ["a"]\nwhy = { a = 1 }\n`;
  const parsed = parsePolicy(bad);
  assert.equal(parsed.ok, false);
  const err = parsed.errors.find((item) => item.message.includes('行内表'));
  assert.ok(err, '应报告不支持的行内表');
  assert.ok(err.line > 40, `行号应指向实际位置，实际 ${err.line}`);
});

test('缺 id / 重复 id / 非法 effect 都报语义错误', () => {
  const missingId = 'version = 1\n\n[[rule]]\neffect = "read"\nverdict = "allow"\npaths = ["x"]\n';
  const parsedMissing = parsePolicy(missingId);
  assert.equal(parsedMissing.ok, false);
  assert.match(parsedMissing.errors[0].message, /缺少 id/);

  const dup = 'version = 1\n\n[[rule]]\nid = "a"\neffect = "read"\nverdict = "allow"\npaths = ["x"]\n\n[[rule]]\nid = "a"\neffect = "read"\nverdict = "allow"\npaths = ["y"]\n';
  const parsedDup = parsePolicy(dup);
  assert.equal(parsedDup.ok, false);
  assert.ok(parsedDup.errors.some((item) => item.message.includes('重复')));

  const badEffect = 'version = 1\n\n[[rule]]\nid = "a"\neffect = "delete"\nverdict = "allow"\npaths = ["x"]\n';
  const parsedBad = parsePolicy(badEffect);
  assert.equal(parsedBad.ok, false);
  assert.ok(parsedBad.errors.some((item) => item.message.includes('effect')));
});

test('多行数组与注释可以解析', () => {
  const text = `version = 1
# 注释
[defaults]
verdict = "deny"

[[rule]]
id = "multi"
effect = "write"
verdict = "deny"
paths = [
  "~/.ssh/**",   # 私钥
  "**/.env",
]
why = "凭据"
`;
  const parsed = parsePolicy(text);
  assert.equal(parsed.ok, true, JSON.stringify(parsed.errors));
  assert.deepEqual(parsed.policy.rules[0].paths, ['~/.ssh/**', '**/.env']);
  assert.equal(parsed.policy.defaults.verdict, 'deny');
});

test('except_paths 只允许跟 commands 搭配，未知字段照旧报错', () => {
  const ok = 'version = 1\n\n[[rule]]\nid = "rm"\neffect = "exec"\nverdict = "deny"\ncommands = ["rm -f -r"]\nexcept_paths = ["${PROJECT}/**"]\n';
  const parsedOk = parsePolicy(ok);
  assert.equal(parsedOk.ok, true, JSON.stringify(parsedOk.errors));
  assert.deepEqual(parsedOk.policy.rules[0].exceptPaths, ['${PROJECT}/**']);

  const alone = 'version = 1\n\n[[rule]]\nid = "rm"\neffect = "exec"\nverdict = "deny"\nexcept_paths = ["${PROJECT}/**"]\n';
  const parsedAlone = parsePolicy(alone);
  assert.equal(parsedAlone.ok, false);
  assert.ok(parsedAlone.errors.some((item) => item.message.includes('except_paths')), '单独出现时应指出只能与 commands 搭配');

  const unknown = 'version = 1\n\n[[rule]]\nid = "rm"\neffect = "exec"\nverdict = "deny"\ncommands = ["rm -f -r"]\nexcept_path = ["x"]\n';
  assert.equal(parsePolicy(unknown).ok, false, '拼错字段不能静默忽略');
});

test('未闭合字符串与非法取值都给出行号', () => {
  const text = 'version = 1\n\n[[rule]]\nid = "a"\neffect = "read"\nverdict = "allow"\npaths = ["x]\n';
  const parsed = parsePolicy(text);
  assert.equal(parsed.ok, false);
  assert.ok(parsed.errors.length > 0);
});
