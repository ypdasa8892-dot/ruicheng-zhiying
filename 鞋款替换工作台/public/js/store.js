/**
 * 全局状态（极小实现）
 * ------------------------------------------------------------------
 * 只存跨页面共享、且需要驱动外壳 UI 的那一点数据：
 *   - user      当前登录用户
 *   - queue     双泳道队列计数（SSE 推送）
 *   - settings  服务端设置快照
 *
 * 注意：这里**不是**一个通用状态管理库。页面自己的列表数据请留在页面内部，
 * 用完即弃，不要塞进 store，否则路由切换后容易残留脏数据。
 */

const listeners = new Set();

/** 空队列结构，避免各处判空 */
function emptyQueue() {
  return { llm: { queued: 0, running: 0 }, image: { queued: 0, running: 0 } };
}

/** 规范化队列计数：后端只回有数据的泳道，前端补全缺失泳道与字段 */
export function normalizeQueue(counts) {
  const out = emptyQueue();
  if (!counts || typeof counts !== 'object') return out;
  for (const lane of ['llm', 'image']) {
    const src = counts[lane] || {};
    out[lane] = {
      queued: Number(src.queued) || 0,
      running: Number(src.running) || 0,
    };
  }
  // 后端理论上只有两条泳道；若将来新增，原样透传，避免丢数据
  for (const [k, v] of Object.entries(counts)) {
    if (!(k in out)) out[k] = { queued: Number(v?.queued) || 0, running: Number(v?.running) || 0 };
  }
  return out;
}

export const store = {
  user: null,
  queue: emptyQueue(),
  settings: null,
  /** 通道可用性：{ llm: boolean, image: boolean }，用于顶栏状态点 */
  channels: { llm: false, image: false },

  /**
   * 订阅状态变化
   * @param {(state: object, patch: object) => void} fn
   * @returns {() => void} 取消订阅
   */
  subscribe(fn) {
    if (typeof fn !== 'function') return () => {};
    listeners.add(fn);
    return () => listeners.delete(fn);
  },

  /**
   * 浅合并并通知订阅者
   * @param {object} patch
   */
  set(patch) {
    if (!patch || typeof patch !== 'object') return;
    Object.assign(this, patch);
    for (const fn of Array.from(listeners)) {
      try {
        fn(this, patch);
      } catch (err) {
        // 单个订阅者报错不能影响其它订阅者
        console.error('[store] 订阅回调异常', err);
      }
    }
  },

  /** 更新队列计数（内部做规范化） */
  setQueue(counts) {
    this.set({ queue: normalizeQueue(counts) });
  },

  /** 重置为未登录初始态 */
  reset() {
    this.set({ user: null, queue: emptyQueue(), settings: null, channels: { llm: false, image: false } });
  },
};

export default store;
