# CHANGELOG

版本号以 `package.json` 为准；发布走 GitHub Release（tag + tarball），不走 npm registry（原因见 README §0）。

以下条目据 `STATUS.md` 阶段记录与各版本对应提交整理，日期取自这些提交（git 记录，均为 2026-12-03），未补写未经记录的内容。

## [0.13.6] - 2026-12-03

### 新增
- `agent-guard setup --upgrade-policy`：读现有 `~/.guard/guard.policy`，只追加缺失的保护（`guard-self-protect-hook` / `preset-env-secrets`），原有规则一条不动；追加后再解析一遍确认没写坏，写前备份 `guard.policy.bak-<时间戳>`，可重复跑（齐了就提示不动它），支持 `--dry-run`。
- `doctor` 中 `hook-protect` 那条 warn 的 fix 文案改为先指向 `--upgrade-policy`。

### 验证
- 真机旧策略副本：dry-run 报「会补 2 条」→ 真跑追加 2 条 + 备份 → `doctor` 0 退出全过 → `selftest` 8/8。
- 测试新增「--upgrade-policy：只追加、写前备份、幂等」；Windows 139 / Linux 140 通过。

## [0.13.5] - 2026-12-03

### 新增
- 自测进编辑器：体检那一格新增「跑一次真钩子自测」按钮，前端调 `Bridge.selftest()` → 本地服务 `POST /api/selftest`（同一 token 鉴权、只读）→ 服务端跑 `runSelftest` 并把结构化报告回给页面。
- 页面逐行渲染 8 个场景的标题、期望、实际、退出码与理由原文（截 160 字），失败行标红，末尾单列审计链是否完整；文件直开（没有 Bridge）时明确提示需要本地服务。

### 验证
- `test/editor-server.test.mjs` 新增一条（无 token 401、带 token 返回 8 行全 ok、审计链完整、策略文件字节不变），全套 138 通过；截图核对 `guard-selftest-ui.png`。

## [0.13.4] - 2026-12-03

### 新增
- `src/selftest.js` + `guard selftest`（`agent-guard selftest` 走同一入口、`npm run selftest`）：从 `~/.claude/settings.json` 挑出本项目那条 `run --harness claude-code` 命令，按 PreToolUse 协议起子进程灌 8 个真实形状的载荷，核对退出码与 `permissionDecision`，并复算写进去的审计链。只读，支持 `--json`、`--keep`，退出码 0 全对 / 1 有不符 / 2 钩子没装。

### 验证
- 新增 `test/selftest.test.mjs` 4 项（命令识别、没装钩子退 2、真钩子 8/8 + 链完整、假钩子一律 allow 时必须红）；Windows 137 通过（1 条 POSIX 用例 skip）/ Linux 138 全过。

## [0.13.3] - 2026-12-03

### 变更
- 包名 `agent-guard` 在 npm 官方源已被另一项目占用（1.2.2，做 LLM 成本保护的 AgentGuard Team），改名为 `agent-guard-cli`；两个 bin 名 `agent-guard` / `guard` 不变，文档里的命令用法不用改，只有 `npm i -g` 一处换成新包名。
- 记录本机 npm 默认源为只读镜像 `registry.npmmirror.com`，发布需显式 `--registry https://registry.npmjs.org`；`npm publish --dry-run` 预演通过（`+ agent-guard-cli@0.13.3`，37 文件）。

### 验证
- 测试 133 项仍全过（只有 packaging 用例断言 bin 名，与包名无关）。

## [0.13.2] - 2026-12-03

### 新增
- 体检补第 10 条探针「工作区外写文件要经过人」：allow 参与 exec 后旧探针会被更具体的 deny 先接住，`outside-repo-write` 从没命中，`doctor` 会把它误报成「该拦却从没拦过」。

### 验证
- Linux 云主机接真 `claude` 2.1.334 headless（mock 模型层）复核六场景：仓库内读 `allow/repo-read`、仓库内写 `allow/repo-write`（文件真写进去）、工作区内 `rm -rf` → `ask`（归因 `danger-exec` 并写明降级）、工作区外 `rm -rf` → `deny`（目标事后仍在）、`curl` 未知域名 → `ask` 带域名、`Write` 到工作区外 → `ask/outside-repo-write`。
- 探针 9 → 10，测试、编辑器文案、README/STATUS 同步；Linux 全套 134 项 0 跳过。