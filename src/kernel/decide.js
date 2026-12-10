// 三态裁决内核（契约 §5）：deny 一票否决，其次 ask，其次 allow，最后默认态。

import { matchPath, pathScore, normalizePath, toSlashes } from './glob.js';
import { normalizeCommand, normalizeSingleCommand, baseName } from './argv.js';
import { resolvePath } from './event.js';

const SEVERITY = { deny: 3, ask: 2, allow: 1 };
const COMMAND_CACHE = new Map();

// exec 事件只有一条命令行，读还是写要靠猜：这些程序明显会改文件，其余按读处理。
// 猜错时保守方向不变（deny/ask 照样生效），只影响报出来的规则名与同分时的优先级。
const WRITE_VERBS = new Set(['rm', 'rmdir', 'mv', 'cp', 'tee', 'touch', 'mkdir', 'chmod', 'chown', 'dd', 'ln', 'truncate', 'install']);

// 程序名本身不写文件、但参数会写的执行类命令：sed -i、perl -i、find -exec/-ok、
// git clean/restore/checkout --、patch、rsync。只看程序名会把它们误判成读。
function isWriteSegment(seg) {
  const prog = baseName(seg.prog).toLowerCase();
  if (WRITE_VERBS.has(prog)) return true;
  const flags = (seg.flags ?? []).map((flag) => String(flag).toLowerCase());
  const rawFlags = (seg.rawFlagTokens ?? []).map((flag) => String(flag).toLowerCase());
  const args = (seg.args ?? []).map((arg) => String(arg).toLowerCase());
  if (prog === 'sed') return flags.some((flag) => flag === '-i' || flag.startsWith('-i.') || flag.startsWith('--in-place'));
  if (prog === 'perl') return flags.some((flag) => flag === '-i' || flag.startsWith('-i.'));
  if (prog === 'find') return ['-delete', '-exec', '-execdir', '-ok'].some((flag) => rawFlags.includes(flag));
  if (prog === 'git') {
    if (args[0] === 'clean' || args[0] === 'restore') return true;
    return args[0] === 'checkout' && args.includes('--');
  }
  return prog === 'patch' || prog === 'rsync';
}

function execDirection(segments, command) {
  if (segments.some(isWriteSegment)) return 'write';
  // `2>&1` 不算写；`> 文件`、`>> 文件` 算
  if (/(^|\s)([12])?>>?\s*[^\s&|]/.test(String(command ?? ''))) return 'write';
  return 'read';
}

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

// allow 类路径规则在 exec 上比 deny/ask 更严：命令碰到的每一个路径都得落在这条规则的范围里。
// 另外命令里解析出来的**原始** token 必须是干净路径——`node -e "require('fs').rmSync(...)"`、
// `eval "rm -rf x"` 这类把整段脚本当参数塞进来的命令里，被当成「路径」的是脚本片段，不能拿它给整条命令背书。
function cleanPathToken(value) {
  return typeof value === 'string' && value.length > 0 && !/[ \t'"`(){}[\]$|&;<>]/.test(value);
}

function pathHitEnclosed(rule, paths, event, home) {
  if (paths.length === 0) return null;
  let worst = null;
  for (const target of paths) {
    let best = null;
    for (const pattern of rule.paths) {
      const expanded = expandPattern(pattern, event, home);
      if (!matchPath(expanded, target)) continue;
      const score = pathScore(pattern);
      if (!best || score > best.score) best = { score, pattern };
    }
    if (!best) return null;
    if (!worst || best.score < worst.score) worst = { ...best, target };
  }
  return {
    ruleId: rule.id,
    verdict: rule.verdict,
    effect: rule.effect,
    score: worst.score,
    detail: `路径 ${worst.target} 命中 ${worst.pattern}（命令里的路径全在范围内）`,
  };
}

function applicable(rule, event) {
  if (rule.effect === 'any') return true;
  // exec 事件里可能夹着环境变量读取（`printenv TOKEN`）、也可能夹着远端 URL（`curl` 带远端地址），
  // 所以 env 与 net 规则也要参与；反过来 env/net 事件不参与 exec 规则——那里没有命令行。
  if (event.kind === 'exec') return ['exec', 'read', 'write', 'env', 'net'].includes(rule.effect);
  return rule.effect === event.kind;
}

export function decide(event, policy, opts = {}) {
  const home = opts.home ?? '';
  const hits = [];
  const normalized = { command: null, segments: [], paths: [], domains: [] };
  let segments = [];
  let paths = (event.paths ?? []).map((p) => normalizePath(p));
  let rawPaths = [];
  let hosts = [];

  if (event.kind === 'exec') {
    const parsed = normalizeCommand(event.command ?? '');
    segments = parsed.segments;
    normalized.command = event.command ?? '';
    normalized.segments = segments.map((seg) => seg.canonical);
    hosts = parsed.hosts ?? [];
    normalized.domains = hosts;
    rawPaths = parsed.paths;
    if (parsed.paths.length > 0) {
      const resolved = parsed.paths.map((p) => resolvePath(p, event.cwd, home)).map((p) => normalizePath(p));
      paths = paths.concat(resolved);
    }
  }
  normalized.paths = paths;
  const direction = event.kind === 'exec' ? execDirection(segments, event.command) : null;
  // allow 类路径规则要等整条命令看完再定：如果某条 deny/ask 命令规则本来命中了、又被 except_paths 摘掉
  // （典型就是「工作区内部的 rm -rf」），那这条命令本质上仍是危险操作，不能被 allow 悄悄接住。
  let deferredAllow = null;
  let riskExcepted = false;
  let riskExceptedHit = null;

  for (const rule of policy.rules ?? []) {
    if (!applicable(rule, event)) continue;
    let hit = null;
    if (event.kind === 'exec') {
      if (rule.effect === 'exec' || rule.effect === 'any') {
        hit = commandHit(rule, segments);
        if (hit && exceptedBy(rule, paths, event, home)) {
          if (rule.verdict !== 'allow') {
            riskExcepted = true;
            // 降级成 ask，但别让审计把「工作区内的 rm -rf」写成「仓库外写入」——归因要说得清。
            const inside = paths[0] ?? '';
            if (!riskExceptedHit || hit.score > riskExceptedHit.score) {
              riskExceptedHit = {
                ruleId: rule.id,
                verdict: 'ask',
                effect: rule.effect,
                score: hit.score,
                detail: `${hit.detail}；路径在工作区内（${inside}），降级为需审批`,
              };
            }
          }
          hit = null;
        }
      }
      // `printenv TOKEN` / `env TOKEN` 的变量名在参数里；`echo $TOKEN` 这类 shell 展开也带名字——
      // 值看不见，但"这个命令把凭据变量写进了输出"这件事在命令行上是明明白白的。
      if (!hit && rule.env.length > 0) {
        const names = segments
          .filter((seg) => ['printenv', 'env'].includes(baseName(seg.prog).toLowerCase()) || seg.args.some((arg) => /^\$(?:\{)?[A-Za-z_][A-Za-z0-9_]*(?:\})?$/.test(arg)))
          .flatMap((seg) => seg.args.map((arg) => {
            const variable = /^\$(?:\{)?([A-Za-z_][A-Za-z0-9_]*)(?:\})?$/.exec(arg);
            return variable ? variable[1] : arg;
          }))
          .filter((arg) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(arg));
        if (names.length > 0) hit = envHit(rule, names);
      }
      if (!hit && (rule.effect === 'read' || rule.effect === 'write' || rule.effect === 'any')) {
        if (rule.verdict === 'allow') {
          // 以前 allow 类路径规则完全不参与 exec，结果仓库里 `printf hi > notes.txt`、`cat README.md`
          // 全都落默认 ask —— 装完就被天天弹框，人只好把护栏关掉。现在放开，但要三个条件同时成立：
          // 方向对得上（读规则不放行写命令）、命令里的路径全都在范围内、命令行里没有远端地址
          // （`curl -o repo/x` 是联网写入，仍走默认 ask）。
          if (paths.length > 0 && hosts.length === 0 && rawPaths.every(cleanPathToken) && (rule.effect === direction || rule.effect === 'any')) {
            hit = pathHitEnclosed(rule, paths, event, home);
            if (hit) {
              if (hit.effect === 'read' || hit.effect === 'write') {
                hit = { ...hit, score: hit.score + (hit.effect === direction ? 3 : -3) };
              }
              if (!deferredAllow || hit.score > deferredAllow.score) deferredAllow = hit;
            }
          }
          continue; // allow 的结论放到循环之后再定，见 riskExcepted
        } else {
          hit = pathHit(rule, paths, event, home);
        }
        // 方向对得上的规则加一点权重：`ls ~/.ssh` 该报 secret-read，而不是 secret-write。
        if (hit && (hit.effect === 'read' || hit.effect === 'write')) {
          hit = { ...hit, score: hit.score + (hit.effect === direction ? 3 : -3) };
        }
      }
      // 命令行里的远端 URL 也受网络规则管——但只让 deny/ask 压进来。
      // allow 类网络规则（net-allow）不参与 exec 裁决：命令既能联网又能执行，
      // `curl … | bash` 不能因为域名在白名单里就整条被放行。
      if (!hit && rule.effect === 'net' && rule.domains.length > 0 && hosts.length > 0 && rule.verdict !== 'allow') {
        for (const host of hosts) {
          const candidate = domainHit(rule, host);
          if (candidate && (!hit || candidate.score > hit.score)) hit = candidate;
        }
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

  if (deferredAllow && !riskExcepted) hits.push(deferredAllow);
  if (riskExcepted && riskExceptedHit) hits.push(riskExceptedHit);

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
    : hosts.length > 0
      ? `访问域名 ${hosts.join('、')}，未命中任何网络规则，走默认态 ${result.verdict}`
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
      domains: normalized.domains.slice(0, 20),
    },
  };
}

export function severity(verdict) {
  return SEVERITY[verdict] ?? 0;
}

