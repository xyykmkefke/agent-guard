- 状态:进行中
- 创建日期:2026-12-01
- 最后更新:2026-12-01
- 一句话说明:Agent 执行前的边界层——统一策略文件 + 三态裁决 + 审批队列 + 可复算的调用审计链。
- 归档原因(仅已归档时填):—

## 阶段

- **v0.2 三条短板已补（2026-12-01）**
  - 审计链外部锚点：`guard anchor` 把 `{ts, count, head}` 写到日志之外（`~/.guard/anchors.jsonl`，`--to` 可写外部副本），`guard verify --anchor` 抓截断与整体重写。
  - 审计追加加进程锁：`withFileLock`（`O_EXCL` 建锁、20ms 轮询、>10s 视为遗留强抢、15s 超时报错），实测 8 进程 × 5 条 = 40 条不丢、`seq` 连续。
  - 命令归一剥包装器：`sudo` / `doas` / `env` / `nohup` / `time` / `command` / `exec` / `xargs` / `timeout` / `nice` / `ionice` / `stdbuf` / `setsid`，并支持「包装器 + shell -c」交替解包（`sudo sh -c "…"`）；单个 `&` 视为分隔符（`2>&1` 不切）。
  - 误拦率人工口径：`guard label` 生成标注模板（`block` 该拦 / `pass` 该放），`guard check --label` 输出误拦率 / 精确率 / 漏拦率 / 覆盖率；无标注时明确标注为「启发式」。
  - 验收：`node --test` 69 项全过（新增包装器 2、锚点与并发 6、label 与 anchor CLI 2）。
- **v0.1 端到端可跑（2026-12-01）**
  - 已落地：`guard.policy` TOML 子集解析器（子集外语法报错带行号）、三态裁决内核（path glob / argv 归一 / 域名 / env）、JSONL 审计链（sha256 + `prev_hash`）、审批队列（挂起 / 批 / 拒 / 超时降级 deny）、CLI（init / observe / check / draft / run / review / verify / label / anchor）、Claude Code 与 Codex 适配器、单文件可视化编辑器（内核内联，零外部请求）。
  - G0 核查：Claude Code 文档支持 PreToolUse 阻断（本机未实测，CLI 不在 PATH、无 settings.json）；**Codex 本机只有 `notify`（turn-ended 事后通知），无 `features.hooks`，故按止损条款降级为 record-only 审计器**。

## 阻塞项 / 待决

1. **端到端未在真 harness 上跑通**：两套 hook 载荷只过了单测；需要在装了 Claude Code CLI 的机器上注册 `settings.json` 并用真实会话验证「阻断 / 弹确认 / 放行」三态。
2. **Codex 阻断能力待实测**：`--mode block` 只是预留通道；第三方资料称 Codex hook 仅 deny 可阻断，未经官方文档逐字确认，也未本机实测。
3. **锚点副本仍未真正外出**：`anchor --to` 只是写到本机另一个路径；真正的外部锚定（另一个仓库 / 时间戳服务 / 纸面）需要人在流程上落实，工具做不到。
4. **误拦率缺真实标注数据**：机制已就位（`label` / `check --label`），但还没在真实观察日志上标过一轮；G2 指标需要一次人工标注。
5. **包装器剥离只认固定名单**：`find -delete`、`perl -e 'unlink …'`、自定义包装脚本（`./wrap.sh rm -rf /`）仍按字面处理；变量展开与 shell 别名映射也未做。
6. **跨机并发不安全**：文件锁是进程级的，多台机器共写同一个日志文件仍会互相覆盖。

## 范围变更记录

- 2026-12-01：立项时「先支持哪两个 harness」定为 Claude Code + Codex；G0b 核查发现 Codex 本机无执行前 hook，按立项方案 §4 止损条款降级为「审计器」，不改做沙箱。
- 2026-12-01：用户选择「跳过真 harness 验证」，改做三条增强（锚点 / 包装器 / 并发锁）与误拦率人工标注口径；打包为 v0.2。
