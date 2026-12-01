- 状态:进行中
- 创建日期:2026-12-01
- 最后更新:2026-12-01
- 一句话说明:Agent 执行前的边界层——统一策略文件 + 三态裁决 + 审批队列 + 可复算的调用审计链。
- 归档原因(仅已归档时填):—

## 阶段

- **v0.1 端到端可跑（2026-12-01）**
  - 已落地：`guard.policy` TOML 子集解析器（子集外语法报错带行号）、三态裁决内核（path glob / argv 归一 / 域名 / env）、JSONL 审计链（sha256 + `prev_hash`）、审批队列（挂起 / 批 / 拒 / 超时降级 deny）、CLI 七命令（init / observe / check / draft / run / review / verify）、Claude Code 与 Codex 适配器、单文件可视化编辑器（内核内联，零外部请求）。
  - 验收：`node --test` 59 项全过（含适配器 20、编辑器 12）；G1 十组同义命令（含 `sh -c`、`cmd /c`、`&&`、`;`、`|`）canonical 与裁决一致；审计链篡改 / 删条目均被抓；`guard draft` 能从观察日志产出可解析草案。
  - G0 核查：Claude Code 文档支持 PreToolUse 阻断（本机未实测，CLI 不在 PATH、无 settings.json）；**Codex 本机只有 `notify`（turn-ended 事后通知），无 `features.hooks`，故按止损条款降级为 record-only 审计器**。

## 阻塞项 / 待决

1. **端到端未在真 harness 上跑通**：两套 hook 载荷只过了单测；需要在装了 Claude Code CLI 的机器上注册 `settings.json` 并用真实会话验证「阻断 / 弹确认 / 放行」三态。
2. **Codex 阻断能力待实测**：`--mode block` 只是预留通道；第三方资料称 Codex hook 仅 deny 可阻断，未经官方文档逐字确认，也未本机实测。
3. **审计链缺外部锚点**：链式 hash 只能抓局部改动；整体重写需要把头哈希存到别处（v0.2 考虑 `guard anchor`）。
4. **误拦率口径还只有启发式**：`check` 的「疑似误拦」按「仓库内读写 + 读类命令」判定，未接人工标注；G2 的真实误拦率需要在观察日志上标一轮。
5. **命令归一不解包装器**：`sudo` / `xargs` / `env` 未剥，漏拦但仍由默认 `ask` 兜住。

## 范围变更记录

- 2026-12-01：立项时「先支持哪两个 harness」定为 Claude Code + Codex；G0b 核查发现 Codex 本机无执行前 hook，按立项方案 §4 止损条款降级为「审计器」，不改做沙箱。
