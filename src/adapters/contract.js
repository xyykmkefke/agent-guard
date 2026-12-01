// 适配器契约层：harness hook 输入 → 契约 §2 的 event → 注入的 decide → 结构化裁决。
// 事件的构造只走内核 src/kernel/event.js 这一处，避免「两套事件形状」漂移；
// decide 仍由调用方注入，因此本层不依赖策略装载与审计存储。

import os from 'node:os';
import { eventFromToolCall, eventKindForTool, resolvePath, extractDomain, normalizeToolName } from '../kernel/event.js';

export const HARNESS_NAMES = ['claude-code', 'codex', 'manual', 'replay'];

export const VERDICTS = ['allow', 'ask', 'deny'];

export const MAX_RAW_CHARS = 2000;

export function isValidHarness(name) {
  return HARNESS_NAMES.includes(name);
}

// 兼容旧接口：给出工具名与入参的分类结果（判定仍以 event.kind 为准）
export function classifyTool(toolName, toolInput) {
  const input = toolInput && typeof toolInput === 'object' ? toolInput : {};
  const kind = eventKindForTool(toolName);
  const cls = { kind, command: undefined, paths: [], domain: undefined, env: [] };
  if (kind === 'exec') cls.command = String(input.command ?? input.cmd ?? '');
  if (kind === 'read' || kind === 'write') {
    const raw = input.file_path ?? input.path;
    if (raw !== undefined && raw !== null) cls.paths = [raw];
  }
  if (kind === 'net') cls.domain = extractDomain(input.url ?? input.domain ?? '');
  return cls;
}

export function toAbsolutePath(value, cwd, home = os.homedir()) {
  return resolvePath(value, cwd, home);
}

export function buildEvent(options) {
  const { harness, toolName, toolInput, cwd, session, ts, id, home } = options;
  const event = eventFromToolCall({
    tool: String(toolName ?? ''),
    input: toolInput && typeof toolInput === 'object' ? toolInput : {},
    cwd: String(cwd ?? process.cwd()),
    home: home ?? os.homedir(),
    harness,
    session,
    ts,
    id,
  });
  return event;
}

// 解析 hook 收到的原始 stdin JSON；坏 JSON / 非对象 / 缺 tool_name 都判为不可信，交由上层 fail-closed。
export function parseHookPayload(stdinText) {
  const text = String(stdinText ?? '');
  if (!text.trim()) return { ok: false, error: 'stdin 为空，未收到 hook 输入' };
  let data;
  try {
    data = JSON.parse(text);
  } catch (err) {
    return { ok: false, error: `stdin JSON 解析失败：${err.message}` };
  }
  if (data === null || typeof data !== 'object' || Array.isArray(data)) {
    return { ok: false, error: 'stdin JSON 必须是对象' };
  }
  if (typeof data.tool_name !== 'string' || data.tool_name.trim() === '') {
    return { ok: false, error: '缺少 tool_name 字段，无法判定工具类型' };
  }
  return { ok: true, data };
}

// 调用注入的 decide；未注入、抛异常或返回非法三态时一律 fail-closed 为 deny，绝不放行。
export function evaluate(event, policy, decide, options = {}) {
  if (typeof decide !== 'function') {
    return { verdict: 'deny', ruleId: null, reason: 'decide 未注入，按 fail-closed 阻断', hits: [], normalized: {} };
  }
  let outcome;
  try {
    outcome = decide(event, policy, options);
  } catch (err) {
    return { verdict: 'deny', ruleId: null, reason: `裁决内核异常，按 fail-closed 阻断：${err.message}`, hits: [], normalized: {} };
  }
  if (!outcome || !VERDICTS.includes(outcome.verdict)) {
    return { verdict: 'deny', ruleId: null, reason: '裁决返回结构不合法，按 fail-closed 阻断', hits: [], normalized: {} };
  }
  return {
    verdict: outcome.verdict,
    ruleId: outcome.ruleId ?? null,
    reason: typeof outcome.reason === 'string' ? outcome.reason : '',
    hits: Array.isArray(outcome.hits) ? outcome.hits : [],
    normalized: outcome.normalized ?? {},
  };
}

export function normalizeTool(toolName) {
  return normalizeToolName(toolName);
}
