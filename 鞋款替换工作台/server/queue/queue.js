/**
 * 并发队列引擎
 * - 两条泳道：llm（提示词编写/返修分析）与 image（生图）
 * - 每条泳道独立可配并发度，运行中可热更新
 * - 失败按指数退避重试，支持取消、去重（group_key）、优雅退出
 */

import { newId, nowIso } from '../util.js';

const RETRYABLE_STATUS = new Set([408, 409, 425, 429, 500, 502, 503, 504, 520, 522, 524]);

export class Queue extends EventTarget {
  constructor(store, settings) {
    super();
    this.store = store;
    this.settings = settings;
    this.lanes = new Map();
    this.running = 0;
    this.stopped = false;
    this.handlers = new Map();
    this.timers = new Set();
    this.stats = { done: 0, failed: 0, retried: 0 };
  }

  register(type, lane, handler) {
    this.handlers.set(type, { lane, handler });
  }

  concurrencyFor(lane) {
    const q = this.settings.queue || {};
    if (lane === 'llm') return Math.max(1, Math.min(64, Number(q.llmConcurrency) || 4));
    return Math.max(1, Math.min(64, Number(q.imageConcurrency) || 4));
  }

  enqueue({ lane, type, payload = {}, priority = 0, groupKey = '', createdBy = '', maxAttempts = null }) {
    const ts = nowIso();
    const id = newId('job');
    const attempts = maxAttempts ?? (Number(this.settings.queue?.maxAttempts) || 3);
    this.store.run(
      `INSERT INTO jobs(id,lane,type,status,priority,payload,result,error,attempts,max_attempts,group_key,created_by,created_at,updated_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      id,
      lane,
      type,
      'queued',
      priority,
      JSON.stringify(payload),
      '{}',
      '',
      0,
      attempts,
      groupKey,
      createdBy,
      ts,
      ts,
    );
    this.emitChange(lane);
    queueMicrotask(() => this.pump(lane));
    return id;
  }

  emitChange(lane) {
    this.dispatchEvent(new CustomEvent('change', { detail: { lane } }));
    this.scheduleFlush();
  }

  scheduleFlush() {
    if (this._flushTimer) return;
    this._flushTimer = setTimeout(() => {
      this._flushTimer = null;
      try {
        this.dispatchEvent(new CustomEvent('flush'));
      } catch {}
    }, 120);
  }

  laneRunning(lane) {
    return this.runningByLane(lane);
  }

  runningByLane(lane) {
    const row = this.store.get(
      "SELECT COUNT(*) AS n FROM jobs WHERE status = 'running' AND lane = ?",
      lane,
    );
    return row?.n || 0;
  }

  pump(lane = 'image') {
    if (this.stopped) return;
    const lanes = lane ? [lane] : ['llm', 'image'];
    for (const l of lanes) {
      const limit = this.concurrencyFor(l);
      let running = this.runningByLane(l);
      while (running < limit) {
        const job = this.store.get(
          "SELECT * FROM jobs WHERE status = 'queued' AND lane = ? ORDER BY priority DESC, created_at ASC LIMIT 1",
          l,
        );
        if (!job) break;
        // 抢占标记（单线程事件循环内安全）
        const claimed = this.store.run(
          "UPDATE jobs SET status='running', started_at=?, updated_at=?, attempts=attempts+1 WHERE id=? AND status='queued'",
          nowIso(),
          nowIso(),
          job.id,
        );
        if (!claimed.changes) continue;
        running++;
        this.runJob(job.id, l).catch(() => {});
      }
    }
  }

  async runJob(id, lane) {
    const job = this.store.get('SELECT * FROM jobs WHERE id = ?', id);
    if (!job) return;
    const reg = this.handlers.get(job.type);
    const started = Date.now();
    try {
      if (!reg) throw new Error(`未注册的任务类型：${job.type}`);
      const payload = JSON.parse(job.payload || '{}');
      const result = await reg.handler(payload, { job, queue: this });
      this.store.run(
        "UPDATE jobs SET status='done', result=?, updated_at=?, finished_at=? WHERE id=?",
        JSON.stringify(result ?? {}),
        nowIso(),
        nowIso(),
        id,
      );
      this.stats.done++;
      this.dispatchEvent(new CustomEvent('done', { detail: { id, lane, type: job.type, ms: Date.now() - started } }));
    } catch (err) {
      const message = String(err?.message || err).slice(0, 800);
      const status = err?.status;
      const retryable = err?.retryable ?? (status ? RETRYABLE_STATUS.has(status) : true);
      const attempts = job.attempts;
      const maxAttempts = job.max_attempts || 3;
      if (retryable && attempts < maxAttempts && !err?.cancel) {
        const delay = Math.min(60000, (Number(this.settings.queue?.retryDelayMs) || 4000) * Math.pow(2, attempts - 1));
        const t = setTimeout(() => {
          this.timers.delete(t);
          this.store.run("UPDATE jobs SET status='queued', error=?, updated_at=? WHERE id=?", message, nowIso(), id);
          this.stats.retried++;
          this.dispatchEvent(new CustomEvent('retry', { detail: { id, lane, type: job.type, attempts, delay, message } }));
          this.pump(lane);
        }, delay);
        this.timers.add(t);
        this.store.run("UPDATE jobs SET error=?, updated_at=? WHERE id=?", message, nowIso(), id);
        this.dispatchEvent(new CustomEvent('retry-scheduled', { detail: { id, lane, type: job.type, attempts, delay, message } }));
      } else {
        this.store.run(
          "UPDATE jobs SET status='failed', error=?, updated_at=?, finished_at=? WHERE id=?",
          message,
          nowIso(),
          nowIso(),
          id,
        );
        this.stats.failed++;
        this.dispatchEvent(new CustomEvent('failed', { detail: { id, lane, type: job.type, message, attempts } }));
      }
    } finally {
      this.pump(lane);
      this.emitChange(lane);
    }
  }

  cancel(id) {
    const job = this.store.get('SELECT * FROM jobs WHERE id = ?', id);
    if (!job) return false;
    if (job.status === 'running') {
      this.runnerSignals?.get(id)?.abort?.();
      this.store.run("UPDATE jobs SET status='canceled', updated_at=? WHERE id=?", nowIso(), id);
      return true;
    }
    if (job.status === 'queued') {
      this.store.run("UPDATE jobs SET status='canceled', updated_at=? WHERE id=?", nowIso(), id);
      this.emitChange(job.lane);
      return true;
    }
    return false;
  }

  cancelWhere(whereSql, args = []) {
    const rows = this.store.all(`SELECT id, status FROM jobs WHERE ${whereSql}`, ...args);
    let n = 0;
    for (const r of rows) {
      if (r.status === 'queued' || r.status === 'running') {
        if (this.cancel(r.id)) n++;
      }
    }
    return n;
  }

  pendingCounts() {
    const rows = this.store.all(
      `SELECT lane, status, COUNT(*) AS n FROM jobs WHERE status IN ('queued','running') GROUP BY lane, status`,
    );
    const out = { llm: { queued: 0, running: 0 }, image: { queued: 0, running: 0 } };
    for (const r of rows) {
      if (!out[r.lane]) out[r.lane] = { queued: 0, running: 0 };
      out[r.lane][r.status] = r.n;
    }
    return out;
  }

  stop() {
    this.stopped = true;
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
  }

  /** 启动时把"卡在 running"的任务放回队列（进程重启恢复） */
  recover() {
    const ts = nowIso();
    const r = this.store.run(
      "UPDATE jobs SET status='queued', error='进程重启恢复', updated_at=? WHERE status='running'",
      ts,
    );
    return r.changes;
  }
}

export { RETRYABLE_STATUS };
