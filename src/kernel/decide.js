// 三态裁决内核（契约 §5）：deny 一票否决，其次 ask，其次 allow，最后默认态。

import { matchPath, pathScore, normalizePath, toSlashes } from './glob.js';
import { normalizeCommand, normalizeSingleCommand, baseName } from './argv.js';
import { resolvePath } from './event.js';

const SEVERITY = { deny: 3, ask: 2, allow: 1 };
const COMMAND_CACHE = new Map();

function expandPattern(pattern, event, home) {
  let text = toSlashes(pattern).trim();
  const cwd = toSlashes(event.cwd ?? '');
  text = text.split('${PROJECT}').join(cwd).split('${HOME}').join(toSlashes(home ?? ''));
  if (/^~(?=\/|$)/.test(text) && home) text = toSlashes(home) + text.slice(1);
  return normalizePath(text) || text;
}

function cacheKey(pattern) {
  return pattern;
}

function ruleSegment(pattern) {
  if (COMMAND_CACHE.has(cacheKey(pattern))) return COMMAND_CACHE.get(cacheKey(pattern));
  const normalized = normalizeSingleCommand(pattern);
  COMMAND_CACHE.set(cacheKey(pattern), normalized);
  return normalized;
}

function matchArg(pattern, value) {
  const p = pattern.toLowerCase();
  const v = value.toLowerCase();
  if (!p.includes('*') && !p.includes('?')) return p === v;
  let out = '';
  for (const ch of p) {
    if (ch === '*') out += '.*';
    else if (ch === '?') out += '.';
    else if ('\\^$+.|()[]{}'.includes(ch)) out += `\\${ch}`;
    else out += ch;
  }
  return new RegExp(`^${out}$`).test(v);
}

function commandHit(rule, segments) {
  let best = null;
  for (const pattern of rule.commands) {
    const target = ruleSegment(pattern);
    if (!target) continue;
    for (const seg of segments) {
      const ci = true;
      const progA = baseName(target.prog).toLowerCase();
      const progB = baseName(seg.prog).toLowerCase();
      if (progA !== progB) continue;
      const targetFlags = target.flags.map((f) => (ci ? f.toLowerCase() : f));
      const segFlags = seg.flags.map((f) => (ci ? f.toLowerCase() : f)) ;
      if (!targetFlags.every((flag) => segFlags.includes(flag))) continue;
      if (target.args.length > seg.args.length) continue;
      const argsOk = target.args.every((arg, i) => matchArg(arg, seg.args[i] ?? '', ci));
      if (!argsOk) continue;
      const tokens = 1 + target.flags.length + target.args.length;
      const score = tokens * 10;
      const detail = `命令 ${seg.canonical} 命中 ${pattern}`;
      if (!best || score > best.score) best = { ruleId: rule.id, verdict: rule.verdict, effect: rule.effect, score, detail };
    }
  }
  return best;
}

function domainHit(rule, domain) {
  let best = null;
  for (const pattern of rule.domains) {
    const p = pattern.toLowerCase().trim();
    const d = String(domain ?? '').toLowerCase().trim();
    if (!p || !d) continue;
    const pLabels = p.split('.');
    const dLabels = d.split('.');
    if (pLabels.includes('**')) {
      const fixed = pLabels.filter((x) => x !== '**');
      const ok = fixed.every((label) => dLabels.includes(label));
      if (!ok) continue;
    } else {
      if (pLabels.length !== dLabels.length) continue;
      const ok = pLabels.every((label, i) => (label === '*' ? dLabels[i].length > 0 : label === dLabels[i]));
      if (!ok) continue;
    }
    const score = p.replace(/[*]/g, '').length + pLabels.length;
    if (!best || score > best.score) best = { ruleId: rule.id, verdict: rule.verdict, effect: rule.effect, score, detail: `域名 ${d} 命中 ${p}` };
  }
  return best;
}

function envHit(rule, keys) {
  let best = null;
  for (const key of rule.env) {
    if (keys.includes(key)) {
      if (!best) best = { ruleId: rule.id, verdict: rule.verdict, effect: rule.effect, score: 50, detail: `环境变量 ${key} 命中规则` };
    }
  }
  return best;
}

function pathHit(rule, paths, event, home) {
  let best = null;
  for (const pattern of rule.paths) {
    const expanded = expandPattern(pattern, event, home);
    for (const target of paths) {
      if (!matchPath(expanded, target)) continue;
      const score = pathScore(pattern) + (rule.effect === event.kind ? 3 : 0);
      if (!best || score > best.score) {
        best = { ruleId: rule.id, verdict: rule.verdict, effect: rule.effect, score, detail: `路径 ${target} 命中 ${pattern}` };
      }
    }
  }
  return best;
}

// except_paths：命令本身命中了，但它带的路径参数全都落在这些目录里，就不算命中。
// 用途是「工作区内部的清理不算危险命令」，让 rm -rf 类规则能跨平台写一条，
// 又不必因为 Windows 的绝对路径写法而误伤项目目录。
function exceptedBy(rule, paths, event, home) {
  const except = rule.exceptPaths ?? [];
  if (except.length === 0) return false;
  if (paths.length === 0) return false;
  const patterns = except.map((pattern) => expandPattern(pattern, event, home));
  return paths.every((target) => patterns.some((pattern) => matchPath(pattern, target)));
}

function applicable(rule, event) {
  if (rule.effect === 'any') return true;
  // exec 事件里可能夹着环境变量读取（`printenv TOKEN`），所以 env 规则也要参与；
  // 反过来 env 事件不参与 exec 规则——那里没有命令行。
  if (event.kind === 'exec') return ['exec', 'read', 'write', 'env'].includes(rule.effect);
  return rule.effect === event.kind;
}

export function decide(event, policy, opts = {}) {
  const home = opts.home ?? '';
  const hits = [];
  const normalized = { command: null, segments: [], paths: [] };
  let segments = [];
  let paths = (event.paths ?? []).map((p) => normalizePath(p));

  if (event.kind === 'exec') {
    const parsed = normalizeCommand(event.command ?? '');
    segments = parsed.segments;
    normalized.command = event.command ?? '';
    normalized.segments = segments.map((seg) => seg.canonical);
    if (parsed.paths.length > 0) {
      const resolved = parsed.paths.map((p) => resolvePath(p, event.cwd, home)).map((p) => normalizePath(p));
      paths = paths.concat(resolved);
    }
  }
  normalized.paths = paths;

  for (const rule of policy.rules ?? []) {
    if (!applicable(rule, event)) continue;
    let hit = null;
    if (event.kind === 'exec') {
      if (rule.effect === 'exec' || rule.effect === 'any') {
        hit = commandHit(rule, segments);
        if (hit && exceptedBy(rule, paths, event, home)) hit = null;
      }
      // `printenv TOKEN` / `env TOKEN` 这类显式读取，变量名就在命令行上，归一到 env 规则里比。
      // `echo $TOKEN` 走 shell 展开，命令里只剩变量名本身，内核不能假装看见——那种情况不匹配。
      if (!hit && rule.env.length > 0) {
        const names = segments
          .filter((seg) => ['printenv', 'env'].includes(baseName(seg.prog).toLowerCase()))
          .flatMap((seg) => seg.args)
          .filter((arg) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(arg));
        if (names.length > 0) hit = envHit(rule, names);
      }
      if (!hit && (rule.effect === 'read' || rule.effect === 'write' || rule.effect === 'any')) {
        if (!(rule.verdict === 'allow')) hit = pathHit(rule, paths, event, home);
      }
    } else if (event.kind === 'read' || event.kind === 'write') {
      if (rule.paths.length > 0) hit = pathHit(rule, paths, event, home);
    } else if (event.kind === 'net') {
      if (rule.domains.length > 0) hit = domainHit(rule, event.domain);
    } else if (event.kind === 'env') {
      if (rule.env.length > 0) hit = envHit(rule, event.env ?? []);
    } else {
      if (rule.paths.length > 0 && paths.length > 0) hit = pathHit(rule, paths, event, home);
    }
    if (hit) hits.push(hit);
  }

  const pick = (verdict) => hits.filter((hit) => hit.verdict === verdict).sort((a, b) => b.score - a.score)[0] ?? null;
  const deny = pick('deny');
  const ask = pick('ask');
  const allow = pick('allow');

  let result;
  if (deny) result = { verdict: 'deny', hit: deny, byDefault: false };
  else if (ask && (!allow || ask.score >= allow.score)) result = { verdict: 'ask', hit: ask, byDefault: false };
  else if (allow) result = { verdict: 'allow', hit: allow, byDefault: false };
  else result = { verdict: policy.defaults?.verdict ?? 'ask', hit: null, byDefault: true };

  const ruleById = (id) => (policy.rules ?? []).find((rule) => rule.id === id);
  const rule = result.hit ? ruleById(result.hit.ruleId) : null;
  const why = rule?.why ? `（${rule.why}）` : '';
  const reason = result.hit
    ? `${result.hit.detail}${why}`
    : `未命中任何规则，走默认态 ${result.verdict}`;

  return {
    verdict: result.verdict,
    ruleId: result.hit?.ruleId ?? null,
    reason,
    byDefault: result.byDefault,
    score: result.hit?.score ?? 0,
    hits: hits.sort((a, b) => SEVERITY[b.verdict] - SEVERITY[a.verdict] || b.score - a.score),
    normalized: {
      command: normalized.command,
      segments: normalized.segments,
      paths: normalized.paths.slice(0, 20),
    },
  };
}

export function severity(verdict) {
  return SEVERITY[verdict] ?? 0;
}
