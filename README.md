# agent-guard

> **已封存（2026-12-18）**：本仓库不再维护、不接受功能改动；内容保留供查阅与复用。封存原因与复用提示见 [STATUS.md](STATUS.md)；解封须先在工作区 `TODO.md` 封存登记表登记原因。

**Agent 执行前的边界层。** 用一份可 diff 的文本策略 `guard.policy` 声明「可读 / 可改 / 可执行 / 需审批」的边界，给 coding agent 挂同一套前置裁决、人工审批与留痕。

> **边界声明（README 首行，别跳过）**：本项目防的是**误操作与越权尝试**，留下可复算的证据；它**不做 OS 级隔离，也不承诺对抗性防绕过**。真隔离是沙箱 / 容器的职责。所有被拦的动作都写进审计链，但审计链本身没有外部锚点时，能被整体重写（见 §6）。

## 0. 五分钟上手（给第一次用的人）

装、配、看三步。两条装法，命令只差一个前缀：仓库里用 `npm run …`，装成包之后用 `agent-guard …`（npm 包名是 gent-guard-cli：gent-guard 已被另一个项目占用）。不满意都有一条撤销命令。

**第一步 · 装（一条命令，改什么都先说清楚）**

```bash
# A. 仓库里（clone 之后）
npm run setup --dry-run   # 先看它打算改什么，不落盘
npm run setup             # 真装

# B. 装成包（仓库已公开，不需要 npm 账号）
npm i -g github:xyykmkefke/agent-guard        # 直接从 GitHub 装，走 master
# 或钉到具体版本（发布页附件）：
# npm i -g https://github.com/xyykmkefke/agent-guard/releases/download/v0.13.6/agent-guard-cli-0.13.6.tgz
# 不走 npm registry：npm 自 2025 起发布强制 2FA，本项目不为此维护账号，所以不打算发公共包（别去试 npm i -g agent-guard-cli，会 404）
agent-guard setup --dry-run
agent-guard setup
```

装完包名与命令名的关系只有一个：包叫 `agent-guard-cli`，装进来的两个命令还是 `agent-guard` 和 `guard`。

它只做三件事：检查 Node 版本（<20 直接退出，不改任何文件）；把默认策略写到 `~/.guard/guard.policy`（**已存在就不动**，`--force` 才覆盖；只想给旧策略补上新保护用 `--upgrade-policy`，见下）；把一条 `PreToolUse` 钩子合并进 `~/.claude/settings.json`——写前备份成 `settings.json.bak-<时间戳>`，重复跑结果不变，你自己已有的钩子一个不动。

策略是旧版（比如从 v0.12 装上来的）时，不要用 `--force` 覆盖——那会丢掉你改过的规则。用 `agent-guard setup --upgrade-policy`：它读现有策略，只**追加**缺的保护（`guard-self-protect-hook`：把 `~/.claude/settings.json`、`~/.claude/settings.local.json`、`~/.codex/config.toml` 加进 deny；`preset-env-secrets`：凭据变量 ask），原有规则一条不动，写前备份成 `guard.policy.bak-<时间戳>`，重复跑是幂等的（齐了就提示"都齐了"）。加 `--dry-run` 先看会补哪几条。升级完 `doctor` 直接 0 退出、`selftest` 8/8。

装完它会立刻体检一次（只读），最后一行就是结论：`体检：✓ 全过（… 项…）`，或者指出哪条防护没生效。不想看就加 `--no-doctor`。

**第二步 · 配（不想读 TOML 就点格子，点完直接落盘）**

```bash
npm run editor        # 仓库里
agent-guard editor    # 装成包之后
```

启动本地编辑器并打开浏览器（默认 http://127.0.0.1:8788/）。

这一版页面读写的就是你真实的 `~/.guard/guard.policy`：矩阵里点「可读 / 可改」、预设里点命令/域名/变量，按「应用到策略」后右栏立刻用历史调用复算影响，满意就按「保存到 guard.policy」直接写盘（写前自动备份成 `guard.policy.bak-<时间戳>`；有解析错误会拒绝写入并标出行号）。

不想起服务也行：双击 `dist/guard-editor.html`（单文件、零外部请求、断网可用）同样能点，但保存是「下载文件」，需要你手动覆盖到 `~/.guard/guard.policy`。想手写就照 `docs/策略文件说明.md`，起步样例在 `examples/guard.policy`。

三态只有三个词，含义是固定的：`allow` 直接放行；`ask` 挂起等你批（无人值守超时降级 `deny`）；`deny` 一票否决，不管别处怎么写。

**第三步 · 看（装完怎么确认真的生效）**

```bash
npm run doctor                       # 一条命令体检：策略/钩子/十条防护探针/审计链，只读
npm run selftest                     # 拿 settings.json 里那条真钩子命令跑 8 个场景（只读）
npm run setup:status                 # 钩子装了没、策略在哪、审计已有几条
npm run guard -- check               # 用历史调用回放：会拦多少、疑似误拦多少
npm run guard -- run --harness claude-code < evt.json   # 拿一条真实事件看裁决与退出码
```

装成包之后把前缀换掉即可：`agent-guard doctor` / `agent-guard selftest` / `agent-guard setup --status` / `agent-guard check` / `agent-guard run …`。

`doctor` 问的是**内核**，`selftest` 问的是**装进去的那条钩子命令**。两者互补：doctor 全绿只能证明策略与内核没问题；settings.json 里路径过期、引号拼错、脚本没被执行这三类事故，只有 `selftest` 抓得出来——它按 Claude Code 的 PreToolUse 协议起子进程、灌真实形状的载荷，核对退出码与 `permissionDecision`，顺带确认这几条调用都接进了审计链。退出码 0 全对 / 1 有不符 / 2 钩子没装。编辑器的体检格里也有同一个入口：按钮「跑一次真钩子自测」（需要 `agent-guard editor` 起的本地服务）。

`doctor` 是这一版最该先跑的一条：它不读规则文本猜，而是拿探针真问内核，所以"规则写了但被更具体的规则挡住"这种问题也会暴露。退出码 0 全过 / 1 有警告 / 2 有缺口，可以直接接 CI；页面上也有同一份结论（顶部「体检」面板）。

钩子只在 Claude Code **会话启动时**读 `settings.json`，所以装完要重开一个会话才生效。退出码就是结论：0 放行 / 2 拒绝 / 3 待审批 / 4 配置错。

**撤**

```bash
npm run uninstall      # 只摘掉 guard 自己的那条钩子，策略与审计日志保留（不销毁证据）
npm run setup -- --force   # 想重置默认策略
```

一句话边界：**Codex 只有回合结束通知，guard 在 Codex 下只能记录、不能拦**（证据见 `docs/G0-钩子能力.md`）；Claude Code 的三态拦截已在真机 CLI 上跑过四场景（`docs/真机实测-ClaudeCode.md`），但用的是 mock 模型层——真实模型会不会换个写法绕开归一，仍属 `STATUS.md` 已知项。跨平台：Linux 上跑过 133 项测试（当时的数字，当前测试数见 §2 与 `STATUS.md`）+ 空 `HOME` 安装 + 钩子层六种裁决 + 编辑器读写，`npm i -g` 的软链入口也验过（`docs/真机实测-Linux.md`）；macOS 还没跑。

## 1. 用途

四条依赖顺序落地：**调用审计日志 → 策略文件 → 审批队列 → 可视化配置**。

- 先只读记录（`observe`），拿真实调用回放策略、量化误拦（`check`）；
- 从历史归纳出初始白名单草案（`draft`），让人从「审草案」开始而不是从零写；
- 再开拦截（`run`），命中 `ask` 的挂起等人审批，超时无人值守降级 `deny`；
- 全程写 JSONL 审计链，任何一条被改都能被发现（`verify`）。

## 2. 状态

> 当前权威测试数：**159 项（Windows：158 通过 / 1 跳过 / 0 失败）**。本节及下文历史版本段里的 125 / 133 / 137 等数字只是版本叙事，不代表现状，以 `STATUS.md` 顶部与 `npm test` 实际输出为准。

**进行中 · v0.13.5 自测进了编辑器：页面上就能点出「哪条没拦」**（2026-12-03）：体检那一格里除了「跑一次体检」（问内核），多了「跑一次真钩子自测」——由 `agent-guard editor` 起的本地服务执行 `POST /api/selftest`（要 token、只读），页面把 8 个场景逐行列出期望/实际/退出码与理由，并显示这次写进去的审计链是否完整。文件直开（无服务）时按钮会提示先起服务，不静默失败。截图核对：两处入口、8 行结果、红行精确指到「改自己的钩子配置 期望 deny 实际 ask」，控制台零报错。

**进行中 · v0.13.4 `guard selftest` 验的是真钩子**（2026-12-03）：`doctor` 的十条探针问的是内核，绕过了 settings.json、命令行拼装、进程启动与输出协议——路径过期、引号拼错、脚本没被执行这三类事故它照样全绿。`guard selftest` 补上这条：从你的 `settings.json` 里挑出那条真钩子命令，按 PreToolUse 协议起子进程灌 8 个真实形状的载荷（仓库内读/写、工作区内清理、工作区外强删、工作区外写文件、未知域名出网、读凭据变量、改自己的钩子配置），核对退出码与 `permissionDecision`，顺带复算写进去的审计链。只读、`--json`、`--keep`；退出码 0 全对 / 1 有不符 / 2 钩子没装。测试 134 → **137**（Windows，1 条 POSIX 用例 skip）/ Linux 138，含一条「假钩子一律 allow 时必须红」的反向用例。

**进行中 · v0.13.3 发布准备撞上包名被占，改名 `agent-guard-cli`**（2026-12-03）：真要发布时先查了名字——`agent-guard` 在 npm 官方源上已经属于另一个项目（1.2.2，做 LLM 成本保护的 AgentGuard Team），发不过去。包名改为 `agent-guard-cli`（官方源确认可用），版本 0.13.2 → 0.13.3；**两个命令名不变**（`agent-guard` / `guard`），文档里的用法一个字不用改，只有 `npm i -g` 那一处换成新包名。另外本机 npm 默认源是只读镜像 `registry.npmmirror.com`，发布要显式 `--registry https://registry.npmjs.org`。

**进行中 · v0.13.1 仓库内的日常读写不再天天弹框**（2026-12-03）：Linux 上接真 `claude` 跑 headless 会话时发现，装完护栏后仓库里 `cat README.md`、`printf hi > notes.txt` 全都落默认 ask——因为 allow 类路径规则**根本不参与 exec 裁决**，而 `outside-repo-write` 的 `**` 又会接住每一个路径。这不是安全加强，是把人往「把护栏关掉」推。现在 allow 参与，但只放「整件事都在范围内」的命令：方向要对（`repo-read` 不背书写命令）、每个路径都在规则里（`mv 仓库内/a /etc/b` 仍 ask）、命令行没有远端地址（`curl -o repo/x` 仍 ask）、解析出的原始 token 是干净路径（`node -e "…"` / `eval "…"` 这类整段脚本当参数的不给 allow）、且如果有 deny/ask 命令规则命中又被 `except_paths` 摘掉（工作区内的 `rm -rf`），allow 不能接住它。顺带修了重定向目标解析：`> notes.txt`（裸相对名）与 `>notes.txt`（没空格）以前在内核里根本不算路径，命令一个路径都没有、归因空白。`npm test` 133 项全过（Linux 上 134 项、0 跳过），对抗语料 31/31 仍全部被拦或挂起。真机复核用的是 Linux 上真 `claude` 2.1.334 的 headless `-p`（模型层 mock）：`cat README.md` → allow/repo-read、`printf hi2 > inside2.txt` → allow/repo-write（文件真写进去）、工作区内 `rm -rf build` → ask、`rm -rf /tmp/pwned-target` → deny、`curl https://…` → ask（理由带域名）、`Write ~/Desktop-note.md` → ask/outside-repo-write；体检顺带补了第 10 条探针「工作区外写文件要经过人」——allow 参与 exec 之后，原来的探针都被更具体的 deny 先接住，`outside-repo-write` 从没命中过，doctor 会把它误报成「该拦却从没拦过」，等于每台机器亮一条假警告。

**已交付 · v0.13.0 命令行里的远端 URL 不再被当成路径**（2026-12-02）：修掉真机 TUI 暴露的归因错误——`curl` 后面带的地址含斜杠，被当成相对路径拼进 cwd（`…/https:/example.com/data`），于是每条 curl 都命中 `outside-repo-write`（ask），网络规则一条也收不到流量。现在明确远端 scheme（http(s) / ftp(s) / ws(s) / ssh / git / sftp / rsync）的地址不参与路径归一，改为抽出主机名按 `domains` 匹配；同一条命令里的输出路径（`curl -o ../outside/x`）仍照旧按路径判。网络规则对 exec 事件只让 deny / ask 压进来，`allow` 类白名单（`net-allow`）仍只管 WebFetch / WebSearch——否则 `curl … | bash` 会借白名单整条放行。`file:` 地址仍按本地路径处理；裸主机名（`curl example.com`）不抽取，落默认态 ask。另外把 `guard-self-protect` 扩到**钩子配置**：`~/.claude/settings.json`、`~/.claude/settings.local.json`、`~/.codex/config.toml` 的写入一律 deny——以前只护策略文件本身，agent 把钩子从 settings.json 里摘掉就等于拆掉整条护栏；体检随之多第 9 条探针，**老策略不会判红，只给一条 warn**（提示去编辑器点保存升级）。本机钩子复核：`PreToolUse(Bash)` 载荷经 `run --harness claude-code` 输出 `permissionDecision: ask`、理由「访问域名 example.com，未命中任何网络规则，走默认态 ask」，审计 seq 108 记 `byDefault=true`；`npm test` 131 项全过。

**已交付 · v0.12.5 默认策略把凭据变量显式写成「需审批」**（2026-12-02）：`examples/guard.policy` 新增 `preset-env-secrets` 一条，覆盖 `GITHUB_TOKEN` / `AWS_SECRET_ACCESS_KEY` 等 8 个常见凭据变量名，裁决 `ask`。用编辑器预设的 id 写，是为了面板读回的状态就是「需审批」，而不是「看上去没配、实际已生效」。为什么不默认 `deny`：`curl -H "Authorization: Bearer $OPENAI_API_KEY"`、`psql $DATABASE_URL` 这类正常调用也把变量名摆在命令行上，一律硬拒会逼人把整条护栏关掉；想硬拒，面板点一下「禁止」即可。同时修掉两处接口问题：`applyStates` / `changedItems` 现在把「没写的项」当「这次不改」，不会因为拿到半张状态表就把默认规则删掉；`hook-check` 改为整块替换同名规则，不再追加重复 id。预设说明、README、`docs/策略文件说明.md` §4.2 与 `docs/G1-裁决内核.md` 里「`echo $TOKEN` 内核看不见」的旧说法一并订正。`npm test` 125 项全过。远端复核也补上了：`git clone --depth 1` 得到的 `ba2f063` 在零状态临时 `HOME` 下 `setup --dry-run → setup → doctor → setup → --uninstall` 全过（12 项 ✓、重复安装哈希不变、卸载后 `settings.json` 回到 `{}`）。交互式会话也补了真机证据：用本地 mock 模型顶替 Anthropic 接口（占位 API key，不需登录），真 `claude.exe` 2.1.334 在 TUI 里触发 `PreToolUse:Bash` 弹框（当时理由是「仓库外写入需要人看一眼」，v0.13.0 起改为按域名归因），点 Yes 后命令执行、审计记 `ask`；TUI 下的 deny 也补上了（另起会话让 mock 首轮直接返回 `rm -rf`，界面不弹框、直接把钩子错误交给模型，审计 seq 120 记 `deny / preset-rm-recursive`，目标路径事后确认未生成），细节见 `docs/真机实测-ClaudeCode.md`。

**已交付 · v0.12.4 干净机器安装演练 + 装成包能用**（2026-12-02）：用临时 `HOME` 从零跑过一遍「clone → `setup` → `doctor` → 再 `setup` → `uninstall`」，装完 12 项全过、重复跑 `settings.json` 哈希不变、卸载只摘自己的钩子；抓到并修掉装完结论里写死的「六条防护探针」（现在按 doctor 实际条数生成）。另外把 tarball 装进干净项目、再装到临时全局前缀，验证 `agent-guard setup/editor/check/doctor` 都能用；发现装成包后提示语仍在教人敲 `npm run editor` / `npm run guard`，已按布局自动换成 `agent-guard …`，doctor 的修复建议同时给出两种写法。安装两条路见 §0。

## 3. 依赖与运行环境

- Node.js ≥ 20（本机实测 v22.23.2），**零运行时依赖**，只用 `node:` 内置模块。
- 平台：Windows 为主（路径大小写不敏感、盘符、`cmd /c` 解包）；Linux/macOS 亦可用，但 Windows 相关归一规则会顺带套用。
- 浏览器：单文件编辑器任意现代浏览器双击打开，零外部请求。

## 4. 运行方式

```bash
npm test                 # 159 项（Windows：158 通过 / 1 跳过）：内核 / 解析器 / 审计链（含锚点与并发）/ 审批队列 / 适配器 / 编辑器 / 本地服务 / 预设 / 打包 / CLI 端到端
npm run test:real        # 真机：真实 Claude Code CLI + 本地 mock 模型，跑 allow/deny/wrap-deny/ask/read-deny 五场景（无 CLI 时自动跳过）
npm run test:hook        # 钩子层：直接按 PreToolUse 协议喂 6 条载荷，核对退出码/命中规则/审计（覆盖 env 展开与读/写方向）
npm run test:evasion     # 对抗语料：31 条「人会怎么绕」的写法（套壳/换程序/解释器/base64/变量拼接/凭据/外网），逐条看是否被拦或挂起
npm run doctor           # 体检：策略能否解析、钩子挂没挂、关键防护是否真生效、审计链完不完整（只读）
npm run demo             # 观察 → 回放 → 审计链复算 → 同义命令一致，全程不写主目录
npm run editor           # 起本地编辑器服务（读写真实 ~/.guard/guard.policy）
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

查版本用 `guard --version`（或 `agent-guard --version`），打印的是 `package.json` 里的版本；`guard help` 的标题也读同一处，不会再出现标题写着老版本号的情况。

### 4.0 装完先体检：`npm run doctor`

```bash
guard doctor            # 也可以加 --json 给脚本看
```

它只读不写，四组结论：

- **策略**：文件在不在、能不能解析（报行号）、几条规则；
- **钩子**：`settings.json` 里有没有本项目的 PreToolUse 钩子，钩子里写的 node 与策略路径是否真实存在、是否指向你正在检查的那份；
- **防护**：不是读规则文本猜，而是拿 9 个探针事件真问一次内核——读私钥、写凭据目录、改自己的策略、摘掉钩子配置（写 `~/.claude/settings.json`）、工作区外递归强删、套了 shell 壳的强删、工作区内清理、未知域名、`printenv` 读凭据，每条都告诉你实际裁决与命中规则；
- **审计 / 规则**：链完整性（断在第几条），以及哪些规则在历史调用里从未命中。

退出码：`0` 全过 / `1` 有警告 / `2` 有缺口。缺口的修正建议会直接指向界面上该点哪一格，例如：

```
✗ 防护 · 工作区外递归强删要被拒
    实际裁决 ask（outside-repo-write）
  → npm run editor →「递归强制删除」点成禁止 → 保存
```

**它不是万能的**：探针证明的是"这套策略对这几类动作会怎么判"，不能证明真实模型不会换写法绕过归一；死规则统计也只覆盖审计里出现过的调用。

界面上也有同一份结论：`npm run editor` 打开页面后，顶部「体检」面板会自动跑一次，每条都显示实际裁决与命中规则，缺口下面直接列「要修的」。能映射到预设的缺口旁边有「按建议改好」——它只改页面里的策略文本（跟点预设走同一套函数），写盘仍要你自己按「保存到 guard.policy」。页面上跑的是 `GET /api/doctor`，同样只读，不会动策略文件。

### 4.1 挂到 Claude Code

把 `examples/claude-code-settings.json` 的内容合并进 `~/.claude/settings.json`（或项目级 `.claude/settings.json`），把 `command` 里的路径换成本机项目路径：

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash|Read|Write|Edit|MultiEdit|NotebookEdit|Glob|Grep|WebFetch|WebSearch|mcp__.*",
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

两种打开方式，同一个界面、同一份策略：

```bash
npm run editor           # ① 连真实策略（推荐）：起本地服务，页面读写 ~/.guard/guard.policy
npm run build:editor     # ② 重新生成 dist/guard-editor.html（已入库，可离线双击）
```

① 服务模式：只绑 `127.0.0.1`，写接口带一次性 token 并校验来源；保存时**先解析、再备份、原子替换**——策略不合法就 400 拒绝，绝不写坏你正在用的那份。想停就 Ctrl+C，已保存的策略不受影响。

② 单文件模式：双击 `dist/guard-editor.html` 即可，零外部请求、断网可用；保存按钮变成「下载策略文件」，需要你手动覆盖到 `~/.guard/guard.policy`。

界面四块联动：

1. **目录权限矩阵**（顶部）：行是目录（项目根 / `.env` / SSH / 云凭据 / 桌面 / 下载 / 临时 / 兜底），列是「可读 / 可改」，每格点一下循环 `允许 → 需审批 → 禁止`。改完按「应用到策略并模拟」：规则写进 `guard.policy`（同 id 覆盖、新 id 追加，预览块先摆出来，不静默覆盖），右栏随即重判。
2. **命令 / 网络 / 环境变量预设**（矩阵下方）：`rm -rf`、强推分支、关机格式化、域名白名单、其余外网访问、凭据类变量名，每项四态循环 `默认 → 允许 → 需审批 → 禁止 → 默认`；「默认」是真删除那条规则，不是留空。策略里已有等价规则时面板会标出来（例如默认草案自带 `net-allow`），避免你以为「没配」实际已在放行。
3. **自己加一条**（预设面板底部）：预设覆盖不到时，选类型（命令 / 域名 / 变量）→ 填值 → 选裁决（禁止 / 需审批 / 允许）→「加入策略」。值会先收敛（域名去掉协议和路径、转小写；命令压掉多余空白），id 按 `custom-<类型>-<序号>` 自动递增不撞车，跟已有规则一模一样时直接提示不重复写。已加的自定义规则列在下方，点裁决按钮可循环切换、点「删除」即移除；改动落在策略文本里，仍走同一个「保存才落盘」。
4. **策略文本**（左栏）：`guard.policy`，解析错误给行号；矩阵、预设和手写是同一份文件，不存在第二处真源。
5. **样例裁决**（右栏）：内置 30+ 条样例调用，逐条看 allow / ask / deny、命中规则与原因，并统计疑似误拦与从未命中的死规则；也能粘贴真实审计 JSONL 覆盖样例。

矩阵的两个诚实细节：**格子初始状态来自内核**（拿探针路径问一次当前策略，不是写死的默认值）；**行与行会重叠**（桌面天然包含项目根、`**` 兜底覆盖全部），所以每行标了「连带覆盖：××」，给桌面设 `禁止` 会真的把项目文件一起禁掉——合并后会立刻重读矩阵，把连带结果摆在眼前。

预设的三个诚实边界：`sudo` / `env` / `timeout` 这类包装器会先被剥掉，所以没有「sudo」单独一项（规则看到的是被包住的真实命令）；环境变量只认写死的名字，但 `printenv TOKEN`、`env`、`echo $TOKEN`、`${TOKEN}` 三种入口都按变量名命中（值本身不读），默认草案带一条「需审批」的 `env-secrets`——不默认硬拒是因为 `curl -H "Authorization: Bearer $OPENAI_API_KEY"` 这种正常调用也带变量名，硬拒会逼人把整条护栏关掉，想硬拒点一下预设即可；`**` 兜底会把所有域名/命令一起卷进来，界面上标了「连带」。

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
- **并发锁只保同机，审计日志必须单机单份**：`withFileLock` 是 `O_EXCL` 建锁文件（`src/audit/log.js:81`），只保证**同一台机器**多进程追加安全（已测 8 进程 × 5 条不丢）；跨机器共享同一个 `audit.jsonl` 会互相覆盖，所以每台机器各写各的本地链，**不要跨机共写一份日志**。
- **跨机聚合走「本地链 + 外部锚点」，不引入分布式锁**：需要把多台机器的审计拼起来时，本项目不做分布式锁（超出范围，且会拖垮单机零依赖的目标），而是各自保留本地链，定期用 `guard anchor --export <文件>` 把本机链头导成可移植锚点包，提交/汇到**日志之外**的另一个仓库、CI artifact 或时间戳服务，再用 `guard verify --anchor <外部包>` 交叉校验各自的链没被重写。这正是上面「锚点要靠外部位置」的延伸，不是另一套机制（流程见 `docs/审计与审批.md §2.1.1`）。
- **误拦率要人工标注才算数**：`check` 默认给的是启发式疑似误拦；正式误拦率靠 `label` 填 `block` / `pass` 后算，标注本身没有自动来源。
- **ask 在无人值守时会变成 deny**：`-p` / 批处理里没人能点确认，Claude Code 按"不可确认"拦截——方向安全，但不是"放过"。有交互窗口时才弹框。
- **Windows 路径的递归强删没进 `danger-exec`**：`rm -rf C:/Users/…` 归一成 `rm -f -r C:/…`，只写了 `/tmp*` 的规则不匹配，落到仓库外的 ask。见 `docs/真机实测-ClaudeCode.md` §缺口。
- **真机实测的模型层是 mock**：协议 / 权限 / 执行是真的，但"真实模型会不会换个写法绕开归一"测不到，仍需一次真人会话。

## 7. 日期

创建 2026-12-01，最后更新 2026-12-02。









