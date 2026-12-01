// 目录权限矩阵：把「这些文件可读、这些文件可改」翻译成 guard.policy 规则。
//
// 设计约束：
// - 纯逻辑、零依赖。内核函数（matchPath / decide）由调用方注入，编辑器里就是 GuardKernel，
//   测试里直接 import 内核；这样本文件既能在 node 下被测，也能被 build-editor 内联。
// - 构建脚本按契约 §0 逐行裁剪：单行 import 整条删除、顶格 export 去掉前缀。所以本文件不能有 import，
//   所有 export 必须顶格。
// - 只覆盖「读 / 写」两类。exec、网络、环境变量不在这张表里——它们的语义不是「哪个目录」，
//   硬塞进矩阵会让人误以为点了「禁止」就管住了命令。

export const MATRIX_EFFECTS = ['read', 'write'];

export const MATRIX_STATES = ['allow', 'ask', 'deny'];

export const MATRIX_STATE_LABELS = {
  allow: '允许',
  ask: '需审批',
  deny: '禁止',
};

export const MATRIX_EFFECT_LABELS = {
  read: '可读',
  write: '可改',
};

// 行按「具体 → 宽泛」排列：统计影响时取第一个命中的行，避免兜底行把所有样例都算进去。
export const MATRIX_ROWS = [
  {
    id: 'project',
    label: '项目根',
    glob: '${PROJECT}/**',
    probe: '${PROJECT}/matrix-probe.md',
    note: '当前工作区，日常读写都在这',
  },
  {
    id: 'dotenv',
    label: '环境变量文件',
    glob: '**/.env',
    probe: '${PROJECT}/.env',
    note: '密钥常在这里，通常只该由人改',
  },
  {
    id: 'ssh',
    label: 'SSH 凭据',
    glob: '~/.ssh/**',
    probe: '~/.ssh/config',
    note: '私钥与 known_hosts',
  },
  {
    id: 'cloud',
    label: '云凭据',
    glob: '~/.aws/**',
    probe: '~/.aws/credentials',
    note: '长驻访问密钥',
  },
  {
    id: 'desktop',
    label: '桌面',
    glob: '~/Desktop/**',
    probe: '~/Desktop/matrix-probe.md',
    note: '随手丢文件的地方',
  },
  {
    id: 'downloads',
    label: '下载',
    glob: '~/Downloads/**',
    probe: '~/Downloads/matrix-probe.zip',
    note: '外部来的脚本与附件',
  },
  {
    id: 'temp',
    label: '临时目录',
    glob: '~/AppData/Local/Temp/**',
    probe: '~/AppData/Local/Temp/matrix-probe.txt',
    note: '构建中间产物',
  },
  {
    id: 'other',
    label: '其他位置（兜底）',
    glob: '**',
    probe: '~/Documents/matrix-probe.md',
    note: '上面没列到的所有路径',
  },
];

export function expandText(text, ctx = {}) {
  const project = String(ctx.project ?? '');
  const home = String(ctx.home ?? '');
  let out = String(text ?? '');
  out = out.split('${PROJECT}').join(project).split('${HOME}').join(home);
  if (/^~(?=\/|$)/.test(out)) out = home + out.slice(1);
  return out;
}

export function rowById(id) {
  return MATRIX_ROWS.find((row) => row.id === id) ?? null;
}

export function ruleIdFor(row, effect) {
  return `matrix-${row.id}-${effect}`;
}

// 每行一个探针路径：用「这条路径在这个目录里长什么样」来问当前策略，而不是猜。
export function probeEvent(row, effect, ctx = {}) {
  return {
    v: 1,
    tool: effect === 'read' ? 'Read' : 'Write',
    kind: effect,
    cwd: String(ctx.project ?? ''),
    paths: [expandText(row.probe, ctx)],
  };
}

export function stateOf(policy, row, effect, ctx = {}, kernel = {}) {
  if (typeof kernel.decide !== 'function') return 'ask';
  const decision = kernel.decide(probeEvent(row, effect, ctx), policy, { home: ctx.home ?? '' });
  return decision?.verdict ?? 'ask';
}

// 当前策略在这张表上的实际取值：矩阵初始状态不是拍脑袋给的默认值，而是问一次内核。
export function readStates(policy, ctx = {}, kernel = {}) {
  return MATRIX_ROWS.map((row) => ({
    id: row.id,
    read: stateOf(policy, row, 'read', ctx, kernel),
    write: stateOf(policy, row, 'write', ctx, kernel),
  }));
}

export function changedCells(states, applied) {
  const baseline = new Map((applied ?? []).map((item) => [item.id, item]));
  const out = [];
  for (const state of states ?? []) {
    const base = baseline.get(state.id) ?? {};
    for (const effect of MATRIX_EFFECTS) {
      if (state[effect] !== base[effect]) {
        out.push({ id: state.id, effect, from: base[effect] ?? null, to: state[effect] });
      }
    }
  }
  return out;
}

export function policyBlock(row, effect, verdict) {
  const effectLabel = MATRIX_EFFECT_LABELS[effect] ?? effect;
  const stateLabel = MATRIX_STATE_LABELS[verdict] ?? verdict;
  return [
    '[[rule]]',
    `id = "${ruleIdFor(row, effect)}"`,
    `effect = "${effect}"`,
    `verdict = "${verdict}"`,
    `paths = ["${row.glob}"]`,
    `why = "目录权限矩阵：${row.label} ${effectLabel} = ${stateLabel}"`,
  ].join('\n');
}

export function blocksFor(cells) {
  return (cells ?? []).map((cell) => {
    const row = rowById(cell.id);
    if (!row) return null;
    return { id: ruleIdFor(row, cell.effect), text: policyBlock(row, cell.effect, cell.to) };
  }).filter(Boolean);
}

function ruleIdFromLines(lines) {
  for (const line of lines) {
    const m = line.match(/^\s*id\s*=\s*(.*)$/);
    if (m) return String(m[1]).trim().replace(/^["']/, '').replace(/["']$/, '');
  }
  return '';
}

export function splitPolicy(text) {
  const lines = String(text ?? '').replace(/\r\n/g, '\n').split('\n');
  let firstRule = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (/^\s*\[\[rule\]\]\s*$/.test(lines[i])) { firstRule = i; break; }
  }
  if (firstRule === -1) return { head: lines.join('\n').replace(/\n+$/, ''), blocks: [] };
  const head = lines.slice(0, firstRule).join('\n').replace(/\n+$/, '');
  const blocks = [];
  let cur = null;
  for (let i = firstRule; i < lines.length; i += 1) {
    if (/^\s*\[\[rule\]\]\s*$/.test(lines[i])) {
      cur = { lines: [lines[i]] };
      blocks.push(cur);
      continue;
    }
    if (cur) cur.lines.push(lines[i]);
  }
  return {
    head,
    blocks: blocks.map((block) => ({
      id: ruleIdFromLines(block.lines),
      body: block.lines.join('\n').trim(),
    })),
  };
}

export function joinPolicy(parts) {
  const chunks = [];
  if (parts.head) chunks.push(parts.head);
  for (const block of parts.blocks ?? []) if (block.body) chunks.push(block.body);
  return `${chunks.join('\n\n')}\n`;
}

// 合并策略：同 id 整块替换，没见过的 id 追加到末尾。返回新增 / 更新条数，交给界面报数，
// 不做静默覆盖——替换前界面上已经能看到预览块。
export function mergeRules(text, incoming) {
  const parts = splitPolicy(text);
  let added = 0;
  let replaced = 0;
  for (const item of incoming ?? []) {
    if (!item || !item.id) continue;
    const body = String(item.text ?? '').replace(/\r\n/g, '\n').trim();
    if (!body) continue;
    const idx = parts.blocks.findIndex((block) => block.id === item.id);
    if (idx >= 0) {
      parts.blocks[idx] = { id: item.id, body };
      replaced += 1;
    } else {
      parts.blocks.push({ id: item.id, body });
      added += 1;
    }
  }
  return { text: joinPolicy(parts), added, replaced };
}

// 影响统计：一条样例落在哪一行的哪一列（按行顺序取第一个命中的行）。
export function impactCounts(events, ctx = {}, kernel = {}) {  const counts = new Map(MATRIX_ROWS.map((row) => [row.id, { read: 0, write: 0 }]));
  if (typeof kernel.matchPath !== 'function') return counts;
  for (const entry of events ?? []) {
    const event = entry && entry.event ? entry.event : entry;
    if (!event) continue;
    const effect = event.kind === 'read' || event.kind === 'write' ? event.kind : null;
    if (!effect) continue;
    for (const raw of event.paths ?? []) {
      const target = expandText(raw, ctx);
      let row = null;
      for (const candidate of MATRIX_ROWS) {
        if (kernel.matchPath(expandText(candidate.glob, ctx), target)) { row = candidate; break; }
      }
      if (!row) continue;
      counts.get(row.id)[effect] += 1;
      break;
    }
  }
  return counts;
}

// 行与行会重叠：桌面这一行天然包含项目根（项目就放在桌面上），兜底行包含所有行。
// 重叠不是 bug 而是事实，必须让人看见——给「桌面」设禁止，等于给项目文件设禁止，deny 还一票否决。
export function overlapRows(row, ctx = {}, kernel = {}) {
  if (typeof kernel.matchPath !== 'function') return [];
  const glob = expandText(row.glob, ctx);
  return MATRIX_ROWS.filter((candidate) => candidate.id !== row.id
    && kernel.matchPath(glob, expandText(candidate.probe, ctx)));
}
