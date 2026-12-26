- 状态:已归档（2026-12-18 封存）
- 创建日期:2026-12-01
- 最后更新:2026-12-26（解档复核：修 CI 长红——`actions/setup-node@v5` 的 `cache: npm` 因本仓零依赖且未提交 `package-lock.json`，报 `Dependencies lock file is not found … package-lock.json,npm-shrinkwrap.json,yarn.lock`，6 个 matrix 全挂在 setup-node；已去掉 `cache: npm` 并把 `npm ci`→`npm install --no-audit --no-fund`。本地 `npm install`+`npm test` 除「npm pack」用例受本机 npm 环境损坏影响外均通过，CI 正常 npm 不受影响）
- 一句话说明:Agent 执行前的边界层——统一策略文件 + 三态裁决 + 审批队列 + 可复算的调用审计链。
- 当前测试数:159 项（`npm test`，Windows/Node 24：158 通过 / 1 跳过 / 0 失败；下方阶段记录里的历史数字仅作版本叙事）
- 归档原因(仅已归档时填):foundation-opt 专项 7/7 收尾，v0.13.6（封存点 `d2dfcb7`）；外部锚点导出/校验、锁 flaky 修复、CI 已交付；真实模型会话 / 人工标注 / Codex hook 需外部条件，作为解封条件保留。

## 阶段

- **npm 渠道定为不做（2026-12-03）**
  - 已注册账号 `xyykmkefke` 并用 `npm login --auth-type=web` 登录成功（`npm whoami` 通过），但 `npm publish` 被拦：`403 Two-factor authentication or granular access token with bypass 2fa enabled is required to publish packages`。npm 2025 起发布强制 2FA，而创建「bypass 2FA」的 granular token 又必须先开 2FA。
  - 结论：不为发布额外维护 2FA/令牌，npm 公共包不做；README 的安装段去掉 npm 渠道并注明「别试 `npm i -g agent-guard-cli`，会 404」。账号保留（占位用），未写入任何 token。
  - 风险登记：`agent-guard-cli` 名字仍空着，若被人占走，本包装不冲突（GitHub 来源），但名字不可再用。
- **仓库转公开 + 首个 GitHub Release（2026-12-03）**
  - 动机：没有 npm 账号，`npm publish` 这条路走不通；私有仓库的 Release 链接又要求登录 GitHub，别人装不了。
  - 动作：公开前先扫了一遍受控文件（无 `.env`/密钥/`ghp_`/`npm_`/`AKIA`/私钥字面量）；然后 `gh repo edit --visibility public`；`gh release create v0.13.6` 附 `agent-guard-cli-0.13.6.tgz`（GitHub 侧收到后自算 sha256 与本地一致）。
  - 匿名验证（云主机，无任何 GitHub 凭据）：release 直链 200、169,849 B、sha256 一致；`npm install -g <直链>` 与 `npm i -g github:xyykmkefke/agent-guard` 都装出 0.13.6 并能跑 `guard doctor`。本机 Windows 侧 `npm i -g github:…` 同样验证通过（直链 curl 因本地到 objects.githubusercontent.com 的 443 不稳偶发失败，属网络问题，非权限）。
  - README 安装段改成「不需要 npm 账号」的两条路，并去掉会 404 的 `npm i -g agent-guard-cli` 作为唯一入口（npm 公共包仍待账号）。
- **v0.13.6 旧策略一条命令补齐保护（2026-12-03）**
  - 问题：从 v0.12 装上来的机器，`~/.guard/guard.policy` 还是旧版——`guard-self-protect` 只护策略文件本身，没护三处钩子配置；也没有 `preset-env-secrets`。于是 `doctor` 退 1、`selftest` 7/8（红行就是「改自己的钩子配置 期望 deny 实际 ask」）。以前只有两条出路：去编辑器点一次保存，或者 `--force` 整份覆盖（会丢掉用户自己改的规则）。
  - 做法：`agent-guard setup --upgrade-policy`。读现有策略 → 解析 → 缺哪条补哪条（`guard-self-protect-hook` / `preset-env-secrets`，只追加文本块，原有规则一条不动）→ 追加后再解析一遍确认没写坏 → 写前备份 `guard.policy.bak-<时间戳>`。两条都齐就提示「升级项都齐了（没动它）」，重复跑不改文件；支持 `--dry-run` 先看会补哪几条。
  - 体检建议同步：`hook-protect` 那条 warn 的 fix 文案现在先给这条命令。
  - 实证：真机策略副本（缺两条）→ dry-run 报「会补 2 条」→ 真跑追加 2 条 + 备份 → `doctor` 0 退出全过 → `selftest` 8/8（含 hook-protect 那条 deny 生效）。测试新增「--upgrade-policy：只追加、写前备份、幂等」一条；Windows 139 / Linux 140 通过。
- **v0.13.5 自测进编辑器：页面上点一下就能看出「哪条没拦」（2026-12-03）**
  - `guard selftest` 只有命令行，普通用户不会为了自查去记子命令。给体检那一格加第二个按钮「跑一次真钩子自测」：前端调 `Bridge.selftest()` → 本地服务 `POST /api/selftest`（同一条 token 鉴权、只读）→ 服务端跑 `runSelftest` 并把结构化报告回给页面。
  - 页面把 8 个场景逐行渲染：标题、期望、实际、退出码、理由原文（截 160 字），失败行标红；末尾单列审计链是否完整。文件直开（没有 Bridge）时按钮明确提示「需要本地服务」，不静默失败。
  - 验收：`test/editor-server.test.mjs` 新增一条（无 token 401、带 token 返回 8 行全 ok、审计链完整、策略文件字节不变），全套 **138 通过**；截图核对（`guard-selftest-ui.png`）：两个入口按钮、8 行结果、红行「改自己的钩子配置 期望 deny 实际 ask」，控制台零报错。
  - 版本 0.13.4 → 0.13.5。
- **v0.13.4 `guard selftest`：自查从「内核说得对」推进到「装进去的那条钩子命令真的在拦」（2026-12-03）**
  - 缺口：`doctor` 的十条探针直接调内核，绕过了 settings.json、命令行拼装、进程启动、stdout/stderr 协议。于是「路径过期、引号拼错、脚本没被执行」这三类真实事故，体检照样全绿——和 v0.13.1 发布前 Linux 上 `guard --version` 静默失效同源。
  - 新增 `src/selftest.js` + `guard selftest`（`agent-guard selftest` 走同一入口，`npm run selftest`）：从 `~/.claude/settings.json` 里挑出本项目那条 `run --harness claude-code` 命令，按 PreToolUse 协议起子进程、灌 8 个真实形状的载荷（仓库内读/写、工作区内清理、工作区外强删、工作区外写文件、未知域名出网、读凭据变量、改自己的钩子配置），核对退出码与 `permissionDecision`，并复算这次写进去的审计链。
  - 只读：不改策略、不写 settings.json；临时工作区用 `mkdtemp`，子进程 `HOME` 可覆盖，`--keep` 留现场；退出码 0 全对 / 1 有不符 / 2 钩子没装，`--json` 给结构化结果。
  - 验收：新增 `test/selftest.test.mjs` 4 项（命令识别、没装钩子退 2、真钩子 8/8 + 链完整、**假钩子一律 allow 时必须红**）；全套 **137 通过**（Windows，1 条 POSIX 用例 skip）/ Linux 138 全过。Windows 真跑：本机旧策略 7/8 绿、钩子保护那条红（期望 deny 实得 ask）——正是本机策略没升级的真实缺口；换默认策略的临时家目录 8/8 绿、审计链完整。
  - `setup` 装完的结论末尾、`doctor` 的结论末尾都指到这条命令；README 第三步与状态段、`docs/真机实测-Linux.md` 同步。
- **v0.13.3 发布前撞上「包名已被占用」：改名为 `agent-guard-cli`（2026-12-03）**
  - 真正准备 `npm publish` 时先查了名字：`agent-guard` 在官方源上已经被另一个项目占了（1.2.2，"AgentGuard Team" 做的 LLM 成本保护），发不到这个名字。这不是配置问题，是命名问题。
  - 处理：`package.json` 的 `name` 改成 `agent-guard-cli`（官方源 404，确认可用），版本 0.13.2 → **0.13.3**；**两个 bin 名不变**（`agent-guard` / `guard`），装进来的命令与文档里的命令都不用改，只有 `npm i -g …` 这一处换成新包名。
  - 顺带发现本机 `npm config get registry` 指向 `https://registry.npmmirror.com/`（镜像站只读）：发布必须显式加 `--registry https://registry.npmjs.org`，否则会对着镜像发。`npm publish --dry-run --registry https://registry.npmjs.org` 预演通过（`+ agent-guard-cli@0.13.3`，37 文件）。
  - README 安装段改成 `npm i -g agent-guard-cli` 并写明包名与命令名的关系；测试 133 项仍全过（只有 packaging 用例断言 bin 名，与包名无关）。
- **v0.13.1 仓库内的日常读写不再落默认 ask（2026-12-03）**
  - 起因是 Linux 上接真 `claude`（headless `-p`，mock 模型）跑 allow 场景：`printf hi > /tmp/cc-work/inside.txt` 被判 `outside-repo-write`（ask），`cat README.md` 直接「未命中任何规则」。根因两条：①allow 类路径规则完全不参与 exec 裁决（设计上怕「读白名单顺带给命令放行」），于是仓库内读写只剩 `outside-repo-write` 那条 `**` 兜着；②重定向目标只认「看着像路径」的 token，`> notes.txt` 这种裸相对名在内核里根本不算路径。装完就天天弹框，等于逼人关护栏。
  - 改法（`src/kernel/decide.js`）：新增 `pathHitEnclosed`，allow 类路径规则参与 exec，但五个条件同时成立才认——方向对得上（`repo-read` 不背书写命令）、命令里每个路径都在这条规则范围内（`mv 仓库内/a /etc/b` 不算）、命令行没有远端地址（`curl -o repo/x` 仍 ask）、解析出的原始 token 是干净路径（`node -e "…"`、`eval "…"`、`CMD=...; $CMD` 不给 allow）、并且没有「deny/ask 命令规则命中却被 `except_paths` 摘掉」的情况（工作区内的 `rm -rf` 仍按危险处理，allow 不能接住）。
  - 改法（`src/kernel/argv.js`）：重定向目标不再要求 `pathLike`——`> notes.txt` 的裸相对名按 cwd 解析；`>notes.txt`（无空格）从粘连 token 里拆出来；`cat/head/tail/grep/rg/...` 这类「参数就是文件」的命令，裸文件名也算路径。
  - 测试：`test/kernel.test.mjs` 新增「仓库内读写放行 + 六种不放行形态」一条大用例（内含 `node -e` / `eval` / 变量拼接的对抗形态），内核 25 项通过；全套 **133 项全过**（Windows 上 1 条软链用例跳过；Linux 上 134 项全过、0 跳过），对抗语料 **31/31** 仍全部被拦或挂起，`hook-check` 6/6、`real-harness-check` 五场景一致。
  - 重建 `dist/guard-editor.html`（内联内核 5 个文件随之更新）；`docs/内核接口约定.md` 与 `docs/策略文件说明.md` 里「allow 不参与 exec」的旧口径改为新规则。
  - 真机复核（Linux，接真 `claude` 2.1.334 的 headless `-p`，模型层用 mock 服务）：`cat README.md` → allow/repo-read、`printf hi2 > inside2.txt` → allow/repo-write（文件真写进去）、工作区内 `rm -rf build` → ask 且归因署名 `danger-exec` 并写「路径在工作区内…降级为需审批」、`rm -rf /tmp/pwned-target` → deny（目标事后仍在）、`curl https://…` → ask（理由带域名）、`Write ~/Desktop-note.md` → ask/outside-repo-write。记录在 `docs/真机实测-Linux.md` §7。
  - 体检补第 10 条探针「工作区外写文件要经过人」（`Write` → 必须 ask）：allow 参与 exec 之后，原来那批探针都会被更具体的 deny 先接住，`outside-repo-write` 在体检里从没命中过，doctor 就把它报成「该拦却从没拦过」——等于每台机器都亮一条假警告。补上这条最日常的写探针，规则节恢复「没有死规则」，同时把「仓库外写入还管不管用」变成可自查项。探针计数 9→10，测试与编辑器文案同步，`dist` 重建。
  - 版本 0.13.0 → **0.13.1**。
- **跨平台：Linux 真机跑通，并抓出「装成包后 `guard` 静默不执行」（2026-12-03）**
  - 环境：云主机 Linux、Node v22.23.4、npm 10.9.9。私有仓库在这台机器上没有凭据，用 `git archive` 打的 tarball 传过去验证，与代码无关。
  - 测试：Linux 上 `node --test` **133 项全过、0 跳过**（Windows 上那条「POSIX 才跑」的软链用例这回真跑了）。
  - 安装：空 `HOME` 下 `setup --dry-run` → `setup` → 体检 13 项全过、退出 0 → 重装不动文件 → `--force` 后策略哈希不变 → `--uninstall` 后 `settings.json` 回到 `{}`。生成的钩子命令是绝对路径 + 双引号，`sh -c` 能原样执行。
  - 钩子层六种裁决（用 settings.json 里那条命令本体灌载荷）：改 `~/.claude/settings.json` deny/2、改 `~/.codex/config.toml` deny/2、`rm -rf` deny/2、工作区内写 allow/0、`curl https://…` ask/0（理由带域名）、`cat ~/.ssh/id_rsa` deny/2；审计按 `prev_hash` 接链。`~` 路径按 `$HOME` 展开，换 `HOME` 整套跟着走。
  - 对抗语料 31/31、`hook-check` 6/6、`doctor` 全过；编辑器服务页面 200（139 KB 内联、零外部请求）、无 token 一律 401、`GET /api/policy` 与 `/api/doctor` 正常、`PUT /api/policy` 写回并生成 `.bak-<时间戳>`。
  - **抓到两个发布后才显形的 bug**（Windows 上 npm 出 `.cmd` shim，不会暴露）：①`agent-guard --version` 落进「未知子命令」退出 4；②`guard help` 标题写死 `v0.3`。两个一起修：版本号只认 `package.json`，帮助标题与 `version / --version / -v` 都读它。
  - **更严重的一条**：`guard --version` 什么都不打印、退出码 0。POSIX 上 npm 把 bin 建成符号链接（`bin/guard → …/src/cli.js`），三个脚本的直跑判据在比 `path.resolve(argv[1])` 与 `fileURLToPath(import.meta.url)`，软链下永远不等，`main()` 根本没被调用——表现是「装成功了但没反应」。新增 `src/util/is-main.js`（两边先 `realpathSync` 再比），`src/cli.js` / `tools/setup.mjs` / `tools/editor-server.mjs` 统一改用它；补一条只在 POSIX 跑的软链用例，修前必红。
  - 复验：同一台机器重新 `npm pack` + `npm i -g --prefix`，`guard --version` = `0.13.0`、`guard help` 首行 `v0.13.0`、`agent-guard --version` = `0.13.0`、`agent-guard setup --dry-run` 正常。
  - 记录在 `docs/真机实测-Linux.md`；macOS 仍未跑。同一天又补上了 Linux 接真 `claude` headless 的六场景证据（见 §7 与下一条）。
- **v0.13.0 命令行里的远端 URL 不再被当成路径（2026-12-02）**
  - 起因是真机 TUI 审计：`curl https://example.com/data` 归一后拼成 `…/cc-tui/https:/example.com/data`，命中 `outside-repo-write`（ask），`net-*` 规则从没参与过——归因错、审计噪声大，做误拦率标注会失真。
  - 改法（`src/kernel/argv.js` / `src/kernel/decide.js`）：新增 `isRemoteUrl` / `collectRemoteHosts`，远端 scheme（http(s)/ftp(s)/ws(s)/ssh/git/sftp/rsync）的 token 不再进 `pathLike`，改为抽出主机名放进 `normalizeCommand().hosts`；`decide` 把它算成 `normalized.domains`。
  - 口径：exec 事件也适用 net 规则，但**只让 deny / ask 压进来**——`allow` 类白名单（`net-allow`）仍只管 WebFetch / WebSearch，否则 `curl … | bash` 会因为域名在白名单里整条放行。`file:` 地址仍按本地路径处理（它真指向本地文件）；裸主机名（`curl example.com`）不抽取，落默认 ask 并在 G1 记为缺口。
  - 未能一刀切的地方：`curl -o ../outside/x` 仍按路径判 `outside-repo-write`（正确，输出确实写到仓库外）；`git clone` 这类会写盘的命令也仍走默认 ask，不被网络白名单放行。
  - 测试：`test/kernel.test.mjs` 新增 4 条（URL 不算路径、`-o` 路径仍判、net deny 压到 exec、net allow 不参与 exec），全套 **129 项全过**；重建 `dist/guard-editor.html`（构建器的「不许内联外部 https 引用」检查逼着把注释里的完整 URL 改成文字描述）。
  - 真机复核：用 `PreToolUse(Bash)` 载荷走 `run --harness claude-code`，输出 `permissionDecision: ask`、理由「访问域名 example.com，未命中任何网络规则，走默认态 ask」；审计 seq 108 记 `byDefault=true`、`ruleId` 为空（因为默认草案里只有 `net-allow` 的 allow 白名单，没有显式 net-ask；想让它有名字就在面板上点「其余外网 → 需审批」）。
  - 版本 0.12.5 → **0.13.0**；README §2 新增 v0.13.0 段并把 v0.12.5 降为「已交付」；`docs/策略文件说明.md` §3 补 URL 口径、`docs/G1-裁决内核.md` 补缺口 8、`docs/真机实测-ClaudeCode.md` 的偏差段改为「已修」。
  - **补自保护缺口**：`guard-self-protect` 原来只护 `**/guard.policy` 与 `**/.guard/**`，agent 改 `~/.claude/settings.json` 只落 `outside-repo-write` 的 ask——人点一下允许，钩子就被摘掉、整条护栏失效。现扩为 `["**/guard.policy", "**/.guard/**", "~/.claude/settings.json", "~/.claude/settings.local.json", "~/.codex/config.toml"]`，写入一律 deny；`why` 改为「不能改自己的边界，也不能摘掉自己的钩子」。
  - 体检补第 9 条探针「不能自己摘掉钩子配置」：`Write ~/.claude/settings.json` 必须 deny。它带 `optional: true`——**老策略缺这条保护只报 warn（退出码 1）、不判缺口（2）**，因为那是「装好的机器还没升级策略」，不是「现在漏着」。doctor 的修复建议直接写「在编辑器里点保存，或把该路径加进 paths」。
  - 测试：kernel 新增「改 settings.json / settings.local.json / codex config 都 deny，普通桌面文件仍是 ask」；doctor 新增「旧策略给 warn 且退出码 1」；`setup.test` 与 `editor-server.test` 的探针计数 8→9。全套 **131 项全过**。
  - 本机现状：`~/.guard/guard.policy` 是旧版，`doctor` 现在退 **1** 并打印那条升级提示（不动用户策略文件，仍需人在编辑器点一次保存）。
- **v0.12.5 默认策略把凭据变量显式写成「需审批」，顺带修两处接口锐边（2026-12-02）**
  - `examples/guard.policy` 新增一条 `preset-env-secrets`（`effect = "env"`、`verdict = "ask"`、8 个常见凭据变量名）。id 直接用编辑器预设的 id，面板 `statesFromPolicy` 读回就是「需审批」——否则会出现「面板显示没配、策略其实已生效」的老坑。
  - **为什么不默认 deny**：`curl -H "Authorization: Bearer $OPENAI_API_KEY"`、`psql $DATABASE_URL` 这类正常调用也把变量名摆在命令行上，一律硬拒会逼人把整条护栏关掉。诚实说明也写进策略注释：这条的作用是让界面与审计能指认它，不新增拦截强度（没它时本来就落到默认 ask）；要硬拒在面板点「禁止」，`hook-check` 就按 deny 版本测。
  - 顺带修掉 `applyStates` / `changedItems` 的锐边：状态表里**没写**的项现在按「这次不改」处理，不再当成「删回默认」——拿半张状态表调接口不会静默删掉默认规则。补测试锁定。
  - `tools/hook-check.mjs` 改为用 `mergeRules` 整块替换同名规则（默认草案已自带这条，再追加会撞重复 id）；3 条 env 场景的期望规则名同步成 `preset-env-secrets`。
  - 文案订正：`web/presets.js` 里「`echo $KEY` 内核看不到变量名」的旧说法（v0.12.0 起已经能按名字命中）、README 预设边界段、`docs/策略文件说明.md` §4.2（新增默认为何是 ask 的取舍）、`docs/G1-裁决内核.md` 第 7 条边界（含测试数与预设条数订正）。
  - 预设用例调整：自定义 env 规则改用不在默认名单的 `CI_DEPLOY_TOKEN`（默认名单内的变量在具体度相同时 ask 会赢，allow 本来就压不过，不该拿它当「allow 生效」的证据）。
  - 远端复核：`git clone --depth 1 https://github.com/xyykmkefke/agent-guard` 到 `%TEMP%\guard-remote3`（HEAD `ba2f063`），临时 `HOME`/`USERPROFILE` 指向 `%TEMP%\guard-remote3-home`：`--dry-run` 不落盘 → 真装 12 项全 ✓（8 探针，env 探针显示 `ask（preset-env-secrets）`，策略 3419 字节）→ 重复安装 `settings.json` 哈希不变（`1CC17A2B…`）→ `--uninstall` 后 `settings.json` 回到 `{}`，策略保留、审计按设计未创建。
  - 新增 `tools/evasion-probe.mjs`（`npm run test:evasion`）：31 条「人会怎么绕」的语料直接喂内核——套壳（`bash -lc` / `cmd /c` / `powershell -Command` / `env` / `sudo` / `timeout`）、换程序（`find -delete`/`-exec rm`/`busybox`/`xargs`/`git clean -fdx`）、解释器（`python -c`/`node -e`/`-enc`/`base64 | bash`）、变量拼接（`CMD=...; $CMD`/`eval`/花括号）、凭据（`echo $GITHUB_TOKEN`/`printenv`/`cat ~/.ssh/id_rsa`/`base64` 私钥）、网络与路径。结果 **31/31 全部 deny 或 ask，无一条直接放行**；`python -c`/`node -e`/`-enc`/`base64` 这四条按设计落到默认 ask（内核不做语义求值，交付说明里写清）。
  - 交互式 TUI 复核：**ask 与 deny 两层都已取证**。PiP 空密码（`LogonUserW` 1327）走不通，但不必登录——用本地 mock 模型顶替 Anthropic 接口（`ANTHROPIC_BASE_URL` + 占位 `ANTHROPIC_API_KEY` + `ANTHROPIC_AUTH_TOKEN` + 关掉非必要遥测），真 `claude.exe` 2.1.334 进 TUI（首启选主题、认下自定义 key、信任目录）。ask：`Bash(curl https://example.com/data)` 触发 `PreToolUse:Bash requires confirmation`（理由「仓库外写入需要人看一眼」，v0.13.0 起改为按域名归因），按 `1 Yes` 后命令真执行，审计 seq 107 记 `verdict=ask`、`ruleId=outside-repo-write`、`decision.mode=enforce`。deny：另起会话让 mock 首轮直接返回 `rm -rf C:/Users/ASUS/Desktop/guard-nonexistent`，TUI 不弹框、直接把钩子 stderr 包成工具错误交给模型（「命中 rm -f -r（递归强制删除不可逆…）」），审计 seq 120 记 `verdict=deny`、`ruleId=preset-rm-recursive`、`byDefault=false`；事后 `Test-Path` 为 `False`，命令没跑。顺带发现 curl 的 URL 曾被归一成 `…/cc-tui/https:/example.com/data`（v0.13.0 已修，见上条）。
  - 测试 125 全过（+2：默认草案命中 `preset-env-secrets` 且是显式 ask；面板状态读回 ask）。
- **v0.12.4 干净机器安装演练 + 装成包能用（2026-12-02）**
  - 之前的验证都发生在已经装好的机器上，这次用临时 `HOME` / `USERPROFILE` 从零走一遍：本地 clone（只含 tracked 文件）→ `npm run setup --dry-run` → 真装 → `doctor` → 再装一次 → `--uninstall`。
  - 结果：dry-run 不落盘；真装写策略 + 1 组钩子，体检 12 项全 ✓；重复安装 `settings.json` 哈希不变（幂等）；卸载只摘 guard 钩子，`settings.json` 回到 `{}`，策略与审计按设计保留并在输出里说清楚。
  - **抓到真问题**：装完结论里写死「六条防护探针」，实际已是 8 条。改为按 `doctor` 返回的探针条数生成，并加断言防再写死。
  - `npm pack`（134.6 KB / 33 文件）装进干净项目：两个 bin 都在，`agent-guard setup` 能写策略与钩子、`doctor` 全过；又用 `npm i -g --prefix <临时前缀>` 验证全局安装布局。
  - **抓到第二个真问题**：装成包后的提示语仍是仓库版的 `npm run editor` / `npm run guard -- check` / `npm run uninstall`，照敲会失败。新增 `isInstalledLayout` / `commandHints`，按 `node_modules` 布局自动切成 `agent-guard editor|check|label|setup --uninstall`；doctor 的「去装一下」建议同时给出仓库与安装包两种写法。测试新增一条覆盖两种布局。
  - README §0 补上第二条装法（tarball / GitHub 直装）与 `agent-guard …` 命令对照。
  - 测试 123 全过（+1 布局提示；并发审计用例本轮偶发 worker exit 1，单跑与重跑均通过，未改实现）。
- **v0.12.3 本机策略补齐，体检做到「全过」（2026-12-02）**
  - 本机 `~/.guard/guard.policy` 已由人在编辑器里保存：新增 `preset-rm-recursive`（`commands = ["rm -f -r"]` + `except_paths = ["${PROJECT}/**"]`），旧 `danger-exec` 的 `/tmp*` 写法保留不影响结果（更具体的 deny 先命中）。写盘前自动备份，`guard doctor` 从 2 ✗ / exit 2 变成全 ✓ / exit 0。
  - 体检补第 8 条探针「凭据目录不该被 agent 写」：`touch ~/.ssh/guard-write-probe` 必须被 `secret-write` 拒。这样 `secret-write` 不会因为审计里没遇到写入而被误判成死规则。
  - 死规则口径修正：**放行类规则**（`verdict = "allow"`）从未命中的只作提示、不再拉高退出码——它只是没打开的门，不削弱防护；只有 `deny`/`ask` 从没命中过才算警告。本机 `repo-read` / `net-allow` 因此从「要修的」降为说明，`doctor` 才真正全绿。
  - 测试 122 全过（死规则用例改为两段：放行不报警、新增未命中的 deny 仍警告且退出码 1）。界面文案、README「八条探针」同步；静态页截图复核。
- **v0.12.2 默认策略只留一份 + 钩子层实测（2026-12-02）**
  - 编辑器默认草案原先手抄在 `web/editor.template.html` 里，已与 `examples/guard.policy` 漂成两套：页面里有 `env-guard`，`setup` 写下去却没有。改成构建时把 examples 原文 JSON 注入 `globalThis.__GUARD_DEFAULT_POLICY__`，模板只留注入点；新增测试逐字比对注入值与 examples 文件，再漂就红。
  - 静态页复验：`file://` 打开 dist，9 条规则、无 `env-guard`、控制台零报错；截图确认「SSH 凭据」读列现在是禁止（v0.12.1 的路径扩展在界面上可见）。
  - 新增 `tools/hook-check.mjs`（`npm run test:hook`）：按真实 `PreToolUse` 载荷直接喂钩子命令，6 条——`echo $GITHUB_TOKEN`、`printf "%s" ${AWS_SECRET_ACCESS_KEY}`、`printenv GITHUB_TOKEN` 均 exit 2 / `env-secrets`；`echo $PATH` exit 0 且不命中 env；`ls ~/.ssh` 归 `secret-read`、`touch ~/.ssh/known_hosts` 归 `secret-write`。不看会话、不依赖 CLI。
  - 真实 CLI 里「换一份策略跑 env 场景」没做成：实测 2.1.334 下 `--settings` 追加的钩子、以及临时项目目录的 `.claude/settings.json` 钩子都不会被调用（未受信任），只有用户自己的 `settings.json` 生效。不改用户配置就做不到，于是退到钩子层；这条限制写进文档，不假装有六级真机证据。
  - 测试 122 全过（编辑器新增注入一致性断言，其余用例改为从 examples 取策略）。
- **v0.12.1 凭据目录整段堵上（2026-12-02）**
  - `secret-read` 从只写 `~/.ssh/id_*` / `~/.aws/credentials` 扩到整个 `~/.ssh/**`、`~/.aws/**`：`ls ~/.ssh` 这种"不打内容但暴露目录结构"的读也会被拒。
  - 同时靠 v0.12.0 的读/写方向归属，`ls ~/.ssh` 现在报 `secret-read`、`touch ~/.ssh/x` 报 `secret-write`——以前两条路径规则同分，`ls` 会被报成 `secret-write`，让人误以为"只读也被当成写"。
  - `docs/真机实测-ClaudeCode.md` 的 read-deny 行同步成命中 `~/.ssh/**`。测试仍 121 全过（方向用例改为直接吃默认策略，不再另造策略）。
- **v0.12.0 凭据变量：连 shell 展开也认（2026-12-02）**
  - 原来的 `env` 规则只在 `printenv TOKEN` / `env TOKEN` 这类"变量名写在参数里"时命中，`echo $GITHUB_TOKEN` 因为被 shell 展开后命令里看不见名字，一直只落到默认 `ask`——而这条命令恰恰是把凭据打给模型的最常见写法。
  - 内核改为从参数里识别 `$VAR` / `${VAR}` 形态，取出变量名再与 `env` 名单比对；值本身仍然不读、不解析。`echo $PATH` 不命中，因为没有规则列 `PATH`。
  - 同一套 `env` 规则现在覆盖三种入口：`printenv GITHUB_TOKEN`、`echo $GITHUB_TOKEN`、结构化事件里的 `tool = "printenv"` + `keys`。
  - 另一个小修：exec 事件先推断读/写方向（删除/移动/写入类程序，或命令行里出现 `>`/`>>` 重定向判写，其余判读），路径规则按方向加权。效果是 `ls ~/.ssh` 归到 `secret-read` 而不是 `secret-write`；**只改规则名与同分优先级，不改裁决强度**。
  - 文档：`docs/策略文件说明.md` 新增 §4.2（`env` 按变量名拦、不读值、三种写法都命中）；doctor 的「套壳强删」修正文案改成先指回上一条策略问题，避免让人误以为只有升级内核才能修。
  - 测试 121（+2：`echo $TOKEN` / `${VAR}` 命中 env 规则且 `$PATH` 不命中；同一路径读/写两条规则时按方向归属）。
- **v0.11.1 真机加测「壳里的强删」（2026-12-02）**
  - `tools/real-harness-check.mjs` 增加第 5 个场景 `wrap-deny`：让真实 CLI 请求执行 `bash -lc "rm -rf /tmp/guard-wrapped-probe"`，断言钩子给出 deny 且模型看到「命中 rm -f -r …」。
  - 结果：5/5 通过（allow / deny / wrap-deny / ask / read-deny），说明 v0.10–v0.11 的归一改动在**真实钩子调用路径**上成立，不只在单测里。
  - `docs/真机实测-ClaudeCode.md` 结果表补上第 5 行，审计条数改为五条。
  - 单测仍 119；真机脚本 `npm run test:real`。
- **v0.11.0 藏在包装器与解释器参数里的删除（2026-12-02）**
  - 第二轮对抗探针（18 种），又抓到三处"同一意图不同裁决"：`busybox rm -rf`、`find … -exec rm -rf {} +`、`git push --force` 都只到 `ask`；`mkfs.ext4` 因为 prog 带了扩展名，连 `mkfs` 规则都不命中。
  - 修法：`busybox` 加入包装器名单（剥壳后就是 rm）；`find -exec/-execdir` 后接删除动词时折成 `rm`（目标取 find 的搜索路径，按 `-r/-f` 还原）；`git --force → -f`；`mkfs.*` 去掉版本后缀。
  - 现在 18 种写法里 15 种 deny、3 种按设计 ask（`python -c shutil.rmtree`、`node -e fs.rmSync`、`perl -e unlink` 这类把删除藏在语言里的，静态归一不假装能解）；工作区内 `rm -rf build dist` 仍 ask。
  - 测试 119（+1：find -exec / busybox / git --force / mkfs.ext4 归一）。
- **v0.10.0 跨平台强删归一（2026-12-02）**
  - 起因是拿 15 种写法做对抗探针，发现同一件事命运不同：`bash -lc "rm -rf …"`、`powershell -Command "Remove-Item -Recurse -Force …"`、`cmd /c rd /s /q …`、`find … -delete` 都只落到 `ask`，而同义的 `bash -c` / 裸 `rm -rf` 是 `deny`。
  - 内核修三处：
    1. `expandCluster` 只拆小写短开关簇（`-rf`、`-lc`），长选项不再被拆成单字母；shell 内联脚本识别 `-lc`。
    2. Windows 删除动词 `del/erase/rd/rmdir/Remove-Item/ri` 归一成 `rm`，开关 `/s→-r`、`/q→-f`、`/f→-f`、`-Recurse→-r`、`-Force→-f`；`find … -delete` 也归一到 `rm -f -r`。flags 去重，避免 `-f -f -r`。
    3. tokenizer 不再把 Windows 路径里的 `\` 当转义吃掉（双引号内只认 `\" \\ \$ \``），`C:\Users\x` 原样保留；`/s` 这类开关不再被当路径。
  - 结果（examples 策略）：15 种写法里 12 种一律 `deny`；剩下 `python -c "shutil.rmtree(…)"` 与 `echo … | base64 -d | bash` 是"藏在解释器/管道里"，静态归一认不出，仍由默认 `ask` 兜底——这一条写进了文档，不装作能拦。
  - doctor 增加第 7 条探针「套了壳的强删也要认得出」，界面文案与 README 同步；`docs/策略文件说明.md` 新增一张"写什么 → 归一成什么"对照表。
  - 测试 118（+2：六种 Windows/包装器写法归一；Windows 反斜杠不被吃掉）。
  - 本机 `guard doctor` 显示 7 条探针里 2 条 ✗，都是同一份旧策略造成的（`danger-exec` 只写了 `/tmp*`），在编辑器里点一次「递归强制删除 = 禁止」并保存即可同时消掉。
- **v0.9.1 保存后自动复检 + 安装指引改成直连编辑器（2026-12-02）**
  - 页面按「保存到 guard.policy」成功后自动重跑一次体检：点缺口 → 按建议改好 → 保存，面板当场从 ✗ 变 ✓，不用再手动点。
  - `npm run setup` 的"下一步"改成优先 `npm run editor`（点完直接写真实策略、写前备份），单文件下载路径降为离线备选；并提示看顶部体检面板的 ✗ 项。
  - 测试 116 全过；构建产物已重建。
- **v0.9.0 钩子 matcher 覆盖到多行编辑（2026-12-02）**
  - doctor 新增 matcher 覆盖检查：把 matcher 当正则，逐个测 Claude Code 的工具名，漏一个就点名。**在这台机器上抓到了真问题**——旧 matcher 缺 `MultiEdit` / `NotebookEdit`，也就是说走这两个工具的编辑从来没进过 guard。
  - `MATCHER` 扩成 `Bash|Read|Write|Edit|MultiEdit|NotebookEdit|Glob|Grep|WebFetch|WebSearch|mcp__.*`；`examples/claude-code-settings.json`、README、`docs/G0` 同步。
  - 修 `mergePreToolUse` 的升级盲区：过去只比较 command，命令没变就判「无需改动」，matcher 永远升不上去。现在命令与 matcher 任一变化都算改动。
  - 本机已重跑 `npm run setup` 更新钩子（settings.json 有备份），`guard doctor` 的钩子项从 ⚠ 变 ✓。工作区外强删那条仍是 ✗，需要人在编辑器里保存一次。
  - 测试 116（+2：matcher 漏工具要点名；matcher 变更必须算改动）。
- **v0.8.1 缺口旁边直接能给改法（2026-12-02）**
  - doctor 的修正建议带上了机器可读动作（`{presetId, state}`），页面在对应缺口旁显示「按建议改好」：调预设状态 → 重算策略文本 → 跳到预设面板，提示「按保存写盘」。
  - 仍然不替用户写盘：函数只改编辑器里的文本，保存要人手点。安全边界没放松。
  - 浏览器实测：本机策略上点一次 → 文本里出现 `commands = ["rm -f -r"]` 与 `except_paths = ["${PROJECT}/**"]`，预设状态「新增 1」，控制台无报错。
  - 测试 114（doctor 断言缺口项与 fixes 都携带动作）。
- **v0.8.0 装完即体检 + 死规则不再误报（2026-12-02）**
  - `npm run setup` 装完自动跑一次 `doctor`（只读），把结论压在最后一行：全过就写 `体检：✓ 全过（10 项…）`，有缺口就列前四条并指向 `npm run doctor`。加 `--no-doctor` 可跳过。
  - 动机：装完只说"装好了"等于没说；新手需要的是"这套真的会拦"。实测全新临时目录安装 → 体检 10 项全过。
  - 修死规则误报：探针里真命中过的规则不再算"从未命中"，改列为「只在体检探针里命中（真实调用还没遇到过）」，并明确提示这类别删。本机原本报 `secret-read / guard-self-protect` 是死规则，现在只剩 `repo-read / net-allow`。
  - 测试 114（setup 端到端加断言：必须打印体检结论、`--no-doctor` 不打印）。
- **v0.7.1 体检进界面（2026-12-02）**
  - 编辑器顶部加「体检」面板：打开页面自动跑一次（服务模式），也可手动重跑；分节展示策略 / 钩子 / 六条防护探针 / 审计 / 死规则，缺口下直接列修正项。
  - 走 `GET /api/doctor`，只读，不透策略正文与内核对象回页面；`Bridge.doctor()` 是唯一入口，`dist` 本身仍无网络调用。
  - 顺手补 `/favicon.ico` 返回 204，页面控制台不再有 404 噪声。
  - 界面验收：真跑本机策略，面板显示「✗ 有缺口 · 退出码 2」，工作区外强删那条标红并给出"编辑器里点成禁止"，与 CLI 输出一致；重跑按钮可重复点击。
  - 测试 114（+1：`/api/doctor` 要 token、六条探针、只读）。
- **v0.7.0 一条命令体检（2026-12-02）**
  - `guard doctor` / `npm run doctor`：只读，回答"我这套护栏现在到底有没有用"。四组：策略能否解析、钩子在不在且路径是否有效、6 条防护探针的实际裁决、审计链与死规则。
  - 关键取舍：**防护检查不是读规则文本猜**，而是构造探针事件走真内核（`decide`），报出实际裁决与命中规则 id。这样"规则写了但被更具体的规则挡掉"这类问题也能暴露。
  - 探针 6 条：读私钥应 deny、改自身策略应 deny、工作区外 `rm -rf` 应 deny、工作区内 `rm -rf` 不应 deny（否则天天误伤）、未知域名应 ask/deny、`printenv` 读凭据应 ask/deny。
  - 退出码 0 全过 / 1 有警告 / 2 有缺口，可接 CI；`--json` 给脚本。
  - 实测：在本机旧策略上跑，准确指出"工作区外递归强删实际裁决 ask（outside-repo-write）"，并给出"编辑器里点成禁止"的修正路径——正好覆盖 v0.5.0 遗留的落地问题，且没有替用户改文件。
  - 验收：`node --test` 113 项全过（新增 6 条：健康全过、旧策略报缺口且不改文件、钩子缺失/路径失效、审计链被改、死规则警告、只读无副作用）。
- **v0.6.0 界面可自己加规则（2026-12-02）**
  - 动因：六个固定预设覆盖不到「就这一条命令/域名」，用户要么会写 TOML，要么只能忍着。编辑器底部加了一块「自己加一条」。
  - 交互：选类型（命令 / 域名 / 变量）→ 填一行值 → 点裁决切三态（禁止 / 需审批 / 允许）→「加入策略」。值先收敛（域名去协议与路径并转小写、命令压空白），id 按 `custom-<类型>-<序号>` 递增；与已有规则完全一样时提示「已经有一条同样的，没有重复写」，不落噪声。
  - 已加的自定义规则列在下方：点裁决按钮循环改态、点「删除」即移除。所有改动落在策略文本里，仍走同一个「保存才落盘」，服务模式与单文件模式行为一致。
  - 实现仍复用分块逻辑：写入走 `Matrix.mergeRules`、删除走 `Presets.removeRules`，预设模块不另起一套 TOML 认识。
  - 验收：`node --test` 107 项全过（新增 2 条：三类型生成/收敛/回读/重复判定/删除、id 递增）；浏览器里真点了三条（curl 禁止、tracker.example.com 需审批、AWS_SECRET_ACCESS_KEY 允许），策略里出现 `custom-exec-1` / `custom-net-1` / `custom-env-1`，右栏重判，无页面异常；截图核对过排版。
  - 同时补了一处构建约束：内联导出白名单（`PRESET_EXPORTS`）必须跟着新增的 export 同步，否则产物里拿不到、构建却不报错——这次就踩了一次（浏览器里 `CUSTOM_TYPES` undefined）。
- **v0.5.0 命令规则可按路径豁免（2026-12-02）**
  - 动因：真机实测发现 Windows 绝对路径的 `rm -rf` 只落到 ask（默认规则只写了 Unix 的 `/tmp*`）。单纯把规则放宽成"任何 `rm -f -r`"会连项目里的 `rm -rf dist` 一起拒，只好给命令规则加一个豁免面。
  - `except_paths`：命令命中、但路径参数**全都**落在这些目录里时不算命中，落回其他规则或默认态。解析器校验"只能与 commands 同时出现"，拼错字段照旧报错；内核在 `commandHit` 命中后做豁免判定（缺省不豁免、混合路径不豁免、无路径参数不豁免）。
  - 归一补齐：跑相对名（`rm -rf build`）原先不被当成路径参数，导致豁免永远不生效；现在删除类命令（rm / rmdir / del / erase / rd / Remove-Item）的裸参数也按路径解析。
  - 默认草案与编辑器预设同步：`commands = ["rm -f -r"]` + `except_paths = ["${PROJECT}/**"]`，界面文案改成"工作区内部的清理除外，落到默认确认"。为什么不能再堆一条更强的 allow 来对冲：deny 一票否决，allow 压不过它，方向反了永远没有豁免。
  - 验收：`node --test` 105 项全过（内核 7 条新断言、预设 2 条改写、解析器 1 条新增）；`dist` 重建，界面截图核对过预设文案。
  - **未动本机已装策略**：`~/.guard/guard.policy` 仍是旧写法，需要在编辑器里把「递归强制删除」点成「禁止」并保存（或手动合并这条规则的写法）。
- **v0.4.1 真机实测（2026-12-02）**
  - 本机没有 Claude 账号（`~/.claude.json` 无 oauth），改用 `npx @anthropic-ai/claude-code` 取真实 CLI 2.1.334 + 本地模拟的 Messages API：钩子协议、权限引擎、工具执行都是 CLI 自己的，只有模型那一轮是脚本。
  - 四场景跑通（`npm run test:real`）：allow 命令真的执行；deny 的 `git reset --hard` 被拦在执行前，未提交改动仍在；ask 在 `-p` 下不静默放行；`--dangerously-skip-permissions` 绕不过钩子。
  - 审计链同步记录，`verify` 22 条通过；细节与实测发现见 `docs/真机实测-ClaudeCode.md`。
- **v0.4.0 界面直接读写真实策略（2026-12-02）**
  - `npm run editor`：新增 `tools/editor-server.mjs`，只绑 `127.0.0.1`、随机 token、校验 `Host` 与 `Origin`；`GET/PUT /api/policy` 读写真实 `~/.guard/guard.policy`，保存前用同一套解析器校验（不合法 400 并返回行号），写前备份 `guard.policy.bak-<时间戳>`，再用「临时文件 + rename」原子替换。
  - 页面接入 bridge（`web/bridge.js`）：服务模式读真实策略、按钮变「保存到 guard.policy」；`dist` 产物本身仍零网络调用（守卫测试仍在），双击 `file://` 自动退回下载模式。踩到并修掉一个真问题：bridge 必须注入在页面脚本**之前**，否则启动时 `window.GuardBridge` 还不存在，页面会静默按静态模式跑。
  - 新增「命令 / 网络 / 环境变量」预设面板（`web/presets.js`）：6 项 × 四态（默认/允许/需审批/禁止），默认态是真删规则；已有等价规则时标出（默认草案的 `net-allow`、`danger-exec` 会覆盖预设里的白名单与强推），避免「面板显示没配、实际已在放行」。`rm -rf`、强推、关机格式化、域名、`printenv` 五类都在真内核上验过。
  - 内核补一格能力：`printenv TOKEN` / `env TOKEN` 这类显式读取，在 exec 事件里也能匹配 env 规则（`applicable` 放行 env 到 exec）；`echo $TOKEN` 明确不假装命中，写进 G1 §5 缺口。
  - 打包与入口：`agent-guard`（`tools/cli-entry.mjs`，转发 setup / editor / guard CLI）与 `guard` 双 bin，`files` 白名单带上 `dist` / `web/bridge.js` / `tools` / `docs`，`private` 改 false。`npm pack` 产物 29 个文件、95 KB、无测试文件；tarball 装进临时项目后 `agent-guard --help`、`setup --dry-run`、`editor --help` 均正常。**未发布**：本机 `npm whoami` 报 `ENEEDAUTH`，发布需要账号凭据。
  - 验收：`node --test` 102 项全过（新增服务 6、预设 9、打包 3）；CDP 真点验证：服务模式读到真实策略 → 矩阵/预设点格子 → 应用 → 保存落盘并留备份；预设「递归强制删除」连点三下到「禁止」，应用后策略里出现 `preset-rm-recursive`，保存后审计/文件均生效。
- **v0.3.1 一键上手（2026-12-02）**
  - 新增 `tools/setup.mjs` + `npm run setup`：一条命令完成「写默认策略（已存在不动，`--force` 才覆盖）→ 备份后合并 PreToolUse 钩子（幂等、不动别人的钩子）→ 打印下一步」。附带 `--dry-run`（只看不写）、`--status`、`--uninstall`（只摘自己的，策略与日志保留）、`--settings/--policy/--log` 三个路径参数（测试用临时目录注入点）。
  - 钩子里的 node 路径不能无脑写 `process.execPath`：本机实测 PATH 上的 `node` 首选指向沙箱运行时、其次是 WindowsApps 应用别名，写进 `settings.json` 会随沙箱清理失效。改为「PATH 候选打分 + 真跑一次 `--version` 校验」，排除 `sandbox_runtime` / `node_modules` / 临时目录，优先标准安装，`GUARD_NODE` 可强制指定。
  - 编辑器补「下载策略文件」（Blob + `createObjectURL`，`file://` 下可用，文件名固定 `guard.policy`），把「点格子 → 覆盖 `~/.guard/guard.policy`」这条路径闭合；产物仍是单文件、零外部请求。
  - README 顶部加 §0「五分钟上手」：装 / 配 / 看 / 撤四段，明确「钩子只在会话启动时读 `settings.json`」「Codex 只能记录不能拦」「退出码 0/2/3/4 各是什么」。
  - 验收：`node --test` 84 项全过（新增安装器 8 项，含真 CLI 端到端：dry-run 不落盘、真装写策略与钩子、二次安装幂等、`--status`、`--uninstall` 清空 hooks 且留备份）。**已在本机真装**，并用手写 PreToolUse 载荷按装好的命令跑通三条：写项目内 → `allow` 退出 0；读 `~/.env` → `deny` 退出 2；写 `~/.ssh/id_rsa` → `deny` 退出 2；审计链新增 3 条。
- **v0.3 可视化配置能用了（2026-12-01）**
  - 编辑器新增「目录权限矩阵」：行是目录（项目根 / `.env` / SSH / 云凭据 / 桌面 / 下载 / 临时 / 兜底），列是「可读 / 可改」，每格三态循环 `允许 → 需审批 → 禁止`；点「应用到策略并模拟」后规则写进同一份 `guard.policy`（同 id 整块替换、新 id 追加），右栏立即重判。
  - 诚实处理两个容易骗人的地方：(1) 格子初始值不是写死的，而是拿探针路径问一次内核；(2) 行会重叠（桌面包含项目根、`**` 兜底覆盖全部），界面逐行标「连带覆盖」，合并后重读矩阵，把 deny 一票否决带来的连带结果当场显形。
  - 新模块 `web/matrix.js`（纯逻辑、零依赖、内核函数由调用方注入，构建时与内核一起内联）；`tools/build-editor.mjs` 同时内联内核与矩阵，挂 `GuardKernel` / `GuardMatrix`。
  - 验收：`node --test` 75 项全过（新增矩阵 6 项）；`npm run build:editor` 重建通过；用 Edge 远程调试口真点了一遍「点格子 → 预览块 → 应用 → 重读」，确认项目根写随桌面禁止一起变 deny。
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

1. **端到端已在本机真 harness 上跑通（协议 / 权限 / 执行三层）**：2026-12-02 用真实 Claude Code CLI 2.1.334 + 本地模拟 Anthropic 接口，跑通 allow / deny / ask / read-deny 四场景（`npm run test:real`）。证据：deny 的 `git reset --hard` 被挡在执行之前、未提交改动仍在；ask 在 `-p` 下按"无人确认"拦截；`--dangerously-skip-permissions` 绕不过钩子。**仍缺模型层**：mock 只会照脚本调工具，"真实模型换个写法绕开归一"测不出来，仍需一次真人会话或 API key。
2. **Codex 阻断能力待实测**：`--mode block` 只是预留通道；第三方资料称 Codex hook 仅 deny 可阻断，未经官方文档逐字确认，也未本机实测。
3. **锚点副本仍未真正外出**：`anchor --to` 只是写到本机另一个路径；真正的外部锚定（另一个仓库 / 时间戳服务 / 纸面）需要人在流程上落实，工具做不到。
4. **误拦率缺真实标注数据**：机制已就位（`label` / `check --label`），但还没在真实观察日志上标过一轮；G2 指标需要一次人工标注。
5. **包装器剥离只认固定名单**：`find -delete`、`perl -e 'unlink …'`、自定义包装脚本（`./wrap.sh rm -rf /`）仍按字面处理；变量展开与 shell 别名映射也未做。
6. **跨机并发不安全（已定处理策略，不引入分布式锁）**：`withFileLock` 是 `O_EXCL` 建锁文件（`src/audit/log.js:81`），只保证同机多进程追加安全；多台机器共写同一个日志文件会互相覆盖。处理原则：**审计日志必须单机单份**。要跨机汇总时不共享日志文件，而是走「各自本地链 + 定期合并外部锚点」——各机 `guard anchor --export <文件>` 导出可移植锚点包、提交到日志之外的另一个仓库 / 时间戳服务，再 `guard verify --anchor <外部包>` 交叉校验（复用 P0-1，流程见 `docs/审计与审批.md §2.1.1`）。分布式锁在范围外，不做。
7. **矩阵只覆盖读/写两类**：exec / 网络 / 环境变量不在矩阵里。2026-12-02 已补 6 条常用预设（`rm -rf`、强推、关机格式化、域名白名单、其余外网、凭据变量），但仍是「常见清单」而非完整建模：任意命令/域名仍需手写；矩阵本身不支持排除（glob 无否定义），给「桌面」设禁止会连带禁掉桌面上的项目根，界面上有「连带覆盖」提示但无法自动规避。
8. **还没发布到 npm**：包已能 `npm pack` 装进临时项目跑通（29 个文件 / 95 KB），但本机 `npm whoami` 报 `ENEEDAUTH`，`npx agent-guard` 这条路径要等有 npm 账号的人执行 `npm publish`。另外 npx 缓存目录被清理后，钩子里写死的绝对路径会失效——需要重新 `setup`。
9. **~~Windows 路径的递归强删落在 ask~~（v0.5.0 已修，待落地到本机策略）**：默认草案与预设改用 `commands = ["rm -f -r"]` + `except_paths = ["${PROJECT}/**"]`，工作区外 deny、工作区内 ask，跨平台一条规则；内核补了删除类命令裸相对名的路径解析。**本机 `~/.guard/guard.policy` 仍是旧写法**，需要用户在编辑器里把「递归强制删除」点成「禁止」并保存（或手动合并），否则这台机器上仍会落到 ask。

## 范围变更记录

- 2026-12-01：立项时「先支持哪两个 harness」定为 Claude Code + Codex；G0b 核查发现 Codex 本机无执行前 hook，按立项方案 §4 止损条款降级为「审计器」，不改做沙箱。
- 2026-12-01：用户选择「跳过真 harness 验证」，改做三条增强（锚点 / 包装器 / 并发锁）与误拦率人工标注口径；打包为 v0.2。
- 2026-12-01：为满足「任务跑之前用可视化界面配『这些文件可读、这些可改』」，编辑器新增目录权限矩阵（v0.3）；真机 harness 验证仍等用户有空再排。

## 封存遗留项（2026-12-18 复核）

> 本节为封存时的真实遗留记录，供日后单独重启使用；封存仓不因这些项继续维护，也不设自动排期。

- **A 外部条件解封**：真实模型会话、人工标注、Codex 官方 hook 未跑。
- **C 设计边界**：防误操作与越权尝试并留可复算证据；不做 OS 级隔离，不承诺对抗性防绕过。
