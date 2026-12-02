// 判断「当前文件是不是被当成脚本直接跑的」。
//
// 为什么不能只比 path.resolve(argv[1]) 与 fileURLToPath(import.meta.url)：
// npm 全局安装时 POSIX 上的 bin 是指向源码的符号链接（/usr/local/bin/guard → …/src/cli.js），
// argv[1] 是链接路径、import.meta.url 是真实路径，两者不等 —— 结果就是命令静悄悄什么都不做、退出 0。
// 所以两边都先取 realpath 再比；取不到时退回普通 resolve。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function realOrPlain(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

export function isDirectRun(moduleUrl, argv = process.argv) {
  if (!argv || !argv[1]) return false;
  const self = fileURLToPath(moduleUrl);
  return realOrPlain(argv[1]) === realOrPlain(self);
}
