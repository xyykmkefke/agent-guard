// 命令归一：把同一件事的不同写法收敛成同一个 canonical，并抽出可复查的路径参数。

const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'pwsh', 'powershell', 'cmd', 'cmd.exe', 'bash.exe']);

const SHELL_EXEC_FLAGS = new Set(['-c', '/c', '-command', '-cmd', '/k']);

const FLAG_ALIASES = {
  rm: { '--recursive': '-r', '-R': '-r', '--force': '-f', '--verbose': '-v', '--interactive': '-i' },
  cp: { '--recursive': '-r', '-R': '-r', '--force': '-f', '--verbose': '-v' },
  mv: { '--force': '-f', '--verbose': '-v' },
  ls: { '--all': '-a', '--long': '-l' },
  curl: { '--silent': '-s', '--fail': '-f', '--location': '-L' },
  chmod: { '--recursive': '-R' },
};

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
      if (ch === '\\' && quote === '"') { cur += src[i + 1] ?? ''; i += 1; continue; }
      cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; started = true; continue; }
    if (ch === '\\') { cur += src[i + 1] ?? ''; i += 1; started = true; continue; }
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
  if ((prog === 'cmd' || prog === 'powershell' || prog === 'pwsh') && token.startsWith('/') && token.length === 2) return true;
  return false;
}

function expandCluster(token) {
  if (!token.startsWith('-') || token.startsWith('--') || token.length <= 2) return [token];
  const body = token.slice(1);
  if (!/^[A-Za-z]+$/.test(body)) return [token];
  return body.split('').map((ch) => `-${ch}`);
}

function applyAliases(prog, flags) {
  const table = FLAG_ALIASES[prog] ?? {};
  return flags.map((flag) => {
    const [name, value] = flag.split('=');
    const mapped = table[name] ?? table[name.toLowerCase()];
    if (!mapped) return flag;
    return value === undefined ? mapped : `${mapped}=${value}`;
  });
}

function pathLike(token) {
  if (!token) return false;
  if (/^~(?=\/|\\)/.test(token)) return true;
  if (/^[A-Za-z]:[\\/]/.test(token)) return true;
  if (token.startsWith('/') || token.startsWith('./') || token.startsWith('../')) return true;
  if (token.startsWith('\\\\')) return true;
  if (token.includes('/') || token.includes('\\')) return true;
  return false;
}

function collectPaths(tokens) {
  const paths = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token === '>' || token === '>>' || token === '1>' || token === '2>') {
      const next = tokens[i + 1];
      if (next && pathLike(next)) { paths.push(next); i += 1; }
      continue;
    }
    if (token.includes('=')) {
      const [, value] = token.split('=');
      if (value && pathLike(value)) paths.push(value);
      continue;
    }
    if (isFlagToken(token, '')) continue;
    if (pathLike(token)) paths.push(token);
  }
  return paths;
}

function normalizeSegmentTokens(tokens) {
  const prog = baseName(tokens[0]);
  const rawFlags = [];
  const args = [];
  for (const token of tokens.slice(1)) {
    if (isFlagToken(token, prog)) {
      for (const flag of expandCluster(token)) rawFlags.push(flag);
    } else {
      args.push(token);
    }
  }
  const flags = applyAliases(prog, rawFlags);
  const canonical = [prog, ...flags.slice().sort(), ...args].join(' ');
  return { prog, flags, args, canonical, tokens };
}

export function normalizeCommand(text) {
  const segments = [];
  const notes = [];
  const walk = (source, depth) => {
    if (depth > 6) { notes.push('嵌套过深，已停止递归解包'); return; }
    for (const part of splitCommandSegments(source)) {
      const tokens = tokenize(part);
      if (tokens.length === 0) continue;
      const prog = baseName(tokens[0]);
      if (SHELLS.has(prog)) {
        const idx = tokens.findIndex((token, i) => i > 0 && SHELL_EXEC_FLAGS.has(token.toLowerCase()));
        if (idx > 0 && tokens.length > idx + 1) {
          notes.push(`解包 ${prog} ${tokens[idx]} 内联脚本`);
          walk(tokens.slice(idx + 1).join(' '), depth + 1);
          continue;
        }
      }
      segments.push(normalizeSegmentTokens(tokens));
    }
  };
  walk(text, 0);
  const paths = [];
  for (const segment of segments) {
    for (const p of collectPaths(segment.tokens)) if (!paths.includes(p)) paths.push(p);
  }
  return { segments, paths, notes };
}

export function normalizeSingleCommand(text) {
  const result = normalizeCommand(text);
  return result.segments[0] ?? null;
}
