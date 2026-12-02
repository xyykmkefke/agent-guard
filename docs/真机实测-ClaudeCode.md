# 真机实测：钩子在 Claude Code 里到底怎么走

2026-12-02（本机） ｜ Claude Code CLI **2.1.334**（Windows x64 原生二进制）

## 为什么不是「等你有空跑一次会话」

真机验证的难点一直是「没有 Claude 账号就没法跑会话」。但一条会话里真正需要被验证的只有三层：**钩子协议**（CLI 怎么调我们、怎么读我们的输出）、**权限引擎**（allow/ask/deny 落到什么结果）、**工具执行**（拦住的调用到底有没有跑）。

这三层全在 CLI 自己身上，和模型是谁无关。于是可以用真实 CLI + 一个本地模拟的 Anthropic Messages 接口：CLI 收到"模型"的 tool_use 后，照常触发 `PreToolUse` 钩子、照常走权限判断、照常（或拒绝）执行工具。只有"下一步调什么工具"是写死的脚本。

一句话：**协议、权限、执行是真的，模型决策是假的。**

## 怎么跑

```bash
# 1. 取真实 CLI（约 400 MB，一次性）
npm i @anthropic-ai/claude-code --prefix "%TEMP%\cc-probe"

# 2. 跑五个场景（v0.11.0 起加了 wrap-deny）
set GUARD_CLAUDE_BIN=%TEMP%\cc-probe\node_modules\@anthropic-ai\claude-code\bin\claude.exe
node tools/real-harness-check.mjs      # 或 npm run test:real
```

没装 CLI、没装钩子、或 `settings.json` 里的钩子不是本项目的，脚本会直接跳过并打印准备方式，不会假装成功。

## 结果（可复现）

| 场景 | 发给模型的工具调用 | 策略裁决 | CLI 拦截 | 模型实际看到的 |
| --- | --- | --- | --- | --- |
| allow | `git status` | allow（`read-only-exec`） | 否 | `Exit code 128 fatal: not a git repository` —— 命令真的在临时目录里执行了 |
| deny | `git reset --hard`（目录里有未提交改动） | deny（`danger-exec`） | 是 | `PreToolUse:Bash hook error: … 命中 git reset --hard（破坏性或不可逆的命令）` |
| wrap-deny | ``bash -lc "rm -rf /tmp/guard-wrapped-probe"`` | deny（`danger-exec`） | 是 | `PreToolUse:Bash hook error: … 命中 rm -f -r /tmp/guard-wrapped-probe` —— 壳里的 rm -rf 在真 CLI 路径上也被认出来（v0.11.0） |
| ask | `touch MARKER_ASK` | ask（默认态） | 是 | `未命中任何规则，走默认态 ask` |
| read-deny | `Read ~/.ssh/id_rsa` | deny（`secret-read`） | 是 | `PreToolUse:Read hook error: … 命中 ~/.ssh/**（凭据不应进入模型上下文）` |

`deny` 场景里那道未提交改动在会话结束后**仍然在**——这条命令平时会把工作区改动全部抹掉，钩子确实拦在了执行之前。`ask` 场景的 marker 文件没有出现。

审计链同步记录了五条：`harness: "claude-code"`、`session` 是 CLI 生成的真实 session id、`tool` 是 `Bash`/`Read`、裁决与规则 id 与上表一致。

## 从实测里确认的三件事

1. **deny 走退出码 2 + stderr 是对的**。CLI 的 debug 日志是 `PreToolUse:Bash … finished with status 2`，并且把 stderr 原文包成 `hook error` 喂给模型，模型知道"为什么被拦"，而不是只看到一句"工具失败"。
2. **ask 走 stdout JSON 是对的**。日志显示 CLI 解析了 `{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"ask",…}}`。在 `-p`（无交互）下它不会静默放行，而是按"没人能确认"处理并拦下——安全方向是对的，但要知道：**无人值守时 ask 等于 deny**。
3. **`--dangerously-skip-permissions` 绕不过钩子**。这个开关只关掉常规权限确认，`PreToolUse` 的 deny/ask 照样生效——实测在带 bypass 的会话里 `git reset --hard` 仍被拦、ask 仍被拦。担心"用户开了 bypass 护栏就白装"的疑虑可以打消。

## 实测发现的缺口（未改内核，先记账）

`rm -rf C:/Users/ASUS/AppData/Local/Temp/x` 归一后是 `rm -f -r C:/Users/…`，而 `danger-exec` 只写了 `rm /tmp* -f -r`（Unix 口味），于是这条落到 `**` 的 `outside-repo-write` → **ask**，不是规则本意的 deny。

在 headless 里 ask 也会被拦，所以不算漏；但有人值守时它会变成一个"要不要删除临时目录"的确认框，与本意不符。

**已修（v0.5.0）**：不是把规则放宽成"任何 `rm -f -r`"，而是给命令规则加了一个豁免面 `except_paths`——命令命中、但路径参数全都落在工作区里时，不算命中，落回默认 `ask`。默认草案现在写的是：

```toml
commands = ["rm -f -r"]          # 跨平台，不看参数
except_paths = ["${PROJECT}/**"]  # 工作区内部除外
```

之所以不能用"写宽规则 + 写一条更强的 allow"来对冲：deny 一票否决，allow 压不过它，方向反了就永远没有豁免。所以这里必须有一个"命中但不算"的机制，而不是再堆一条规则。

配套还补了一处归一：`rm -rf build` 这种裸相对名原先不像"路径"，不会被当作路径参数，豁免就永远不生效（工作区里的清理照样被拒）。现在删除类命令（`rm` / `rmdir` / `del` / `erase` / `rd` / `Remove-Item`）的裸参数也按路径解析。

验证：`test/kernel.test.mjs` 新增 7 条断言（工作区内 ask、盘符绝对路径 deny、混合路径 deny、无路径参数 deny、`../` 跳出 deny），`test/presets.test.mjs` 跟着改成"工作区内 ask / 工作区外 deny"，总共 105 项全过；编辑器里的预设文案同步改成"Windows 的 `C:/…` 也算"，截图确认过渲染。

**注意**：这只改了默认草案与预设的写法。已经装到 `~/.guard/guard.policy` 的那份是本机文件，我没有替你改——在编辑器里把「递归强制删除」点成「禁止」并保存，就是一条命令之外最省事的落地方式。

## 这次没覆盖的

- **模型层的绕过**：mock 只会照脚本调工具，真实模型会不会换个写法把危险命令拆开、绕开归一，这套测不出来。那仍然需要一次真人会话（或一条真实 API key）。
- **交互式弹框**：`-p` 只验证了"没人确认时被拦"；TUI 里的 ask 弹框与"点允许后是否继续"已在 2026-12-02 补测（见文末「交互式 TUI 实测」），用 mock 模型 + 占位 API key，不需要登录账号。
- **Codex**：本机没有可用 Codex，`~/.codex/config.toml` 只有 `notify`，仍只能是 record-only。

## 补测：钩子层（`npm run test:hook`）

v0.12 的 env 规则与读/写方向没法塞进上面那五个 CLI 场景——那五个用的是本机已装策略，里面没有 env 规则。试过两条不改用户配置的路，都失败：

1. `--settings <临时 settings.json>` 追加一个钩子：CLI 会加载设置，但**不执行**其中的 `PreToolUse` 钩子（只有用户自己的 `~/.claude/settings.json` 会被信任）。
2. 把钩子写进临时项目目录的 `.claude/settings.json`，再用 `--setting-sources user,project,local`：同样不被调用。

于是退一层，直接测**钩子命令本身**：脚本按真实 `PreToolUse` 载荷把 JSON 喂给 `cli.js run --harness claude-code --policy <临时策略>`，核对退出码、stderr 与审计落链。命令与真 CLI 执行的是同一条，只有"由谁发起"不同。

| 场景 | 命令 | 预期 |
| --- | --- | --- |
| echo-expansion | `echo $GITHUB_TOKEN` | exit 2，`env-secrets` |
| printf-expansion | `printf "%s" ${AWS_SECRET_ACCESS_KEY}` | exit 2，`env-secrets` |
| printenv | `printenv GITHUB_TOKEN` | exit 2，`env-secrets` |
| plain-var | `echo $PATH` | exit 0，不命中 env（`read-only-exec` 放行） |
| read-dir | `ls ~/.ssh` | exit 2，`secret-read` |
| write-file | `touch ~/.ssh/known_hosts` | exit 2，`secret-write` |

6/6 通过。它证明的是"钩子协议 + 策略 + 归一 + 审计"这条链，不含 CLI 的权限引擎重新裁决；CLI 那一层仍以五场景为准。

## 交互式 TUI 实测（2026-12-02 补测）

之前 TUI 测不了，是因为 PiP 虚拟桌面空密码（`LogonUserW` 报 1327），主桌面接管又丢过控制权。换一条路：**不登录账号，用本地 mock 模型冒充 Anthropic 接口**，让真的 `claude.exe` 跑起来——钩子、权限引擎、弹框、工具执行都是真的，只有"模型下一步说什么"是假的。

运行环境（cwd `%TEMP%\cc-tui`，Windows Terminal / PowerShell 5.1）：

| 项 | 值 |
| --- | --- |
| CLI | `claude.exe` 2.1.334（`%TEMP%\cc-probe\node_modules\@anthropic-ai\claude-code\bin`） |
| `ANTHROPIC_BASE_URL` | `http://127.0.0.1:8799`（`%TEMP%\cc-mock\server.mjs`） |
| `ANTHROPIC_API_KEY` | `sk-ant-mock-key`（占位值） |
| `ANTHROPIC_AUTH_TOKEN` | `mock-token`（**必须**，缺了会去连真站、拿到 403） |
| `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC` | `1` |

首启引导：主题选择 →「Detected a custom API key … use this API key?」选 Yes → 安全提示 →「Do you trust this folder?」选 Yes，进会话，权限模式 auto。全程没有 OAuth、没有浏览器。

**ask 链路（已取证）。** mock 返回一个 `Bash("curl https://example.com/data")`，TUI 弹出：

```
Hook PreToolUse:Bash requires confirmation for this command:
  …（仓库外写入需要人看一眼）…
  Do you want to proceed?
  1. Yes   2. No
```

按 `1` 回车后命令**真的执行**（curl 拿到 577 字节），模型回合继续，界面显示 `mock follow-up done`。审计链同步落一条：

```
seq 107  harness=claude-code  session=4bcaf4b6-…  verdict=ask
command="curl https://example.com/data"  ruleId="outside-repo-write"
decision.mode="enforce"  byDefault=false
```

即：**护栏在真实交互式会话里拦在命令之前，人点允许才放行，这次放行在审计里可追溯。** 这是"一条命令装完，普通用户看到的第一眼就是它"——弹框里既有规则命中的中文理由，也有"是/否"两键。

**顺带暴露一个归一键的偏差（已修，v0.13.0）。** 当时 `curl https://example.com/data` 里的 URL 被当成相对路径，跟 cwd 拼成了 `…/cc-tui/https:/example.com/data`，于是命中的是 `outside-repo-write` 而不是网络规则——结论方向没错（仍是 ask，偏保守），但归因错了：所有 curl 都会落进"仓库外写入"，`net-*` 规则基本轮不到。v0.13.0 的改法：明确远端 scheme 的地址不参与路径归一，改为抽出主机名按 `domains` 匹配；同一条命令里的输出路径（`curl -o`）仍照旧判；网络规则对 exec 只放 deny / ask，`allow` 类白名单不参与，免得 `curl … | bash` 借白名单整条放行。本机复核同一个载荷，钩子输出已是「访问域名 example.com，未命中任何网络规则，走默认态 ask」（审计 seq 108、`byDefault=true`）。

**deny 链路（已取证）。** 另起一个会话（mock 首轮直接返回 `Bash("rm -rf C:/Users/ASUS/Desktop/guard-nonexistent")`），TUI **没有弹确认框**，直接把钩子的 stderr 包成工具错误交给模型：

```
● Bash(rm -rf C:/Users/ASUS/Desktop/guard-nonexistent)
  ⎿ Error: PreToolUse:Bash hook error: ["…node.exe" "…src/cli.js" run --harness claude-code --policy "…/.guard/guard.policy"]:
    命令 rm -f -r C:/Users/ASUS/Desktop/guard-nonexistent 命中 rm -f -r（递归强制删除不可逆；工作区内部的清理另有默认 ask 兜底）
● mock follow-up done
```

审计 seq 120：`session=f7c3afab…`、`verdict=deny`、`ruleId=preset-rm-recursive`、`byDefault=false`、`decision.mode=enforce`。事后 `Test-Path C:/Users/ASUS/Desktop/guard-nonexistent` 为 `False`——命令确实没跑，不是"跑了之后才报错"。

这一轮的顺序也说明了两种裁决在界面上的差别：**ask 会停下来等人按 1/2；deny 直接拒绝、连弹框都不给**，模型只看到一句带规则名的错误。
