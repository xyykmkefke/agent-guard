// 审计日志：JSONL 追加 + 链式 sha256。改任何一条历史，后面全部对不上。

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';

const GENESIS = '0'.repeat(64);

export function stableStringify(value) {
  if (value === undefined || value === null) return 'null';
  if (typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
}

export function hashRecord(record) {
  const { hash, ...rest } = record;
  return crypto.createHash('sha256').update(stableStringify(rest), 'utf8').digest('hex');
}

export function defaultLogPath() {
  return path.join(os.homedir(), '.guard', 'audit.jsonl');
}

export function compactEvent(event) {
  return {
    id: event.id,
    ts: event.ts,
    harness: event.harness,
    session: event.session,
    tool: event.tool,
    kind: event.kind,
    cwd: event.cwd,
    command: event.command,
    paths: event.paths,
    domain: event.domain,
    env: event.env,
  };
}

export function compactVerdict(verdict) {
  return {
    verdict: verdict.verdict,
    ruleId: verdict.ruleId,
    reason: verdict.reason,
    byDefault: verdict.byDefault,
  };
}

export function verifyChain(records) {
  let prev = GENESIS;
  for (let i = 0; i < records.length; i += 1) {
    const record = records[i];
    if (record.seq !== i + 1) {
      return { ok: false, brokenAt: i + 1, reason: `第 ${i + 1} 条的 seq 为 ${record.seq}，期望 ${i + 1}（有记录被删除或插队）` };
    }
    if (record.prev_hash !== prev) {
      return { ok: false, brokenAt: i + 1, reason: `第 ${i + 1} 条的 prev_hash 与前一条对不上（历史被改写）` };
    }
    const expected = hashRecord(record);
    if (record.hash !== expected) {
      return { ok: false, brokenAt: i + 1, reason: `第 ${i + 1} 条的 hash 与内容不符（记录被篡改）` };
    }
    prev = record.hash;
  }
  return { ok: true, count: records.length, head: prev };
}

export function defaultAnchorPath() {
  return path.join(os.homedir(), '.guard', 'anchors.jsonl');
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// 追加是「读全量 → 算上一条 → 写一行」，没有锁的话并发 hook 会丢记录。
// 用 O_EXCL 建锁文件，超过 10 秒的锁视为进程崩溃遗留，直接抢。
export function withFileLock(file, fn, options = {}) {
  const lock = `${file}.lock`;
  const deadline = Date.now() + (options.timeoutMs ?? 15000);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  for (;;) {
    try {
      const fd = fs.openSync(lock, 'wx');
      fs.closeSync(fd);
      break;
    } catch (err) {
      if (!['EEXIST', 'EPERM', 'EBUSY', 'EACCES'].includes(err.code)) throw err;
      try {
        const stat = fs.statSync(lock);
        if (Date.now() - stat.mtimeMs > 10000) { fs.unlinkSync(lock); continue; }
      } catch { /* 锁刚被释放，重试即可 */ }
      if (Date.now() > deadline) throw new Error(`等待${options.label ?? '审计日志'}锁超时：${lock}`);
      sleepSync(20);
    }
  }
  try {
    return fn();
  } finally {
    try { fs.unlinkSync(lock); } catch { /* 已被清理 */ }
  }
}

// 把链头哈希写到日志之外的地方：整体重写时日志内部自洽，但和锚点对不上。
export function anchorHead({ logFile, anchorFile = defaultAnchorPath(), note } = {}) {
  const records = new AuditLog(logFile).readAll();
  const chain = verifyChain(records);
  if (!chain.ok) throw new Error(`当前日志链已损坏，拒绝锚定：${chain.reason}`);
  const anchor = {
    ts: new Date().toISOString(),
    log: path.resolve(logFile),
    count: records.length,
    head: records.length ? records[records.length - 1].hash : GENESIS,
  };
  if (note) anchor.note = note;
  fs.mkdirSync(path.dirname(anchorFile), { recursive: true });
  fs.appendFileSync(anchorFile, `${JSON.stringify(anchor)}\n`, 'utf8');
  return anchor;
}

export function readAnchors(anchorFile = defaultAnchorPath()) {
  if (!fs.existsSync(anchorFile)) return [];
  const text = fs.readFileSync(anchorFile, 'utf8').trim();
  if (!text) return [];
  // 支持两种格式：逐行 JSONL（anchors.jsonl）与单个 JSON 对象（--export 导出包）。
  if (text.startsWith('{')) {
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return [parsed];
    } catch { /* 多行 JSONL 会解析失败，落到按行解析 */ }
  }
  return text.split('\n')
    .map((line) => line.trim()).filter(Boolean)
    .map((line) => { try { return JSON.parse(line); } catch { return null; } })
    .filter(Boolean);
}

// 导出可移植锚点包：单文件 JSON，含 ts/count/head/logPath/prevAnchorHash + 自校验签名。
// 只读本地锚点/日志，不改动任何既有文件；dest 已存在时需 force 才覆盖。
export function exportAnchorPackage({ logFile, exportFile, anchorFile = defaultAnchorPath(), force = false, note } = {}) {
  if (!exportFile) throw new Error('exportAnchorPackage 需要 exportFile');
  if (fs.existsSync(exportFile) && !force) {
    const err = new Error(`导出文件已存在，拒绝覆盖（加 --force 覆盖）：${exportFile}`);
    err.code = 'EEXPORTEXISTS';
    throw err;
  }
  const records = new AuditLog(logFile).readAll();
  const chain = verifyChain(records);
  if (!chain.ok) throw new Error(`当前日志链已损坏，拒绝导出锚点：${chain.reason}`);
  const head = records.length ? records[records.length - 1].hash : GENESIS;
  // prevAnchorHash：覆盖同一导出文件时链接到旧包；否则链接本地最近锚点；都没有则为创世哈希。
  let prevAnchorHash = GENESIS;
  if (fs.existsSync(exportFile)) {
    const prior = readAnchors(exportFile);
    prevAnchorHash = prior.length ? prior[prior.length - 1].head : GENESIS;
  } else {
    const localAnchors = readAnchors(anchorFile);
    prevAnchorHash = localAnchors.length ? localAnchors[localAnchors.length - 1].head : GENESIS;
  }
  const pkg = {
    format: 'agent-guard-anchor-export/v1',
    ts: new Date().toISOString(),
    count: records.length,
    head,
    logPath: path.resolve(logFile),
    prevAnchorHash,
  };
  if (note) pkg.note = note;
  pkg.signature = crypto.createHash('sha256').update(stableStringify(pkg), 'utf8').digest('hex');
  fs.mkdirSync(path.dirname(path.resolve(exportFile)), { recursive: true });
  fs.writeFileSync(exportFile, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8');
  return pkg;
}

// 校验「当前日志」与「最后一次锚点」是否对得上：截断、整体重写都会露馅。
export function verifyAgainstAnchor(records, anchors) {
  const anchor = anchors[anchors.length - 1];
  if (!anchor) return { ok: false, reason: '没有锚点记录（先跑 guard anchor）' };
  if (records.length < anchor.count) {
    return { ok: false, reason: `日志只有 ${records.length} 条，少于锚点时的 ${anchor.count} 条（历史被截断）`, anchor };
  }
  const record = records[anchor.count - 1];
  if (!record || record.hash !== anchor.head) {
    return { ok: false, reason: `第 ${anchor.count} 条的 hash 与锚点 ${anchor.head.slice(0, 16)}… 不符（锚点之前的历史被重写）`, anchor };
  }
  return { ok: true, reason: `锚点吻合：${anchor.count} 条，${anchor.ts}`, anchor, extra: records.length - anchor.count };
}

export class AuditLog {
  constructor(file = defaultLogPath()) {
    this.file = file;
    this.dir = path.dirname(file);
  }

  readAll() {
    if (!fs.existsSync(this.file)) return [];
    const text = fs.readFileSync(this.file, 'utf8');
    const records = [];
    for (const line of text.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        records.push(JSON.parse(trimmed));
      } catch {
        records.push({ seq: -1, corrupt: line.slice(0, 200) });
      }
    }
    return records;
  }

  append(event, verdict, meta = {}) {
    fs.mkdirSync(this.dir, { recursive: true });
    return withFileLock(this.file, () => {
      const records = this.readAll();
      const last = records[records.length - 1];
      const record = {
        seq: records.length + 1,
        ts: new Date().toISOString(),
        prev_hash: last?.hash ?? GENESIS,
        event: compactEvent(event),
        verdict: meta.raw ? verdict : compactVerdict(verdict),
        decision: {
          mode: meta.mode ?? 'enforce',
        },
      };
      if (meta.approvedBy) record.decision.approved_by = meta.approvedBy;
      if (meta.note) record.decision.note = meta.note;
      record.hash = hashRecord(record);
      fs.appendFileSync(this.file, `${JSON.stringify(record)}\n`, 'utf8');
      return record;
    });
  }

  verify() {
    return verifyChain(this.readAll());
  }

  tail(count = 20) {
    const records = this.readAll();
    return records.slice(Math.max(0, records.length - count));
  }
}
