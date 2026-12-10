import test from 'node:test';
import assert from 'node:assert/strict';
import { parsePolicy } from '../src/policy/parse.js';
import { decide } from '../src/kernel/decide.js';
import { eventFromToolCall } from '../src/kernel/event.js';

const HOME = 'C:/home';
const CWD = 'C:/work/project';

// 方向探针：write 规则给 ask、read 规则给 allow；同分时 ask 优先。
// 命令若判 write 就命中 write-probe，判 read 则命中 read-probe。
const probePolicy = parsePolicy(`version = 1
[defaults]
verdict = "deny"

[[rule]]
id = "write-probe"
effect = "write"
verdict = "ask"
paths = ["**"]

[[rule]]
id = "read-probe"
effect = "read"
verdict = "allow"
paths = ["**"]
`).policy;

function judge(command) {
  const event = eventFromToolCall({ tool: 'Bash', input: { command }, cwd: CWD, home: HOME, harness: 'manual' });
  return decide(event, probePolicy, { home: HOME });
}

test('写方向 1：sed -i / --in-place 判 write', () => {
  for (const command of ["sed -i 's/a/b/' ./f.txt", 'sed --in-place -e "s/a/b/" ./f.txt']) {
    assert.equal(judge(command).ruleId, 'write-probe', command);
  }
});

test('写方向 2：perl -i / -pi 判 write', () => {
  for (const command of ["perl -i -pe 's/a/b/' ./f.txt", "perl -pi -e 's/a/b/' ./f.txt"]) {
    assert.equal(judge(command).ruleId, 'write-probe', command);
  }
});

test('写方向 3：find -delete / -exec / -execdir / -ok 判 write', () => {
  const commands = [
    "find ./src -name '*.tmp' -delete",
    "find ./src -name '*.js' -exec sed -i 's/a/b/' {} +",
    "find ./src -name '*.tmp' -execdir rm -rf {} +",
    "find ./src -name '*.tmp' -ok rm {} \\;",
  ];
  for (const command of commands) {
    assert.equal(judge(command).ruleId, 'write-probe', command);
  }
});

test('写方向 4：git clean / restore / checkout -- / patch / rsync 判 write', () => {
  const commands = [
    'git clean -fd ./build',
    'git restore ./f.txt',
    'git checkout -- ./f.txt',
    'patch -p1 < ./x.diff',
    'rsync -a ./src/ ./dst/',
  ];
  for (const command of commands) {
    assert.equal(judge(command).ruleId, 'write-probe', command);
  }
});

test('读方向 1：git status 判 read', () => {
  assert.equal(judge('git status -- ./f.txt').ruleId, 'read-probe');
});

test('读方向 2：sed -n 打印判 read', () => {
  for (const command of ['sed -n p ./f.txt', "sed -n '1,2p' ./f.txt"]) {
    assert.equal(judge(command).ruleId, 'read-probe', command);
  }
});

test('读方向 3：find -name 判 read', () => {
  assert.equal(judge("find ./src -name '*.js'").ruleId, 'read-probe');
});

test('读方向 4：git diff / git log 判 read', () => {
  for (const command of ['git diff -- ./f.txt', 'git log -- ./f.txt']) {
    assert.equal(judge(command).ruleId, 'read-probe', command);
  }
});