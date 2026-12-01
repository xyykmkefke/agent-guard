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
  }

  verify() {
    return verifyChain(this.readAll());
  }

  tail(count = 20) {
    const records = this.readAll();
    return records.slice(Math.max(0, records.length - count));
  }
}
