/**
 * 设置页 public/js/pages/settings.js
 * ------------------------------------------------------------------
 * 四个分区（顶部小导航锚点跳转）：
 *   1. 并发设置       —— llm / image 泳道并发、重试次数与间隔（核心）
 *   2. 通道管理       —— 提示词通道(llm) / 生图通道(image) 两组 CRUD + 测试连接
 *   3. 生成默认参数   —— 默认尺寸、每次生成张数
 *   4. 账号           —— 当前账号、修改密码、团队成员、退出登录
 *
 * 对外只暴露：export default function mount(container, ctx) -> { destroy() }
 */

import { api as apiModule } from '../api.js';
import { store } from '../store.js';
import {
  el, icon, toast, confirmDialog, modal, skeleton, fmt, badge,
} from '../ui.js';

/* ==================================================================== */
/* 常量                                                                 */
/* ==================================================================== */

const SIZE_OPTIONS = [
  { value: '1024x1024', label: '1024 × 1024（方形）' },
  { value: '1024x1536', label: '1024 × 1536（竖版）' },
  { value: '1536x1024', label: '1536 × 1024（横版）' },
  { value: '2K', label: '2K（高清长边）' },
];

const LANE_LABEL = { llm: '提示词通道', image: '生图通道' };

const clamp = (n, min, max) => Math.min(max, Math.max(min, Number.isFinite(Number(n)) ? Number(n) : min));

/* ==================================================================== */
/* 局部样式（data-setstyle，全部 .set 前缀）                             */
/* ==================================================================== */

const STYLE = `
.set{display:flex;flex-direction:column;gap:16px;color:#1f2937;font-size:13px;line-height:1.5}
.set *{box-sizing:border-box}
.set-head{display:flex;align-items:flex-end;gap:12px;flex-wrap:wrap}
.set-title{margin:0;font-size:20px;font-weight:650;color:#0f172a;letter-spacing:.2px}
.set-sub{margin:3px 0 0;color:#64748b;font-size:12.5px}
.set-spacer{flex:1 1 auto}

/* ---- 控件基础：统一 36px 高、focus 蓝色描边 ---- */
.set-input,.set-select,.set-textarea{height:36px;width:100%;padding:0 10px;border:1px solid #e3e8ef;border-radius:8px;
  background:#fff;color:#1f2937;font-size:13px;font-family:inherit;transition:border-color .15s,box-shadow .15s;outline:none}
.set-textarea{height:auto;min-height:72px;padding:8px 10px;resize:vertical;line-height:1.5}
.set-input:hover,.set-select:hover,.set-textarea:hover{border-color:#cbd5e1}
.set-input:focus,.set-select:focus,.set-textarea:focus{border-color:#2563eb;box-shadow:0 0 0 3px rgba(37,99,235,.15)}
.set-input:disabled,.set-select:disabled{background:#f8fafc;color:#94a3b8;cursor:not-allowed}
.set-input::placeholder{color:#b6c0cd}
.set-select{appearance:none;-webkit-appearance:none;padding-right:30px;
  background-image:url("data:image/svg+xml;charset=utf-8,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 24 24' fill='none' stroke='%2394a3b8' stroke-width='2.4' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpolyline points='6 9 12 15 18 9'/%3E%3C/svg%3E");
  background-repeat:no-repeat;background-position:right 10px center}

.set-btn{height:36px;padding:0 14px;border-radius:8px;border:1px solid #e3e8ef;background:#fff;color:#1f2937;font-size:13px;
  font-weight:500;font-family:inherit;display:inline-flex;align-items:center;justify-content:center;gap:6px;cursor:pointer;
  white-space:nowrap;transition:background .15s,border-color .15s,box-shadow .15s}
.set-btn:hover:not(:disabled){background:#f8fafc;border-color:#c7d2e0}
.set-btn:focus-visible{outline:none;border-color:#2563eb;box-shadow:0 0 0 3px rgba(37,99,235,.16)}
.set-btn:disabled{opacity:.45;cursor:not-allowed}
.set-btn--primary{background:#2563eb;border-color:#2563eb;color:#fff}
.set-btn--primary:hover:not(:disabled){background:#1d4ed8;border-color:#1d4ed8}
.set-btn--danger{background:#fff;border-color:#f3c6c6;color:#dc2626}
.set-btn--danger:hover:not(:disabled){background:#fef2f2;border-color:#e79a9a}
.set-btn--sm{height:30px;padding:0 10px;font-size:12.5px;border-radius:7px}

/* ---- 锚点导航 ---- */
.set-nav{position:sticky;top:0;z-index:5;display:flex;gap:6px;flex-wrap:wrap;padding:8px;background:rgba(244,247,251,.92);
  backdrop-filter:blur(6px);border:1px solid #e3e8ef;border-radius:8px}
.set-nav-btn{height:30px;padding:0 12px;border:none;border-radius:6px;background:transparent;color:#475569;font-size:12.5px;
  font-weight:500;font-family:inherit;cursor:pointer;white-space:nowrap;transition:background .15s,color .15s}
.set-nav-btn:hover{background:#fff;color:#2563eb}
.set-nav-btn:focus-visible{outline:2px solid #2563eb;outline-offset:1px}

/* ---- 卡片 ---- */
.set-card{background:#fff;border:1px solid #e3e8ef;border-radius:8px;box-shadow:0 1px 2px rgba(16,24,40,.04);overflow:hidden}
.set-card-head{padding:14px 16px;border-bottom:1px solid #eef2f7;display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.set-card-title{margin:0;font-size:14.5px;font-weight:650;color:#0f172a;display:flex;align-items:center;gap:8px}
.set-card-desc{margin:2px 0 0;color:#64748b;font-size:12px}
.set-card-body{padding:16px;display:flex;flex-direction:column;gap:16px}
.set-card-foot{padding:12px 16px;border-top:1px solid #eef2f7;display:flex;align-items:center;gap:10px;flex-wrap:wrap;background:#fcfdff}
.set-foot-note{color:#94a3b8;font-size:12px}

/* ---- 表单 ---- */
.set-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px}
.set-field{display:flex;flex-direction:column;gap:6px;min-width:0}
.set-field--wide{grid-column:1 / -1}
.set-label{font-size:12.5px;font-weight:550;color:#374151;display:flex;align-items:center;gap:6px}
.set-tag{height:18px;padding:0 6px;border-radius:4px;background:#eff6ff;color:#2563eb;font-size:11px;font-weight:500;
  display:inline-flex;align-items:center}
.set-hint{margin:0;font-size:11.5px;color:#94a3b8;line-height:1.5}
.set-inline{display:flex;align-items:center;gap:10px;min-width:0}

/* 数字 + 滑块组合 */
.set-range{display:flex;align-items:center;gap:10px;min-width:0}
.set-range input[type=range]{-webkit-appearance:none;appearance:none;flex:1 1 auto;height:4px;min-width:80px;border-radius:2px;
  background:#e2e8f0;outline:none;cursor:pointer}
.set-range input[type=range]::-webkit-slider-thumb{-webkit-appearance:none;width:16px;height:16px;border-radius:50%;
  background:#2563eb;border:2px solid #fff;box-shadow:0 1px 3px rgba(37,99,235,.4);cursor:pointer;transition:transform .12s}
.set-range input[type=range]::-webkit-slider-thumb:hover{transform:scale(1.1)}
.set-range input[type=range]::-moz-range-thumb{width:14px;height:14px;border-radius:50%;background:#2563eb;border:2px solid #fff;cursor:pointer}
.set-range input[type=range]:focus-visible{box-shadow:0 0 0 3px rgba(37,99,235,.16)}
.set-num{width:82px;flex:0 0 auto;text-align:center}

/* 开关 */
.set-switch{-webkit-appearance:none;appearance:none;width:38px;height:22px;border-radius:11px;background:#cbd5e1;position:relative;
  cursor:pointer;transition:background .18s;flex:0 0 auto;margin:0;border:none;outline:none}
.set-switch::after{content:'';position:absolute;top:2px;left:2px;width:18px;height:18px;border-radius:50%;background:#fff;
  box-shadow:0 1px 2px rgba(16,24,40,.25);transition:transform .18s}
.set-switch:checked{background:#2563eb}
.set-switch:checked::after{transform:translateX(16px)}
.set-switch:focus-visible{box-shadow:0 0 0 3px rgba(37,99,235,.2)}
.set-switch:disabled{opacity:.5;cursor:not-allowed}
.set-radio{width:16px;height:16px;accent-color:#2563eb;cursor:pointer;margin:0;flex:0 0 auto}

/* 提示块 */
.set-note{display:flex;gap:10px;padding:12px 14px;border-radius:8px;background:#eff6ff;border:1px solid #dbeafe;color:#1e40af;font-size:12.5px;line-height:1.6}
.set-note--warn{background:#fffbeb;border-color:#fde68a;color:#92400e}
.set-note-icon{flex:0 0 auto;margin-top:1px}
.set-note-body{min-width:0;display:flex;flex-direction:column;gap:4px}
.set-note-body code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11.5px;background:rgba(255,255,255,.75);
  border-radius:4px;padding:1px 5px;border:1px solid rgba(30,64,175,.12)}

/* ---- 通道卡片 ---- */
.set-channels{display:flex;flex-direction:column;gap:12px}
.set-group-head{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:2px}
.set-group-title{font-size:13.5px;font-weight:650;color:#0f172a;display:flex;align-items:center;gap:8px}
.set-count{height:18px;min-width:20px;padding:0 6px;border-radius:9px;background:#f1f5f9;color:#64748b;font-size:11px;
  font-weight:600;display:inline-flex;align-items:center;justify-content:center}
.set-ch{border:1px solid #e3e8ef;border-radius:8px;background:#fff;transition:border-color .15s,box-shadow .15s}
.set-ch:hover{border-color:#cfd8e3}
.set-ch.is-default{border-color:#bfdbfe;box-shadow:0 0 0 1px rgba(37,99,235,.08)}
.set-ch-head{display:flex;align-items:center;gap:10px;padding:11px 14px;border-bottom:1px solid #f1f5f9;flex-wrap:wrap}
.set-ch-name{font-size:13.5px;font-weight:600;color:#0f172a;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:280px}
.set-ch-meta{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.set-ch-body{padding:14px;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
.set-ch-foot{padding:10px 14px;border-top:1px solid #f1f5f9;display:flex;align-items:center;gap:8px;flex-wrap:wrap;background:#fcfdff}
.set-ch-result{font-size:12px;line-height:1.5;overflow-wrap:anywhere;min-width:0;flex:1 1 160px}
.set-ok{color:#15803d;display:inline-flex;align-items:center;gap:5px}
.set-bad{color:#dc2626;display:inline-flex;align-items:center;gap:5px;overflow-wrap:anywhere}
.set-empty{padding:20px;text-align:center;color:#94a3b8;font-size:12.5px;border:1px dashed #dbe2ea;border-radius:8px}

/* ---- 成员表 ---- */
.set-members{width:100%;border-collapse:collapse}
.set-members th{text-align:left;font-size:12px;font-weight:600;color:#64748b;padding:8px 10px;background:#f8fafc;
  border-bottom:1px solid #e3e8ef;white-space:nowrap}
.set-members td{padding:9px 10px;border-bottom:1px solid #eef2f7;font-size:12.5px;color:#334155;vertical-align:middle}
.set-members tr:last-child td{border-bottom:none}
.set-members .set-mono{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px}
.set-self{background:#fbfdff}

/* ---- 账号块 ---- */
.set-account{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
.set-avatar{width:40px;height:40px;border-radius:50%;background:#eff6ff;color:#2563eb;display:flex;align-items:center;
  justify-content:center;font-weight:650;font-size:15px;flex:0 0 auto}
.set-account-info{display:flex;flex-direction:column;gap:2px;min-width:0}
.set-account-name{font-weight:600;color:#0f172a;font-size:13.5px}
.set-account-sub{color:#94a3b8;font-size:12px}

/* ---- 状态 ---- */
.set-err{padding:24px 16px;text-align:center;color:#dc2626;font-size:13px;display:flex;flex-direction:column;align-items:center;gap:10px}
.set-loading{padding:10px}
.set-saved{color:#15803d;font-size:12px;display:inline-flex;align-items:center;gap:5px}
.set-muted{color:#94a3b8}
.set-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}

@media (max-width:900px){
  .set-grid,.set-ch-body{grid-template-columns:minmax(0,1fr)}
  .set-ch-name{max-width:100%}
  .set-members th:nth-child(4),.set-members td:nth-child(4){display:none}
}
@media (max-width:560px){
  .set-nav{overflow-x:auto;flex-wrap:nowrap}
  .set-range .set-num{width:66px}
}
`;

function ensureStyle() {
  if (typeof document === 'undefined') return;
  if (document.querySelector('style[data-setstyle]')) return;
  const style = document.createElement('style');
  style.setAttribute('data-setstyle', '');
  style.textContent = STYLE;
  document.head.appendChild(style);
}

/* ==================================================================== */
/* 复用小组件                                                            */
/* ==================================================================== */

function btn(label, variant, onClick, title) {
  return el(
    'button',
    { class: `set-btn${variant ? ` set-btn--${variant}` : ''}`, type: 'button', onClick, title: title || undefined },
    label,
  );
}

/** 带标签的表单字段容器 */
function field(labelText, control, hint, opts = {}) {
  return el(
    'div',
    { class: `set-field${opts.wide ? ' set-field--wide' : ''}` },
    el('span', { class: 'set-label' }, labelText, opts.tag ? el('span', { class: 'set-tag' }, opts.tag) : null),
    control,
    hint ? el('p', { class: 'set-hint' }, hint) : null,
  );
}

/**
 * 数字输入 + 滑块联动
 * @returns {{ el: HTMLElement, get: () => number }}
 */
function rangeField(labelText, { min, max, step = 1, value, hint, suffix = '', tag } = {}) {
  const initial = clamp(value, min, max);
  const numberInput = el('input', {
    class: 'set-input set-num',
    type: 'number',
    min: String(min),
    max: String(max),
    step: String(step),
    value: String(initial),
    onInput: () => {
      const raw = numberInput.value;
      if (raw === '' || raw === '-' || raw === '.') return;
      const n = Number(raw);
      if (Number.isFinite(n) && n >= min && n <= max) range.value = String(n);
    },
    onChange: () => {
      const n = clamp(Number(numberInput.value), min, max);
      numberInput.value = String(n);
      range.value = String(n);
    },
    onBlur: () => {
      const n = clamp(Number(numberInput.value), min, max);
      numberInput.value = String(n);
      range.value = String(n);
    },
  });

  const range = el('input', {
    type: 'range',
    min: String(min),
    max: String(max),
    step: String(step),
    value: String(initial),
    'aria-label': labelText,
    onInput: () => {
      numberInput.value = range.value;
    },
  });

  const control = el(
    'div',
    { class: 'set-range' },
    numberInput,
    suffix ? el('span', { class: 'set-muted', style: { fontSize: '12px', whiteSpace: 'nowrap' } }, suffix) : null,
    range,
  );

  return {
    el: field(labelText, control, hint, { tag }),
    get: () => clamp(Number(numberInput.value), min, max),
  };
}

/* ==================================================================== */
/* 页面                                                                 */
/* ==================================================================== */

/**
 * @param {HTMLElement} container
 * @param {{params?:object,user?:object,navigate?:Function,api?:object,ui?:object,store?:object}} ctx
 */
export default function mount(container, ctx = {}) {
  if (!container) throw new Error('settings: 缺少挂载容器');
  ensureStyle();

  const api = ctx.api || apiModule;
  const navigate = typeof ctx.navigate === 'function' ? ctx.navigate : () => {};
  const selfStore = ctx.store || store;

  /* ---------------- 状态 ---------------- */
  const state = {
    loaded: false,
    loading: false,
    error: '',
    settings: null,
    channels: [],
    providers: { llm: [], image: [] },
    users: [],
    usersError: '',
  };

  let destroyed = false;
  const sectionRefs = {};
  const root = el('div', { class: 'set' });
  const body = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '16px' } });

  root.append(
    el(
      'header',
      { class: 'set-head' },
      el(
        'div',
        {},
        el('h1', { class: 'set-title' }, '通道设置'),
        el('p', { class: 'set-sub' }, '并发、通道与生成默认参数。所有改动保存后即时生效，无需重启服务。账号管理请到左侧「账号管理」。'),
      ),
      el('div', { class: 'set-spacer' }),
      btn('刷新', 'ghost', () => load({ silent: false }), '重新读取服务器设置'),
    ),
    el(
      'nav',
      { class: 'set-nav', 'aria-label': '设置分区' },
      ...['并发设置', '通道管理', '生成默认参数'].map((label, i) =>
        el(
          'button',
          {
            class: 'set-nav-btn',
            type: 'button',
            onClick: () => {
              const key = ['concurrency', 'channels', 'generation'][i];
              const node = sectionRefs[key];
              if (node && typeof node.scrollIntoView === 'function') {
                node.scrollIntoView({ behavior: 'smooth', block: 'start' });
              }
            },
          },
          label,
        ),
      ),
    ),
    body,
  );

  if (container.replaceChildren) container.replaceChildren(root);
  else {
    container.textContent = '';
    container.appendChild(root);
  }

  /* ---------------- 加载 ---------------- */

  function renderLoading() {
    body.replaceChildren(
      el('div', { class: 'set-loading' }, skeleton(3)),
      el('div', { class: 'set-loading' }, skeleton(3)),
    );
  }

  function renderError() {
    body.replaceChildren(
      el(
        'div',
        { class: 'set-card' },
        el(
          'div',
          { class: 'set-err' },
          el('div', {}, `设置加载失败：${state.error}`),
          btn('重试', 'primary', () => load({ silent: false })),
        ),
      ),
    );
  }

  async function load(opts = {}) {
    if (destroyed) return;
    if (state.loading) return;
    state.loading = true;
    state.error = '';

    if (!state.loaded) renderLoading();

    try {
      const [settingsRes, usersRes] = await Promise.all([
        api.get('/api/settings'),
        api.get('/api/users').catch((err) => ({ __error: err })),
      ]);
      if (destroyed) return;

      state.settings = settingsRes?.settings || {};
      state.channels = Array.isArray(settingsRes?.channels) ? settingsRes.channels : [];
      state.providers = settingsRes?.providers || { llm: [], image: [] };

      if (usersRes && !usersRes.__error) {
        state.users = Array.isArray(usersRes.users) ? usersRes.users : [];
        state.usersError = '';
      } else {
        state.users = [];
        state.usersError = usersRes?.__error?.message || '成员列表加载失败';
      }

      state.loaded = true;
      renderAll();

      if (!opts.silent) toast('设置已刷新', 'success', 1600);
    } catch (err) {
      if (destroyed) return;
      state.error = err?.message || String(err);
      toast(`加载设置失败：${state.error}`, 'danger');
      renderError();
    } finally {
      state.loading = false;
    }
  }

  /* ---------------- 渲染总控 ---------------- */

  function renderAll() {
    if (destroyed) return;
    // 账号管理已独立成 #/accounts 页面，这里只保留通道与生成相关设置
    const sections = [
      renderConcurrency(),
      renderChannels(),
      renderGeneration(),
    ];
    body.replaceChildren(...sections);
  }

  /* ================================================================ */
  /* 1. 并发设置                                                       */
  /* ================================================================ */

  function renderConcurrency() {
    const q = state.settings?.queue || {};
    const llm = rangeField('提示词泳道并发数', {
      min: 1,
      max: 32,
      value: q.llmConcurrency ?? 4,
      hint: '影响“写提示词 / 返修分析”的处理速度。',
    });
    const image = rangeField('生图泳道并发数', {
      min: 1,
      max: 32,
      value: q.imageConcurrency ?? 4,
      hint: '受 API 限流影响，建议先按服务商的 TPM / RPM 上限设置。',
    });
    const attempts = rangeField('失败重试次数', {
      min: 0,
      max: 5,
      value: q.maxAttempts ?? 3,
      hint: '单次任务最多重试次数（0 表示失败即终止）。',
    });
    const delay = rangeField('重试间隔基数（毫秒）', {
      min: 500,
      max: 60000,
      step: 500,
      value: q.retryDelayMs ?? 4000,
      suffix: 'ms',
      hint: '每次重试按次数递增等待，避免连续冲击服务商接口。',
    });

    const saveBtn = btn('保存并发设置', 'primary', async () => {
      const nextQueue = {
        llmConcurrency: llm.get(),
        imageConcurrency: image.get(),
        maxAttempts: attempts.get(),
        retryDelayMs: delay.get(),
      };
      await saveSettings({ queue: nextQueue }, saveBtn);
    });

    const note = el(
      'div',
      { class: 'set-note' },
      el('span', { class: 'set-note-icon' }, icon('info', 16)),
      el(
        'div',
        { class: 'set-note-body' },
        el('div', {}, '提示词并发影响“写提示词 / 返修分析”的速度；生图并发受 API 限流影响，建议先按服务商 TPM / RPM 上限设置，再逐步提高。'),
        el('div', {}, '保存后立即生效，无需重启服务；正在运行的任务不会被打断。'),
      ),
    );

    const section = el(
      'section',
      { class: 'set-card', id: 'set-concurrency' },
      el(
        'div',
        { class: 'set-card-head' },
        el(
          'div',
          {},
          el('h2', { class: 'set-card-title' }, icon('layers', 16), '并发设置'),
          el('p', { class: 'set-card-desc' }, '双泳道各自独立并发：提示词泳道跑 llm 任务，生图泳道跑 image 任务。'),
        ),
      ),
      el('div', { class: 'set-card-body' }, note, el('div', { class: 'set-grid' }, llm.el, image.el, attempts.el, delay.el)),
      el('div', { class: 'set-card-foot' }, saveBtn, el('span', { class: 'set-foot-note' }, '改动只影响之后调度，已在跑的任务不受影响。')),
    );
    sectionRefs.concurrency = section;
    return section;
  }

  /* ================================================================ */
  /* 2. 通道管理                                                       */
  /* ================================================================ */

  const channelGroupRefs = {};

  function renderChannels() {
    const section = el(
      'section',
      { class: 'set-card', id: 'set-channels' },
      el(
        'div',
        { class: 'set-card-head' },
        el(
          'div',
          {},
          el('h2', { class: 'set-card-title' }, icon('settings', 16), '通道管理'),
          el('p', { class: 'set-card-desc' }, '提示词通道用于调用 LLM 写提示词 / 返修分析；生图通道用于实际出图。'),
        ),
      ),
      el(
        'div',
        { class: 'set-card-body' },
        renderKeyNote(),
        renderChannelGroup('llm'),
        renderChannelGroup('image'),
      ),
    );
    sectionRefs.channels = section;
    return section;
  }

  function renderKeyNote() {
    return el(
      'div',
      { class: 'set-note' },
      el('span', { class: 'set-note-icon' }, icon('lock', 16)),
      el(
        'div',
        { class: 'set-note-body' },
        el('div', {}, 'API Key 保存在服务器数据库中，浏览器端不会回显完整 Key（只显示前后几位，留空表示不修改）。'),
        el(
          'div',
          {},
          '新世界 API（',
          el('code', {}, 'api.novaeworld.top'),
          '）：生图通道 BaseURL 填 ',
          el('code', {}, 'https://api.novaeworld.top'),
          '、模型填 ',
          el('code', {}, 'gpt-image-1'),
          '；提示词通道 BaseURL 相同，模型填 ',
          el('code', {}, 'gpt-4o'),
          '。',
        ),
      ),
    );
  }

  function renderChannelGroup(kind) {
    const list = el('div', { class: 'set-channels' });
    const group = el(
      'div',
      {},
      el(
        'div',
        { class: 'set-group-head' },
        el('span', { class: 'set-group-title' }, kind === 'llm' ? icon('sparkles', 15) : icon('image', 15), LANE_LABEL[kind] || kind),
        el('span', { class: 'set-count' }, String(0)),
        el('div', { class: 'set-spacer', style: { flex: '1 1 auto' } }),
        btn('+ 新增通道', 'ghost', () => openCreateChannel(kind), `新增${LANE_LABEL[kind] || ''}`),
      ),
      list,
    );

    const countEl = group.querySelector('.set-count');

    function rebuild() {
      const items = state.channels.filter((c) => c.kind === kind);
      if (countEl) countEl.textContent = String(items.length);
      list.replaceChildren();
      if (!items.length) {
        list.appendChild(
          el('div', { class: 'set-empty' }, `还没有${LANE_LABEL[kind] || '通道'}，点上方「+ 新增通道」添加。`),
        );
        return;
      }
      for (const ch of items) list.appendChild(renderChannelCard(ch, kind, rebuild));
    }

    channelGroupRefs[kind] = rebuild;
    rebuild();
    return group;
  }

  /** 按 provider 是否必须 Key 来控制输入启用状态 */
  function providerOptions(kind) {
    const list = Array.isArray(state.providers?.[kind]) ? state.providers[kind] : [];
    if (list.length) return list;
    // 兜底：后端没给 providers 时至少能选到一个
    return kind === 'llm'
      ? [{ id: 'openai-chat', label: 'OpenAI 兼容', needKey: true }]
      : [{ id: 'openai-image', label: 'OpenAI 兼容', needKey: true }];
  }

  function providerNeedKey(kind, providerId) {
    const found = providerOptions(kind).find((p) => p.id === providerId);
    return found ? !!found.needKey : true;
  }

  function renderChannelCard(ch, kind, rebuildGroup) {
    const isDefault = !!ch.isDefault;
    const card = el('article', { class: `set-ch${isDefault ? ' is-default' : ''}` });

    /* --- 头部：名称 / 状态徽标 / 启用开关 --- */
    const enabledSwitch = el('input', {
      class: 'set-switch',
      type: 'checkbox',
      checked: !!ch.enabled,
      title: ch.enabled ? '已启用' : '已停用',
      'aria-label': '启用通道',
      onChange: async (ev) => {
        const next = !!ev.target.checked;
        enabledSwitch.disabled = true;
        try {
          const res = await api.patch(`/api/channels/${encodeURIComponent(ch.id)}`, { enabled: next });
          const updated = res?.channel || { ...ch, enabled: next };
          replaceChannel(updated);
          toast(next ? '通道已启用' : '通道已停用', 'success', 1800);
        } catch (err) {
          ev.target.checked = !next;
          toast(`更新失败：${err?.message || err}`, 'danger');
        } finally {
          enabledSwitch.disabled = false;
        }
      },
    });

    const head = el(
      'div',
      { class: 'set-ch-head' },
      el('span', { class: 'set-ch-name', title: ch.name || '未命名通道' }, ch.name || '未命名通道'),
      el(
        'div',
        { class: 'set-ch-meta' },
        isDefault ? badge('默认', 'info') : null,
        ch.enabled ? badge('已启用', 'success') : badge('已停用', 'default'),
        ch.hasKey ? badge('已配置 Key', 'default') : badge('未配置 Key', 'warn'),
      ),
      el('div', { class: 'set-spacer', style: { flex: '1 1 auto' } }),
      el('span', { class: 'set-row' }, el('span', { class: 'set-muted', style: { fontSize: '12px' } }, '启用'), enabledSwitch),
    );

    /* --- 表单 --- */
    const nameInput = el('input', { class: 'set-input', type: 'text', value: ch.name || '', placeholder: '例如：新世界 GPT-Image', maxLength: 60 });

    const providerSelect = el(
      'select',
      { class: 'set-select' },
      ...providerOptions(kind).map((p) =>
        el('option', { value: p.id, selected: p.id === ch.provider }, p.label || p.id),
      ),
    );

    const baseUrlInput = el('input', {
      class: 'set-input',
      type: 'url',
      value: ch.baseUrl || '',
      placeholder: 'https://api.novaeworld.top',
      spellcheck: 'false',
    });

    const keyInput = el('input', {
      class: 'set-input',
      type: 'password',
      value: '',
      autocomplete: 'new-password',
      placeholder: ch.hasKey ? `已配置 ${ch.keyPreview || ''}，留空表示不修改` : '粘贴 API Key',
    });

    const modelInput = el('input', {
      class: 'set-input',
      type: 'text',
      value: ch.model || '',
      placeholder: kind === 'llm' ? 'gpt-4o' : 'gpt-image-1',
      list: `set-models-${ch.id}`,
      spellcheck: 'false',
    });
    const modelList = el(
      'datalist',
      { id: `set-models-${ch.id}` },
      ...(Array.isArray(ch.models) ? ch.models : []).map((m) => el('option', { value: String(m) })),
    );

    /* provider 切换：mock 之类不需要 BaseURL / Key 时禁用对应输入 */
    function syncProviderState() {
      const needKey = providerNeedKey(kind, providerSelect.value);
      baseUrlInput.disabled = !needKey;
      keyInput.disabled = !needKey;
      if (!needKey) {
        baseUrlInput.placeholder = '该 provider 无需 BaseURL';
        keyInput.placeholder = '该 provider 无需 API Key';
      } else {
        baseUrlInput.placeholder = 'https://api.novaeworld.top';
        keyInput.placeholder = ch.hasKey ? `已配置 ${ch.keyPreview || ''}，留空表示不修改` : '粘贴 API Key';
      }
    }
    providerSelect.addEventListener('change', syncProviderState);
    syncProviderState();

    /* 默认通道单选 */
    const defaultRadio = el('input', {
      class: 'set-radio',
      type: 'radio',
      name: `set-default-${kind}`,
      checked: isDefault,
      onChange: () => setDefaultChannel(ch),
    });

    const formGrid = el(
      'div',
      { class: 'set-ch-body' },
      field('名称', nameInput, null, { tag: kind === 'llm' ? '提示词' : '生图' }),
      field('Provider', providerSelect, '决定用哪套协议调用。'),
      field('BaseURL', baseUrlInput, kind === 'image' ? '生图通常填 https://api.novaeworld.top' : '提示词通常填 https://api.novaeworld.top'),
      field('API Key', keyInput, ch.hasKey ? `当前：${ch.keyPreview || '已配置'}` : '尚未配置，无法调用。'),
      field(
        '模型名',
        el('div', {}, modelInput),
        '可直接输入，也可从已知模型里选；若填了新模型会自动记入候选。',
      ),
      field(
        '设为默认通道',
        el('label', { class: 'set-row', style: { height: '36px', cursor: 'pointer' } }, defaultRadio, el('span', { style: { fontSize: '12.5px', color: '#475569' } }, '新建任务默认使用此通道')),
        null,
      ),
      modelList,
    );

    /* --- 底部操作 --- */
    const resultBox = el('span', { class: 'set-ch-result' });

    const saveBtn = btn('保存', 'primary', async () => {
      const name = nameInput.value.trim();
      if (!name) {
        toast('通道名称不能为空', 'warn');
        nameInput.focus();
        return;
      }
      const payload = {
        name,
        provider: providerSelect.value,
        baseUrl: baseUrlInput.value.trim(),
        model: modelInput.value.trim(),
      };
      // 留空表示不修改 Key
      const key = keyInput.value.trim();
      if (key) payload.apiKey = key;

      // 输入了新模型则并入候选
      const model = payload.model;
      if (model && !(Array.isArray(ch.models) ? ch.models : []).includes(model)) {
        payload.models = [...(Array.isArray(ch.models) ? ch.models : []), model];
      }
      if (defaultRadio.checked && !isDefault) payload.isDefault = true;

      await saveChannel(ch, payload, saveBtn);
    });

    const testBtn = btn('测试连接', 'ghost', async () => {
      testBtn.disabled = true;
      const label = testBtn.textContent;
      testBtn.textContent = '测试中…';
      resultBox.replaceChildren(el('span', { class: 'set-muted' }, '正在连接…'));
      try {
        const res = await api.post(`/api/channels/${encodeURIComponent(ch.id)}/test`, {});
        if (destroyed) return;
        if (res?.ok) {
          const parts = [`连接成功`, `${Number(res.ms) || 0} ms`];
          if (res.model) parts.push(`模型 ${res.model}`);
          if (kind === 'llm' && typeof res.vision === 'boolean') {
            parts.push(res.vision ? '视觉识别 ✓' : '视觉识别未通过 ✗');
          }
          resultBox.replaceChildren(
            el('span', { class: 'set-ok' }, icon('check', 13), parts.join(' · ')),
            res.reply ? el('span', { class: 'set-muted' }, ` · 回复：${String(res.reply).slice(0, 60)}`) : null,
            res.visionDetail ? el('span', { class: res.vision ? 'set-ok' : 'set-bad', style: { display: 'block', marginTop: '4px' } }, `视觉探测：${String(res.visionDetail).slice(0, 240)}`) : null,
            );
          toast('通道连接正常', 'success');
        } else {
          resultBox.replaceChildren(el('span', { class: 'set-bad' }, icon('alert', 13), `连接失败：${res?.error || '未知错误'}`));
          toast('通道连接失败', 'danger');
        }
      } catch (err) {
        if (destroyed) return;
        resultBox.replaceChildren(el('span', { class: 'set-bad' }, icon('alert', 13), `连接失败：${err?.message || err}`));
        toast(`测试失败：${err?.message || err}`, 'danger');
      } finally {
        testBtn.disabled = false;
        testBtn.textContent = label;
      }
    });

    const defaultBtn = isDefault
      ? el('button', { class: 'set-btn set-btn--sm', type: 'button', disabled: true, title: '已经是默认通道' }, '已是默认')
      : btn('设为默认', 'ghost', () => setDefaultChannel(ch));

    const deleteBtn = btn('删除', 'danger', async () => {
      const ok = await confirmDialog({
        title: '删除通道',
        message: `确定删除「${ch.name || '未命名通道'}」吗？删除后使用该通道的任务会失败，且不可恢复。`,
        confirmText: '删除',
        cancelText: '取消',
        danger: true,
      });
      if (!ok) return;
      deleteBtn.disabled = true;
      try {
        await api.del(`/api/channels/${encodeURIComponent(ch.id)}`);
        state.channels = state.channels.filter((c) => c.id !== ch.id);
        toast('通道已删除', 'success');
        rebuildGroup();
      } catch (err) {
        toast(`删除失败：${err?.message || err}`, 'danger');
        deleteBtn.disabled = false;
      }
    });

    const foot = el(
      'div',
      { class: 'set-ch-foot' },
      saveBtn,
      testBtn,
      defaultBtn,
      deleteBtn,
      el('div', { class: 'set-spacer', style: { flex: '1 1 auto' } }),
      resultBox,
    );

    card.append(head, formGrid, foot);

    /* 局部更新工具 */
    function replaceChannel(updated) {
      const idx = state.channels.findIndex((c) => c.id === updated.id);
      if (idx >= 0) state.channels[idx] = { ...state.channels[idx], ...updated };
      // 默认通道互斥由服务端保证，本地同步一下
      if (updated.isDefault) {
        for (const c of state.channels) if (c.kind === updated.kind && c.id !== updated.id) c.isDefault = false;
      }
      rebuildGroup();
    }
    card.__replaceChannel = replaceChannel;
    card.__rebuild = rebuildGroup;

    return card;
  }

  async function saveChannel(ch, payload, trigger) {
    const label = trigger.textContent;
    trigger.disabled = true;
    trigger.textContent = '保存中…';
    try {
      const res = await api.patch(`/api/channels/${encodeURIComponent(ch.id)}`, payload);
      if (destroyed) return;
      const updated = res?.channel || { ...ch, ...payload, hasKey: ch.hasKey || !!payload.apiKey };
      toast('通道已保存', 'success');
      const rebuild = channelGroupRefs[ch.kind];
      const idx = state.channels.findIndex((c) => c.id === updated.id);
      if (idx >= 0) state.channels[idx] = { ...state.channels[idx], ...updated };
      if (updated.isDefault) {
        for (const c of state.channels) if (c.kind === updated.kind && c.id !== updated.id) c.isDefault = false;
      }
      if (rebuild) rebuild();
    } catch (err) {
      toast(`保存失败：${err?.message || err}`, 'danger');
    } finally {
      trigger.disabled = false;
      trigger.textContent = label;
    }
  }

  async function setDefaultChannel(ch) {
    if (ch.isDefault) return;
    try {
      const res = await api.patch(`/api/channels/${encodeURIComponent(ch.id)}`, { isDefault: true });
      if (destroyed) return;
      const updated = res?.channel || { ...ch, isDefault: true };
      for (const c of state.channels) if (c.kind === ch.kind) c.isDefault = c.id === ch.id;
      const idx = state.channels.findIndex((c) => c.id === ch.id);
      if (idx >= 0) state.channels[idx] = { ...state.channels[idx], ...updated };
      toast('已设为默认通道', 'success');
      const rebuild = channelGroupRefs[ch.kind];
      if (rebuild) rebuild();
    } catch (err) {
      toast(`设置失败：${err?.message || err}`, 'danger');
    }
  }

  /** 新增通道：弹窗表单 */
  function openCreateChannel(kind) {
    const nameInput = el('input', { class: 'set-input', type: 'text', placeholder: kind === 'llm' ? '例如：提示词 Agent' : '例如：新世界 GPT-Image', maxLength: 60 });
    const providerSelect = el(
      'select',
      { class: 'set-select' },
      ...providerOptions(kind).map((p) => el('option', { value: p.id }, p.label || p.id)),
    );
    const baseUrlInput = el('input', { class: 'set-input', type: 'url', placeholder: 'https://api.novaeworld.top', spellcheck: 'false' });
    const keyInput = el('input', { class: 'set-input', type: 'password', placeholder: '粘贴 API Key（可稍后填）', autocomplete: 'new-password' });
    const modelInput = el('input', {
      class: 'set-input',
      type: 'text',
      placeholder: kind === 'llm' ? 'gpt-4o' : 'gpt-image-1',
      spellcheck: 'false',
    });
    const defaultCheck = el('input', { class: 'set-radio', type: 'checkbox' });

    const content = el(
      'div',
      { class: 'set-grid' },
      field('名称', nameInput, '必填，用于在任务里区分通道。', { wide: true }),
      field('Provider', providerSelect),
      field('BaseURL', baseUrlInput),
      field('API Key', keyInput, '留空也可以先建好通道，之后再补。'),
      field('模型名', modelInput, kind === 'llm' ? '例如 gpt-4o' : '例如 gpt-image-1'),
      field('设为默认', el('label', { class: 'set-row', style: { height: '36px', cursor: 'pointer' } }, defaultCheck, el('span', { class: 'set-muted', style: { fontSize: '12.5px' } }, '创建后作为该类型默认通道')), null, { wide: true }),
    );

    const m = modal({
      title: `新增${LANE_LABEL[kind] || '通道'}`,
      content,
      width: 640,
      footer: el(
        'div',
        { class: 'set-row', style: { justifyContent: 'flex-end', width: '100%' } },
        btn('取消', 'ghost', () => m.close()),
        btn('创建通道', 'primary', async () => {
          const name = nameInput.value.trim();
          if (!name) {
            toast('通道名称不能为空', 'warn');
            nameInput.focus();
            return;
          }
          const payload = {
            name,
            kind,
            provider: providerSelect.value,
            baseUrl: baseUrlInput.value.trim(),
            apiKey: keyInput.value.trim(),
            model: modelInput.value.trim(),
            models: [],
            options: {},
          };
          const model = payload.model;
          if (model) payload.models = [model];
          if (defaultCheck.checked) payload.isDefault = true;

          try {
            const res = await api.post('/api/channels', payload);
            if (destroyed) return;
            if (res?.channel) state.channels.push(res.channel);
            if (payload.isDefault) {
              for (const c of state.channels) if (c.kind === kind && c.id !== res?.channel?.id) c.isDefault = false;
            }
            toast('通道已创建', 'success');
            m.close();
            const rebuild = channelGroupRefs[kind];
            if (rebuild) rebuild();
          } catch (err) {
            toast(`创建失败：${err?.message || err}`, 'danger');
          }
        }),
      ),
    });
  }

  /* ================================================================ */
  /* 3. 生成默认参数                                                   */
  /* ================================================================ */

  function renderGeneration() {
    const img = state.settings?.image || {};

    const sizeSelect = el(
      'select',
      { class: 'set-select' },
      ...SIZE_OPTIONS.map((o) => el('option', { value: o.value, selected: o.value === (img.size || '1024x1024') }, o.label)),
    );
    if (img.size && !SIZE_OPTIONS.some((o) => o.value === img.size)) {
      // 兼容后端已有自定义尺寸
      sizeSelect.appendChild(el('option', { value: img.size, selected: true }, `${img.size}（当前值）`));
      sizeSelect.value = img.size;
    }

    const perGen = rangeField('每次生成张数', {
      min: 1,
      max: 4,
      value: img.imagesPerGeneration ?? 1,
      hint: '单次生图任务的出图数量，数值越大耗时与费用越高。',
    });

    const saveBtn = btn('保存生成参数', 'primary', async () => {
      await saveSettings({ image: { size: sizeSelect.value, imagesPerGeneration: perGen.get() } }, saveBtn);
    });

    const section = el(
      'section',
      { class: 'set-card', id: 'set-generation' },
      el(
        'div',
        { class: 'set-card-head' },
        el(
          'div',
          {},
          el('h2', { class: 'set-card-title' }, icon('image', 16), '生成默认参数'),
          el('p', { class: 'set-card-desc' }, '新任务未单独指定时，使用这里的尺寸与张数。'),
        ),
      ),
      el('div', { class: 'set-card-body' }, el('div', { class: 'set-grid' }, field('默认尺寸', sizeSelect, '影响出图比例与清晰度。'), perGen.el)),
      el('div', { class: 'set-card-foot' }, saveBtn),
    );
    sectionRefs.generation = section;
    return section;
  }

  /* ================================================================ */
  /* 4. 账号                                                           */
  /* ================================================================ */

  function currentUser() {
    return ctx.user || selfStore?.user || null;
  }

  function renderAccount() {
    const user = currentUser();
    const name = user?.name || user?.username || '未登录';
    const initial = String(name).trim().slice(0, 1).toUpperCase() || 'U';

    /* --- 当前账号 --- */
    const accountCard = el(
      'div',
      {},
      el(
        'div',
        { class: 'set-account' },
        el('div', { class: 'set-avatar' }, initial),
        el(
          'div',
          { class: 'set-account-info' },
          el('span', { class: 'set-account-name' }, name),
          el(
            'span',
            { class: 'set-account-sub' },
            user ? `账号 ${user.username || '—'}` : '未获取到登录信息',
            user?.isAdmin ? ' · 管理员' : '',
            user?.createdAt ? ` · 注册于 ${fmt.date(user.createdAt)}` : '',
          ),
        ),
        user?.isAdmin ? badge('管理员', 'info') : null,
      ),
    );

    /* --- 修改密码 --- */
    const oldInput = el('input', { class: 'set-input', type: 'password', autocomplete: 'current-password', placeholder: '当前密码' });
    const newInput = el('input', { class: 'set-input', type: 'password', autocomplete: 'new-password', placeholder: '新密码（至少 6 位）' });
    const confirmInput = el('input', { class: 'set-input', type: 'password', autocomplete: 'new-password', placeholder: '再次输入新密码' });

    const submitPwd = btn('修改密码', 'primary', async () => {
      const oldPassword = oldInput.value;
      const newPassword = newInput.value;
      const confirmValue = confirmInput.value;

      if (!oldPassword) {
        toast('请输入当前密码', 'warn');
        oldInput.focus();
        return;
      }
      if (!newPassword || newPassword.length < 6) {
        toast('新密码至少 6 位', 'warn');
        newInput.focus();
        return;
      }
      if (newPassword !== confirmValue) {
        toast('两次输入的新密码不一致', 'warn');
        confirmInput.focus();
        return;
      }
      if (newPassword === oldPassword) {
        toast('新密码不能与原密码相同', 'warn');
        newInput.focus();
        return;
      }

      const label = submitPwd.textContent;
      submitPwd.disabled = true;
      submitPwd.textContent = '提交中…';
      try {
        await api.post('/api/auth/password', { oldPassword, newPassword });
        if (destroyed) return;
        toast('密码已修改，下次登录请使用新密码', 'success');
        oldInput.value = '';
        newInput.value = '';
        confirmInput.value = '';
      } catch (err) {
        toast(`修改失败：${err?.message || err}`, 'danger');
      } finally {
        submitPwd.disabled = false;
        submitPwd.textContent = label;
      }
    });

    const passwordBlock = el(
      'div',
      { class: 'set-card-body', style: { borderTop: '1px solid #eef2f7' } },
      el('h3', { class: 'set-card-title', style: { fontSize: '13.5px' } }, icon('lock', 15), '修改密码'),
      el(
        'div',
        { class: 'set-grid' },
        field('当前密码', oldInput),
        el('div'),
        field('新密码', newInput),
        field('确认新密码', confirmInput),
      ),
      el('div', { class: 'set-row' }, submitPwd),
    );

    /* --- 团队成员 --- */
    const membersBlock = el('div', { class: 'set-card-body', style: { borderTop: '1px solid #eef2f7', padding: '0' } },
      el('div', { style: { padding: '14px 16px 10px' } },
        el('h3', { class: 'set-card-title', style: { fontSize: '13.5px' } }, icon('user', 15), '团队成员'),
        el('p', { class: 'set-card-desc' }, '只读列表，账号由管理员在服务器端管理。'),
      ),
      renderMembers(),
    );

    /* --- 退出登录 --- */
    const logoutBlock = el(
      'div',
      { class: 'set-card-foot', style: { justifyContent: 'space-between' } },
      el('span', { class: 'set-foot-note' }, '退出后需要重新输入账号密码。'),
      btn('退出登录', 'danger', async () => {
        const ok = await confirmDialog({
          title: '退出登录',
          message: '确定要退出当前账号吗？',
          confirmText: '退出',
          cancelText: '取消',
          danger: true,
        });
        if (!ok) return;
        try {
          await api.logout();
        } catch {
          // 已过期也视为退出成功
        }
        try {
          if (selfStore && typeof selfStore.reset === 'function') selfStore.reset();
        } catch {
          /* ignore */
        }
        toast('已退出登录', 'success');
        navigate('#/login');
      }),
    );

    const section = el(
      'section',
      { class: 'set-card', id: 'set-account' },
      el(
        'div',
        { class: 'set-card-head' },
        el(
          'div',
          {},
          el('h2', { class: 'set-card-title' }, icon('user', 16), '账号'),
          el('p', { class: 'set-card-desc' }, '当前登录账号、密码与团队成员。'),
        ),
      ),
      el('div', { class: 'set-card-body' }, accountCard),
      passwordBlock,
      membersBlock,
      logoutBlock,
    );
    sectionRefs.account = section;
    return section;
  }

  function renderMembers() {
    if (state.usersError) {
      return el('div', { class: 'set-err', style: { padding: '16px' } }, `成员列表加载失败：${state.usersError}`);
    }
    if (!state.users.length) {
      return el('div', { class: 'set-muted', style: { padding: '0 16px 16px', fontSize: '12.5px' } }, '暂无成员');
    }
    const me = currentUser();
    const thead = el(
      'thead',
      {},
      el('tr', {}, el('th', {}, '账号'), el('th', {}, '姓名'), el('th', {}, '角色'), el('th', {}, '最后登录')),
    );
    const tbody = el('tbody');
    for (const u of state.users) {
      const isSelf = me && (u.id === me.id || u.username === me.username);
      tbody.appendChild(
        el(
          'tr',
          { class: isSelf ? 'set-self' : '' },
          el('td', { class: 'set-mono' }, u.username || '—', isSelf ? el('span', { class: 'set-muted' }, '（我）') : null),
          el('td', {}, u.name || '—'),
          el('td', {}, u.isAdmin ? badge('管理员', 'info') : badge('成员', 'default')),
          el('td', { class: 'set-muted' }, u.lastLoginAt ? fmt.relative(u.lastLoginAt) : '从未登录'),
        ),
      );
    }
    return el('div', { style: { overflowX: 'auto' } }, el('table', { class: 'set-members' }, thead, tbody));
  }

  /* ================================================================ */
  /* 设置保存                                                          */
  /* ================================================================ */

  async function saveSettings(patch, trigger) {
    const label = trigger.textContent;
    trigger.disabled = true;
    trigger.textContent = '保存中…';
    try {
      const res = await api.patch('/api/settings', { settings: patch });
      if (destroyed) return;
      if (res?.settings) {
        state.settings = res.settings;
        // 同步给外壳（顶栏等可能读它）
        try {
          if (selfStore && typeof selfStore.set === 'function') selfStore.set({ settings: res.settings });
        } catch {
          /* ignore */
        }
      }
      toast('设置已保存并即时生效', 'success');
    } catch (err) {
      toast(`保存失败：${err?.message || err}`, 'danger');
    } finally {
      trigger.disabled = false;
      trigger.textContent = label;
    }
  }

  /* ---------------- 启动 ---------------- */
  renderLoading();
  load({ silent: true });

  /* ---------------- 销毁 ---------------- */
  return {
    destroy() {
      if (destroyed) return;
      destroyed = true;
      for (const key of Object.keys(channelGroupRefs)) delete channelGroupRefs[key];
      if (root.parentNode) root.parentNode.removeChild(root);
    },
  };
}
