# agent-guard

**Agent 执行前的边界层。** 用一份可 diff 的文本策略 `guard.policy` 声明「可读 / 可改 / 可执行 / 需审批」的边界，给 coding agent 挂同一套前置裁决、人工审批与留痕。

> **边界声明（README 首行，别跳过）**：本项目防的是**误操作与越权尝试**，留下可复算的证据；它**不做 OS 级隔离，也不承诺对抗性防绕过**。真隔离是沙箱 / 容器的职责。所有被拦的动作都写进审计链，但审计链本身没有外部锚点时，能被整体重写（见 §6）。

## 1. 用途

四条依赖顺序落地：**调用审计日志 → 策略文件 → 审批队列 → 可视化配置**。

- 先只读记录（`observe`），拿真实调用回放策略、量化误拦（`check`）；
- 从历史归纳出初始白名单草案（`draft`），让人从「审草案」开始而不是从零写；
- 再开拦截（`run`），命中 `ask` 的挂起等人审批，超时无人值守降级 `deny`；
- 全程写 JSONL 审计链，任何一条被改都能被发现（`verify`）。

## 2. 状态

**进行中 · v0.3 端到端可跑**（2026-12-01）：在 v0.2 的三条短板（审计链外部锚点、命令归一剥包装器、审计追加加进程锁）与人工误拦口径之上，编辑器补了「目录权限矩阵」——任务跑之前点掉「这些文件可读、这些文件可改」，规则落进同一份 `guard.policy`。阶段、阻塞项与下一步见 `STATUS.md`；G0 钩子能力核查见 `docs/G0-钩子能力.md`；裁决内核与命令归一见 `docs/G1-裁决内核.md`；策略写法见 `docs/策略文件说明.md`。

## 3. 依赖与运行环境

- Node.js ≥ 20（本机实测 v22.23.2），**零运行时依赖**，只用 `node:` 内置模块。
- 平台：Windows 为主（路径大小写不敏感、盘符、`cmd /c` 解包）；Linux/macOS 亦可用，但 Windows 相关归一规则会顺带套用。
- 浏览器：单文件编辑器任意现代浏览器双击打开，零外部请求。

## 4. 运行方式

```bash
npm test                 # 75 项：内核 / 解析器 / 审计链（含锚点与并发）/ 审批队列 / 适配器 / 编辑器 / CLI 端到端
npm run demo             # 观察 → 回放 → 审计链复算 → 同义命令一致，全程不写主目录
npm run build:editor     # 把内核内联进 dist/guard-editor.html（单文件）

node src/cli.js init --dir .                       # 写一份 guard.policy 草案
node src/cli.js observe --harness claude-code < evt.json   # 只记录，不裁决
node src/cli.js check --policy guard.policy        # 回放历史：会拦多少、疑似误拦多少（启发式）
node src/cli.js draft --out draft.policy           # 从历史归纳初始白名单
node src/cli.js run --harness claude-code --policy guard.policy < evt.json   # 真拦截
node src/cli.js run --policy guard.policy --wait 120 < evt.json              # 挂起等审批
node src/cli.js review list                        # 待批条目
node src/cli.js review approve rv_1a2b3c4d        # 一次性放行（入审计链）
node src/cli.js review expire                      # 超时条目降级 deny
node src/cli.js label --out labels.json            # 生成人工标注模板（block 该拦 / pass 该放）
node src/cli.js check --policy guard.policy --label labels.json   # 人工口径的误拦率 / 精确率 / 漏拦率
node src/cli.js verify                             # 复算审计链
node src/cli.js anchor --to ../guard-anchors/anchors.jsonl      # 把链头哈希锚定到日志之外
node src/cli.js verify --anchor                    # 链 + 锚点一起校验
```

退出码：`0` allow / `2` deny（Claude Code 的阻断码）/ `3` ask / `4` 配置或输入错误。

### 4.1 挂到 Claude Code

把 `examples/claude-code-settings.json` 的内容合并进 `~/.claude/settings.json`（或项目级 `.claude/settings.json`），把 `command` 里的路径换成本机项目路径：

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash|Read|Write|Edit|Glob|Grep|WebFetch|WebSearch|mcp__.*",
        "hooks": [
          {
            "type": "command",
            "command": "node \"C:/Users/ASUS/Desktop/git sample/Agent护栏/agent-guard/src/cli.js\" run --harness claude-code --policy \"C:/Users/ASUS/Desktop/git sample/Agent护栏/agent-guard/examples/guard.policy\""
          }
        ]
      }
    ]
  }
}
```

`deny` 走退出码 2 + stderr（原因回喂模型），`ask` 走 JSON `permissionDecision: "ask"` 交给 Claude Code 自己的确认框，`allow` 走 `permissionDecision: "allow"`。**本机未实测整条链路**：详见 `docs/G0-钩子能力.md`（CLI 不在 PATH、`~/.claude/settings.json` 不存在）。

### 4.2 Codex 现在只能当审计器

本机 `~/.codex/config.toml` 只配了 `notify = [..., "turn-ended"]`（回合结束后通知），没有 `features.hooks`，也没有 `hooks.json`。所以：

```bash
node src/cli.js run --harness codex --mode audit --policy guard.policy < evt.json   # 只记录、不阻断
```

`--mode block` 是为「文档中存在但本机未启用」的 `PreToolUse` 预留的通道，**未实测前不要当作能拦住**。

### 4.3 可视化编辑器

```bash
npm run build:editor     # 生成 dist/guard-editor.html（已入库）
```

双击打开即可，三块联动：

1. **目录权限矩阵**（顶部）：行是目录（项目根 / `.env` / SSH / 云凭据 / 桌面 / 下载 / 临时 / 兜底），列是「可读 / 可改」，每格点一下循环 `允许 → 需审批 → 禁止`。改完按「应用到策略并模拟」：规则写进 `guard.policy`（同 id 覆盖、新 id 追加，预览块先摆出来，不静默覆盖），右栏随即重判。
2. **策略文本**（左栏）：`guard.policy`，解析错误给行号；矩阵和手写是同一份文件，不存在第二处真源。
3. **样例裁决**（右栏）：内置 30+ 条样例调用，逐条看 allow / ask / deny、命中规则与原因，并统计疑似误拦与从未命中的死规则；也能粘贴真实审计 JSONL 覆盖样例。

矩阵的两个诚实细节：**格子初始状态来自内核**（拿探针路径问一次当前策略，不是写死的默认值）；**行与行会重叠**（桌面天然包含项目根、`**` 兜底覆盖全部），所以每行标了「连带覆盖：××」，给桌面设 `禁止` 会真的把项目文件一起禁掉——合并后会立刻重读矩阵，把连带结果摆在眼前。

零外部请求，断网可用。内置的是一份**演示策略**（比 `examples/guard.policy` 多 env 与 MCP 例子），「恢复默认策略」只还原它，不会碰你的磁盘文件。

## 5. 参考来源

本主题 `参考/` 下的素材（**只做参考，永不提交本仓库**）：

- `../参考/立项方案.md` —— 方向立项方案：四块形态、依赖顺序（审计日志 → 策略文件 → 审批队列 → 可视化）、G0a/G0b–G5 里程碑与第 3 周止损条件、两条需求证据（HN 4,400 帖统计、Magellan 需求雷达）。

借鉴了什么：交付物清单、四块硬约束（策略文件唯一真源 / 审批队列带超时降级 / 审计链可复算 / 策略文件自身写保护）、「先干跑后拦截」的启动顺序、以及明确「不做 OS 级隔离、不做语义判断」的边界。

## 6. 已知边界

- **锚点要靠外部位置才有意义**：`guard anchor` 已能把链头哈希写到日志之外，但默认的 `~/.guard/anchors.jsonl` 与日志同机，攻击者能同时改掉两者；要把 `--to` 的目标提交到**另一个**仓库（或纸面/时间戳服务）才算真锚定。
- **包装器剥离只认固定名单**：`sudo` / `doas` / `env` / `nohup` / `time` / `command` / `exec` / `xargs` / `timeout` / `nice` 等已剥，名单外的自建包装脚本（`./wrap.sh rm -rf /`）或 `find -delete` 这类「别的程序替你删」仍会漏。
- **不做变量展开**：`rm -rf $HOME`、`$(...)`、反引号按字面处理。
- **Codex 侧暂无执行前阻断**：见 §4.2，这是 G0 核查后的止损降级，不是配置问题。
- **MCP 工具只记录不裁决**：`kind = other` 走默认态；要按 server 粒度管，需要额外规则面（v0.2）。
- **并发锁是进程级的**：同一台机器多进程追加安全（已测 8 进程 × 5 条不丢），跨机器共享一个日志文件仍不安全。
- **误拦率要人工标注才算数**：`check` 默认给的是启发式疑似误拦；正式误拦率靠 `label` 填 `block` / `pass` 后算，标注本身没有自动来源。

## 7. 日期

创建 2026-12-01，最后更新 2026-12-01。



