// 编辑器与本地服务之间的桥（只有 `npm run editor` 起的服务才会注入这段）。
//
// 约定：dist/guard-editor.html 本身不带任何网络调用，双击打开永远是「纯静态」；
// 需要读写真实 guard.policy 时由服务注入本文件 + 一次性 token，页面检测到
// window.GuardBridge 才启用「保存到 guard.policy」。
'use strict';

(function attachGuardBridge() {
  const config = window.GUARD_BRIDGE_CONFIG;
  if (!config || !config.token) return;
  const token = config.token;

  const headers = { 'x-guard-token': token };

  async function toJson(response) {
    let payload = null;
    try {
      payload = await response.json();
    } catch {
      payload = { ok: false, error: `HTTP ${response.status}` };
    }
    if (!response.ok) {
      const error = new Error(payload.error || `HTTP ${response.status}`);
      error.payload = payload;
      throw error;
    }
    return payload;
  }

  window.GuardBridge = {
    mode: 'server',
    policyPath: config.policyPath,
    auditPath: config.auditPath,

    async loadPolicy() {
      return toJson(await fetch('/api/policy', { headers, cache: 'no-store' }));
    },

    async savePolicy(text) {
      return toJson(await fetch('/api/policy', {
        method: 'PUT',
        headers: { ...headers, 'content-type': 'text/plain;charset=utf-8' },
        body: text,
      }));
    },

    async status() {
      return toJson(await fetch('/api/status', { headers, cache: 'no-store' }));
    },

    // 体检：只读接口，不碰策略文件。
    async doctor() {
      return toJson(await fetch('/api/doctor', { headers, cache: 'no-store' }));
    },

    // 真钩子自测：同样只读，但会起 8 个子进程（settings.json 里那条命令本身）。
    async selftest() {
      return toJson(await fetch('/api/selftest', { method: 'POST', headers, cache: 'no-store' }));
    },
  };
})();
