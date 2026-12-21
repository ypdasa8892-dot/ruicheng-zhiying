/**
 * 应用外壳：路由 + 布局 + 登录页 + 侧边导航 + 顶栏
 * ------------------------------------------------------------------
 *
 * 页面模块接口约定（pages/*.js 由其他人实现，务必按此签名）：
 *
 *   // 每个页面模块导出 default function mount(container, ctx)
 *   // container: HTMLElement，路由切换时会被清空
 *   // ctx: { params, user, navigate(hash), api, ui, store }
 *   // 返回可选 { destroy() }，路由离开时调用
 *   export default function mount(container, ctx) {
 *     container.appendChild(...);
 *     return { destroy() { /* 清理定时器 / 事件监听 *\/ } };
 *   }
 *
 * 页面模块按需动态 import，加载失败时显示占位错误块，不让页面白屏。
 */

import { api, onUnauthorized, onStreamState } from './api.js';
import { store } from './store.js';
import * as ui from './ui.js';
// 全局动效增强（自带 prefers-reduced-motion 降级）
import './motion.js';

const { el, icon, toast, modal, confirmDialog, clear } = ui;

/* ==================================================================== */
/* 一、路由表                                                            */
/* ==================================================================== */

/**
 * 路由表
 * path 支持 :param 形式的路径参数，例如 '/skus/:id'
 * mount(container, params) 由本文件统一包装后适配页面模块签名。
 */
const routes = [
  {
    path: '/workbench',
    title: '工作台',
    crumbs: [],
    page: 'workbench',
  },
  {
    path: '/tasks',
    title: '任务列表',
    crumbs: ['工作台'],
    page: 'tasks',
  },
  {
    path: '/skus',
    title: 'SKU 管理',
    crumbs: [],
    page: 'skus',
  },
  {
    path: '/skus/:id',
    title: 'SKU 详情',
    crumbs: [{ label: 'SKU 管理', hash: '#/skus' }],
    page: 'skus',
  },
  {
    path: '/refs',
    title: '参考图库',
    crumbs: [],
    page: 'refs',
  },
  {
    path: '/refs/:id',
    title: '套系详情',
    crumbs: [{ label: '参考图库', hash: '#/refs' }],
    page: 'refs',
  },
  {
    // 总产出库：汇总全部生成图，支持点赞/倒赞评分与按评分、时间筛选
    path: '/outputs',
    title: '总产出库',
    crumbs: [],
    page: 'outputs',
  },
  {
    path: '/settings',
    title: '通道设置',
    crumbs: [],
    page: 'settings',
    adminOnly: true,
  },
  {
    path: '/accounts',
    title: '账号管理',
    crumbs: [],
    page: 'accounts',
    adminOnly: true,
  },
];

const DEFAULT_ROUTE = '/workbench';

/**
 * 导航项（侧边栏）；adminOnly 的项只有管理员可见
 *
 * 顺序按日常使用频率与业务闭环排列：
 *   工作台（生产）→ 总产出库（验收成果）→ SKU 管理 / 参考图库（素材输入）
 *   → 任务列表（底层监控，低频，放在最后）
 * 任务列表原本紧随工作台，但它只是队列/失败诊断工具，
 * 生产时更多是看产出而不是盯队列，因此下移到常规分组末尾。
 */
const NAV_ITEMS = [
  { hash: '#/workbench', label: '工作台', icon: 'grid', match: ['/workbench'] },
  // 总产出库：所有成员可用；图标用 layers 与参考图库的 images 区分，避免混淆
  { hash: '#/outputs', label: '总产出库', icon: 'layers', match: ['/outputs'] },
  { hash: '#/skus', label: 'SKU 管理', icon: 'box', match: ['/skus'] },
  { hash: '#/refs', label: '参考图库', icon: 'images', match: ['/refs'] },
  { hash: '#/tasks', label: '任务列表', icon: 'list', match: ['/tasks'] },
  { hash: '#/accounts', label: '账号管理', icon: 'user', match: ['/accounts'], adminOnly: true, group: 'admin' },
  { hash: '#/settings', label: '通道设置', icon: 'settings', match: ['/settings'], adminOnly: true, group: 'admin' },
];

/* ==================================================================== */
/* 二、运行时状态                                                        */
/* ==================================================================== */

const state = {
  user: null,
  route: null,       // 当前匹配的路由定义
  params: {},
  pageInstance: null, // 页面模块返回的 { destroy() }
  mounted: false,    // 主框架是否已渲染
  loadToken: 0,      // 路由切换令牌，防止慢请求覆盖新页面
  unsubs: [],        // 外壳内的订阅清理函数
  collapsed: false,  // 侧边栏折叠状态
};

/** DOM 引用（主框架渲染后填充） */
const dom = {
  app: null,
  shell: null,
  sidebar: null,
  navList: null,
  statusBlock: null,
  topTitle: null,
  topCrumbs: null,
  badgeWrap: null,
  channelsDot: null,
  userBtn: null,
  view: null,
};

const LS_LAST_USER = 'studio.lastUser';
const LS_SIDEBAR = 'studio.sidebarCollapsed';

/* ==================================================================== */
/* 三、路由解析                                                          */
/* ==================================================================== */

/** 把 hash 规范成 /path 形式（去掉 # 与查询串） */
function normalizeHash(hash) {
  let h = String(hash || '').trim();
  if (!h) return DEFAULT_ROUTE;
  if (h.startsWith('#')) h = h.slice(1);
  if (!h.startsWith('/')) h = `/${h}`;
  // 去掉查询串（本应用路由不用查询参数，但页面会用它传 id）
  const q = h.indexOf('?');
  if (q >= 0) h = h.slice(0, q);
  if (h.length > 1 && h.endsWith('/')) h = h.slice(0, -1);
  return h || DEFAULT_ROUTE;
}

/**
 * 拆解当前 hash：路径 + 查询参数
 * 页面模块可以用 hash 查询串传参，例如 #/workbench?project=prj_xxx，
 * 这里解析后会合并进 ctx.params（路径参数优先）。
 */
function parseHash() {
  const raw = String(location.hash || '').replace(/^#/, '');
  const qIndex = raw.indexOf('?');
  const pathPart = qIndex >= 0 ? raw.slice(0, qIndex) : raw;
  const queryPart = qIndex >= 0 ? raw.slice(qIndex + 1) : '';
  const query = {};
  if (queryPart) {
    try {
      for (const [k, v] of new URLSearchParams(queryPart)) query[k] = v;
    } catch {
      /* 忽略非法查询串 */
    }
  }
  return { path: normalizeHash(pathPart), query };
}

/** 读取当前 hash 对应的路径 */
function currentPath() {
  return normalizeHash(location.hash);
}

/**
 * 匹配路由
 * @param {string} path
 * @returns {{ route, params } | null}
 */
function matchRoute(path) {
  const segs = path.split('/').filter(Boolean);
  for (const route of routes) {
    const rSegs = route.path.split('/').filter(Boolean);
    if (rSegs.length !== segs.length) continue;
    const params = {};
    let ok = true;
    for (let i = 0; i < rSegs.length; i++) {
      const rs = rSegs[i];
      if (rs.startsWith(':')) {
        params[rs.slice(1)] = decodeURIComponent(segs[i]);
      } else if (rs !== segs[i]) {
        ok = false;
        break;
      }
    }
    if (ok) return { route, params };
  }
  return null;
}

/** 编程式导航 */
export function navigate(hash) {
  const target = String(hash || '').trim();
  const next = target.startsWith('#') ? target : `#${target.startsWith('/') ? target : `/${target}`}`;
  if (location.hash === next) {
    // hash 相同不会触发 hashchange，手动重渲染
    renderRoute();
    return;
  }
  location.hash = next;
}

/**
 * 只更新查询串（页面内切换子选中项，例如 ?project=xxx）
 * 与当前路径相同时不会触发 hashchange，直接重渲染。
 */
export function navigateQuery(patch = {}) {
  const { path, query } = parseHash();
  const merged = { ...query };
  for (const [k, v] of Object.entries(patch || {})) {
    if (v === null || v === undefined || v === '') delete merged[k];
    else merged[k] = String(v);
  }
  const qs = new URLSearchParams(merged).toString();
  location.hash = `#${path}${qs ? `?${qs}` : ''}`;
}

/* ==================================================================== */
/* 四、页面模块加载                                                      */
/* ==================================================================== */

/** 占位错误块：页面模块缺失 / 加载失败 / 渲染失败 */
function renderPageError(container, { page, error }) {
  clear(container);
  // 后端对不存在的静态文件会走 SPA 回退返回 index.html，
  // 所以「模块缺失」通常表现为 MIME 校验失败，而不是 404，这里一并识别。
  const isModuleMissing =
    /Failed to fetch dynamically imported module|Cannot find module|Importing a module script failed|Expected a JavaScript|MIME type of "text\/html"|404/i.test(
      String(error?.message || ''),
    );
  const detail = String(error?.message || error || '未知错误');

  const block = el(
    'div',
    { class: 'page-error' },
    el('div', { class: 'page-error-icon' }, icon('alert', 26)),
    el('div', { class: 'page-error-title', text: '页面加载失败' }),
    el('div', {
      class: 'page-error-desc',
      text: isModuleMissing
        ? `找不到页面模块 js/pages/${page}.js，或该模块加载出错。请联系开发者确认文件是否已就位。`
        : '该页面渲染时发生错误，可以重试或切换到其它页面。',
    }),
    el('div', { class: 'page-error-detail', text: detail }),
    el(
      'div',
      { class: 'page-error-actions' },
      el(
        'button',
        // 必须 bust：模块加载失败的结果被浏览器缓存，直接重试不会重新请求
        { class: 'btn btn-primary', type: 'button', onClick: () => renderRoute(true, true) },
        icon('refresh', 16),
        el('span', { text: '重新加载' }),
      ),
      el(
        'button',
        { class: 'btn btn-ghost', type: 'button', onClick: () => navigate('#/workbench') },
        el('span', { text: '回到工作台' }),
      ),
    ),
  );

  // 包在 .route-view 里，保持与正常页面一致的内边距、最大宽度与淡入
  const wrap = el('div', { class: 'route-view' }, block);
  container.appendChild(wrap);
  requestAnimationFrame(() => wrap.classList.add('is-ready'));
}

/**
 * 卸载当前页面实例
 */
function destroyPage() {
  const inst = state.pageInstance;
  state.pageInstance = null;
  if (inst && typeof inst.destroy === 'function') {
    try {
      inst.destroy();
    } catch (err) {
      console.error('[app] 页面 destroy 异常', err);
    }
  }
}

/**
 * 页面模块缓存破坏标记
 * ES Module 的失败结果会被浏览器模块地图永久缓存，
 * 同一个 URL 再次 import 会立刻失败。所以「重新加载」时必须换个 URL。
 */
const moduleBust = new Map();

/**
 * 渲染当前路由对应的页面
 * @param {boolean} [force] 强制重渲染
 * @param {boolean} [bust]  是否给模块 URL 加时间戳绕开失败缓存
 */
async function renderRoute(force = false, bust = false) {
  if (!dom.view) return;

  const { path, query } = parseHash();
  const matched = matchRoute(path);

  // 未匹配：回到默认路由
  if (!matched) {
    if (path !== DEFAULT_ROUTE) {
      location.replace(`#${DEFAULT_ROUTE}`);
      return;
    }
    return;
  }

  const { route } = matched;

  // 管理员专属页面：非管理员直接挡回工作台
  if (route.adminOnly && !state.user?.isAdmin) {
    toast('该页面仅管理员可访问', 'warn');
    if (path !== DEFAULT_ROUTE) {
      location.replace(`#${DEFAULT_ROUTE}`);
      return;
    }
  }

  // 路径参数与查询参数合并（路径参数优先），页面用 ctx.params 统一读取
  const params = { ...query, ...matched.params };
  state.route = route;
  state.params = params;

  // 同一页面模块内切换（列表 → 详情）也允许重渲染；靠 token 丢弃过期结果
  const token = ++state.loadToken;

  // 顶栏标题与面包屑
  updateTopbar(route, params);

  // 侧边导航高亮
  updateNavActive(path);

  // 卸载上一页
  destroyPage();

  // 清空视图容器
  const container = el('div', { class: 'route-view' });
  clear(dom.view);
  dom.view.appendChild(container);

  // 动态 import 页面模块；bust 时加查询串绕过失败缓存
  if (bust) moduleBust.set(route.page, `?v=${Date.now()}`);
  const suffix = moduleBust.get(route.page) || '';

  let mod;
  try {
    mod = await import(`./pages/${route.page}.js${suffix}`);
  } catch (err) {
    console.error(`[app] 加载页面模块失败：pages/${route.page}.js`, err);
    if (token !== state.loadToken) return;
    if (!dom.view) return;
    renderPageError(dom.view, { page: route.page, error: err, bust });
    return;
  }

  if (token !== state.loadToken) return; // 期间已切到别的路由
  if (!dom.view.contains(container)) return;

  const mountFn = mod.default;
  if (typeof mountFn !== 'function') {
    renderPageError(dom.view, {
      page: route.page,
      error: new Error(`页面模块 pages/${route.page}.js 没有导出 default mount 函数`),
    });
    return;
  }

  // 组装 ctx 并调用页面模块
  const ctx = {
    params,
    user: state.user,
    navigate,
    api,
    ui,
    store,
  };

  try {
    const inst = await mountFn(container, ctx);
    if (token !== state.loadToken) {
      // 页面在 await 期间路由已切走，立即销毁，避免泄漏
      if (inst && typeof inst.destroy === 'function') {
        try {
          inst.destroy();
        } catch (err) {
          console.error('[app] 过期页面 destroy 异常', err);
        }
      }
      return;
    }
    state.pageInstance = inst && typeof inst.destroy === 'function' ? inst : null;
  } catch (err) {
    console.error(`[app] 页面渲染失败：pages/${route.page}.js`, err);
    renderPageError(dom.view, { page: route.page, error: err });
  }

  // 首屏淡入
  requestAnimationFrame(() => container.classList.add('is-ready'));
}

/* ==================================================================== */
/* 五、顶栏                                                              */
/* ==================================================================== */

function updateTopbar(route, params) {
  if (!dom.topTitle) return;
  dom.topTitle.textContent = route.title;
  document.title = `${route.title} · 睿成智盈`;

  // 面包屑
  clear(dom.topCrumbs);
  const crumbs = Array.isArray(route.crumbs) ? route.crumbs : [];
  crumbs.forEach((c) => {
    // 兼容两种写法：字符串（纯文本）或 { label, hash }
    const label = typeof c === 'string' ? c : c?.label;
    const hash = typeof c === 'string' ? '' : c?.hash;
    if (!label) return;
    const node = hash
      ? el('a', { class: 'crumb-link', href: hash, text: label })
      : el('span', { class: 'crumb-item', text: label });
    dom.topCrumbs.appendChild(node);
    dom.topCrumbs.appendChild(el('span', { class: 'crumb-sep', text: '/' }));
  });
  // 详情页补一个短 id，便于确认在看哪一条
  const idParam = params?.id;
  if (idParam) {
    dom.topCrumbs.appendChild(el('span', { class: 'crumb-current', text: `#${String(idParam).slice(-6)}` }));
  } else if (crumbs.length) {
    // 只有父级时，把当前页名补上
    dom.topCrumbs.appendChild(el('span', { class: 'crumb-current', text: route.title }));
  }
  const hasCrumbs = crumbs.length > 0 || !!idParam;
  dom.topCrumbs.classList.toggle('is-empty', !hasCrumbs);
  if (!hasCrumbs) dom.topCrumbs.textContent = '';
}

/* ==================================================================== */
/* 六、侧边导航                                                          */
/* ==================================================================== */

/** 按当前用户角色显示/隐藏管理员专属导航项与分组标题 */
function applyNavRole() {
  if (!dom.navList) return;
  const isAdmin = !!state.user?.isAdmin;
  for (const node of dom.navList.querySelectorAll('[data-admin-only="1"]')) {
    node.style.display = isAdmin ? '' : 'none';
  }
}

function updateNavActive(path) {
  if (!dom.navList) return;
  for (const item of NAV_ITEMS) {
    const key = item.match[0];
    const active = path === key || path.startsWith(`${key}/`);
    item.el?.classList.toggle('is-active', active);
    if (item.el) {
      if (active) item.el.setAttribute('aria-current', 'page');
      else item.el.removeAttribute('aria-current');
    }
  }
}
/** 折叠状态应用 */
function applySidebarState({ persist = true } = {}) {
  const narrow = window.innerWidth < 900;
  // 窄屏下强制折叠，但不写入偏好，否则下次用桌面打开也会是折叠态
  const collapsed = narrow ? true : state.collapsed;
  dom.shell?.classList.toggle('is-collapsed', collapsed);
  document.documentElement.style.setProperty('--sidebar-w', collapsed ? '68px' : '220px');
  if (persist && !narrow) {
    try {
      localStorage.setItem(LS_SIDEBAR, collapsed ? '1' : '0');
    } catch {
      /* 忽略隐私模式下的写入失败 */
    }
  }
}

function toggleSidebar() {
  state.collapsed = !dom.shell?.classList.contains('is-collapsed');
  applySidebarState();
}

/* ==================================================================== */
/* 七、队列状态（SSE 驱动）                                              */
/* ==================================================================== */

/** 顶栏队列徽标 */
function renderQueueBadge() {
  if (!dom.badgeWrap) return;
  const q = store.queue || {};
  const llm = q.llm || { queued: 0, running: 0 };
  const image = q.image || { queued: 0, running: 0 };
  const totalQueued = (llm.queued || 0) + (image.queued || 0);
  const totalRunning = (llm.running || 0) + (image.running || 0);
  const busy = totalQueued + totalRunning > 0;

  clear(dom.badgeWrap);
  const b = el(
    'button',
    {
      class: `queue-badge ${busy ? 'is-busy' : ''}`.trim(),
      type: 'button',
      title: busy
        ? `提示词：排队 ${llm.queued} / 运行 ${llm.running}　生图：排队 ${image.queued} / 运行 ${image.running}`
        : '队列空闲',
      onClick: () => navigate('#/tasks'),
    },
    el('span', { class: `queue-badge-dot ${totalRunning > 0 ? 'is-running' : ''}`.trim() }),
    el('span', { class: 'queue-badge-text', text: busy ? `队列 ${totalQueued + totalRunning}` : '队列空闲' }),
    busy
      ? el(
          'span',
          { class: 'queue-badge-detail', text: `运行 ${totalRunning} · 排队 ${totalQueued}` },
        )
      : null,
  );
  dom.badgeWrap.appendChild(b);
}

/** 侧栏运行状态区块 */
function renderStatusBlock() {
  if (!dom.statusBlock) return;
  const q = store.queue || {};
  clear(dom.statusBlock);

  const lanes = [
    { key: 'llm', label: '提示词泳道' },
    { key: 'image', label: '生图泳道' },
  ];

  const rows = lanes.map((lane) => {
    const data = q[lane.key] || { queued: 0, running: 0 };
    const active = (data.running || 0) > 0 || (data.queued || 0) > 0;
    return el(
      'div',
      { class: `lane ${active ? 'is-active' : ''}`.trim(), title: `${lane.label}：运行 ${data.running} / 排队 ${data.queued}` },
      el('span', { class: 'lane-name', text: lane.label }),
      el(
        'span',
        { class: 'lane-nums' },
        el('span', { class: 'lane-num lane-num--run', text: String(data.running || 0) }),
        el('span', { class: 'lane-slash', text: '/' }),
        el('span', { class: 'lane-num lane-num--queue', text: String(data.queued || 0) }),
      ),
    );
  });

  dom.statusBlock.appendChild(
    el(
      'div',
      { class: 'status-block' },
      el(
        'div',
        { class: 'status-head' },
        el('span', { class: 'status-title', text: '运行状态' }),
        el('span', { class: 'status-hint', text: '运行 / 排队' }),
      ),
      el('div', { class: 'lane-list' }, rows),
    ),
  );
}

/** 通道状态点（绿=有 key 可用，灰=未配置） */
function renderChannels() {
  if (!dom.channelsDot) return;
  const ch = store.channels || { llm: false, image: false };
  const ok = !!ch.llm && !!ch.image;
  const some = !!ch.llm || !!ch.image;
  const tone = ok ? 'ok' : some ? 'warn' : 'off';

  dom.channelsDot.className = `channels-dot is-${tone}`;
  dom.channelsDot.title = ok
    ? '提示词与生图通道均已配置'
    : some
      ? `通道未配齐：提示词${ch.llm ? '可用' : '未配置'}，生图${ch.image ? '可用' : '未配置'}`
      : '还未配置任何通道，请到「设置 → 通道管理」填写 API Key';

  const label = dom.channelsDot.querySelector('.channels-dot-label');
  if (label) label.textContent = ok ? '通道就绪' : some ? '通道未配齐' : '通道未配置';
  dom.channelsDot.setAttribute('aria-label', dom.channelsDot.title);
}

/**
 * 拉取通道可用性
 * 用 /api/settings（含 channels + hasKey）判断；失败时静默降级为灰点。
 */
async function refreshChannels() {
  try {
    const data = await api.get('/api/settings');
    const list = Array.isArray(data?.channels) ? data.channels : [];
    const pick = (kind) =>
      list.find((c) => c.kind === kind && c.isDefault && c.enabled) ||
      list.find((c) => c.kind === kind && c.enabled) ||
      null;
    const llm = pick('llm');
    const image = pick('image');
    const usable = (c) => !!c && (c.hasKey || c.provider === 'mock');
    store.set({ channels: { llm: usable(llm), image: usable(image) }, settings: data?.settings || null });
  } catch (err) {
    // 401 已由 api 层广播处理；其它错误保持灰点
    if (err.status !== 401) console.warn('[app] 读取通道状态失败', err?.message);
  }
}

/* ==================================================================== */
/* 八、主框架渲染                                                        */
/* ==================================================================== */

function buildSidebar() {
  // 导航项
  dom.navList = el('nav', { class: 'nav-list', 'aria-label': '主导航' });
  let adminDividerAdded = false;
  for (const item of NAV_ITEMS) {
    // 管理员专属项先建好 DOM，但默认隐藏；登录后按 isAdmin 显示
    if (item.group === 'admin' && !adminDividerAdded) {
      dom.navList.appendChild(el('div', { class: 'nav-divider', dataset: { adminOnly: '1' } },
        el('span', { text: '管理员' })));
      adminDividerAdded = true;
    }
    const link = el(
      'a',
      {
        class: 'nav-item',
        href: item.hash,
        title: item.label,
        dataset: { hash: item.hash, adminOnly: item.adminOnly ? '1' : '0' },
        onClick: (e) => {
          // 让浏览器正常改 hash；这里只负责窄屏时收起
          if (window.innerWidth < 900) dom.shell?.classList.add('is-collapsed');
          if (location.hash === item.hash) {
            e.preventDefault();
            renderRoute();
          }
        },
      },
      el('span', { class: 'nav-icon' }, icon(item.icon, 19)),
      el('span', { class: 'nav-label', text: item.label }),
    );
    item.el = link;
    dom.navList.appendChild(link);
  }

  // 运行状态区块
  dom.statusBlock = el('div', { class: 'side-status' });

  const brand = el(
    'a',
    { class: 'brand', href: '#/workbench', title: '睿成智盈' },
    el('span', { class: 'brand-mark', 'aria-hidden': 'true' },
      // 直接使用设计原图（已去背转透明），并用 2 倍图保证高分屏清晰
      el('img', {
        src: '/img/logo-256.png',
        srcset: '/img/logo-128.png 1x, /img/logo-256.png 2x',
        alt: '',
        width: 30,
        height: 30,
        draggable: 'false',
      })),
    el('span', { class: 'brand-text' }, el('span', { class: 'brand-title', text: '睿成智盈' })),
  );

  const collapseBtn = el(
    'button',
    {
      class: 'side-toggle',
      type: 'button',
      title: '折叠 / 展开侧边栏',
      'aria-label': '折叠或展开侧边栏',
      onClick: toggleSidebar,
    },
    icon('columns', 17),
  );

  const sidebar = el(
    'aside',
    { class: 'sidebar', 'aria-label': '侧边栏' },
    el('div', { class: 'sidebar-top' }, brand, collapseBtn),
    dom.navList,
    dom.statusBlock,
    el('div', { class: 'sidebar-foot' }, buildUserCard()),
  );

  dom.sidebar = sidebar;
  return sidebar;
}

/** 侧栏底部：当前登录用户 + 菜单 */
function buildUserCard() {
  const u = state.user || { name: '未登录', username: '' };
  const initial = String(u.name || u.username || '?').trim().slice(0, 1).toUpperCase();

  const menu = el('div', { class: 'user-menu', role: 'menu', hidden: true });

  const avatar = el('span', { class: 'avatar', text: initial, 'aria-hidden': 'true' });
  const btn = el(
    'button',
    {
      class: 'user-btn',
      type: 'button',
      title: `${u.name || ''}（${u.username || ''}）`,
      'aria-haspopup': 'menu',
      'aria-expanded': 'false',
      onClick: (e) => {
        e.stopPropagation();
        const open = menu.hidden;
        closeAllMenus();
        if (open) openUserMenu(menu, btn);
      },
    },
    avatar,
    el(
      'span',
      { class: 'user-meta' },
      el('span', { class: 'user-name', text: u.name || u.username || '未登录' }),
      el('span', { class: 'user-sub', text: u.isAdmin ? '管理员' : '成员' }),
    ),
    el('span', { class: 'user-caret' }, icon('chevronUp', 15)),
  );

  dom.userBtn = btn;

  menu.appendChild(
    el(
      'button',
      {
        class: 'menu-item',
        type: 'button',
        role: 'menuitem',
        onClick: () => {
          closeAllMenus();
          openPasswordDialog();
        },
      },
      icon('lock', 16),
      el('span', { text: '修改密码' }),
    ),
  );
  menu.appendChild(
    el(
      'button',
      {
        class: 'menu-item menu-item--danger',
        type: 'button',
        role: 'menuitem',
        onClick: () => {
          closeAllMenus();
          doLogout();
        },
      },
      icon('logout', 16),
      el('span', { text: '退出登录' }),
    ),
  );

  return el('div', { class: 'user-card' }, menu, btn);
}

/** 打开用户菜单（挂在 body 上避免被侧栏裁剪） */
function openUserMenu(menu, btn) {
  const rect = btn.getBoundingClientRect();
  menu.hidden = false;
  menu.classList.add('is-floating');
  document.body.appendChild(menu);
  menu.style.left = `${Math.round(rect.left)}px`;
  menu.style.bottom = `${Math.round(window.innerHeight - rect.top + 6)}px`;
  btn.setAttribute('aria-expanded', 'true');

  requestAnimationFrame(() => menu.classList.add('is-open'));

  // 用捕获阶段监听，任何点击都先关掉
  setTimeout(() => document.addEventListener('click', closeAllMenus, true), 0);
  document.addEventListener('keydown', onMenuKeydown, true);
  window.addEventListener('resize', closeAllMenus, { once: true });
  window.addEventListener('scroll', closeAllMenus, { once: true, capture: true });
}

function closeAllMenus() {
  document.removeEventListener('click', closeAllMenus, true);
  document.removeEventListener('keydown', onMenuKeydown, true);
  document.querySelectorAll('.user-menu.is-floating').forEach((m) => m.remove());
  document.querySelectorAll('.user-btn[aria-expanded="true"]').forEach((b) => b.setAttribute('aria-expanded', 'false'));
}

function onMenuKeydown(e) {
  if (e.key === 'Escape') closeAllMenus();
}

function buildTopbar() {
  dom.topTitle = el('h1', { class: 'top-title', text: '工作台' });
  dom.topCrumbs = el('div', { class: 'top-crumbs' });

  dom.badgeWrap = el('div', { class: 'top-queue' });

  const dotLabel = el('span', { class: 'channels-dot-label', text: '通道' });
  dom.channelsDot = el(
    'button',
    {
      class: 'channels-dot is-off',
      type: 'button',
      title: '通道状态',
      'aria-label': '通道状态',
      onClick: () => navigate('#/settings'),
    },
    el('span', { class: 'channels-dot-dot', 'aria-hidden': 'true' }),
    dotLabel,
  );

  const collapseBtn = el(
    'button',
    {
      class: 'top-icon-btn top-menu-btn',
      type: 'button',
      title: '折叠 / 展开侧边栏',
      'aria-label': '折叠或展开侧边栏',
      onClick: toggleSidebar,
    },
    icon('menu', 18),
  );

  const userWrap = el(
    'div',
    { class: 'top-user' },
    el(
      'button',
      {
        class: 'top-icon-btn',
        type: 'button',
        title: '修改密码',
        'aria-label': '修改密码',
        onClick: () => openPasswordDialog(),
      },
      icon('lock', 17),
    ),
    el(
      'button',
      {
        class: 'top-icon-btn',
        type: 'button',
        title: '退出登录',
        'aria-label': '退出登录',
        onClick: () => doLogout(),
      },
      icon('logout', 17),
    ),
    el(
      'button',
      {
        class: 'top-user-btn',
        type: 'button',
        title: `${state.user?.name || ''}`,
        'aria-label': '当前用户',
        onClick: () => openPasswordDialog(),
      },
      el('span', {
        class: 'avatar avatar--sm',
        text: String(state.user?.name || state.user?.username || '?').slice(0, 1).toUpperCase(),
      }),
      el('span', { class: 'top-user-name', text: state.user?.name || state.user?.username || '' }),
    ),
  );

  const topbar = el(
    'header',
    { class: 'topbar' },
    collapseBtn,
    el('div', { class: 'top-heading' }, dom.topTitle, dom.topCrumbs),
    el('div', { class: 'top-actions' }, dom.badgeWrap, dom.channelsDot, el('span', { class: 'top-divider' }), userWrap),
  );

  return topbar;
}

function renderShell() {
  const app = document.getElementById('app');
  dom.app = app;
  clear(app);

  dom.view = el('main', { class: 'view', id: 'view', tabindex: '-1' });

  const main = el('div', { class: 'main' }, buildTopbar(), dom.view);
  const sidebar = buildSidebar();

  dom.shell = el('div', { class: 'app-shell' }, sidebar, main);
  app.appendChild(dom.shell);

  // 恢复折叠状态（桌面偏好；窄屏由 applySidebarState 强制折叠且不回写）
  try {
    state.collapsed = localStorage.getItem(LS_SIDEBAR) === '1';
  } catch {
    state.collapsed = false;
  }
  applySidebarState({ persist: false });

  renderQueueBadge();
  renderStatusBlock();
  renderChannels();

  state.mounted = true;
}

/* ==================================================================== */
/* 九、登录页                                                            */
/* ==================================================================== */

function readLastUser() {
  try {
    return localStorage.getItem(LS_LAST_USER) || '';
  } catch {
    return '';
  }
}

function saveLastUser(username) {
  try {
    if (username) localStorage.setItem(LS_LAST_USER, username);
    else localStorage.removeItem(LS_LAST_USER);
  } catch {
    /* ignore */
  }
}

function renderLogin(prefillUser = '') {
  // 登录页不需要侧边栏与顶栏
  destroyPage();
  closeAllMenus();
  state.mounted = false;
  const app = document.getElementById('app');
  dom.app = app;
  clear(app);
  document.title = '登录 · 睿成智盈';

  const lastUser = prefillUser || readLastUser();

  const userInput = el('input', {
    class: 'input login-input',
    id: 'login-username',
    name: 'username',
    type: 'text',
    autocomplete: 'username',
    placeholder: '请输入账号',
    value: lastUser,
    required: true,
    spellcheck: false,
  });

  const passInput = el('input', {
    class: 'input login-input',
    id: 'login-password',
    name: 'password',
    type: 'password',
    autocomplete: 'current-password',
    placeholder: '请输入密码',
    required: true,
  });

  const errorBox = el('div', { class: 'login-error', role: 'alert', hidden: true });
  const submitBtn = el(
    'button',
    { class: 'btn btn-primary btn-block login-submit', type: 'submit' },
    el('span', { class: 'login-submit-text', text: '登录' }),
  );

  let submitting = false;
  function setError(msg) {
    if (!msg) {
      errorBox.hidden = true;
      errorBox.textContent = '';
      return;
    }
    errorBox.hidden = false;
    errorBox.textContent = msg;
  }

  function setBusy(busy) {
    submitting = busy;
    submitBtn.disabled = busy;
    userInput.disabled = busy;
    passInput.disabled = busy;
    clear(submitBtn);
    if (busy) submitBtn.appendChild(el('span', { class: 'btn-spinner', 'aria-hidden': 'true' }));
    submitBtn.appendChild(el('span', { class: 'login-submit-text', text: busy ? '登录中…' : '登录' }));
  }

  const form = el(
    'form',
    {
      class: 'login-form',
      novalidate: true,
      onSubmit: async (e) => {
        e.preventDefault();
        if (submitting) return;
        const username = String(userInput.value || '').trim();
        const password = String(passInput.value || '');
        if (!username) {
          setError('请输入账号');
          userInput.focus();
          return;
        }
        if (!password) {
          setError('请输入密码');
          passInput.focus();
          return;
        }
        setError('');
        setBusy(true);
        try {
          const data = await api.login(username, password);
          saveLastUser(username);
          await startApp(data?.user || null);
        } catch (err) {
          setBusy(false);
          setError(err?.message || '登录失败，请稍后重试');
          passInput.select();
        }
      },
    },
    el(
      'div',
      { class: 'field' },
      el('label', { class: 'label', for: 'login-username', text: '账号' }),
      userInput,
    ),
    el(
      'div',
      { class: 'field' },
      el('label', { class: 'label', for: 'login-password', text: '密码' }),
      passInput,
    ),
    errorBox,
    submitBtn,
  );

  const card = el(
    'div',
    { class: 'login-card' },
    el(
      'div',
      { class: 'login-head' },
      el('div', { class: 'login-mark', 'aria-hidden': 'true' }, icon('image', 24)),
      el('h1', { class: 'login-title', text: '睿成智盈' }),
      el('p', { class: 'login-desc', text: '鞋款替换图流水线 · 团队协作版' }),
    ),
    form,
    el('p', {
      class: 'login-note',
      text: '首次部署默认账号 admin / admin123，登录后请立即修改密码',
    }),
  );

  app.appendChild(el('div', { class: 'login-page' }, card));

  // 已有账号时直接聚焦密码框，体验更快
  setTimeout(() => {
    if (lastUser) passInput.focus();
    else userInput.focus();
  }, 60);
}

/* ==================================================================== */
/* 十、账号操作                                                          */
/* ==================================================================== */

function openPasswordDialog() {
  const oldInput = el('input', {
    class: 'input',
    type: 'password',
    autocomplete: 'current-password',
    placeholder: '请输入当前密码',
  });
  const newInput = el('input', {
    class: 'input',
    type: 'password',
    autocomplete: 'new-password',
    placeholder: '至少 6 位',
  });
  const confirmInput = el('input', {
    class: 'input',
    type: 'password',
    autocomplete: 'new-password',
    placeholder: '再次输入新密码',
  });
  const errorBox = el('div', { class: 'form-error', role: 'alert', hidden: true });

  const submitBtn = el('button', { class: 'btn btn-primary', type: 'button' }, el('span', { text: '确认修改' }));
  const cancelBtn = el('button', { class: 'btn btn-ghost', type: 'button' }, el('span', { text: '取消' }));

  const content = el(
    'div',
    { class: 'stack' },
    el('div', { class: 'field' }, el('label', { class: 'label', text: '当前密码' }), oldInput),
    el('div', { class: 'field' }, el('label', { class: 'label', text: '新密码' }), newInput),
    el('div', { class: 'field' }, el('label', { class: 'label', text: '确认新密码' }), confirmInput),
    errorBox,
    el('div', { class: 'hint', text: '修改后当前登录状态保持有效，其它设备需要重新登录。' }),
  );

  const footer = el('div', { class: 'row row--end' }, cancelBtn, submitBtn);

  const m = modal({ title: '修改密码', content, footer, width: 460 });

  cancelBtn.addEventListener('click', () => m.close());

  let busy = false;
  async function submit() {
    if (busy) return;
    const oldPwd = String(oldInput.value || '');
    const newPwd = String(newInput.value || '');
    const again = String(confirmInput.value || '');

    errorBox.hidden = true;
    if (!oldPwd) return showError('请输入当前密码');
    if (newPwd.length < 6) return showError('新密码至少 6 位');
    if (newPwd !== again) return showError('两次输入的新密码不一致');
    if (newPwd === oldPwd) return showError('新密码不能与当前密码相同');

    busy = true;
    submitBtn.disabled = true;
    cancelBtn.disabled = true;
    clear(submitBtn);
    submitBtn.appendChild(el('span', { class: 'btn-spinner', 'aria-hidden': 'true' }));
    submitBtn.appendChild(el('span', { text: '提交中…' }));

    try {
      await api.changePassword(oldPwd, newPwd);
      m.close();
      toast('密码已更新', 'success');
    } catch (err) {
      busy = false;
      submitBtn.disabled = false;
      cancelBtn.disabled = false;
      clear(submitBtn);
      submitBtn.appendChild(el('span', { text: '确认修改' }));
      showError(err?.message || '修改失败，请稍后重试');
    }
  }

  function showError(msg) {
    errorBox.hidden = false;
    errorBox.textContent = msg;
  }

  submitBtn.addEventListener('click', submit);
  confirmInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') submit();
  });
  setTimeout(() => oldInput.focus(), 80);
}

async function doLogout() {
  const ok = await confirmDialog({
    title: '退出登录',
    message: '退出后需要重新输入账号密码，正在运行的后台任务不受影响。',
    confirmText: '退出登录',
  });
  if (!ok) return;
  try {
    await api.logout();
  } catch (err) {
    console.warn('[app] 退出登录请求失败', err?.message);
  }
  teardownSession();
  toast('已退出登录', 'success');
  renderLogin();
}

/** 清理会话相关的订阅与页面实例 */
function teardownSession() {
  destroyPage();
  for (const un of state.unsubs) {
    try {
      un();
    } catch {
      /* ignore */
    }
  }
  state.unsubs = [];
  store.reset();
  state.user = null;
}

/* ==================================================================== */
/* 十一、启动与订阅                                                      */
/* ==================================================================== */

/**
 * 登录成功后启动主框架
 * @param {object|null} user
 */
async function startApp(user) {
  if (user) {
    state.user = user;
    store.set({ user });
  }
  closeAllMenus();
  renderShell();
  applyNavRole();
  wireShellSubscriptions();
  api.connectEvents();
  refreshChannels();

  // 没有 hash 时补默认路由，保证刷新后停在同一页
  if (!location.hash) {
    location.replace(`#${DEFAULT_ROUTE}`);
  } else {
    await renderRoute(true);
  }
}

/** 外壳级订阅：只绑定一次 */
function wireShellSubscriptions() {
  for (const un of state.unsubs) {
    try {
      un();
    } catch {
      /* ignore */
    }
  }
  state.unsubs = [];

  // 队列计数：SSE 实时更新，同时写入 store
  state.unsubs.push(
    api.onQueue((counts) => {
      store.setQueue(counts);
    }),
  );

  // 首次拉一次队列状态，避免 SSE 尚未握手时显示 0
  api
    .get('/api/queue/status')
    .then((data) => store.setQueue(data?.counts))
    .catch((err) => {
      if (err.status !== 401) console.warn('[app] 读取队列状态失败', err?.message);
    });

  // store 变化驱动 UI
  state.unsubs.push(
    store.subscribe((_s, patch) => {
      if ('queue' in patch) {
        renderQueueBadge();
        renderStatusBlock();
      }
      if ('channels' in patch) renderChannels();
    }),
  );

  // 任务完成/失败时给个轻提示（仅在有界面时）
  state.unsubs.push(
    api.onJob((job) => {
      if (job?.state === 'failed') {
        toast(`任务失败：${job.type || job.id}${job.message ? ` · ${job.message}` : ''}`, 'danger', 4000);
      }
    }),
  );

  // SSE 断连提示（仅在恢复失败较久时）
  let reconnectNotice = null;
  state.unsubs.push(
    onStreamState((s) => {
      if (s === 'reconnecting') {
        if (!reconnectNotice) {
          reconnectNotice = setTimeout(() => {
            toast('实时连接已断开，正在重连…', 'warn', 2600);
          }, 4000);
        }
      } else {
        if (reconnectNotice) {
          clearTimeout(reconnectNotice);
          reconnectNotice = null;
        }
      }
    }),
  );
}

/** 应用入口 */
async function boot() {
  dom.app = document.getElementById('app');

  // 会话失效（401）时统一回到登录页
  onUnauthorized(() => {
    if (!state.user) return;
    teardownSession();
    api.disconnectEvents();
    toast('登录已过期，请重新登录', 'warn', 3600);
    renderLogin();
  });

  // 键盘：Alt+1..9 快速切换常规导航（不含管理员专属项，顺序与侧栏一致）
  document.addEventListener('keydown', (e) => {
    if (!e.altKey || e.metaKey || e.ctrlKey) return;
    const idx = Number(e.key) - 1;
    const quickNav = NAV_ITEMS.filter((it) => !it.adminOnly);
    if (idx >= 0 && idx < quickNav.length && state.mounted) {
      e.preventDefault();
      navigate(quickNav[idx].hash);
    }
  });

  // 路由变化
  window.addEventListener('hashchange', () => {
    if (!state.mounted) return;
    closeAllMenus();
    renderRoute();
  });

  // 视口变化时重算侧栏折叠
  let resizeTimer = null;
  window.addEventListener('resize', () => {
    if (resizeTimer) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (state.mounted) applySidebarState();
    }, 120);
  });

  // 恢复登录态
  try {
    const data = await api.me();
    if (data?.user) {
      await startApp(data.user);
      if (data.settings) store.set({ settings: data.settings });
    } else {
      renderLogin();
    }
  } catch (err) {
    if (err.status === 401) {
      renderLogin();
    } else {
      // 服务不可用：给出可重试的错误页，而不是白屏
      const app = document.getElementById('app');
      clear(app);
      app.appendChild(
        el(
          'div',
          { class: 'login-page' },
          el(
            'div',
            { class: 'login-card' },
            el(
              'div',
              { class: 'login-head' },
              el('div', { class: 'login-mark login-mark--error', 'aria-hidden': 'true' }, icon('alert', 24)),
              el('h1', { class: 'login-title', text: '无法连接服务' }),
              el('p', { class: 'login-desc', text: err?.message || '请确认后端服务已启动' }),
            ),
            el(
              'button',
              { class: 'btn btn-primary btn-block', type: 'button', onClick: () => location.reload() },
              el('span', { text: '重新连接' }),
            ),
          ),
        ),
      );
    }
  } finally {
    // 移除首屏遮罩
    const bootEl = document.getElementById('boot');
    if (bootEl) {
      bootEl.classList.add('is-done');
      setTimeout(() => bootEl.remove(), 240);
    }
  }
}

boot();
