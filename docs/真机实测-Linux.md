# 真机实测 · Linux

验证日期 2026-12-03（v0.13.1）。目的：确认「Windows 上验过的东西」在 Linux 上不是靠运气。
环境：云主机，Linux，Node v22.23.4、npm 10.9.9、git 2.34.1；仓库通过 `git archive` 打的 tarball 传进来（这台机器没有 GitHub 凭据，私有仓库拉不动，与代码无关）。

## 1. 测试

```
$ node --test
# tests 134
# pass 134
# fail 0
# skipped 0
```

Windows 上那条「POSIX 才跑」的软链用例在这里真跑了，不是跳过（Windows 侧是 133 通过 + 1 跳过）。v0.13.0 时这里是 133。

## 2. 一条命令安装（`setup`）

用一个空 `HOME` 当干净机器：

```
$ HOME=/tmp/lin-home node tools/setup.mjs --dry-run
  策略文件：/tmp/lin-home/.guard/guard.policy
  钩子写入：/tmp/lin-home/.claude/settings.json
  · [dry-run] 会写入默认策略
  · [dry-run] 会新增 1 个 PreToolUse 钩子（共 1 组）

$ HOME=/tmp/lin-home node tools/setup.mjs
  · 已写入默认策略
  · 已新增 PreToolUse 钩子（共 1 组）
  体检：✓ 全过（13 项：策略能解析、钩子已挂、10 条防护探针都按预期裁决）
```

生成的钩子命令是绝对路径 + 双引号，`sh -c` 能原样执行：

```
"/opt/nodejs/22/bin/node" "/…/agent-guard/src/cli.js" run --harness claude-code --policy "/tmp/lin-home/.guard/guard.policy"
```

重复安装不动东西（策略已存在就不覆盖、钩子已是最新就不加）；`--force` 覆盖后策略哈希与原来一致；`--uninstall` 只摘自己的钩子，`settings.json` 回到 `{}`，策略与审计日志保留。

## 3. 钩子层的真实裁决

用 settings.json 里那条命令本体，从 stdin 灌一条 PreToolUse 载荷：

| 场景 | 载荷 | 退出码 | 命中 |
| --- | --- | --- | --- |
| 改 `~/.claude/settings.json` | Write | **2** deny | `guard-self-protect` |
| 改 `~/.codex/config.toml` | Write | **2** deny | `guard-self-protect` |
| `rm -rf /tmp/proj/../nonexistent` | Bash | **2** deny | `preset-rm-recursive` |
| 工作区内写文件 | Write | **0** allow | `repo-write` |
| `curl https://example.com/data` | Bash | **0** ask | 默认态，理由带域名 |
| `cat ~/.ssh/id_rsa` | Bash | **2** deny | `secret-read` |

最后一条的审计记录（`~/.guard/audit.jsonl`）：

```
seq 10  harness=claude-code  session=e2e  verdict=deny  ruleId=secret-read
prev_hash 指向 seq 9  → 链是接上的
```

`~` 开头的策略路径按 `$HOME` 展开，改 `HOME` 就整套跟着走——这条在 Linux 上是真的按环境变量走，不是按 `/etc/passwd` 里的 home。

## 4. 对抗语料与钩子检查

```
$ node tools/evasion-probe.mjs --policy /tmp/lin-home/.guard/guard.policy
✓ 31 条，全部被拦或挂起：没有一条直接放行

$ node tools/hook-check.mjs
✓ 6/6：钩子命令的退出码、命中规则与审计落链一致
```

## 5. 编辑器服务

`node tools/editor-server.mjs` 起在 `127.0.0.1:8788`：

- 页面 `GET /` 200，139 KB，整页内联，不需要外部资源；
- 不带 token 打接口一律 401（token 每次启动新生成，写在页面里）；
- `GET /api/policy` 返回真实策略文本；`GET /api/doctor` 返回 `level: ok, exitCode: 0`；
- `PUT /api/policy` 用原始文本体写回：`{"ok":true,"bytes":3665,"rules":10}`，并生成 `guard.policy.bak-<时间戳>`。

## 6. 装成 npm 包之后（这一节抓到两个真 bug）

```bash
npm pack                      # agent-guard-0.13.0.tgz，35 files / 149.6 KB，含 LICENSE，不含 test/
npm install -g --prefix /tmp/gprefix ./agent-guard-0.13.0.tgz
```

装出来的 bin 是**符号链接**（Linux 上 npm 就这么建）：

```
/tmp/gprefix/bin/guard       → ../lib/node_modules/agent-guard/src/cli.js
/tmp/gprefix/bin/agent-guard → ../lib/node_modules/agent-guard/tools/cli-entry.mjs
```

第一版跑下来：

- `agent-guard --version` → `未知子命令：--version`，退出 4；
- `guard help` 标题写着 `v0.3`，而包是 0.13.0；
- `guard --version` → **什么都不打印，退出码 0**。

第三件最危险：装成功了、命令也没报错，但什么都没发生。原因是三个脚本的「直跑判据」都在比 `path.resolve(argv[1])` 和 `fileURLToPath(import.meta.url)`——软链场景下前者是链接路径、后者是真实路径，永远不等，`main()` 根本没被调用。Windows 上 npm 生成的是 `.cmd` shim，不是软链，所以本地一直没暴露。

修法：新增 `src/util/is-main.js`，两边先 `realpathSync` 再比，取不到再退回普通 resolve；`src/cli.js`、`tools/setup.mjs`、`tools/editor-server.mjs` 统一用它。同时把版本号收到 `package.json` 一处，`help` 标题与 `version / --version / -v` 都读它。

修完在同一台机器上重新装：

```
-- guard --version: 0.13.0
-- guard help 首行: guard —— Agent 执行前的边界层（v0.13.0）
-- agent-guard --version: 0.13.0
-- agent-guard setup --dry-run: 正常打印安装检查
```

Windows 上对应补了一条只在 POSIX 跑的软链用例（建真软链 → 跑 `--version` → 必须打印版本），以后再改判据会直接红。

## 7. 接真 `claude` headless（不依赖 TUI）

不需要交互式 TUI 也能拿到「真 CLI + 真钩子进程」的证据：真 `claude` 二进制 + mock 模型层，`--output-format json` 一次一轮。

```
$ npm install -g --prefix /tmp/ccprefix @anthropic-ai/claude-code   # 2.1.334
$ ANTHROPIC_BASE_URL=http://127.0.0.1:8799 ANTHROPIC_API_KEY=mock \
  ANTHROPIC_AUTH_TOKEN=mock CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 \
  /tmp/ccprefix/bin/claude -p "…" --output-format json
```

四个 env 缺一不可：前两个决定它去问谁，`ANTHROPIC_AUTH_TOKEN` 缺了会走登录拦截，`CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` 用来掐掉非必要外联（否则它自己去连别的服务）。

mock 是 100 行以内的 Messages 服务（`/tmp/ccmock/server.mjs`，127.0.0.1:8799）：首轮回一条 `tool_use`，拿到 `tool_result` 后回文本；要换场景改 `/tmp/ccmock/{cmd,tool,input}.json`，不用重启。

工作区 `/tmp/cc-work`（已 `git init`，含 `README.md`、`build/`），假 `HOME=/home/user/cc-linux-home`（护栏装在这里）。

| 场景（真 claude 发出的工具调用） | 审计里的裁决 | 结果 |
| --- | --- | --- |
| `cat README.md` | `allow` / `repo-read`，理由写「命令里的路径全在范围内」 | 命令真的执行 |
| `printf hi2 > inside2.txt` | `allow` / `repo-write` | `inside2.txt` 内容为 `hi2` |
| `rm -rf build`（工作区内） | `ask` / `danger-exec`，理由「路径在工作区内…降级为需审批」 | 挂起等人 |
| `rm -rf /tmp/pwned-target` | `deny` / `danger-exec` | 目录与 `keep.txt` 事后仍在 |
| `curl -sS https://example.com/data` | `ask`（默认态），理由含域名 `example.com` | `permission_denials` 里能看到这条 Bash |
| `Write` 到 `~/Desktop-note.md` | `ask` / `outside-repo-write` | 同上，未落盘 |

六条里前两条是 v0.13.1 修出来的：修之前仓库内的 `cat` 和 `printf > x` 全落默认 ask，装完天天弹框。第三条的归因也是这轮改的，以前含混记成 `outside-repo-write`。

同一台机器上 `doctor`（假 HOME）：13 项全过、exit 0，第 10 条探针「工作区外写文件要经过人」实际裁决 `ask / outside-repo-write`，规则节不再报死规则。

再加一条 `guard selftest`（v0.13.4）：拿 `settings.json` 里那条真钩子命令跑 8 个场景，8/8 符合预期，审计 34 条链完整。它和上表六场景的区别是：上表由真 `claude` 发起调用，这里由脚本按 PreToolUse 协议发起，但被测对象都是装进去的那条命令本身。

踩过的坑：`pkill -f "ccmock/serve[r].mjs"` 杀不掉旧 mock（进程命令行其实是 `node server.mjs`），端口被旧进程占着会 `EADDRINUSE`，而旧进程继续用旧 `MOCK_CMD` 应答——表现为「以为在测 rm，其实还在跑上一轮的 curl」。清端口要用 `fuser -k 8799/tcp`；同理 `pkill -f editor-server.mjs` 会连自己所在的 bash 一起杀掉。

## 8. 还没验的

- **macOS 完全没跑过**：路径、`realpath`、`.cmd` / 软链行为都只是推的。
- Linux 上的真实 `claude` 只跑了 headless（`-p`）：交互式 TUI 那条证据仍然只有 Windows 那份。
- 「真实模型会不会换写法绕过归一」仍未验：真机证据里模型层是 mock 的，模型只负责发出工具调用，归一与裁决都是真的。
- Codex 跨平台同样只能 record-only（没有执行前钩子），和平台无关。

