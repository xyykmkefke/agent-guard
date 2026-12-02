// 打包与入口：保证「npm 装完就能用」这条路不是想象出来的。
// 真发 npm 需要账号，这里验证到「tarball 里该有的都在、入口能跑、测试进不了包」为止。

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const entry = path.join(root, 'tools', 'cli-entry.mjs');

test('package.json：可发布、两个 bin 都指向真实文件、files 覆盖运行所需', () => {
  assert.equal(pkg.private, false, 'private=true 会让 npm publish 直接拒绝');
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/, '版本号要是合法 semver');
  assert.equal(pkg.bin['agent-guard'], './tools/cli-entry.mjs');
  for (const [name, rel] of Object.entries(pkg.bin)) {
    const file = path.join(root, rel.replace(/^\.\//, ''));
    assert.ok(fs.existsSync(file), `bin ${name} 指向的文件不存在：${rel}`);
    const head = fs.readFileSync(file, 'utf8').split('\n')[0];
    assert.ok(head.startsWith('#!'), `bin ${name} 缺少 shebang`);
  }
  for (const required of ['src', 'dist', 'web/bridge.js', 'examples', 'tools', 'schema']) {
    assert.ok(pkg.files.includes(required), `files 白名单缺 ${required}`);
  }
});

test('统一入口能跑：--help 退出 0，未知子命令透传给 guard CLI 而不是崩', () => {
  const help = spawnSync(process.execPath, [entry, '--help'], { encoding: 'utf8' });
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /agent-guard setup/);
  assert.match(help.stdout, /agent-guard editor/);

  const bad = spawnSync(process.execPath, [entry, 'definitely-not-a-command'], { encoding: 'utf8' });
  assert.ok(bad.stderr.includes('未知') || bad.stdout.includes('未知'), '未知子命令应给出人话提示');
  assert.notEqual(bad.status, 0, '未知子命令不能假装成功');

  // 装完第一件事往往是 `agent-guard --version`，不能落进「未知子命令」。
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  for (const flag of ['--version', '-v', 'version']) {
    const v = spawnSync(process.execPath, [entry, flag], { encoding: 'utf8' });
    assert.equal(v.status, 0, v.stderr);
    assert.equal(v.stdout.trim(), pkg.version, `${flag} 应打印 package.json 的版本`);
  }
});

test('bin 是符号链接时也要真的跑起来（npm 全局安装在 POSIX 上就是软链）', (t) => {
  if (process.platform === 'win32') return t.skip('Windows 装出的是 .cmd shim，不复现软链场景');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-binlink-'));
  const link = path.join(dir, 'guard');
  fs.symlinkSync(path.join(root, 'src', 'cli.js'), link);
  const result = spawnSync(process.execPath, [link, '--version'], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  // 以前这里 stdout 是空的、退出码还是 0：argm[1] 是链接路径，比不过 import.meta.url 的真实路径，main 根本没跑。
  assert.equal(result.stdout.trim(), pkg.version, '软链入口不能静默什么都不做');
});

test('装成包之后提示语换成 agent-guard，而不是仓库里才有的 npm run', async () => {
  const { isInstalledLayout, commandHints } = await import(pathToFileURL(path.join(root, 'tools', 'setup.mjs')).href);
  assert.equal(isInstalledLayout('C:/x/node_modules/agent-guard'), true);
  assert.equal(isInstalledLayout('C:/x/agent-guard'), false);
  assert.equal(commandHints(true).editor, 'agent-guard editor');
  assert.equal(commandHints(true).check, 'agent-guard check');
  assert.equal(commandHints(true).uninstall, 'agent-guard setup --uninstall');
  assert.equal(commandHints(false).check, 'npm run guard -- check');
});

test('npm pack 的产物清单：含运行所需、不含测试与临时文件', () => {
  const pack = spawnSync('npm', ['pack', '--dry-run', '--json'], { cwd: root, encoding: 'utf8', shell: true });
  assert.equal(pack.status, 0, `${pack.stdout}\n${pack.stderr}`);
  const info = JSON.parse(pack.stdout.trim())[0];
  const paths = info.files.map((file) => file.path.replace(/\\/g, '/'));

  for (const required of [
    'dist/guard-editor.html',
    'tools/cli-entry.mjs',
    'tools/setup.mjs',
    'tools/editor-server.mjs',
    'tools/build-editor.mjs',
    'web/bridge.js',
    'examples/guard.policy',
    'src/cli.js',
  ]) {
    assert.ok(paths.includes(required), `包里缺 ${required}`);
  }
  const leaked = paths.filter((file) => /^test\//.test(file) || /\.(png|tgz)$/.test(file));
  assert.deepEqual(leaked, [], `测试或临时文件不该进包：${leaked.join(', ')}`);
  assert.ok(info.size < 200 * 1024, `包体 ${info.size} 字节，偏大`);
});
