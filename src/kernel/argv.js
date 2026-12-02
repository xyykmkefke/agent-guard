// 命令归一：把同一件事的不同写法收敛成同一个 canonical，并抽出可复查的路径参数。

const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'pwsh', 'powershell', 'cmd', 'cmd.exe', 'bash.exe']);

const SHELL_EXEC_FLAGS = new Set(['-c', '/c', '-command', '-cmd', '/k']);

// 删除类命令：参数里没写分隔符的裸名（`rm -rf build`）也算路径参数。
const RM_LIKE = new Set(['rm', 'rmdir', 'del', 'erase', 'rd', 'remove-item', 'ri']);

// Windows 的删除动词归一成 rm：同一条 `rm -f -r` 规则要能管住它们。
const DELETE_VERBS = new Map([
  ['rmdir', 'rm'], ['del', 'rm'], ['erase', 'rm'], ['rd', 'rm'],
  ['remove-item', 'rm'], ['ri', 'rm'],
]);

const DELETE_FLAG_ALIASES = {
  '-force': '-f', '-recurse': '-r', '/s': '-r', '/q': '-f', '/f': '-f',
};

// 这些命令的 `/x` 是开关，不是路径（cmd 风格）。
const MSDOS_FLAG_PROGS = new Set(['cmd', 'powershell', 'pwsh', 'rd', 'del', 'erase', 'rmdir', 'remove-item', 'ri']);

// 包装器：真实命令藏在它们后面。不剥掉，`sudo rm -rf /` 就落不到 rm 的规则上（漏拦）。
const WRAPPERS = new Set([
  'sudo', 'doas', 'env', 'nohup', 'time', 'command', 'exec',
  'xargs', 'timeout', 'nice', 'ionice', 'stdbuf', 'setsid', 'busybox',
]);

// 这些包装器的选项会「吃掉」后面一个 token（如 sudo -u root、xargs -I {}、timeout -s KILL）
const WRAPPER_VALUE_FLAGS = new Map([
  ['sudo', ['-u', '-g', '-p', '-h', '-r', '-t', '-C', '-T', '-U', '-D', '-R']],
  ['doas', ['-u']],
  ['xargs', ['-I', '-n', '-P', '-d', '-L', '-s', '-E', '-a', '-i']],
  ['timeout', ['-s', '-k']],
  ['nice', ['-n']],
  ['ionice', ['-c', '-n', '-p']],
  ['time', ['-f', '-o']],
  ['stdbuf', ['-i', '-o', '-e']],
  ['exec', ['-a']],
]);

const FLAG_ALIASES = {
  rm: { '--recursive': '-r', '-R': '-r', '--force': '-f', '--verbose': '-v', '--interactive': '-i' },
  cp: { '--recursive': '-r', '-R': '-r', '--force': '-f', '--verbose': '-v' },
  mv: { '--force': '-f', '--verbose': '-v' },
  ls: { '--all': '-a', '--long': '-l' },
  curl: { '--silent': '-s', '--fail': '-f', '--location': '-L' },
  chmod: { '--recursive': '-R' },
  git: { '--force': '-f', '--recursive': '-r' },
};

// 远端 URL 不是路径参数：`curl` 带一个远端地址 里的斜杠不该让它变成
// 「仓库外写入」——否则每条 curl 都会被拼进 cwd（`…/https:/example.com/data`），
// 审计归因全指到 outside-repo-write，网络规则永远收不到流量。
// 只认明确远端 scheme；`file:` 开头的地址仍按路径处理——它真的指向本地文件，不能因为带冒号就看漏。
const REMOTE_URL = /^(?:https?|ftps?|wss?|ssh|git|sftp|rsync):\/\//i;

export function isRemoteUrl(token) {
  return REMOTE_URL.test(String(token ?? '').trim());
}

// 从一段 tokens 里抽出远端 URL 的主机名（去掉 scheme、userinfo、端口与路径）。
// `--url=远端地址` 这种旗标赋值也要认，所以先按 `=` 切一次。
export function collectRemoteHosts(tokens) {
  const hosts = [];
  for (const token of tokens ?? []) {
    const text = String(token ?? '');
    const candidates = text.includes('=') ? [text, text.slice(text.indexOf('=') + 1)] : [text];
    for (const candidate of candidates) {
      if (!isRemoteUrl(candidate)) continue;
      const authority = candidate.replace(REMOTE_URL, '').split(/[/?#]/)[0] ?? '';
      const host = authority.includes('@') ? authority.slice(authority.lastIndexOf('@') + 1) : authority;
      const bare = host.split(':')[0].toLowerCase();
      if (bare && !hosts.includes(bare)) hosts.push(bare);
    }
  }
  return hosts;
}

export function baseName(value) {
  const text = String(value ?? '').replace(/\\/g, '/');
  const last = text.split('/').filter(Boolean).pop() ?? '';
  return last.replace(/\.exe$/i, '');
}

export function splitCommandSegments(text) {
  const parts = [];
  let buf = '';
  let quote = null;
  const src = String(text ?? '');
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (quote) {
      buf += ch;
      if (ch === '\\' && quote === '"' && i + 1 < src.length) { buf += src[i + 1]; i += 1; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; buf += ch; continue; }
    if (ch === '&' && src[i + 1] === '&') { parts.push(buf); buf = ''; i += 1; continue; }
    if (ch === '|' && src[i + 1] === '|') { parts.push(buf); buf = ''; i += 1; continue; }
    if (ch === '&' && src[i + 1] !== '&' && src[i + 1] !== '>' && src[i - 1] !== '>') {
      // 单个 & 是后台分隔符；2>&1 这类重定向里的 & 不算
      parts.push(buf); buf = ''; continue;
    }
    if (ch === '|' || ch === ';' || ch === '\n') { parts.push(buf); buf = ''; continue; }
    if (ch === '\r') continue;
    buf += ch;
  }
  parts.push(buf);
  return parts.map((part) => part.trim()).filter(Boolean);
}

export function tokenize(text) {
  const tokens = [];
  let cur = '';
  let started = false;
  let quote = null;
  const push = () => { if (started) { tokens.push(cur); cur = ''; started = false; } };
  const src = String(text ?? '');
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (quote) {
      if (ch === quote) { quote = null; continue; }
      // 双引号里只有 " \ $ ` 是真转义；C:\Users 这种反斜杠必须原样留下，否则 Windows 路径被吃掉。
      if (ch === '\\' && quote === '"') {
        const next = src[i + 1] ?? '';
        if (next === '"' || next === '\\' || next === '$' || next === '`') { cur += next; i += 1; continue; }
        cur += ch;
        continue;
      }
      cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; started = true; continue; }
    if (ch === '\\') {
      const next = src[i + 1] ?? '';
      if (next === ' ' || next === '\t' || next === '"' || next === "'" || next === '\\') { cur += next; i += 1; started = true; continue; }
      cur += ch;
      started = true;
      continue;
    }
    if (ch === ' ' || ch === '\t') { push(); continue; }
    cur += ch;
    started = true;
  }
  push();
  return tokens;
}

function isFlagToken(token, prog) {
  if (token.startsWith('--')) return token.length > 2;
  if (token.startsWith('-') && token.length > 1) return !/^-\d/.test(token);
  if (MSDOS_FLAG_PROGS.has(prog) && token.startsWith('/') && token.length === 2) return true;
  return false;
}

// 只拆短选项簇（`-rf`、`-lc`）。长选项（`-Recurse`、`-NoProfile`）拆了就变成一堆单字母，反而认不出。
function expandCluster(token) {
  if (!token.startsWith('-') || token.startsWith('--') || token.length <= 2) return [token];
  const body = token.slice(1);
  if (!/^[a-z]{1,3}$/.test(body)) return [token];
  return body.split('').map((ch) => `-${ch}`);
}

function applyAliases(prog, flags, table = FLAG_ALIASES[prog] ?? {}) {
  return flags.map((flag) => {
    const [name, value] = flag.split('=');
    const mapped = table[name] ?? table[name.toLowerCase()];
    if (!mapped) return flag;
    return value === undefined ? mapped : `${mapped}=${value}`;
  });
}

function pathLike(token) {
  if (!token) return false;
  if (isRemoteUrl(token)) return false;
  if (/^~(?=\/|\\)/.test(token)) return true;
  if (/^[A-Za-z]:[\\/]/.test(token)) return true;
  if (token.startsWith('/') || token.startsWith('./') || token.startsWith('../')) return true;
  if (token.startsWith('\\\\')) return true;
  if (token.includes('/') || token.includes('\\')) return true;
  return false;
}

// 这些程序的参数就是文件：`cat README.md` 里的裸文件名不该因为「没有斜杠」被判成不是路径，
// 否则仓库里最常见的读操作在内核里一个路径都没有，只能落默认 ask。
const FILE_ARG_COMMANDS = new Set(['cat', 'head', 'tail', 'less', 'more', 'bat', 'wc', 'file', 'stat', 'md5sum', 'sha1sum', 'sha256sum', 'grep', 'rg', 'diff', 'sort', 'uniq', 'cut', 'tac', 'nl']);

function collectPaths(tokens, flagTokens = []) {
  const paths = [];
  const bareNameIsPath = tokens.length > 0 && FILE_ARG_COMMANDS.has(baseName(tokens[0]).toLowerCase());
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (i === 0 && bareNameIsPath) continue; // 第 0 个是程序名本身，不是文件
    if (flagTokens.includes(token)) continue;
    if (token === '>' || token === '>>' || token === '1>' || token === '2>') {
      const next = tokens[i + 1];
      // 重定向目标天然是路径：`> notes.txt` 里的裸相对名也是往 cwd 写，不能因为「看着不像路径」就丢掉——
      // 丢了之后这条命令在内核里一个路径都没有，仓库内写也会落默认 ask，归因还是一片空白。
      if (next && !next.startsWith('&') && next !== '>' && next !== '>>' && next !== '|' && !isFlagToken(next, '')) {
        paths.push(next);
        i += 1;
      }
      continue;
    }
    if (token.includes('=')) {
      const [, value] = token.split('=');
      if (value && pathLike(value)) paths.push(value);
      continue;
    }
    // `echo hi>notes.txt`（> 两边没空格）会被切成一个 token，目标名黏在前缀上。
    const glued = /^(.+?)>{1,2}([^>&|]+)$/.exec(token);
    if (glued) { paths.push(glued[2]); continue; }
    if (isFlagToken(token, '')) continue;
    if (pathLike(token) || (bareNameIsPath && /^[^\-|&;<>][^|&;<>]*$/.test(token))) paths.push(token);
  }
  return paths;
}

function takesValue(tok, valueFlags) {
  return valueFlags.some((flag) => tok === flag || (tok.startsWith(flag) && tok.length > flag.length));
}

function isValueAttached(tok, valueFlags) {
  return valueFlags.some((flag) => tok.startsWith(flag) && tok.length > flag.length);
}

// 剥包装器：返回剩下的「真命令」tokens 与被剥掉的层数。只剥一层一层的壳，不改参数。
export function stripWrappers(tokens, notes = []) {
  let current = tokens.slice();
  let peeled = 0;
  while (current.length > 1 && peeled < 6) {
    const prog = baseName(current[0]);
    if (!WRAPPERS.has(prog)) break;
    const valueFlags = WRAPPER_VALUE_FLAGS.get(prog) ?? [];
    let i = 1;

    if (prog === 'env') {
      while (i < current.length) {
        const tok = current[i];
        if (tok === '--') { i += 1; break; }
        if (tok === '-i' || tok === '--ignore-environment' || tok === '-0' || tok === '--null') { i += 1; continue; }
        if (tok === '-u' || tok === '--unset') { i += 2; continue; }
        if (tok.startsWith('-')) { i += 1; continue; }
        if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(tok)) { i += 1; continue; }
        break;
      }
    } else {
      while (i < current.length) {
        const tok = current[i];
        if (tok === '--') { i += 1; break; }
        if (!tok.startsWith('-')) break;
        if (takesValue(tok, valueFlags)) { i += isValueAttached(tok, valueFlags) ? 1 : 2; continue; }
        i += 1;
      }
    }

    let rest = current.slice(i);
    // timeout 的第一个非选项参数是时长，不是命令
    if (prog === 'timeout' && rest.length > 0 && /^(\d+(\.\d+)?[smhd]?|infinity)$/i.test(rest[0])) {
      rest = rest.slice(1);
    }
    if (rest.length === 0) break; // 只有包装器、没有真命令（如裸 sudo / xargs -r）
    notes.push(`解包包装器 ${prog}`);
    current = rest;
    peeled += 1;
  }
  return { tokens: current, peeled };
}

// `find … -exec rm -rf {} +` 的删除意图藏在 -exec 后面：把它还原成 rm（目标取 find 的搜索路径）。
function foldFindExec(tokens) {
  if (baseName(tokens[0]).toLowerCase() !== 'find') return tokens;
  const idx = tokens.findIndex((token) => /^-(exec|execdir)$/i.test(token));
  if (idx < 0) return tokens;
  const inner = tokens.slice(idx + 1).filter((token) => !/^(;|\\;|\+|\{\})$/.test(token));
  if (inner.length === 0) return tokens;
  const verb = baseName(inner[0]).toLowerCase();
  if (verb !== 'rm' && !DELETE_VERBS.has(verb)) return tokens;
  const target = tokens.slice(1, idx).find((token) => !token.startsWith('-')) ?? '.';
  const flags = inner.slice(1).filter((token) => isFlagToken(token, verb)).flatMap(expandCluster);
  const recursive = flags.some((flag) => flag === '-r' || flag === '-R' || DELETE_FLAG_ALIASES[flag.toLowerCase()] === '-r');
  const force = flags.some((flag) => flag === '-f' || DELETE_FLAG_ALIASES[flag.toLowerCase()] === '-f');
  return ['rm', ...(recursive ? ['-r'] : []), ...(force ? ['-f'] : []), target];
}

function normalizeSegmentTokens(tokens) {
  let prog = baseName(tokens[0]);
  // mkfs.ext4 / mkfs.xfs 是同一条规则的适用对象
  if (/^mkfs\./i.test(prog)) prog = 'mkfs';
  const rawFlags = [];
  const rawFlagTokens = [];
  const args = [];
  for (const token of tokens.slice(1)) {
    if (isFlagToken(token, prog)) {
      rawFlagTokens.push(token);
      for (const flag of expandCluster(token)) rawFlags.push(flag);
    } else {
      args.push(token);
    }
  }
  // find … -delete 与 rm -rf 是同一件事（删匹配到的文件），归一到 rm 才能被同一条规则拦住。
  if (prog === 'find' && rawFlags.some((flag) => flag.toLowerCase() === '-delete')) {
    prog = 'rm';
    const kept = rawFlags.filter((flag) => flag.toLowerCase() !== '-delete');
    rawFlags.length = 0;
    rawFlags.push(...kept, '-f', '-r');
  }
  const deleteVerb = DELETE_VERBS.get(prog.toLowerCase());
  if (deleteVerb) prog = deleteVerb;
  const table = deleteVerb
    ? { ...(FLAG_ALIASES.rm ?? {}), ...DELETE_FLAG_ALIASES }
    : (FLAG_ALIASES[prog] ?? {});
  const flags = [...new Set(applyAliases(prog, rawFlags, table))];
  const canonical = [prog, ...flags.slice().sort(), ...args].join(' ');
  return { prog, flags, args, canonical, tokens, rawFlagTokens };
}

export function normalizeCommand(text) {
  const segments = [];
  const notes = [];
  const walk = (source, depth) => {
    if (depth > 6) { notes.push('嵌套过深，已停止递归解包'); return; }
    for (const part of splitCommandSegments(source)) {
      let tokens = tokenize(part);
      tokens = foldFindExec(tokens);
      // 剥壳与剥包装器交替进行：sudo sh -c "…" 这种要先剥 sudo 才认得出 sh
      for (let guard = 0; guard < 5 && tokens.length > 0; guard += 1) {
        const prog = baseName(tokens[0]);
        if (SHELLS.has(prog)) {
          const idx = tokens.findIndex((token, i) => {
            if (i === 0) return false;
            if (SHELL_EXEC_FLAGS.has(token.toLowerCase())) return true;
            // `bash -lc "…"` 这种合并短开关也算 -c
            return expandCluster(token).some((part) => SHELL_EXEC_FLAGS.has(part.toLowerCase()));
          });
          if (idx > 0 && tokens.length > idx + 1) {
            const inner = tokens.slice(idx + 1).join(' ');
            notes.push(`解包 ${prog} ${tokens[idx]} 内联脚本`);
            tokens = [];
            walk(inner, depth + 1);
            break;
          }
          break;
        }
        const stripped = stripWrappers(tokens, notes);
        if (stripped.peeled === 0) break;
        tokens = stripped.tokens;
      }
      if (tokens.length > 0) segments.push(normalizeSegmentTokens(tokens));
    }
  };
  walk(text, 0);
  const paths = [];
  const hosts = [];
  for (const segment of segments) {
    for (const host of collectRemoteHosts(segment.tokens)) {
      if (!hosts.includes(host)) hosts.push(host);
    }
    const collected = collectPaths(segment.tokens, segment.rawFlagTokens ?? []);
    // `rm -rf build`（裸相对名）在 pathLike 眼里不像路径，但对删除类命令它就是路径参数。
    // 不补这一步，except_paths 会把工作区内的清理也当成「工作区外」拦掉。
    if (RM_LIKE.has(baseName(segment.prog).toLowerCase())) {
      for (const arg of segment.args) {
        if (arg && !arg.startsWith('-') && !collected.includes(arg)) collected.push(arg);
      }
    }
    for (const p of collected) if (!paths.includes(p)) paths.push(p);
  }
  return { segments, paths, hosts, notes };
}


export function normalizeSingleCommand(text) {
  const result = normalizeCommand(text);
  return result.segments[0] ?? null;
}

