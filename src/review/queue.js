// 审批队列：命中 ask 的调用在这里挂起。超时无人处理必须降级为 deny（fail-closed），
// 否则夜间任务与 CI 会永久卡死。

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { withFileLock } from '../audit/log.js';

export function defaultQueuePath() {
  return path.join(os.homedir(), '.guard', 'review.json');
}

function atomicWrite(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, file);
}

export class ReviewQueue {
  constructor(options = {}) {
    this.file = options.file ?? defaultQueuePath();
    this.timeoutSeconds = options.timeoutSeconds ?? 600;
  }

  load() {
    if (!fs.existsSync(this.file)) return { items: [] };
    try {
      return JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch {
      return { items: [], corrupted: true };
    }
  }

  save(state) {
    atomicWrite(this.file, state);
  }

  // 读改写临界区：全程持有 <queue>.lock（与审计锁错开），跨进程串行，避免并发失写。
  enqueue(event, verdict, options = {}) {
    return withFileLock(this.file, () => {
      const state = this.load();
      const now = Date.now();
      const timeoutSeconds = options.timeoutSeconds ?? this.timeoutSeconds;
      const item = {
        id: `rv_${crypto.randomBytes(4).toString('hex')}`,
        created_at: new Date(now).toISOString(),
        deadline: new Date(now + timeoutSeconds * 1000).toISOString(),
        status: 'pending',
        tool: event.tool,
        kind: event.kind,
        summary: summarize(event),
        event,
        verdict: { verdict: verdict.verdict, ruleId: verdict.ruleId, reason: verdict.reason },
        requested_by: options.requestedBy ?? event.harness ?? 'unknown',
      };
      state.items.push(item);
      this.save(state);
      return item;
    }, { label: '审批队列' });
  }

  list(status = 'pending') {
    const state = this.load();
    const items = status === 'all' ? state.items : state.items.filter((item) => item.status === status);
    return items;
  }

  get(id) {
    return this.load().items.find((item) => item.id === id) ?? null;
  }

  // 加锁后再判状态：两个并发 decide 同一条时，只有先进入临界区的成功，
  // 后到者读到非 pending，仍按原语义抛「已处理」。
  decide(id, decision, options = {}) {
    if (!['approved', 'rejected'].includes(decision)) throw new Error(`未知审批结果：${decision}`);
    return withFileLock(this.file, () => {
      const state = this.load();
      const item = state.items.find((entry) => entry.id === id);
      if (!item) throw new Error(`审批条目不存在：${id}`);
      if (item.status !== 'pending') throw new Error(`审批条目已处理：${id}（${item.status}）`);
      item.status = decision;
      item.decided_at = new Date().toISOString();
      item.decided_by = options.by ?? 'human';
      item.note = options.note;
      item.once = options.once !== false;
      this.save(state);
      return item;
    }, { label: '审批队列' });
  }

  // 超时降级：把过期未处理的条目判为拒绝，并写清原因
  expire(now = Date.now()) {
    return withFileLock(this.file, () => {
      const state = this.load();
      const expired = [];
      for (const item of state.items) {
        if (item.status !== 'pending') continue;
        if (new Date(item.deadline).getTime() <= now) {
          item.status = 'rejected';
          item.decided_at = new Date(now).toISOString();
          item.decided_by = 'timeout';
          item.note = `审批超时（${item.deadline}），无人值守默认 deny`;
          expired.push(item);
        }
      }
      if (expired.length) this.save(state);
      return expired;
    }, { label: '审批队列' });
  }
}

export function summarize(event) {
  if (event.kind === 'exec') return event.command ?? '';
  if (event.kind === 'read' || event.kind === 'write') return (event.paths ?? []).join(' → ');
  if (event.kind === 'net') return event.domain ?? '';
  if (event.kind === 'env') return (event.env ?? []).join(', ');
  return event.tool;
}