# 真机实测 · Linux

验证日期 2026-12-03。目的：确认「Windows 上验过的东西」在 Linux 上不是靠运气。
环境：云主机，Linux，Node v22.23.4、npm 10.9.9、git 2.34.1；仓库通过 `git archive` 打的 tarball 传进来（这台机器没有 GitHub 凭据，私有仓库拉不动，与代码无关）。

## 1. 测试

```
$ node --test
# tests 133
# pass 133
# fail 0
# skipped 0
```

Windows 上那条「POSIX 才跑」的软链用例在这里真跑了，不是跳过。上一轮在 Windows 是 132 通过 + 1 跳过。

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
  体检：✓ 全过（13 项：策略能解析、钩子已挂、9 条防护探针都按预期裁决（当时；现在是 10 条））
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

## 7. 还没验的

- **macOS 完全没跑过**：路径、`realpath`、`.cmd` / 软链行为都只是推的。
- Linux 上没接真实 Claude Code 会话：钩子层是用真实载荷形状喂出来的，TUI 交互那条证据仍然只有 Windows 那份。
- Codex 跨平台同样只能 record-only（没有执行前钩子），和平台无关。

