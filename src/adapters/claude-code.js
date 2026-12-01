// Claude Code PreToolUse 适配层：stdin JSON → 契约 event → decide → Claude Code 官方输出载荷。
// decide 由外部注入；本文件不静态 import 内核。

import os from 'node:os';
import { buildEvent, evaluate, parseHookPayload } from './contract.js';

// 三态裁决映射到 Claude Code 的输出：
// - deny：退出码 2，原因写 stderr，PreToolUse 下工具调用被阻断，stderr 回喂给模型；
// - ask：退出码 0，stdout 输出 JSON permissionDecision = "ask"，弹常规权限确认框；
// - allow：退出码 0，stdout 输出 JSON permissionDecision = "allow"，跳过交互确认。
function payloadFor(verdict, reason) {
  if (verdict === 'deny') {
    return { exitCode: 2, stdout: null, stderr: reason || '被护栏策略阻断', blockable: true };
  }
  const decision = verdict === 'ask' ? 'ask' : 'allow';
  return {
    exitCode: 0,
    stdout: JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: decision,
        permissionDecisionReason: reason,
      },
    }),
    stderr: null,
    blockable: true,
  };
}

function failClosed(reason) {
  return {
    ok: false,
    harness: 'claude-code',
    event: null,
    verdict: 'deny',
    ruleId: null,
    reason,
    decision: 'deny',
    payload: { exitCode: 2, stdout: null, stderr: `护栏 fail-closed 阻断：${reason}`, blockable: true },
  };
}

export function runClaudeCodeHook(options) {
  const { stdinText, policy, decide, cwd, session, home = os.homedir() } = options;
  const parsed = parseHookPayload(stdinText);
  if (!parsed.ok) return failClosed(parsed.error);
  const data = parsed.data;
  const toolInput = data.tool_input && typeof data.tool_input === 'object' ? data.tool_input : {};
  const event = buildEvent({
    harness: 'claude-code',
    toolName: data.tool_name,
    toolInput,
    cwd: data.cwd ?? cwd,
    session: data.session_id ?? session,
    home,
  });
  const result = evaluate(event, policy, decide, { home });
  return {
    ok: true,
    harness: 'claude-code',
    event,
    verdict: result.verdict,
    ruleId: result.ruleId,
    reason: result.reason,
    hits: result.hits,
    normalized: result.normalized,
    decision: result.verdict,
    payload: payloadFor(result.verdict, result.reason),
  };
}
