// 工具调用 → 归一事件（契约 §2）。事件是裁决与审计的唯一输入形状。

const EXEC_TOOLS = new Set(['bash', 'shell', 'run_command', 'exec', 'terminal', 'run_terminal_cmd', 'run_shell_command']);
const READ_TOOLS = new Set(['read', 'view', 'glob', 'grep', 'list_dir', 'list_directory', 'search_files', 'notebook_read']);
const WRITE_TOOLS = new Set(['write', 'create_file', 'edit', 'str_replace', 'multiedit', 'apply_patch', 'notebook_edit', 'delete_file', 'move_file']);
const NET_TOOLS = new Set(['webfetch', 'web_fetch', 'websearch', 'web_search', 'fetch', 'browse', 'http_request']);
const ENV_TOOLS = new Set(['env', 'printenv', 'set_env']);

export function normalizeToolName(tool) {
  return String(tool ?? '').trim().toLowerCase();
}

export function eventKindForTool(tool) {
  const name = normalizeToolName(tool);
  if (name.startsWith('mcp__')) return 'other';
  if (EXEC_TOOLS.has(name)) return 'exec';
  if (READ_TOOLS.has(name)) return 'read';
  if (WRITE_TOOLS.has(name)) return 'write';
  if (NET_TOOLS.has(name)) return 'net';
  if (ENV_TOOLS.has(name)) return 'env';
  return 'other';
}

export function toPosixPath(value) {
  return String(value ?? '').replace(/\\/g, '/');
}

export function resolvePath(input, cwd, home) {
  const raw = toPosixPath(input).trim();
  if (!raw) return '';
  if (/^~(?=\/|$)/.test(raw)) {
    const rest = raw.slice(1);
    if (!home) return raw;
    return `${toPosixPath(home).replace(/\/$/, '')}${rest}`;
  }
  if (raw.startsWith('/') || /^[A-Za-z]:\//.test(raw)) return raw;
  const base = toPosixPath(cwd ?? '').replace(/\/$/, '');
  const joined = base ? `${base}/${raw}` : raw;
  return collapseDots(joined);
}

function collapseDots(path) {
  const absolute = path.startsWith('/') || /^[A-Za-z]:\//.test(path);
  const prefix = /^([A-Za-z]:)/.exec(path);
  const parts = path.replace(/^[A-Za-z]:/, '').split('/');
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
  if (prefix) return `${prefix[1]}/${body}`;
  return absolute ? `/${body}` : body;
}

export function extractDomain(url) {
  const raw = String(url ?? '').trim();
  if (!raw) return '';
  let host = raw;
  const scheme = host.match(/^[a-z][a-z0-9+.-]*:\/\//i);
  if (scheme) host = host.slice(scheme[0].length);
  host = host.split(/[?#]/)[0].split('/')[0];
  host = host.split('@').pop();
  host = host.replace(/:\d+$/, '');
  return host.toLowerCase();
}

function truncateRaw(value) {
  if (value === undefined) return undefined;
  let text;
  try {
    text = JSON.stringify(value);
  } catch {
    text = String(value);
  }
  if (text === undefined) return undefined;
  return text.length > 2000 ? `${text.slice(0, 2000)}…(截断)` : text;
}

function pickPaths(input) {
  const raw = [];
  const candidates = [
    input?.file_path, input?.path, input?.notebook_path, input?.target,
    input?.old_path, input?.new_path, input?.source, input?.destination,
  ];
  for (const item of candidates) {
    if (typeof item === 'string' && item.trim()) raw.push(item);
    else if (Array.isArray(item)) raw.push(...item.filter((x) => typeof x === 'string'));
  }
  return raw;
}

let SEQ = 0;

export function eventFromToolCall(call = {}) {
  const tool = String(call.tool ?? 'unknown');
  const input = call.input ?? {};
  const cwd = call.cwd ?? '';
  const home = call.home ?? '';
  const kind = call.kind ?? eventKindForTool(tool);
  const event = {
    v: 1,
    id: call.id ?? `evt_${Date.now().toString(36)}${(SEQ += 1).toString(36)}`,
    ts: call.ts ?? new Date().toISOString(),
    harness: call.harness ?? 'manual',
    session: call.session,
    tool,
    kind,
    cwd: toPosixPath(cwd),
    raw: truncateRaw(input),
  };

  if (kind === 'exec') {
    event.command = String(input.command ?? input.cmd ?? input.script ?? '');
  } else if (kind === 'read' || kind === 'write') {
    const paths = pickPaths(input).map((p) => resolvePath(p, cwd, home)).filter(Boolean);
    if (paths.length === 0 && (normalizeToolName(tool) === 'glob' || normalizeToolName(tool) === 'grep')) {
      paths.push(resolvePath(input.path ?? '.', cwd, home));
    }
    event.paths = paths;
  } else if (kind === 'net') {
    event.domain = extractDomain(input.url ?? input.domain ?? input.host ?? '');
  } else if (kind === 'env') {
    const keys = input.keys ?? input.env ?? input.name;
    event.env = Array.isArray(keys) ? keys.map(String) : keys ? [String(keys)] : [];
  }

  return event;
}
