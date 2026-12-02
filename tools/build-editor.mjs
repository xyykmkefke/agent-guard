// 编辑器构建脚本：把 5 个内核文件按契约 §7 顺序内联进模板，产出单文件 dist/guard-editor.html。
// 零依赖，只用 node: 内置模块；缺内核文件时清晰报错，绝不伪造 stub，也不写半成品 dist。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// GUARD_EDITOR_ROOT 仅供测试在临时目录复现缺文件分支；正常构建按脚本位置解析仓库根。
const root = process.env.GUARD_EDITOR_ROOT
  ? path.resolve(process.env.GUARD_EDITOR_ROOT)
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const KERNEL_ORDER = [
  'src/policy/parse.js',
  'src/kernel/glob.js',
  'src/kernel/argv.js',
  'src/kernel/event.js',
  'src/kernel/decide.js',
];

// 目录权限矩阵是纯逻辑模块，和内核一样内联进单文件；它自己不带 import，内核函数由调用方注入。
const MATRIX_ORDER = ['web/matrix.js'];

// 「命令 / 网络 / 环境变量」预设也是纯逻辑模块，同样内联；合并/删除策略文本时由调用方注入 Matrix。
const PRESET_ORDER = ['web/presets.js'];

const PRESET_EXPORTS = [
  'PRESET_STATES',
  'PRESET_STATE_LABELS',
  'PRESET_GROUPS',
  'PRESET_ITEMS',
  'presetRuleId',
  'itemById',
  'presetBlock',
  'statesFromPolicy',
  'changedItems',
  'applyStates',
  'removeRules',
  'presetPreview',
  'CUSTOM_TYPES',
  'CUSTOM_VERDICTS',
  'CUSTOM_VERDICT_LABELS',
  'customTypeById',
  'normalizeCustomValue',
  'nextCustomId',
  'customBlock',
  'customRules',
  'findDuplicate',
];

const MATRIX_EXPORTS = [
  'MATRIX_EFFECTS',
  'MATRIX_STATES',
  'MATRIX_STATE_LABELS',
  'MATRIX_EFFECT_LABELS',
  'MATRIX_ROWS',
  'expandText',
  'rowById',
  'ruleIdFor',
  'probeEvent',
  'stateOf',
  'readStates',
  'changedCells',
  'policyBlock',
  'blocksFor',
  'splitPolicy',
  'joinPolicy',
  'mergeRules',
  'impactCounts',
  'overlapRows',
];

const TEMPLATE_REL = 'web/editor.template.html';
const DIST_REL = 'dist/guard-editor.html';
const PLACEHOLDER = '<!--__KERNEL__-->';

// 产物中禁止出现的外部引用（file:// 双击必须可用）
const FORBIDDEN_PATTERNS = [
  { name: 'http:// 引用', re: /http:\/\// },
  { name: 'https:// 引用', re: /https:\/\// },
  { name: 'fetch( 调用', re: /fetch\(/ },
  { name: 'CDN 域名', re: /cdn\./i },
  { name: '外链样式表', re: /<link\s+rel=["']stylesheet["']/i },
];

function fail(messages) {
  process.stderr.write('[build-editor] 构建失败：\n');
  for (const message of messages) process.stderr.write(`  - ${message}\n`);
  process.exit(1);
}

// 按契约 §0 逐行裁剪：单行 import 整条删除；顶格 export 去掉前缀，其余原样保留。
function stripKernelSource(fileRel, text, diagnostics) {
  const lines = text.split(/\r?\n/);
  const out = [];
  lines.forEach((line, idx) => {
    const lineNo = idx + 1;
    const trimmed = line.trim();

    if (trimmed.startsWith('import ')) {
      // 契约 §0 要求 import 必须单行；多行 import 无法按行安全裁剪，直接报出来。
      if (!/from\s+['"]/.test(trimmed)) {
        diagnostics.push(`${fileRel} 第 ${lineNo} 行：多行 import，不符合契约 §0（单行 import），构建脚本无法安全裁剪`);
      }
      return;
    }

    if (/^\s+export\s/.test(line)) {
      diagnostics.push(`${fileRel} 第 ${lineNo} 行：export 未顶格，不符合契约 §0`);
    }

    if (trimmed.startsWith('export ')) {
      out.push(line.replace(/^(\s*)export\s+/, '$1'));
      return;
    }

    out.push(line);
  });
  return out.join('\n');
}

function main() {
  const templatePath = path.join(root, TEMPLATE_REL);
  const distPath = path.join(root, DIST_REL);

  // 1. 先收集缺哪些内核文件，一次性报全，不边读边崩。
  const missing = [...KERNEL_ORDER, ...MATRIX_ORDER, ...PRESET_ORDER]
    .map((rel) => path.join(root, rel))
    .filter((file) => !fs.existsSync(file));
  if (missing.length > 0) {
    const messages = [
      `以下 ${missing.length} 个内联源文件缺失，无法内联：`,
      ...missing.map((file) => `    ${file}`),
      '补齐方式：等待主线按 docs/内核接口约定.md §7 落盘上述文件后，重新运行 npm run build:editor；本脚本不会生成占位内核或半成品 dist。',
    ];
    fail(messages);
  }

  if (!fs.existsSync(templatePath)) {
    fail([`模板文件不存在：${templatePath}`]);
  }

  // 2. 读内核与矩阵模块并裁剪。
  const diagnostics = [];
  const stripped = [...KERNEL_ORDER, ...MATRIX_ORDER, ...PRESET_ORDER].map((rel) => {
    const file = path.join(root, rel);
    const text = fs.readFileSync(file, 'utf8');
    return stripKernelSource(rel, text, diagnostics);
  });
  const kernelSource = stripped.slice(0, KERNEL_ORDER.length).join('\n\n');
  const matrixSource = stripped.slice(KERNEL_ORDER.length, KERNEL_ORDER.length + MATRIX_ORDER.length).join('\n\n');
  const presetSource = stripped.slice(KERNEL_ORDER.length + MATRIX_ORDER.length).join('\n\n');

  if (diagnostics.length > 0) {
    fail([...diagnostics, '请对应主线文件修正为契约 §0 的单行 import / 顶格 export 后再构建。']);
  }

  // 3. 组装 IIFE：内核挂 globalThis.GuardKernel（契约 §7 的五个导出），矩阵挂 globalThis.GuardMatrix。
  const kernelBlock = [
    '(function () {',
    "  'use strict';",
    '',
    kernelSource,
    '',
    '  globalThis.GuardKernel = {',
    '    parsePolicy,',
    '    matchPath,',
    '    normalizeCommand,',
    '    eventFromToolCall,',
    '    decide,',
    '  };',
    '})();',
  ].join('\n');

  const matrixBlock = [
    '(function () {',
    "  'use strict';",
    '',
    matrixSource,
    '',
    '  globalThis.GuardMatrix = {',
    ...MATRIX_EXPORTS.map((name) => `    ${name},`),
    '  };',
    '})();',
  ].join('\n');

  const presetBlock = [
    '(function () {',
    "  'use strict';",
    '',
    presetSource,
    '',
    '  globalThis.GuardPresets = {',
    ...PRESET_EXPORTS.map((name) => `    ${name},`),
    '  };',
    '})();',
  ].join('\n');

  // 4. 注入模板唯一占位符。默认策略不手抄在模板里，直接从 examples/guard.policy 注入，
  // 避免「页面里的草案」和「setup 写下去的草案」各说各话。
  const template = fs.readFileSync(templatePath, 'utf8');
  const placeholderCount = template.split(PLACEHOLDER).length - 1;
  if (placeholderCount !== 1) {
    fail([`模板占位符 ${PLACEHOLDER} 出现 ${placeholderCount} 次，要求恰好 1 次：${templatePath}`]);
  }

  const policyPath = path.join(root, 'examples', 'guard.policy');
  if (!fs.existsSync(policyPath)) fail([`默认策略不存在：${policyPath}`]);
  const defaultPolicy = fs.readFileSync(policyPath, 'utf8');
  const policyJson = JSON.stringify(defaultPolicy).replace(/</g, '\\u003c');

  // 用函数替换避免 replacement 字符串把内核源码里的 $` / $' / $$ 当成特殊模式展开。
  const dist = template.replace(PLACEHOLDER, () => `<script>
globalThis.__GUARD_DEFAULT_POLICY__ = ${policyJson};
${kernelBlock}

${matrixBlock}

${presetBlock}
</script>`);

  // 5. 产物自检：不允许任何外部引用。
  const forbiddenHits = [];
  for (const { name, re } of FORBIDDEN_PATTERNS) {
    const m = dist.match(re);
    if (m) forbiddenHits.push(`${name}：${m[0]}`);
  }
  if (forbiddenHits.length > 0) {
    fail([`产物包含禁止的外部引用：`, ...forbiddenHits]);
  }

  // 6. 全部检查通过后才写 dist（UTF-8、LF）。
  fs.mkdirSync(path.dirname(distPath), { recursive: true });
  const normalized = dist.replace(/\r\n/g, '\n');
  fs.writeFileSync(distPath, normalized, 'utf8');

  process.stdout.write(`[build-editor] 已生成 ${DIST_REL}（内联 ${KERNEL_ORDER.length} 个内核文件 + 目录权限矩阵 + 命令/网络/环境变量预设）\n`);
}

main();

