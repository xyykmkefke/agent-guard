// Codex 适配层。按本机核对事实：当前安装只配置了 notify（turn-ended 事后通知），
// lifecycle hooks 未启用，因此默认走 record-only（审计器）模式：只记录事件与裁决到审计链，
// 不在工具执行前翻转裁决。block 模式对应文档中 features.hooks 门控的 PreToolUse 能力，
// 本机未实测，接入前必须在目标机器上验证。

import os from 'node:os';
import { buildEvent, evaluate, parseHookPayload } from './contract.js';

export const CODEX_MODES = ['audit', 'block'];

function recordPayload(event, result, note) {
  return {
    exitCode: 0,
    stdout: JSON.stringify({
      record: {
        harness: 'codex',
        mode: 'audit',
        blockable: false,
        event,
        verdict: result.verdict,
        ruleId: result.ruleId,
        reason: result.reason,
        note,
      },
    }),
    stderr: null,
    blockable: false,
  };
}

function failClosedRecord(reason) {
  return {
    ok: false,
    harness: 'codex',
    event: null,
    verdict: 'deny',
    ruleId: null,
    reason,
    decision: 'record',
    mode: 'audit',
    payload: {
      exitCode: 0,
      stdout: JSON.stringify({ record: { harness: 'codex', mode: 'audit', blockable: false, ok: false, reason } }),
      stderr: null,
      blockable: false,
    },
  };
}

export function runCodexHook(options) {
  const { stdinText, policy, decide, cwd, session, home = os.homedir(), mode = 'audit' } = options;
  const activeMode = CODEX_MODES.includes(mode) ? mode : 'audit';
  const parsed = parseHookPayload(stdinText);
  if (!parsed.ok) return failClosedRecord(parsed.error);
  const data = parsed.data;
  const toolInput = data.tool_input && typeof data.tool_input === 'object' ? data.tool_input : {};
  const event = buildEvent({
    harness: 'codex',
    toolName: data.tool_name,
    toolInput,
    cwd: data.cwd ?? cwd,
    session: data.session_id ?? session,
    home,
  });
  const result = evaluate(event, policy, decide, { home });

  if (activeMode === 'audit') {
    return {
      ok: true,
      harness: 'codex',
      event,
      verdict: result.verdict,
      ruleId: result.ruleId,
      reason: result.reason,
      hits: result.hits,
      normalized: result.normalized,
      decision: 'record',
      mode: activeMode,
      payload: recordPayload(event, result, 'record-only：事后审计，不在执行前阻断'),
    };
  }

  // block 模式（文档能力，未本机实测）：Codex PreToolUse 仅 deny 可阻断；
  // allow / ask 在部分版本不被支持，这里不产生任何裁决动作，交由 Codex 自身审批策略处理。
  if (result.verdict === 'deny') {
    return {
      ok: true,
      harness: 'codex',
      event,
      verdict: result.verdict,
      ruleId: result.ruleId,
      reason: result.reason,
      hits: result.hits,
      normalized: result.normalized,
      decision: 'deny',
      mode: activeMode,
      payload: { exitCode: 2, stdout: null, stderr: result.reason || '被护栏策略阻断', blockable: true },
    };
  }
  return {
    ok: true,
    harness: 'codex',
    event,
    verdict: result.verdict,
    ruleId: result.ruleId,
    reason: result.reason,
    hits: result.hits,
    normalized: result.normalized,
    decision: result.verdict,
    mode: activeMode,
    payload: { exitCode: 0, stdout: null, stderr: null, blockable: false },
  };
}
