/**
 * 任务列表页 public/js/pages/tasks.js
 * ------------------------------------------------------------------
 * 职责：双泳道队列的实时监控与操作。
 *   1. 顶部统计条：llm / image 泳道的 排队 / 运行 / 并发上限，外加累计完成与失败数
 *   2. 筛选：状态 + 泳道，切换即重新拉取
 *   3. 任务表格：状态点、类型友好名、关联短 id、尝试次数、耗时（运行中实时计时）、
 *      错误信息（截断 + title 显示全文）、取消操作；运行中的行带 indeterminate 进度条
 *   4. 实时更新：api.onJob() 500ms 防抖刷新 + api.onQueue() 即时刷新统计 + 3s 轮询兜底
 *
 * 对外只暴露：export default function mount(container, ctx) -> { destroy() }
 * destroy() 会清理全部定时器与 SSE 订阅。
 */

import { api as apiModule } from '../api.js';
import { store } from '../store.js';
import { el, icon, toast, confirmDialog, emptyState, fmt } from '../ui.js';

/* ==================================================================== */
/* 常量与工具                                                           */
/* ==================================================================== */

/** 轮询兜底间隔 / 事件防抖间隔 */
const POLL_MS = 3000;
const DEBOUNCE_MS = 500;

/** 任务类型 → 友好名 */
const TYPE_LABEL = {
  'prompt.write': '提示词编写',
  'image.generate': '生图',
  'fix.analyze': '返修分析',
};

/** 任务状态 → 展示元数据（tone 对应 .tasks-dot--xxx / 文案） */
const STATUS_META = {
  queued: { label: '排队中', tone: 'queued' },
  running: { label: '运行中', tone: 'running' },
  done: { label: '已完成', tone: 'done' },
  failed: { label: '失败', tone: 'failed' },
  canceled: { label: '已取消', tone: 'canceled' },
};

const SEG_STATUS = [
  { value: '', label: '全部' },
  { value: 'queued', label: '排队中' },
  { value: 'running', label: '运行中' },
  { value: 'done', label: '已完成' },
  { value: 'failed', label: '失败' },
  { value: 'canceled', label: '已取消' },
];

const SEG_LANE = [
  { value: '', label: '全部' },
  { value: 'llm', label: '提示词' },
  { value: 'image', label: '生图' },
];

/** 表格列（窄屏卡片模式用 data-label 显示列名） */
const COLUMNS = ['状态', '类型', '关联', '尝试', '耗时', '错误', '操作'];

const pad2 = (n) => String(n).padStart(2, '0');

/** 毫秒 → mm:ss（超过 1 小时为 h:mm:ss），非法值返回 '—' */
function mmss(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '—';
  const total = Math.floor(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0 ? `${h}:${pad2(m)}:${pad2(s)}` : `${pad2(m)}:${pad2(s)}`;
}

/** ISO / 时间戳 → 毫秒；空或非法返回 0 */
function ts(value) {
  if (!value) return 0;
  const t = new Date(value).getTime();
  return Number.isFinite(t) ? t : 0;
}

/** 长 id 缩短展示：ch_8f12ab34cd → ch_8f12ab */
function shortId(value) {
  if (value === null || value === undefined || value === '') return '';
  const s = String(value);
  if (s.length <= 12) return s;
  const parts = s.split('_');
  if (parts.length > 1 && parts[0].length <= 8) {
    return `${parts[0]}_${parts.slice(1).join('_').slice(0, 6)}`;
  }
  return `${s.slice(0, 5)}…${s.slice(-4)}`;
}

/** 后端泳道计数补全缺省值 */
function normalizeCounts(counts) {
  const out = { llm: { queued: 0, running: 0 }, image: { queued: 0, running: 0 } };
  for (const lane of ['llm', 'image']) {
    const src = (counts && counts[lane]) || {};
    out[lane] = { queued: Number(src.queued) || 0, running: Number(src.running) || 0 };
  }
  return out;
}

/** 计算任务耗时文本 */
function elapsedText(job, now) {
  if (!job) return '—';
  if (job.status === 'queued') return '—';
  const start = ts(job.startedAt);
  if (!start) return '—';
  const finished = ts(job.finishedAt);
  const end = finished || (job.status === 'running' ? now : start);
  return mmss(Math.max(0, end - start));
}

/* ==================================================================== */
/* 局部样式（data-tasksstyle，全部 .tasks 前缀，不污染全局）              */
/* ==================================================================== */

const STYLE = `
.tasks{display:flex;flex-direction:column;gap:16px;color:#1f2937;font-size:13px;line-height:1.5}
.tasks *{box-sizing:border-box}
.tasks-head{display:flex;align-items:flex-end;gap:12px;flex-wrap:wrap}
.tasks-title{margin:0;font-size:20px;font-weight:650;letter-spacing:.2px;color:#0f172a}
.tasks-sub{margin:3px 0 0;color:#64748b;font-size:12.5px}
.tasks-spacer{flex:1 1 auto}
.tasks-head-actions{display:flex;gap:8px;flex-wrap:wrap}

.tasks-btn{height:36px;padding:0 14px;border-radius:8px;border:1px solid #e3e8ef;background:#fff;color:#1f2937;
  font-size:13px;font-weight:500;font-family:inherit;display:inline-flex;align-items:center;justify-content:center;gap:6px;
  cursor:pointer;white-space:nowrap;transition:background .15s,border-color .15s,box-shadow .15s,color .15s}
.tasks-btn:hover:not(:disabled){background:#f8fafc;border-color:#c7d2e0}
.tasks-btn:focus-visible{outline:none;border-color:#2563eb;box-shadow:0 0 0 3px rgba(37,99,235,.16)}
.tasks-btn:disabled{opacity:.45;cursor:not-allowed}
.tasks-btn--primary{background:#2563eb;border-color:#2563eb;color:#fff}
.tasks-btn--primary:hover:not(:disabled){background:#1d4ed8;border-color:#1d4ed8}
.tasks-btn--danger{background:#fff;border-color:#f3c6c6;color:#dc2626}
.tasks-btn--danger:hover:not(:disabled){background:#fef2f2;border-color:#e79a9a}
.tasks-btn--sm{height:30px;padding:0 10px;font-size:12.5px;border-radius:7px}

/* ---- 统计条 ---- */
.tasks-stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px}
.tasks-stat{background:#fff;border:1px solid #e3e8ef;border-radius:8px;padding:12px 14px;
  box-shadow:0 1px 2px rgba(16,24,40,.04);display:flex;flex-direction:column;gap:9px;min-width:0}
.tasks-stat-head{display:flex;align-items:center;gap:7px;font-size:13px;font-weight:600;color:#0f172a}
.tasks-stat-rows{display:flex;flex-direction:column;gap:4px}
.tasks-stat-row{display:flex;align-items:baseline;justify-content:space-between;gap:8px;font-size:12.5px;color:#64748b}
.tasks-stat-row b{font-size:15px;font-weight:650;color:#0f172a;font-variant-numeric:tabular-nums}
.tasks-big{font-size:26px;font-weight:680;color:#0f172a;font-variant-numeric:tabular-nums;line-height:1.1}
.tasks-big--danger{color:#dc2626}
.tasks-stat-note{margin:0;font-size:11.5px;color:#94a3b8}
.tasks-lane-dot{width:8px;height:8px;border-radius:50%;flex:0 0 auto;background:#2563eb;box-shadow:0 0 0 3px rgba(37,99,235,.14)}
.tasks-lane-dot--image{background:#7c3aed;box-shadow:0 0 0 3px rgba(124,58,237,.14)}

/* ---- 筛选 ---- */
.tasks-filters{display:flex;align-items:center;gap:18px;flex-wrap:wrap;background:#fff;border:1px solid #e3e8ef;
  border-radius:8px;padding:10px 12px;box-shadow:0 1px 2px rgba(16,24,40,.04)}
.tasks-filter{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0}
.tasks-filter-label{color:#94a3b8;font-size:12px;font-weight:500}
.tasks-seg{display:inline-flex;align-items:center;gap:2px;background:#f1f5f9;border-radius:8px;padding:3px;flex-wrap:wrap}
.tasks-seg-btn{height:28px;padding:0 12px;border:none;border-radius:6px;background:transparent;color:#475569;
  font-size:12.5px;font-weight:500;font-family:inherit;cursor:pointer;white-space:nowrap;transition:background .15s,color .15s,box-shadow .15s}
.tasks-seg-btn:hover{background:rgba(255,255,255,.75)}
.tasks-seg-btn.is-active{background:#fff;color:#2563eb;box-shadow:0 1px 2px rgba(16,24,40,.12)}
.tasks-seg-btn:focus-visible{outline:2px solid #2563eb;outline-offset:1px}

/* ---- 表格 ---- */
.tasks-table-wrap{background:#fff;border:1px solid #e3e8ef;border-radius:8px;
  box-shadow:0 1px 2px rgba(16,24,40,.04);overflow:hidden;transition:opacity .15s}
.tasks-table-wrap.is-loading{opacity:.6}
.tasks-table{width:100%;border-collapse:collapse;table-layout:auto}
.tasks-table thead th{position:sticky;top:0;z-index:1;background:#f8fafc;text-align:left;font-size:12px;font-weight:600;
  color:#64748b;padding:10px 12px;border-bottom:1px solid #e3e8ef;white-space:nowrap}
.tasks-table tbody td{padding:10px 12px;border-bottom:1px solid #eef2f7;vertical-align:middle}
.tasks-table tbody tr:last-child td{border-bottom:none}
.tasks-row:hover td{background:#f9fbfd}
.tasks-row--running td{background:#fbfdff}
.tasks-td-status{min-width:120px}
.tasks-status{display:flex;align-items:center;gap:7px;font-weight:500;color:#334155;white-space:nowrap}
.tasks-dot{width:8px;height:8px;border-radius:50%;flex:0 0 auto;background:#94a3b8;box-shadow:0 0 0 3px rgba(148,163,184,.16)}
.tasks-dot--queued{background:#94a3b8;box-shadow:0 0 0 3px rgba(148,163,184,.16)}
.tasks-dot--running{background:#2563eb;box-shadow:0 0 0 3px rgba(37,99,235,.16);animation:tasks-pulse 1.4s ease-in-out infinite}
.tasks-dot--done{background:#16a34a;box-shadow:0 0 0 3px rgba(22,163,74,.15)}
.tasks-dot--failed{background:#dc2626;box-shadow:0 0 0 3px rgba(220,38,38,.15)}
.tasks-dot--canceled{background:#cbd5e1;box-shadow:0 0 0 3px rgba(203,213,225,.22)}
@keyframes tasks-pulse{0%,100%{transform:scale(1);opacity:1}50%{transform:scale(1.3);opacity:.5}}

/* 运行中的细进度动画条（indeterminate，无限循环） */
.tasks-indet{position:relative;height:3px;margin-top:6px;border-radius:2px;overflow:hidden;background:#e8f0fe;min-width:88px}
.tasks-indet i{position:absolute;top:0;bottom:0;left:-40%;width:40%;border-radius:2px;
  background:linear-gradient(90deg,rgba(96,165,250,0),#60a5fa 35%,#2563eb 70%,rgba(37,99,235,0));
  animation:tasks-sweep 1.25s ease-in-out infinite}
@keyframes tasks-sweep{0%{left:-40%}100%{left:100%}}

.tasks-type{display:flex;flex-direction:column;gap:3px;min-width:0}
.tasks-type-name{font-weight:500;color:#1f2937;white-space:nowrap}
.tasks-type-code{font-size:11.5px;color:#94a3b8;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
.tasks-assoc{display:flex;flex-direction:column;gap:3px;font-size:12px;color:#475569;min-width:0}
.tasks-assoc-row{display:flex;align-items:baseline;gap:5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.tasks-assoc-key{color:#94a3b8;font-size:11px;flex:0 0 auto}
.tasks-assoc code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11.5px;
  background:#f1f5f9;border-radius:4px;padding:1px 5px;color:#334155;overflow:hidden;text-overflow:ellipsis}
.tasks-attempts{font-variant-numeric:tabular-nums;color:#475569;white-space:nowrap}
.tasks-attempts.is-retried{color:#b45309;font-weight:600}
.tasks-elapsed{font-variant-numeric:tabular-nums;color:#334155;white-space:nowrap;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12.5px}
.tasks-muted{color:#94a3b8}
.tasks-err{display:block;max-width:280px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#dc2626;font-size:12.5px}
.tasks-actions{display:flex;gap:6px;justify-content:flex-end;flex-wrap:wrap}
.tasks-table th:last-child{text-align:right}

/* ---- 空 / 错 / 骨架 ---- */
.tasks-placeholder{padding:8px}
.tasks-error{padding:28px 16px;text-align:center;color:#dc2626;font-size:13px;display:flex;flex-direction:column;align-items:center;gap:10px}
.tasks-skel-row{display:grid;grid-template-columns:120px 1fr 1.2fr 60px 70px 1fr 80px;gap:12px;align-items:center;
  padding:12px;border-bottom:1px solid #f1f5f9}
.tasks-skel-bar{height:10px;border-radius:5px;background:linear-gradient(90deg,#eef2f7 25%,#e2e8f0 37%,#eef2f7 63%);
  background-size:400% 100%;animation:tasks-shimmer 1.4s ease infinite}
@keyframes tasks-shimmer{0%{background-position:100% 50%}100%{background-position:0 50%}}

@media (prefers-reduced-motion:reduce){
  .tasks-dot--running{animation:none}
  .tasks-indet i{animation-duration:2.6s}
  .tasks-skel-bar{animation:none}
}

/* ---- 窄屏：表格转卡片堆叠 ---- */
@media (max-width:900px){
  .tasks-stats{grid-template-columns:repeat(2,minmax(0,1fr))}
  .tasks-table-wrap{border:none;background:transparent;box-shadow:none;overflow:visible}
  .tasks-table thead{display:none}
  .tasks-table,.tasks-table tbody,.tasks-table tr,.tasks-table td{display:block;width:100%}
  .tasks-table tbody tr.tasks-row{background:#fff;border:1px solid #e3e8ef;border-radius:8px;margin-bottom:10px;
    padding:6px 2px;box-shadow:0 1px 2px rgba(16,24,40,.04)}
  .tasks-table tbody td{border:none;padding:6px 12px;display:flex;align-items:flex-start;gap:10px;text-align:left}
  .tasks-table tbody td::before{content:attr(data-label);flex:0 0 72px;color:#94a3b8;font-size:12px;line-height:1.6}
  .tasks-table th:last-child,.tasks-actions{text-align:left;justify-content:flex-start}
  .tasks-row:hover td,.tasks-row--running td{background:transparent}
  .tasks-err{max-width:100%;white-space:normal;overflow:visible;text-overflow:clip;line-height:1.45}
  .tasks-assoc-row{white-space:normal}
  .tasks-type{flex-direction:row;align-items:center;gap:8px;flex-wrap:wrap}
  .tasks-skel-row{grid-template-columns:1fr 1fr;padding:10px}
}
@media (max-width:560px){
  .tasks-stats{grid-template-columns:minmax(0,1fr)}
  .tasks-filters{gap:10px}
}
`;

/** 只注入一次，避免重复 mount 时堆叠 style；destroy 不删除（可能已有新实例在用） */
function ensureStyle() {
  if (typeof document === 'undefined') return;
  if (document.querySelector('style[data-tasksstyle]')) return;
  const style = document.createElement('style');
  style.setAttribute('data-tasksstyle', '');
  style.textContent = STYLE;
  document.head.appendChild(style);
}

/* ==================================================================== */
/* 页面                                                                 */
/* ==================================================================== */

/**
 * @param {HTMLElement} container
 * @param {{params?:object,user?:object,navigate?:Function,api?:object,ui?:object,store?:object}} ctx
 */
export default function mount(container, ctx = {}) {
  if (!container) throw new Error('tasks: 缺少挂载容器');
  ensureStyle();

  const api = ctx.api || apiModule;
  const params = ctx.params || {};

  /* ---------------- 状态 ---------------- */
  const filters = { status: '', lane: '' };
  // 允许通过 #/tasks?status=failed&lane=image 直接进入筛选态
  if (SEG_STATUS.some((s) => s.value === params.status)) filters.status = String(params.status);
  if (SEG_LANE.some((s) => s.value === params.lane)) filters.lane = String(params.lane);

  let jobs = [];
  let counts = normalizeCounts(null);
  let limits = { llm: 0, image: 0 };
  let stats = { done: 0, failed: 0, retried: 0 };
  let jobIndex = new Map();
  let busy = false;
  let pendingReload = false;
  let destroyed = false;
  let firstLoadDone = false;
  let loadError = '';

  const timers = { poll: null, debounce: null, tick: null };
  const unsubs = [];

  /* ---------------- 骨架 ---------------- */
  const statsEl = el('section', { class: 'tasks-stats' });
  const filterBar = el('section', { class: 'tasks-filters' });
  const tableWrap = el('section', { class: 'tasks-table-wrap' });
  const btnCancelAll = el('button', { class: 'tasks-btn tasks-btn--danger', type: 'button', disabled: true }, icon('close', 16));
  const btnCancelAllText = el('span', {}, '取消所有排队任务');
  btnCancelAll.appendChild(btnCancelAllText);

  const btnRefresh = el(
    'button',
    { class: 'tasks-btn', type: 'button', title: '立即刷新', onClick: () => refresh({ silent: false }) },
    icon('refresh', 16),
    '刷新',
  );

  const root = el(
    'div',
    { class: 'tasks' },
    el(
      'header',
      { class: 'tasks-head' },
      el('div', {}, el('h1', { class: 'tasks-title' }, '任务列表'), el('p', { class: 'tasks-sub' }, '双泳道队列实时监控：提示词编写 / 返修分析走 llm 泳道，生图走 image 泳道。')),
      el('div', { class: 'tasks-spacer' }),
      el('div', { class: 'tasks-head-actions' }, btnRefresh, btnCancelAll),
    ),
    statsEl,
    filterBar,
    tableWrap,
  );

  if (container.replaceChildren) container.replaceChildren(root);
  else {
    container.textContent = '';
    container.appendChild(root);
  }

  /* ---------------- 统计条 ---------------- */

  const statsRefs = {};

  function buildStats() {
    const laneCard = (lane, title, extraClass) => {
      const q = el('b', {}, '0');
      const r = el('b', {}, '0');
      const l = el('b', {}, '0');
      statsRefs[lane] = { queued: q, running: r, limit: l };
      return el(
        'article',
        { class: `tasks-stat ${extraClass || ''}` },
        el('div', { class: 'tasks-stat-head' }, el('span', { class: `tasks-lane-dot ${lane === 'image' ? 'tasks-lane-dot--image' : ''}` }), title),
        el(
          'div',
          { class: 'tasks-stat-rows' },
          el('div', { class: 'tasks-stat-row' }, el('span', {}, '排队'), q),
          el('div', { class: 'tasks-stat-row' }, el('span', {}, '运行'), r),
          el('div', { class: 'tasks-stat-row' }, el('span', {}, '并发上限'), l),
        ),
      );
    };

    const doneBig = el('b', { class: 'tasks-big' }, '0');
    const failedBig = el('b', { class: 'tasks-big tasks-big--danger' }, '0');
    statsRefs.done = doneBig;
    statsRefs.failed = failedBig;

    statsEl.replaceChildren(
      laneCard('llm', '提示词泳道'),
      laneCard('image', '生图泳道'),
      el(
        'article',
        { class: 'tasks-stat' },
        el('div', { class: 'tasks-stat-head' }, '累计完成'),
        doneBig,
        el('p', { class: 'tasks-stat-note' }, '本次服务运行以来'),
      ),
      el(
        'article',
        { class: 'tasks-stat' },
        el('div', { class: 'tasks-stat-head' }, '失败数'),
        failedBig,
        el('p', { class: 'tasks-stat-note' }, '本次服务运行以来'),
      ),
    );
  }

  function renderStats() {
    for (const lane of ['llm', 'image']) {
      const ref = statsRefs[lane];
      if (!ref) continue;
      ref.queued.textContent = String(counts[lane].queued);
      ref.running.textContent = String(counts[lane].running);
      ref.limit.textContent = String(limits[lane] || 0);
    }
    if (statsRefs.done) statsRefs.done.textContent = String(stats.done || 0);
    if (statsRefs.failed) statsRefs.failed.textContent = String(stats.failed || 0);

    const totalQueued = counts.llm.queued + counts.image.queued;
    btnCancelAll.disabled = totalQueued === 0;
    btnCancelAll.title = totalQueued === 0 ? '当前没有排队中的任务' : `取消 ${totalQueued} 个排队中的任务`;
    btnCancelAllText.textContent = totalQueued > 0 ? `取消所有排队任务（${totalQueued}）` : '取消所有排队任务';
  }

  /* ---------------- 筛选 ---------------- */

  const segRefs = {};

  function buildSeg(key, options, labelText) {
    const buttons = new Map();
    const wrap = el('div', { class: 'tasks-seg', role: 'group', 'aria-label': labelText });
    for (const opt of options) {
      const btn = el(
        'button',
        {
          class: `tasks-seg-btn${filters[key] === opt.value ? ' is-active' : ''}`,
          type: 'button',
          'aria-pressed': String(filters[key] === opt.value),
          onClick: () => onFilterChange(key, opt.value),
        },
        opt.label,
      );
      buttons.set(opt.value, btn);
      wrap.appendChild(btn);
    }
    segRefs[key] = {
      set(value) {
        for (const [v, b] of buttons) {
          const on = v === value;
          b.classList.toggle('is-active', on);
          b.setAttribute('aria-pressed', String(on));
        }
      },
    };
    return el('div', { class: 'tasks-filter' }, el('span', { class: 'tasks-filter-label' }, labelText), wrap);
  }

  function onFilterChange(key, value) {
    if (filters[key] === value) return;
    filters[key] = value;
    if (segRefs[key]) segRefs[key].set(value);
    // 切换即重新拉取
    refresh({ silent: false });
  }

  filterBar.replaceChildren(buildSeg('status', SEG_STATUS, '状态'), buildSeg('lane', SEG_LANE, '泳道'));

  /* ---------------- 表格 ---------------- */

  function buildSkeleton() {
    const rows = [];
    const widths = ['70%', '60%', '85%', '40%', '55%', '75%', '50%'];
    for (let i = 0; i < 6; i += 1) {
      rows.push(
        el(
          'div',
          { class: 'tasks-skel-row' },
          ...widths.map((w) => el('div', { class: 'tasks-skel-bar', style: { width: w } })),
        ),
      );
    }
    tableWrap.replaceChildren(el('div', { class: 'tasks-placeholder' }, ...rows));
  }

  function buildEmpty() {
    const filtered = filters.status || filters.lane;
    tableWrap.replaceChildren(
      el(
        'div',
        { class: 'tasks-placeholder' },
        emptyState({
          icon: 'list',
          title: filtered ? '没有符合条件的任务' : '还没有任务',
          desc: filtered ? '换个状态或泳道筛选试试。' : '去工作台发起一次提示词编写或生图，任务会出现在这里。',
        }),
      ),
    );
  }

  function buildError() {
    tableWrap.replaceChildren(
      el(
        'div',
        { class: 'tasks-placeholder' },
        el(
          'div',
          { class: 'tasks-error' },
          el('div', {}, `任务列表加载失败：${loadError}`),
          el('button', { class: 'tasks-btn tasks-btn--primary', type: 'button', onClick: () => refresh({ silent: false }) }, '重试'),
        ),
      ),
    );
  }

  /** 关联信息（payload 里的 projectId / itemId / generationId） */
  function assocCell(job) {
    const p = (job.payload && typeof job.payload === 'object') ? job.payload : {};
    const rows = [];
    const push = (label, value) => {
      if (!value) return;
      rows.push(
        el(
          'div',
          { class: 'tasks-assoc-row', title: String(value) },
          el('span', { class: 'tasks-assoc-key' }, label),
          el('code', {}, shortId(value)),
        ),
      );
    };
    push('项目', p.projectId);
    push('条目', p.itemId);
    push('生成', p.generationId);
    if (!rows.length) {
      const ch = p.channelId ? el('span', { class: 'tasks-assoc-row' }, el('span', { class: 'tasks-assoc-key' }, '通道'), el('code', {}, shortId(p.channelId))) : null;
      return el('td', { 'data-label': COLUMNS[2] }, ch || el('span', { class: 'tasks-muted' }, '—'));
    }
    // 通道信息作为附加提示塞进 title
    const titleParts = [];
    if (p.channelId) titleParts.push(`通道：${p.channelId}`);
    if (Array.isArray(p.regionIds) && p.regionIds.length) titleParts.push(`框选区域：${p.regionIds.length} 个`);
    const cell = el('td', { 'data-label': COLUMNS[2], title: titleParts.join('\n') || undefined }, el('div', { class: 'tasks-assoc' }, rows));
    return cell;
  }

  function statusCell(job) {
    const meta = STATUS_META[job.status] || { label: job.status || '未知', tone: 'queued' };
    const title = [`创建：${fmt.datetime(job.createdAt)}`, `更新：${fmt.datetime(job.updatedAt)}`].join('  ·  ');
    return el(
      'td',
      { 'data-label': COLUMNS[0], class: 'tasks-td-status' },
      el(
        'div',
        { class: 'tasks-status', title },
        el('span', { class: `tasks-dot tasks-dot--${meta.tone}` }),
        el('span', {}, meta.label),
      ),
      job.status === 'running' ? el('div', { class: 'tasks-indet', title: '执行中…' }, el('i')) : null,
    );
  }

  function typeCell(job) {
    const friendly = TYPE_LABEL[job.type] || job.type || '未知任务';
    // 类型友好名已能区分泳道（…/生图/…），此处不再重复泳道徽标
    return el(
      'td',
      { 'data-label': COLUMNS[1] },
      el(
        'div',
        { class: 'tasks-type' },
        el('span', { class: 'tasks-type-name' }, friendly),
        el('span', { class: 'tasks-type-code', title: `泳道：${job.lane || '—'}` }, String(job.type || '')),
      ),
    );
  }

  function attemptsCell(job) {
    const attempts = Number(job.attempts) || 0;
    const max = Number(job.maxAttempts) || 0;
    const retried = attempts > 1;
    return el(
      'td',
      { 'data-label': COLUMNS[3] },
      el('span', { class: `tasks-attempts${retried ? ' is-retried' : ''}`, title: retried ? `已重试 ${attempts - 1} 次` : '未重试' }, `${attempts}/${max}`),
    );
  }

  function elapsedCell(job) {
    const live = job.status === 'running';
    const node = el('span', {
      class: 'tasks-elapsed',
      dataset: { jobId: String(job.id), live: live ? '1' : '0' },
    });
    node.textContent = elapsedText(job, Date.now());
    return el('td', { 'data-label': COLUMNS[4] }, node);
  }

  function errorCell(job) {
    const text = job.error ? String(job.error) : '';
    const td = el('td', { 'data-label': COLUMNS[5] });
    if (!text) {
      td.appendChild(el('span', { class: 'tasks-muted' }, '—'));
    } else {
      td.appendChild(el('span', { class: 'tasks-err', title: text }, text));
    }
    return td;
  }

  function actionsCell(job) {
    const td = el('td', { 'data-label': COLUMNS[6] }, el('div', { class: 'tasks-actions' }));
    const box = td.firstChild;
    const cancellable = job.status === 'queued' || job.status === 'running';

    if (cancellable) {
      const btn = el(
        'button',
        {
          class: 'tasks-btn tasks-btn--sm tasks-btn--danger',
          type: 'button',
          title: job.status === 'running' ? '取消运行中的任务' : '取消排队中的任务',
          onClick: () => cancelJob(job, btn),
        },
        '取消',
      );
      box.appendChild(btn);
    } else {
      const reason = job.status === 'failed' ? '任务已失败结束，无法取消' : job.status === 'done' ? '任务已完成' : '任务已取消';
      box.appendChild(
        el('button', { class: 'tasks-btn tasks-btn--sm tasks-btn--danger', type: 'button', disabled: true, title: reason }, '取消'),
      );
    }
    return td;
  }

  function buildRow(job) {
    const tr = el(
      'tr',
      { class: `tasks-row${job.status === 'running' ? ' tasks-row--running' : ''}`, dataset: { id: String(job.id) } },
      statusCell(job),
      typeCell(job),
      assocCell(job),
      attemptsCell(job),
      elapsedCell(job),
      errorCell(job),
      actionsCell(job),
    );
    return tr;
  }

  function renderTable() {
    jobIndex = new Map(jobs.map((j) => [String(j.id), j]));

    if (!jobs.length) {
      buildEmpty();
      return;
    }

    const thead = el('thead', {}, el('tr', {}, ...COLUMNS.map((c) => el('th', {}, c))));
    const tbody = el('tbody');
    for (const job of jobs) tbody.appendChild(buildRow(job));

    const table = el('table', { class: 'tasks-table' }, thead, tbody);
    tableWrap.replaceChildren(table);
  }

  /* ---------------- 行内计时（每 100ms 更新运行中耗时） ---------------- */

  function tickElapsed() {
    if (destroyed) return;
    const now = Date.now();
    const nodes = tableWrap.querySelectorAll('.tasks-elapsed[data-live="1"]');
    for (const node of nodes) {
      const job = jobIndex.get(node.dataset.jobId);
      if (!job) continue;
      node.textContent = elapsedText(job, now);
    }
  }

  /* ---------------- 操作 ---------------- */

  async function cancelJob(job, btn) {
    if (job.status === 'running') {
      const ok = await confirmDialog({
        title: '取消运行中的任务',
        message: '该任务正在执行，取消后本次结果会被丢弃，确定继续吗？',
        confirmText: '取消任务',
        cancelText: '再想想',
        danger: true,
      });
      if (!ok) return;
    }

    const original = btn.textContent;
    btn.disabled = true;
    btn.textContent = '取消中…';
    try {
      await api.post(`/api/jobs/${encodeURIComponent(job.id)}/cancel`, {});
      toast('已取消任务', 'success');
      await refresh({ silent: true });
    } catch (err) {
      toast(`取消失败：${err?.message || err}`, 'danger');
      btn.disabled = false;
      btn.textContent = original;
    }
  }

  async function cancelAllQueued() {
    const total = counts.llm.queued + counts.image.queued;
    if (!total) {
      toast('当前没有排队中的任务', 'info');
      return;
    }
    const laneLabel = filters.lane === 'llm' ? '提示词泳道' : filters.lane === 'image' ? '生图泳道' : '全部泳道';
    const ok = await confirmDialog({
      title: '取消所有排队任务',
      message: `将取消${laneLabel}中排队中的任务（约 ${total} 个），运行中的任务不受影响。确定继续吗？`,
      confirmText: '全部取消',
      cancelText: '返回',
      danger: true,
    });
    if (!ok) return;

    btnCancelAll.disabled = true;
    const prevText = btnCancelAllText.textContent;
    btnCancelAllText.textContent = '取消中…';
    try {
      const body = { status: 'queued' };
      if (filters.lane) body.lane = filters.lane;
      const res = await api.post('/api/jobs/cancel-all', body);
      const n = Number(res?.canceled) || 0;
      toast(n > 0 ? `已取消 ${n} 个排队任务` : '没有可取消的排队任务', n > 0 ? 'success' : 'info');
      await refresh({ silent: true });
    } catch (err) {
      toast(`批量取消失败：${err?.message || err}`, 'danger');
    } finally {
      btnCancelAllText.textContent = prevText;
      renderStats();
    }
  }

  btnCancelAll.addEventListener('click', cancelAllQueued);

  /* ---------------- 数据加载 ---------------- */

  function setLoadingVisual(on) {
    tableWrap.classList.toggle('is-loading', !!on);
  }

  async function refresh(opts = {}) {
    if (destroyed) return;
    if (busy) {
      pendingReload = true;
      return;
    }
    busy = true;

    const silent = !!opts.silent;
    if (!silent) {
      if (!firstLoadDone) buildSkeleton();
      setLoadingVisual(true);
    }

    try {
      const query = {};
      if (filters.status) query.status = filters.status;
      if (filters.lane) query.lane = filters.lane;

      const [jobsRes, statusRes] = await Promise.all([
        api.get('/api/jobs', query),
        api.get('/api/queue/status'),
      ]);
      if (destroyed) return;

      jobs = Array.isArray(jobsRes?.items) ? jobsRes.items : [];
      if (jobsRes?.counts) counts = normalizeCounts(jobsRes.counts);

      if (statusRes) {
        if (statusRes.counts) counts = normalizeCounts(statusRes.counts);
        if (statusRes.limits) {
          limits = {
            llm: Number(statusRes.limits.llm) || 0,
            image: Number(statusRes.limits.image) || 0,
          };
        }
        if (statusRes.stats) {
          stats = {
            done: Number(statusRes.stats.done) || 0,
            failed: Number(statusRes.stats.failed) || 0,
            retried: Number(statusRes.stats.retried) || 0,
          };
        }
      }

      loadError = '';
      firstLoadDone = true;

      renderStats();
      renderTable();
      // 顺带把队列计数同步给外壳
      try {
        if (store && typeof store.setQueue === 'function') store.setQueue(counts);
      } catch {
        /* store 异常不影响页面 */
      }
    } catch (err) {
      if (destroyed) return;
      loadError = err?.message || String(err);
      if (!silent) {
        toast(`加载任务失败：${loadError}`, 'danger');
        buildError();
      }
      // 静默轮询失败时保留旧数据，不打断使用者
    } finally {
      busy = false;
      setLoadingVisual(false);
      if (pendingReload && !destroyed) {
        pendingReload = false;
        refresh({ silent: true });
      }
    }
  }

  /** 任务事件 → 500ms 防抖刷新 */
  function scheduleReload(delay = DEBOUNCE_MS) {
    if (destroyed) return;
    if (timers.debounce) clearTimeout(timers.debounce);
    timers.debounce = setTimeout(() => {
      timers.debounce = null;
      refresh({ silent: true });
    }, delay);
  }

  /* ---------------- 订阅与定时器 ---------------- */

  unsubs.push(
    api.onJob(() => {
      // done / failed / retry 都会改变列表内容
      scheduleReload(DEBOUNCE_MS);
    }),
  );

  unsubs.push(
    api.onQueue((next) => {
      // 队列计数变化：统计条立刻更新，列表交给 onJob / 轮询
      if (destroyed) return;
      counts = normalizeCounts(next);
      renderStats();
      try {
        if (store && typeof store.setQueue === 'function') store.setQueue(counts);
      } catch {
        /* ignore */
      }
    }),
  );

  timers.poll = setInterval(() => {
    if (destroyed) return;
    if (typeof document !== 'undefined' && document.hidden) return; // 后台标签页不轮询
    refresh({ silent: true });
  }, POLL_MS);

  timers.tick = setInterval(tickElapsed, 1000);

  /* ---------------- 启动 ---------------- */
  buildStats();
  renderStats();
  refresh({ silent: false });

  /* ---------------- 销毁 ---------------- */
  return {
    destroy() {
      if (destroyed) return;
      destroyed = true;
      if (timers.poll) {
        clearInterval(timers.poll);
        timers.poll = null;
      }
      if (timers.tick) {
        clearInterval(timers.tick);
        timers.tick = null;
      }
      if (timers.debounce) {
        clearTimeout(timers.debounce);
        timers.debounce = null;
      }
      for (const off of unsubs) {
        try {
          if (typeof off === 'function') off();
        } catch {
          /* ignore */
        }
      }
      unsubs.length = 0;
      if (root.parentNode) root.parentNode.removeChild(root);
      jobs = [];
      jobIndex.clear();
    },
  };
}
