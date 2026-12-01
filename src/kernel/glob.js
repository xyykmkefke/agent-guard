// 路径 glob：支持 * / ? / **，Windows 下大小写不敏感，统一用 / 分隔符比较。

export function toSlashes(value) {
  return String(value ?? '').replace(/\\/g, '/');
}

export function looksWindowsPath(value) {
  return /^[A-Za-z]:\//.test(toSlashes(value)) || toSlashes(value).includes('\\');
}

export function normalizePath(value) {
  const raw = toSlashes(value).trim();
  if (!raw) return '';
  const absolute = raw.startsWith('/');
  const parts = raw.split('/');
  const out = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (out.length > 0 && out[out.length - 1] !== '..') out.pop();
      else if (!absolute) out.push('..');
      continue;
    }
    out.push(part);
  }
  const body = out.join('/');
  return absolute ? `/${body}` : body;
}

export function isAbsolutePath(value) {
  const raw = toSlashes(value).trim();
  return raw.startsWith('/') || /^[A-Za-z]:\//.test(raw);
}

export function isHomeRelative(value) {
  return /^~(?=\/|$)/.test(toSlashes(value).trim());
}

function escapeRegExpChar(ch) {
  return '\\^$+.|()[]{}'.includes(ch) ? `\\${ch}` : ch;
}

function segmentToRegExp(segment) {
  let out = '';
  for (const ch of segment) {
    if (ch === '*') out += '[^/]*';
    else if (ch === '?') out += '[^/]';
    else out += escapeRegExpChar(ch);
  }
  return new RegExp(`^${out}$`);
}

function splitSegments(value) {
  const path = normalizePath(value);
  return path.split('/').filter((part) => part.length > 0);
}

function matchSegments(patternSegs, pathSegs, ci) {
  const memo = new Map();
  const walk = (pi, si) => {
    const key = `${pi}:${si}`;
    if (memo.has(key)) return memo.get(key);
    let result;
    if (pi === patternSegs.length) {
      result = si === pathSegs.length;
    } else if (patternSegs[pi] === '**') {
      result = walk(pi + 1, si) || (si < pathSegs.length && walk(pi, si + 1));
    } else if (si >= pathSegs.length) {
      result = false;
    } else {
      const pattern = ci ? patternSegs[pi].toLowerCase() : patternSegs[pi];
      const target = ci ? pathSegs[si].toLowerCase() : pathSegs[si];
      result = segmentToRegExp(pattern).test(target) && walk(pi + 1, si + 1);
    }
    memo.set(key, result);
    return result;
  };
  return walk(0, 0);
}

export function matchPath(pattern, target, opts = {}) {
  const patternText = toSlashes(pattern ?? '').trim();
  const targetText = toSlashes(target ?? '').trim();
  if (!patternText || !targetText) return false;
  const ci = opts.ci ?? (looksWindowsPath(patternText) || looksWindowsPath(targetText));
  const patternSegs = splitSegments(patternText);
  const pathSegs = splitSegments(targetText);
  if (patternSegs.length === 0) return false;
  return matchSegments(patternSegs, pathSegs, ci);
}

export function pathScore(pattern) {
  const text = toSlashes(pattern ?? '');
  const segs = text.split('/').filter((part) => part && part !== '.');
  let literal = 0;
  for (const seg of segs) {
    if (seg === '**') { literal += 1; continue; }
    literal += seg.replace(/[*?]/g, '').length;
  }
  return literal + segs.length * 2;
}
