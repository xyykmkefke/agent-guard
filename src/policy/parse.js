// guard.policy 解析器：TOML 子集 + 语义校验。
// 只接受 docs/内核接口约定.md §4 声明过的语法，子集外一律报错并给行号，不静默跳过。

export const POLICY_VERSION = 1;
export const POLICY_VERDICTS = ['allow', 'deny', 'ask'];
export const POLICY_EFFECTS = ['read', 'write', 'exec', 'net', 'env', 'any'];

// ---------- TOML 子集 ----------

function stripComment(raw) {
  let inBasic = false;
  let inLiteral = false;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (inBasic) {
      if (ch === '\\') { i += 1; continue; }
      if (ch === '"') inBasic = false;
      continue;
    }
    if (inLiteral) {
      if (ch === "'") inLiteral = false;
      continue;
    }
    if (ch === '"') { inBasic = true; continue; }
    if (ch === "'") { inLiteral = true; continue; }
    if (ch === '#') return raw.slice(0, i);
  }
  return raw;
}

function scanString(text, start, quote, line) {
  // 返回 { value, end } ；end 指向闭合引号的下一个字符
  let out = '';
  let i = start;
  while (i < text.length) {
    const ch = text[i];
    if (quote === "'") {
      if (ch === "'") return { value: out, end: i + 1 };
      out += ch;
      i += 1;
      continue;
    }
    if (ch === '"') return { value: out, end: i + 1 };
    if (ch === '\\') {
      const next = text[i + 1];
      const map = { n: '\n', t: '\t', r: '\r', '"': '"', '\\': '\\' };
      if (next in map) { out += map[next]; i += 2; continue; }
      throw { line, col: i + 1, message: `第 ${line} 行：不支持的转义 \\${next ?? ''}` };
    }
    out += ch;
    i += 1;
  }
  throw { line, col: start + 1, message: `第 ${line} 行：字符串未闭合` };
}

function splitTopLevel(text, line) {
  const parts = [];
  let depth = 0;
  let buf = '';
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '"' || ch === "'") {
      const scanned = scanString(text, i + 1, ch, line);
      buf += text.slice(i, scanned.end);
      i = scanned.end;
      continue;
    }
    if (ch === '[' || ch === '{') depth += 1;
    if (ch === ']' || ch === '}') depth -= 1;
    if (ch === ',' && depth === 0) { parts.push(buf); buf = ''; i += 1; continue; }
    buf += ch;
    i += 1;
  }
  parts.push(buf);
  return parts.map((p) => p.trim()).filter((p) => p.length > 0);
}

function parseValue(text, line) {
  const s = text.trim();
  if (s.length === 0) throw { line, col: 1, message: `第 ${line} 行：缺少取值` };
  if (s.startsWith('"""') || s.startsWith("'''")) {
    throw { line, col: 1, message: `第 ${line} 行：不支持多行字符串` };
  }
  if (s.startsWith('{')) {
    throw { line, col: 1, message: `第 ${line} 行：不支持行内表 { }` };
  }
  if (s.startsWith('"') || s.startsWith("'")) {
    const quote = s[0];
    const scanned = scanString(s, 1, quote, line);
    if (s.slice(scanned.end).trim().length > 0) {
      throw { line, col: scanned.end + 1, message: `第 ${line} 行：字符串后有多余内容` };
    }
    return scanned.value;
  }
  if (s.startsWith('[')) {
    if (!s.endsWith(']')) throw { line, col: 1, message: `第 ${line} 行：数组未闭合` };
    const inner = s.slice(1, -1).trim();
    if (inner.length === 0) return [];
    return splitTopLevel(inner, line).map((piece) => parseValue(piece, line));
  }
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (/^[-+]?\d+$/.test(s)) return Number.parseInt(s, 10);
  throw { line, col: 1, message: `第 ${line} 行：不支持的取值「${s}」` };
}

function readStatement(lines, startIndex) {
  // 把可能跨行的数组/字符串收集成一条语句
  let text = '';
  let depth = 0;
  let inBasic = false;
  let inLiteral = false;
  for (let i = startIndex; i < lines.length; i += 1) {
    const raw = lines[i];
    const piece = stripComment(raw);
    for (let j = 0; j < piece.length; j += 1) {
      const ch = piece[j];
      if (inBasic) {
        if (ch === '\\') { j += 1; continue; }
        if (ch === '"') inBasic = false;
      } else if (inLiteral) {
        if (ch === "'") inLiteral = false;
      } else if (ch === '"') inBasic = true;
      else if (ch === "'") inLiteral = true;
      else if (ch === '[') depth += 1;
      else if (ch === ']') depth -= 1;
      else if (ch === '#' && depth >= 0) {
        // 注释只在语句之外才合法；这里交给后续解析报错，先原样保留无意义
      }
    }
    text += (i === startIndex ? '' : '\n') + piece;
    if (depth <= 0 && !inBasic && !inLiteral) return { text, endIndex: i };
  }
  return { text, endIndex: lines.length - 1 };
}

export function parseToml(text) {
  const errors = [];
  const keyLines = new Map();
  const root = {};
  const lines = String(text ?? '').split(/\r?\n/);
  let table = root;
  let tablePath = '';

  const fail = (err) => { errors.push(err); };

  for (let i = 0; i < lines.length; i += 1) {
    const lineNo = i + 1;
    const raw = stripComment(lines[i]).trim();
    if (raw.length === 0) continue;

    if (raw.startsWith('[[')) {
      if (!raw.endsWith(']]')) { fail({ line: lineNo, col: 1, message: `第 ${lineNo} 行：数组表头未闭合` }); continue; }
      const name = raw.slice(2, -2).trim();
      if (!/^[A-Za-z0-9_-]+$/.test(name)) { fail({ line: lineNo, col: 1, message: `第 ${lineNo} 行：数组表名不合法「${name}」` }); continue; }
      if (!Array.isArray(root[name])) root[name] = [];
      const entry = {};
      root[name].push(entry);
      table = entry;
      tablePath = `${name}[]`;
      keyLines.set(`${tablePath}`, lineNo);
      continue;
    }

    if (raw.startsWith('[')) {
      if (!raw.endsWith(']')) { fail({ line: lineNo, col: 1, message: `第 ${lineNo} 行：表头未闭合` }); continue; }
      const name = raw.slice(1, -1).trim();
      if (!/^[A-Za-z0-9_-]+$/.test(name)) { fail({ line: lineNo, col: 1, message: `第 ${lineNo} 行：表名不合法「${name}」` }); continue; }
      if (root[name] !== undefined && (typeof root[name] !== 'object' || Array.isArray(root[name]))) {
        fail({ line: lineNo, col: 1, message: `第 ${lineNo} 行：表 ${name} 与已有键冲突` });
        continue;
      }
      if (!root[name]) root[name] = {};
      table = root[name];
      tablePath = name;
      keyLines.set(tablePath, lineNo);
      continue;
    }

    const eq = raw.indexOf('=');
    if (eq <= 0) { fail({ line: lineNo, col: 1, message: `第 ${lineNo} 行：缺少 key = value` }); continue; }
    const key = raw.slice(0, eq).trim();
    if (!/^[A-Za-z0-9_.-]+$/.test(key)) { fail({ line: lineNo, col: 1, message: `第 ${lineNo} 行：键名不合法「${key}」` }); continue; }
    if (key.includes('.')) { fail({ line: lineNo, col: 1, message: `第 ${lineNo} 行：不支持点号键「${key}」` }); continue; }

    const stmt = readStatement([raw.slice(eq + 1), ...lines.slice(i + 1)], 0);
    const consumedExtra = stmt.text.split('\n').length - 1;
    let value;
    try {
      value = parseValue(stmt.text, lineNo);
    } catch (err) {
      fail(err);
      i += consumedExtra;
      continue;
    }
    if (table[key] !== undefined) {
      fail({ line: lineNo, col: 1, message: `第 ${lineNo} 行：键 ${tablePath ? tablePath + '.' : ''}${key} 重复` });
      i += consumedExtra;
      continue;
    }
    table[key] = value;
    keyLines.set(`${tablePath}${tablePath ? '.' : ''}${key}`, lineNo);
    i += consumedExtra;
  }

  return { value: root, errors, keyLines };
}

// ---------- 语义校验 ----------

function asStringArray(value, errors, lineOf, field) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    errors.push({ line: lineOf(field), col: 0, message: `字段 ${field} 需要字符串数组` });
    return [];
  }
  const out = [];
  value.forEach((item, idx) => {
    if (typeof item !== 'string') {
      errors.push({ line: lineOf(field), col: 0, message: `字段 ${field}[${idx}] 需要字符串` });
      return;
    }
    if (item.trim().length === 0) {
      errors.push({ line: lineOf(field), col: 0, message: `字段 ${field}[${idx}] 不能为空串` });
      return;
    }
    out.push(item.trim());
  });
  return out;
}

function validatePolicy(value, keyLines) {
  const errors = [];
  const lineOf = (path) => keyLines.get(path) ?? 0;

  if (value.version === undefined) {
    errors.push({ line: lineOf('version'), col: 0, message: '缺少 version = 1' });
  } else if (value.version !== POLICY_VERSION) {
    errors.push({ line: lineOf('version'), col: 0, message: `version 只支持 ${POLICY_VERSION}` });
  }

  const defaultsRaw = value.defaults ?? {};
  if (typeof defaultsRaw !== 'object' || Array.isArray(defaultsRaw)) {
    errors.push({ line: lineOf('defaults'), col: 0, message: 'defaults 必须是表' });
  }
  const defaults = {
    verdict: 'ask',
    timeout_seconds: 600,
    root: '~',
  };
  if (defaultsRaw && typeof defaultsRaw === 'object' && !Array.isArray(defaultsRaw)) {
    if (defaultsRaw.verdict !== undefined) {
      if (POLICY_VERDICTS.includes(defaultsRaw.verdict)) defaults.verdict = defaultsRaw.verdict;
      else errors.push({ line: lineOf('defaults.verdict'), col: 0, message: `defaults.verdict 只能是 allow / deny / ask` });
    }
    if (defaultsRaw.timeout_seconds !== undefined) {
      if (Number.isInteger(defaultsRaw.timeout_seconds) && defaultsRaw.timeout_seconds > 0) {
        defaults.timeout_seconds = defaultsRaw.timeout_seconds;
      } else {
        errors.push({ line: lineOf('defaults.timeout_seconds'), col: 0, message: 'defaults.timeout_seconds 需要正整数' });
      }
    }
    if (defaultsRaw.root !== undefined) {
      if (typeof defaultsRaw.root === 'string' && defaultsRaw.root.trim()) defaults.root = defaultsRaw.root.trim();
      else errors.push({ line: lineOf('defaults.root'), col: 0, message: 'defaults.root 需要非空字符串' });
    }
    for (const key of Object.keys(defaultsRaw)) {
      if (!['verdict', 'timeout_seconds', 'root'].includes(key)) {
        errors.push({ line: lineOf(`defaults.${key}`), col: 0, message: `defaults 未知字段 ${key}` });
      }
    }
  }
  for (const key of Object.keys(value)) {
    if (!['version', 'defaults', 'rule'].includes(key)) {
      errors.push({ line: lineOf(key), col: 0, message: `未知顶层字段 ${key}（只支持 version / defaults / rule）` });
    }
  }

  const rulesRaw = value.rule ?? [];
  if (!Array.isArray(rulesRaw)) {
    errors.push({ line: lineOf('rule'), col: 0, message: 'rule 必须是 [[rule]] 数组表' });
    return { errors, policy: null };
  }

  const rules = [];
  const seen = new Set();
  rulesRaw.forEach((raw, idx) => {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      errors.push({ line: lineOf('rule[]'), col: 0, message: `rule[${idx}] 结构不合法` });
      return;
    }
    const id = typeof raw.id === 'string' ? raw.id.trim() : '';
    if (!id) {
      errors.push({ line: lineOf('rule[]'), col: 0, message: `rule[${idx}] 缺少 id` });
    } else if (seen.has(id)) {
      errors.push({ line: lineOf('rule[]'), col: 0, message: `rule id 重复：${id}` });
    } else if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(id)) {
      errors.push({ line: lineOf('rule[]'), col: 0, message: `rule id 不合法：${id}（只允许字母数字连字符下划线）` });
    }
    seen.add(id);

    const effect = raw.effect;
    if (!POLICY_EFFECTS.includes(effect)) {
      errors.push({ line: lineOf('rule[]'), col: 0, message: `rule ${id || idx} 的 effect 只能是 read / write / exec / net / env / any` });
    }
    const verdict = raw.verdict;
    if (!POLICY_VERDICTS.includes(verdict)) {
      errors.push({ line: lineOf('rule[]'), col: 0, message: `rule ${id || idx} 的 verdict 只能是 allow / deny / ask` });
    }

    const paths = asStringArray(raw.paths, errors, lineOf, 'paths');
    const commands = asStringArray(raw.commands, errors, lineOf, 'commands');
    const domains = asStringArray(raw.domains, errors, lineOf, 'domains');
    const env = asStringArray(raw.env, errors, lineOf, 'env');
    const exceptPaths = asStringArray(raw.except_paths, errors, lineOf, 'except_paths');
    const why = typeof raw.why === 'string' ? raw.why.trim() : '';

    const surfaces = [paths.length > 0, commands.length > 0, domains.length > 0, env.length > 0].filter(Boolean).length;
    if (surfaces === 0) {
      errors.push({ line: lineOf('rule[]'), col: 0, message: `rule ${id || idx} 至少要写 paths / commands / domains / env 之一` });
    }
    if (exceptPaths.length > 0 && commands.length === 0) {
      errors.push({ line: lineOf('rule[]'), col: 0, message: `rule ${id || idx} 的 except_paths 只能和 commands 一起用（它表示「这些路径下的同名命令不算命中」）` });
    }
    for (const key of Object.keys(raw)) {
      if (!['id', 'effect', 'verdict', 'paths', 'commands', 'domains', 'env', 'except_paths', 'why'].includes(key)) {
        errors.push({ line: lineOf('rule[]'), col: 0, message: `rule ${id || idx} 未知字段 ${key}` });
      }
    }

    rules.push({ id, effect, verdict, paths, commands, domains, env, exceptPaths, why });
  });

  if (rules.length === 0 && errors.length === 0) {
    errors.push({ line: 0, col: 0, message: '策略里没有任何 [[rule]]：这等于全部走默认态' });
  }

  return { errors, policy: errors.length ? null : { version: POLICY_VERSION, defaults, rules } };
}

export function parsePolicy(text) {
  const parsed = parseToml(text);
  if (parsed.errors.length) return { ok: false, errors: parsed.errors };
  const checked = validatePolicy(parsed.value, parsed.keyLines);
  if (checked.errors.length) return { ok: false, errors: checked.errors };
  return { ok: true, policy: checked.policy };
}
