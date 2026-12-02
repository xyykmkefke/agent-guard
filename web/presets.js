// 「矩阵管不到的那三类」：命令 / 网络 / 环境变量。
//
// 目录矩阵只回答「哪个目录可读可写」。但 rm -rf、sudo、拉外网、读凭据变量
// 跟目录无关，普通使用者更没能力手写 commands / domains / env 字段。
// 这里给出有限但说清后果的预设：每条一个稳定 id，四态循环
//   默认（策略里没有这条规则）→ 允许 → 需审批 → 禁止 → 默认
// 「默认」是真删除：不留一条空规则，免得让人以为已经设过边界。
//
// 纯逻辑、零依赖；读写策略文本的合并/删除动作由调用方把 Matrix 的 split/join 传进来。

export const PRESET_STATES = ['default', 'allow', 'ask', 'deny'];

export const PRESET_STATE_LABELS = {
  default: '默认',
  allow: '允许',
  ask: '需审批',
  deny: '禁止',
};

export const PRESET_GROUPS = [
  {
    id: 'exec',
    label: '命令',
    hint: '按程序名匹配，不看参数顺序；`sudo` / `env` / `timeout` 这类包装器会先被剥掉，所以规则看到的是被包住的真实命令',
    items: [
      {
        id: 'rm-recursive',
        label: '递归强制删除',
        detail: '匹配任何 `rm -rf …`（Windows 的 `C:/…` 也算）；工作区内部的清理除外，落到默认确认',
        effect: 'exec',
        verdict: 'deny',
        commands: ['rm -f -r'],
        exceptPaths: ['${PROJECT}/**'],
        why: '递归强制删除不可逆；工作区内部的清理另有默认 ask 兜底',
      },
      {
        id: 'shutdown-format',
        label: '关机 / 格式化磁盘',
        detail: '匹配 `shutdown`、`mkfs`、`diskpart`；这类操作没有「撤销」',
        effect: 'exec',
        verdict: 'deny',
        commands: ['shutdown', 'mkfs', 'diskpart'],
        why: '关机与格式化不可撤销，误触代价最大',
      },
      {
        id: 'git-force',
        label: '强推分支',
        detail: '匹配 `git push -f` / `--force`；会覆盖远端历史',
        effect: 'exec',
        verdict: 'deny',
        commands: ['git push -f'],
        why: '强推会覆盖远端历史，别人已拉过的提交会丢',
      },
    ],
  },
  {
    id: 'net',
    label: '网络',
    hint: '按域名匹配，`**` 表示任意域名（包括子域）',
    items: [
      {
        id: 'net-trusted',
        label: '依赖与代码托管域名',
        detail: 'npm / PyPI / GitHub；关掉它，`npm install` 会被拦',
        effect: 'net',
        verdict: 'allow',
        domains: ['registry.npmjs.org', '*.github.com', '*.githubusercontent.com', 'pypi.org', '*.pypi.org'],
        why: '包管理与代码托管的常规域名',
      },
      {
        id: 'net-ask',
        label: '其余外网访问',
        detail: '任意域名都挂起等人批；比「一律禁止」温和，也比静默放行安全',
        effect: 'net',
        verdict: 'ask',
        domains: ['**'],
        why: '外网访问逐次确认',
      },
    ],
  },
  {
    id: 'env',
    label: '环境变量',
    hint: '只认写死的变量名（内核不做通配），所以这里列的是最常见的凭据名',
    items: [
      {
        id: 'env-secrets',
        label: '凭据类变量',
        detail: '`printenv KEY`、`env`、`echo $KEY` / `${KEY}` 三种入口都按变量名命中，值本身不读；默认草案已带这一条（需审批），点成禁止就是硬拒',
        effect: 'env',
        verdict: 'deny',
        env: [
          'AWS_SECRET_ACCESS_KEY',
          'AWS_SESSION_TOKEN',
          'GITHUB_TOKEN',
          'GH_TOKEN',
          'NPM_TOKEN',
          'OPENAI_API_KEY',
          'ANTHROPIC_API_KEY',
          'DATABASE_URL',
        ],
        why: '凭据变量进上下文就等于泄露',
      },
    ],
  },
];

export const PRESET_ITEMS = PRESET_GROUPS.flatMap((group) => group.items.map((item) => ({ ...item, group: group.id })));

export function presetRuleId(item) {
  return `preset-${item.id}`;
}

export function itemById(id) {
  return PRESET_ITEMS.find((item) => item.id === id) ?? null;
}

function criteriaLine(item) {
  if (item.commands) {
    const lines = [`commands = [${item.commands.map((value) => `"${value}"`).join(', ')}]`];
    if (item.exceptPaths?.length) lines.push(`except_paths = [${item.exceptPaths.map((value) => `"${value}"`).join(', ')}]`);
    return lines.join('\n');
  }
  if (item.domains) return `domains = [${item.domains.map((value) => `"${value}"`).join(', ')}]`;
  if (item.env) return `env = [${item.env.map((value) => `"${value}"`).join(', ')}]`;
  return null;
}

export function presetBlock(item, state) {
  if (!PRESET_STATES.includes(state) || state === 'default') return null;
  const line = criteriaLine(item);
  if (!line) return null;
  return [
    '[[rule]]',
    `id = "${presetRuleId(item)}"`,
    `effect = "${item.effect}"`,
    `verdict = "${state}"`,
    ...line.split('\n'),
    `why = "${item.why}"`,
  ].join('\n');
}

// 判定两条规则是不是「覆盖同一件事」：effect 相同，且预设的每个匹配面都已被对方规则包含。
// 用「包含」而不是「相等」：默认草案的 danger-exec 列了一串危险命令，其中就含 git push -f，
// 这时再写一条同样的 deny 只是噪声；但反过来 `**`（任意域名）不算被具体白名单覆盖。
function covers(ruleList, itemList) {
  const target = [...(ruleList ?? [])].map(String).sort();
  return [...(itemList ?? [])].every((value) => target.includes(String(value)));
}

function sameExcept(a, b) {
  const left = [...(a ?? [])].map(String).sort();
  const right = [...(b ?? [])].map(String).sort();
  if (right.length === 0) return true;
  if (left.length === 0) return true; // 对方没写 except = 范围更大，仍算覆盖同一件事
  return right.every((value, i) => left[i] === value);
}

function sameCriteria(rule, item) {
  if (item.commands) return covers(rule.commands, item.commands) && sameExcept(rule.exceptPaths, item.exceptPaths);
  if (item.domains) return covers(rule.domains, item.domains);
  if (item.env) return covers(rule.env, item.env);
  return false;
}

// 从已解析的策略读回每条预设的当前状态：只看自己的 id，没有 = default。
// 另有「策略里已有等价规则」的情况（例如默认草案自带的 net-allow 与预设白名单一模一样），
// 由 equivalentRules() 单独报给界面做提示，不混进状态里——否则会出现「显示允许但点不掉」。
export function statesFromPolicy(policy, items = PRESET_ITEMS) {
  const rules = Array.isArray(policy?.rules) ? policy.rules : [];
  const states = {};
  for (const item of items) {
    const rule = rules.find((candidate) => candidate.id === presetRuleId(item));
    states[item.id] = rule && PRESET_STATES.includes(rule.verdict) && rule.verdict !== 'default' ? rule.verdict : 'default';
  }
  return states;
}

// 交给界面的提示：这条预设的匹配面已经在策略里被别的规则覆盖了（谁、什么态）。
export function equivalentRules(policy, items = PRESET_ITEMS) {
  const rules = Array.isArray(policy?.rules) ? policy.rules : [];
  const notes = {};
  for (const item of items) {
    const same = rules.find((rule) => rule.id !== presetRuleId(item) && rule.effect === item.effect && sameCriteria(rule, item));
    if (same) notes[item.id] = { ruleId: same.id, verdict: same.verdict };
  }
  return notes;
}

export function changedItems(states, applied) {
  const changed = [];
  for (const item of PRESET_ITEMS) {
    const to = states?.[item.id];
    // 没写的项等于「这次不改」，不是「改回默认」——半张状态表不该顺手删规则。
    if (to === undefined) continue;
    const from = applied?.[item.id] ?? 'default';
    if (to !== from) changed.push({ item, from, to });
  }
  return changed;
}

// 把「当前选择」落成策略文本要做三件事：default 的删自己的规则；已有等价规则（且同态）的跳过写入
// （免得同一件事写两遍）；其余同 id 覆盖/追加。parsePolicy 由调用方传入，模块本身不解析 TOML。
export function applyStates(text, states, Matrix, parsePolicy) {
  const parsed = typeof parsePolicy === 'function' ? parsePolicy(text) : null;
  const existing = parsed?.ok ? equivalentRules(parsed.policy) : {};
  const removals = [];
  const blocks = [];
  for (const item of PRESET_ITEMS) {
    const state = states?.[item.id];
    // 没写的项不动：只拿到半张状态表时，最安全的解释是「这次没改这条」，
    // 而不是「把它删回默认」——后者会静默删掉默认草案自带的规则。
    if (state === undefined) continue;
    if (state === 'default') {
      removals.push(presetRuleId(item));
      continue;
    }
    if (existing[item.id] && existing[item.id].verdict === state) continue;
    const block = presetBlock(item, state);
    if (block) blocks.push({ id: presetRuleId(item), text: block });
  }
  let next = text;
  let removed = 0;
  if (removals.length) {
    const result = removeRules(text, removals, Matrix);
    next = result.text;
    removed = result.removed;
  }
  let added = 0;
  let replaced = 0;
  if (blocks.length) {
    const merged = Matrix.mergeRules(next, blocks);
    next = merged.text;
    added += merged.added ?? 0;
    replaced += merged.replaced ?? 0;
  }
  return { text: next, added, replaced, removed };
}

// 删规则：靠 Matrix 的分块读写，避免在这里另起一套 TOML 解析。
// 返回真实删掉的条数——「删除 5」这种报告必须对应真删了 5 条，否则就是在骗人。
export function removeRules(text, ids, Matrix) {
  if (!ids.length) return { text, removed: 0 };
  const parts = Matrix.splitPolicy(text);
  const keep = parts.blocks.filter((block) => !ids.includes(block.id));
  if (keep.length === parts.blocks.length) return { text, removed: 0 };
  return { text: Matrix.joinPolicy({ head: parts.head, blocks: keep }), removed: parts.blocks.length - keep.length };
}

export function presetPreview(states) {
  return PRESET_ITEMS
    .map((item) => {
      const state = states?.[item.id] ?? 'default';
      if (state === 'default') return null;
      return presetBlock(item, state);
    })
    .filter(Boolean)
    .join('\n\n');
}

// ---------- 自定义规则：不想用固定预设时，自己写一条 ----------
// 界面上只让人填「一条规则」：类型（命令 / 域名 / 变量）+ 值 + 裁决。id 由类型和序号自动生成，
// 这样同一类可以加多条，删除时按 id 精确定位，不用在界面里演一套 TOML 解析。

export const CUSTOM_TYPES = [
  {
    id: 'exec',
    label: '命令',
    effect: 'exec',
    field: 'commands',
    placeholder: '例如：curl / npm publish / docker run',
    hint: '按程序名匹配，旗标不看顺序；写 `curl` 就管住所有 curl 调用，写 `npm publish` 只管这一件事',
  },
  {
    id: 'net',
    label: '域名',
    effect: 'net',
    field: 'domains',
    placeholder: '例如：example.com / *.ru / **',
    hint: '整条域名匹配，`*` 占一段，`**` 表示任意域名（含子域）；带协议和路径会被自动去掉',
  },
  {
    id: 'env',
    label: '变量',
    effect: 'env',
    field: 'env',
    placeholder: '例如：AWS_SECRET_ACCESS_KEY',
    hint: '变量名精确匹配，只覆盖 `printenv KEY` / `env` 这类显式读取，shell 展开看不到',
  },
];

export const CUSTOM_VERDICTS = ['deny', 'ask', 'allow'];
export const CUSTOM_VERDICT_LABELS = { deny: '禁止', ask: '需审批', allow: '允许' };

export function customTypeById(id) {
  return CUSTOM_TYPES.find((type) => type.id === id) ?? null;
}

// 把用户随手敲的东西收敛成能写进规则的形态：域名去协议/路径、转小写；命令压掉多余空白。
export function normalizeCustomValue(typeId, raw) {
  const text = String(raw ?? '').trim();
  if (!text) return '';
  if (typeId === 'net') {
    return text
      .replace(/^[a-z]+:\/\//i, '')
      .replace(/[/?#].*$/, '')
      .toLowerCase();
  }
  if (typeId === 'env') return text.replace(/\s+/g, '');
  return text.replace(/\s+/g, ' ');
}

function quote(value) {
  return `"${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

export function nextCustomId(policy, typeId) {
  const rules = Array.isArray(policy?.rules) ? policy.rules : [];
  const pattern = new RegExp(`^custom-${typeId}-(\\d+)$`);
  let max = 0;
  for (const rule of rules) {
    const match = pattern.exec(String(rule.id ?? ''));
    if (match) max = Math.max(max, Number(match[1]));
  }
  return `custom-${typeId}-${max + 1}`;
}

export function customBlock(rule, id) {
  const type = customTypeById(rule?.type);
  if (!type) return null;
  const value = normalizeCustomValue(type.id, rule.value);
  if (!value) return null;
  const verdict = CUSTOM_VERDICTS.includes(rule.verdict) ? rule.verdict : 'deny';
  const why = String(rule.why ?? '').trim() || `界面自定义：${type.label} ${value}`;
  return [
    '[[rule]]',
    `id = "${id}"`,
    `effect = "${type.effect}"`,
    `verdict = "${verdict}"`,
    `${type.field} = [${quote(value)}]`,
    `why = ${quote(why)}`,
  ].join('\n');
}

// 从已解析的策略里读回自定义规则（只认 custom- 开头的 id），给界面列表用。
export function customRules(policyOrRules) {
  const rules = Array.isArray(policyOrRules) ? policyOrRules : (policyOrRules?.rules ?? []);
  const out = [];
  for (const rule of rules) {
    if (!/^custom-/.test(String(rule.id ?? ''))) continue;
    const field = rule.commands?.length ? 'commands' : rule.domains?.length ? 'domains' : rule.env?.length ? 'env' : null;
    if (!field) continue;
    out.push({
      id: rule.id,
      effect: rule.effect,
      verdict: rule.verdict,
      value: rule[field][0],
      why: rule.why ?? '',
    });
  }
  return out;
}

// 加了跟已有规则一模一样的一条时，界面应该拦住——重复写只是噪声。
export function findDuplicate(policy, rule) {
  const type = customTypeById(rule?.type);
  if (!type) return null;
  const value = normalizeCustomValue(type.id, rule.value).toLowerCase();
  const verdict = rule.verdict;
  for (const candidate of policy?.rules ?? []) {
    if (candidate.effect !== type.effect || candidate.verdict !== verdict) continue;
    const list = candidate[type.field] ?? [];
    if (list.some((item) => String(item).toLowerCase() === value)) return candidate.id;
  }
  return null;
}
