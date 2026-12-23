/**
 * 通用 UI 组件与工具函数
 * ------------------------------------------------------------------
 * 全部返回原生 DOM，不返回 HTML 字符串（除 el 的 attrs.html 逃生用法）。
 * 所有组件自带 class（.ui-* 或通用语义类），样式在 css/app.css 里统一维护，
 * 页面模块可直接复用这些类名，视觉自动和外壳一致。
 */

/* ==================================================================== */
/* 一、DOM 构造器                                                        */
/* ==================================================================== */

const SKIP_ATTR = new Set(['null', 'undefined', 'false']);

/**
 * 轻量 DOM 构造器
 *
 *   el('div', { class:'card', style:{ padding:'16px' }, dataset:{ id:1 },
 *               onClick: fn, text:'标题' }, '文本', childNode, cond && node)
 *
 * 支持的特殊 attrs：
 *   class / className / classList(数组) / style(对象或字符串) / dataset /
 *   attrs|attr(对象) / text / html|innerHTML / ref(函数) / on*(函数)
 * children 支持字符串、数字、Node、数组（递归展平）、以及 null/undefined/false（忽略）。
 *
 * @param {string} tag
 * @param {object} [attrs]
 * @param {...any} children
 * @returns {HTMLElement|SVGElement}
 */
export function el(tag, attrs, ...children) {
  // 允许 el('div', child1, child2) 这种省略 attrs 的写法
  if (isChildLike(attrs)) {
    children.unshift(attrs);
    attrs = null;
  }

  const node = createNode(tag);
  if (attrs && typeof attrs === 'object') applyAttrs(node, attrs);
  appendChildren(node, children);
  return node;
}

/** 判断某值是否应该被当作 children 而不是 attrs */
function isChildLike(v) {
  return (
    v === null ||
    v === undefined ||
    v === false ||
    v === true ||
    typeof v === 'string' ||
    typeof v === 'number' ||
    Array.isArray(v) ||
    v instanceof Node
  );
}

/* ==================================================================== */
/* 缩略图（/thumb/）支持                                                 */
/* ==================================================================== */
/*
 * 目标：列表/卡片里的 <img> 自动改用服务端缩略图，减少流量；
 *       但大图查看、返修标注、下载导出必须始终用原图，否则会糊。
 *
 * 安全策略（重要）：
 *   当前后端**还没有 /thumb/ 路由**，直接改写 src 会让所有图片 404。
 *   因此默认 mode='auto' + enabled=false —— 先用原图渲染，绝不破坏页面；
 *   探测到服务端确实支持 /thumb/ 后，后续渲染才切到缩略图。
 *
 * 约定：
 *   - el('img',{src:'/files/x.png'})            → 可能被换成 /thumb/x.png（仅在已启用时）
 *   - el('img',{class:'ui-lb-img', src:...})    → 永不替换（看图器大图）
 *   - el('img',{src:'/files/x.png','data-original':'/files/x.png'}) → 永不替换
 *   - 被替换的元素一定会带上 data-original=<原图地址>，随时可取回原图
 *   - src 以 /thumb/ 开头或非 /files/ 的地址原样保留
 */

const thumbState = {
  mode: 'auto', // 'auto' | 'on' | 'off'
  enabled: false, // 实际是否启用（auto 模式下由探测结果决定）
  probing: false,
  failures: 0,
  sample: '', // 探测用的样本原图地址
  probeStarted: false,
};

/** 把 /files/xxx 转成 /thumb/xxx；非本地图片原样返回 */
export function toThumbUrl(url) {
  if (!url || typeof url !== 'string') return url;
  if (url.startsWith('/thumb/')) return url;
  if (!url.startsWith('/files/')) return url;
  return `/thumb/${url.slice('/files/'.length)}`;
}

/** 当前是否启用缩略图 */
export function thumbsEnabled() {
  return thumbState.enabled;
}

/**
 * 配置缩略图策略
 * @param {object} opts
 * @param {'auto'|'on'|'off'} [opts.mode='auto'] auto=探测到支持才启用；on=强制启用；off=关闭
 * @param {string} [opts.sample] 探测用的原图地址（/files/...），auto 模式下建议提供
 */
export function configureThumbs({ mode, sample } = {}) {
  if (mode) thumbState.mode = mode;
  if (sample) thumbState.sample = sample;
  if (thumbState.mode === 'off') {
    thumbState.enabled = false;
    return;
  }
  if (thumbState.mode === 'on') {
    thumbState.enabled = true;
    return;
  }
  // auto：等探测结果
  if (!thumbState.probeStarted) probeThumbs();
}

/** 探测服务端是否支持 /thumb/；失败也不影响页面（继续用原图） */
function probeThumbs() {
  if (thumbState.probeStarted) return;
  // on 模式视为用户已明确保证服务端支持，无需探测
  if (thumbState.mode === 'on') {
    thumbState.enabled = true;
    return;
  }
  if (thumbState.mode === 'off' || !thumbState.sample) {
    thumbState.enabled = false;
    return;
  }
  thumbState.probeStarted = true;
  thumbState.probing = true;
  const probe = new Image();
  const url = toThumbUrl(thumbState.sample);
  if (url === thumbState.sample) {
    // 样本无法转换，不启用
    thumbState.probing = false;
    return;
  }
  probe.onload = () => {
    thumbState.probing = false;
    // 有些服务端会对未知路径回退成 HTML，此时 naturalWidth 为 0，不启用
    thumbState.enabled = probe.naturalWidth > 0;
    if (thumbState.enabled) markThumbReady();
  };
  probe.onerror = () => {
    thumbState.probing = false;
    thumbState.enabled = false;
    thumbState.mode = 'off';
  };
  probe.src = url;
}

/** 启用后把已渲染的原图替换成缩略图（渐进增强，失败自动回落） */
function markThumbReady() {
  document.documentElement.dataset.thumbs = 'on';
}

/**
 * 决定某个 <img> 的最终 src
 * @returns {{ src: string, original: string|null }}
 */
function resolveImageSrc(node, attrs) {
  const raw = attrs.src;
  if (typeof raw !== 'string' || !raw) return { src: raw, original: null };

  const cls = String(attrs.class || attrs.className || '');
  const hasOriginal = attrs['data-original'] !== undefined && attrs['data-original'] !== null;

  // 看图器大图 / 明确要求原图 → 不替换
  if (cls.includes('ui-lb-img') || hasOriginal) return { src: raw, original: null };
  if (!thumbState.enabled) return { src: raw, original: null };

  const thumb = toThumbUrl(raw);
  if (thumb === raw) return { src: raw, original: null };
  return { src: thumb, original: raw };
}

/**
 * 给已替换成缩略图的 <img> 挂失败回落：
 * 缩略图 404 / 解码失败时自动换回原图，不让页面出现裂图。
 */
function attachThumbFallback(node) {
  node.addEventListener(
    'error',
    () => {
      const original = node.dataset.original;
      if (!original) return;
      // 只回落一次，避免死循环
      node.removeAttribute('data-original');
      node.src = original;
      thumbState.failures += 1;
      // 连续失败说明服务端其实不支持，整体关掉，避免逐个 404 刷屏
      if (thumbState.failures >= 3) {
        thumbState.enabled = false;
        thumbState.mode = 'off';
        document.documentElement.dataset.thumbs = 'off';
      }
    },
    { once: true },
  );
}

/** 创建节点，支持 svg 命名空间 */
function createNode(tag) {
  const name = String(tag || 'div');
  const lower = name.toLowerCase();
  if (lower === 'svg' || SVG_TAGS.has(lower)) {
    return document.createElementNS('http://www.w3.org/2000/svg', name);
  }
  return document.createElement(name);
}

const SVG_TAGS = new Set([
  'path', 'circle', 'rect', 'line', 'polyline', 'polygon', 'g', 'ellipse',
  'defs', 'use', 'text', 'tspan', 'lineargradient', 'clippath',
]);

/** 把 attrs 铺到节点上 */
function applyAttrs(node, attrs) {
  const isSvg = node.namespaceURI === 'http://www.w3.org/2000/svg';
  const classes = [];
  const styles = [];
  const dataAttrs = {};
  const extraAttrs = {};
  let textContent = null;
  let htmlContent = null;

  // <img> 的 src 统一走缩略图解析（看图器大图 / data-original 会保留原图）
  const isImg = !isSvg && String(node.tagName).toLowerCase() === 'img';
  const imgSrc =
    isImg && typeof attrs.src === 'string' && attrs.src ? resolveImageSrc(node, attrs) : null;

  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) {
      // 布尔属性给 false 时要显式关掉（如 disabled）
      if (typeof value === 'boolean' && key in node) {
        try {
          node[key] = false;
        } catch {
          /* ignore */
        }
      }
      continue;
    }

    switch (key) {
      case 'class':
      case 'className':
        classes.push(String(value));
        break;
      case 'classList':
        if (Array.isArray(value)) classes.push(value.filter(Boolean).join(' '));
        else classes.push(String(value));
        break;
      case 'style':
        styles.push(value);
        break;
      case 'dataset':
        Object.assign(dataAttrs, value);
        break;
      case 'attrs':
      case 'attr':
        Object.assign(extraAttrs, value);
        break;
      case 'text':
      case 'textContent':
        textContent = String(value);
        break;
      case 'html':
      case 'innerHTML':
      case 'raw':
        htmlContent = String(value);
        break;
      case 'ref':
        if (typeof value === 'function') value(node);
        break;
      default:
        if (/^on[A-Za-z]/.test(key) && typeof value === 'function') {
          node.addEventListener(key.slice(2).toLowerCase(), value);
        } else if (key === 'value' || key === 'checked' || key === 'disabled' || key === 'selected') {
          node[key] = value;
        } else if (key === 'src' && imgSrc) {
          // 缩略图替换：记录原图地址，失败时能回落
          node.setAttribute('src', imgSrc.src);
          if (imgSrc.original) {
            node.dataset.original = imgSrc.original;
            attachThumbFallback(node);
          }
        } else if (key in node && !isSvg && typeof value !== 'object') {
          // 元素自带属性（type / title / id / href / src …）直接赋值更可靠
          try {
            node[key] = value;
          } catch {
            node.setAttribute(key, String(value));
          }
        } else {
          extraAttrs[key] = value;
        }
        break;
    }
  }

  const classStr = classes.join(' ').trim();
  if (classStr) {
    if (isSvg) node.setAttribute('class', classStr);
    else node.className = classStr;
  }

  for (const style of styles) applyStyle(node, style);
  for (const [k, v] of Object.entries(dataAttrs)) {
    if (v === undefined || v === null) continue;
    node.dataset[camelFromKebab(k)] = String(v);
  }
  for (const [k, v] of Object.entries(extraAttrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'value' && 'value' in node) {
      node.value = v;
      continue;
    }
    node.setAttribute(k, v === true ? '' : String(v));
  }

  if (htmlContent !== null) node.innerHTML = htmlContent;
  else if (textContent !== null) node.textContent = textContent;
}

/** 驼峰/中划线互转，dataset 用 */
function camelFromKebab(s) {
  return String(s).replace(/[-_]+([a-zA-Z0-9])/g, (_, c) => c.toUpperCase());
}

/** 应用 style（对象或字符串） */
function applyStyle(node, style) {
  if (!style) return;
  if (typeof style === 'string') {
    node.style.cssText += style;
    return;
  }
  if (typeof style === 'object') {
    for (const [prop, value] of Object.entries(style)) {
      if (value === undefined || value === null) continue;
      const cssProp = prop.startsWith('--') ? prop : prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
      node.style.setProperty(cssProp, String(value));
    }
  }
}

/** 追加 children（递归展平，忽略假值） */
function appendChildren(node, children) {
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false || child === true) continue;
    if (child instanceof Node) node.appendChild(child);
    else if (Array.isArray(child)) appendChildren(node, child);
    else node.appendChild(document.createTextNode(String(child)));
  }
}

/**
 * 模板标签函数（可选能力，结构复杂时用 el 更好）
 *   html`<div class="card"><p>hi</p></div>` → 单根返回该 Element，多根返回 DocumentFragment
 * 插值里的 Node 会被原位搬运，其它值按文本插入。
 */
export function html(strings, ...values) {
  const holder = document.createElement('div');
  let src = '';
  strings.forEach((str, i) => {
    src += str;
    if (i < values.length) {
      const v = values[i];
      if (v instanceof Node) {
        const token = `__ui_node_${i}__`;
        src += `<span data-ui-slot="${i}"></span>`;
        holder.dataset[`slot${i}`] = token;
        NODE_SLOTS.set(i, v);
      } else if (Array.isArray(v)) {
        const frag = document.createDocumentFragment();
        appendChildren(frag, [v]);
        const wrap = el('span', {});
        wrap.appendChild(frag);
        NODE_SLOTS.set(i, wrap);
        src += `<span data-ui-slot="${i}"></span>`;
      } else if (v === null || v === undefined || v === false) {
        src += '';
      } else {
        src += escapeHtml(String(v));
      }
    }
  });
  holder.innerHTML = src;

  // 把 Node 占位换回真节点
  holder.querySelectorAll('[data-ui-slot]').forEach((slot) => {
    const idx = Number(slot.getAttribute('data-ui-slot'));
    const real = NODE_SLOTS.get(idx);
    if (real) {
      slot.replaceWith(real);
      NODE_SLOTS.delete(idx);
    } else {
      slot.remove();
    }
  });

  const kids = Array.from(holder.childNodes);
  if (kids.length === 1 && kids[0] instanceof HTMLElement) {
    const only = kids[0];
    only.remove();
    return only;
  }
  const frag = document.createDocumentFragment();
  for (const k of kids) frag.appendChild(k);
  return frag;
}

/** html 标签函数插值用的临时节点槽 */
const NODE_SLOTS = new Map();

/** HTML 转义 */
export function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** 清空节点的所有子元素 */
export function clear(node) {
  while (node && node.firstChild) node.removeChild(node.firstChild);
  return node;
}

/** 挂载：先清空再接内容 */
export function mount(container, ...content) {
  clear(container);
  appendChildren(container, content);
  return container;
}

/* ==================================================================== */
/* 二、图标（内联 SVG，无外链、无图标字体）                                */
/* ==================================================================== */

/** 图标路径表：24×24 线性图标，stroke 风格 */
const ICON_PATHS = {
  grid: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
  list: 'M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01',
  box: 'M21 8l-9-5-9 5 9 5 9-5zM3 8v8l9 5 9-5V8M12 13v8',
  images: 'M4 5h11v11H4zM9 20h11V9M7 12l2.5-2.5L13 13M12.5 8.5h.01',
  settings: 'M12 15a3 3 0 100-6 3 3 0 000 6zM19.4 15a1.7 1.7 0 00.34 1.87l.06.06a2 2 0 11-2.83 2.83l-.06-.06a1.7 1.7 0 00-1.87-.34 1.7 1.7 0 00-1 1.56V21a2 2 0 11-4 0v-.1a1.7 1.7 0 00-1.1-1.56 1.7 1.7 0 00-1.87.34l-.06.06a2 2 0 11-2.83-2.83l.06-.06a1.7 1.7 0 00.34-1.87 1.7 1.7 0 00-1.56-1H3a2 2 0 110-4h.1a1.7 1.7 0 001.56-1.1 1.7 1.7 0 00-.34-1.87l-.06-.06a2 2 0 112.83-2.83l.06.06a1.7 1.7 0 001.87.34H9a1.7 1.7 0 001-1.56V3a2 2 0 114 0v.1a1.7 1.7 0 001 1.56 1.7 1.7 0 001.87-.34l.06-.06a2 2 0 112.83 2.83l-.06.06a1.7 1.7 0 00-.34 1.87V9a1.7 1.7 0 001.56 1H21a2 2 0 110 4h-.1a1.7 1.7 0 00-1.56 1z',
  plus: 'M12 5v14M5 12h14',
  upload: 'M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4M7 9l5-5 5 5M12 4v12',
  download: 'M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4M7 10l5 5 5-5M12 15V3',
  trash: 'M3 6h18M8 6V4h8v2M19 6l-1 14a2 2 0 01-2 2H8a2 2 0 01-2-2L5 6M10 11v6M14 11v6',
  close: 'M18 6L6 18M6 6l12 12',
  chevronLeft: 'M15 18l-6-6 6-6',
  chevronRight: 'M9 18l6-6-6-6',
  chevronDown: 'M6 9l6 6 6-6',
  chevronUp: 'M6 15l6-6 6 6',
  refresh: 'M21 12a9 9 0 11-3-6.7M21 4v5h-5',
  search: 'M11 19a8 8 0 100-16 8 8 0 000 16zM21 21l-4.3-4.3',
  check: 'M20 6L9 17l-5-5',
  alert: 'M12 9v4M12 17h.01M10.3 3.9L2.4 18a2 2 0 001.7 3h15.8a2 2 0 001.7-3L13.7 3.9a2 2 0 00-3.4 0z',
  info: 'M12 22a10 10 0 100-20 10 10 0 000 20zM12 16v-4M12 8h.01',
  user: 'M20 21v-2a4 4 0 00-4-4H8a4 4 0 00-4 4v2M12 11a4 4 0 100-8 4 4 0 000 8z',
  logout: 'M9 21H5a2 2 0 01-2-2V5a2 2 0 012-2h4M16 17l5-5-5-5M21 12H9',
  lock: 'M5 11h14v10H5zM8 11V7a4 4 0 118 0v4',
  zoomIn: 'M11 19a8 8 0 100-16 8 8 0 000 16zM21 21l-4.3-4.3M11 8v6M8 11h6',
  zoomOut: 'M11 19a8 8 0 100-16 8 8 0 000 16zM21 21l-4.3-4.3M8 11h6',
  maximize: 'M8 3H5a2 2 0 00-2 2v3M16 3h3a2 2 0 012 2v3M16 21h3a2 2 0 002-2v-3M8 21H5a2 2 0 01-2-2v-3',
  drag: 'M9 5h.01M15 5h.01M9 12h.01M15 12h.01M9 19h.01M15 19h.01',
  folder: 'M22 19a2 2 0 01-2 2H4a2 2 0 01-2-2V5a2 2 0 012-2h5l2 3h9a2 2 0 012 2z',
  image: 'M3 5h18v14H3zM8.5 11a1.5 1.5 0 100-3 1.5 1.5 0 000 3zM21 15l-5-5-9 9',
  sparkles: 'M12 3l1.8 4.7L18.5 9.5 13.8 11.3 12 16l-1.8-4.7L5.5 9.5l4.7-1.8zM18.5 15.5l.9 2.1 2.1.9-2.1.9-.9 2.1-.9-2.1-2.1-.9 2.1-.9z',
  play: 'M6 4l14 8-14 8z',
  clock: 'M12 22a10 10 0 100-20 10 10 0 000 20zM12 6v6l4 2',
  loader: 'M12 3v4M12 17v4M5.6 5.6l2.8 2.8M15.6 15.6l2.8 2.8M3 12h4M17 12h4M5.6 18.4l2.8-2.8M15.6 8.4l2.8-2.8',
  edit: 'M12 20h9M16.5 3.5a2.1 2.1 0 013 3L7 19l-4 1 1-4z',
  copy: 'M9 9h10v12H9zM5 15H3V3h12v2',
  filter: 'M4 5h16l-6.5 7.5V20l-3-1.5v-6z',
  menu: 'M4 6h16M4 12h16M4 18h16',
  columns: 'M4 4h7v16H4zM13 4h7v16h-7z',
  layers: 'M12 3l9 5-9 5-9-5zM3 13l9 5 9-5M3 17l9 5 9-5',
  eye: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7zM12 15a3 3 0 100-6 3 3 0 000 6z',
  arrowLeft: 'M19 12H5M12 19l-7-7 7-7',
  arrowRight: 'M5 12h14M12 5l7 7-7 7',
  minus: 'M5 12h14',
  /* 产出评分与筛选（v2 总产出库用） */
  thumbsUp:
    'M14 9V5a3 3 0 00-3-3l-4 9v11h11.3a2 2 0 002-1.7l1.4-9a2 2 0 00-2-2.3zM7 22H4a2 2 0 01-2-2v-7a2 2 0 012-2h3',
  thumbsDown:
    'M10 15v4a3 3 0 003 3l4-9V2H5.7a2 2 0 00-2 1.7l-1.4 9a2 2 0 002 2.3zM17 2h3a2 2 0 012 2v7a2 2 0 01-2 2h-3',
  calendar: 'M3 8h18M7 3v4M17 3v4M5 5h14a2 2 0 012 2v12a2 2 0 01-2 2H5a2 2 0 01-2-2V7a2 2 0 012-2z',
  star: 'M12 3l2.9 5.9 6.5.9-4.7 4.6 1.1 6.5-5.8-3-5.8 3 1.1-6.5-4.7-4.6 6.5-.9z',
  file: 'M14 3H6a2 2 0 00-2 2v14a2 2 0 002 2h12a2 2 0 002-2V9zM14 3v6h6',
};

/**
 * 生成内联 SVG 图标
 * @param {string} name ICON_PATHS 里的名字
 * @param {number} [size=20]
 * @returns {SVGElement}
 */
export function icon(name, size = 20) {
  const d = ICON_PATHS[name] || ICON_PATHS.info;
  const svg = createNode('svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.7');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.classList.add('ui-icon');
  const path = createNode('path');
  path.setAttribute('d', d);
  svg.appendChild(path);
  return svg;
}

/** 可用的图标名（供页面校验） */
export const iconNames = Object.keys(ICON_PATHS);

/** 图标命名空间：icon('x', 20) 与 icons.x(20) 都可用 */
export const icons = new Proxy(
  {},
  {
    get(_t, prop) {
      if (typeof prop !== 'string') return undefined;
      return (size) => icon(prop, size);
    },
  },
);

/* ==================================================================== */
/* 三、Toast                                                            */
/* ==================================================================== */

let toastLayer = null;
const toastQueue = [];
let toastSeq = 0;

function ensureToastLayer() {
  if (toastLayer && document.body.contains(toastLayer)) return toastLayer;
  toastLayer = el('div', { class: 'ui-toast-layer', role: 'status', 'aria-live': 'polite' });
  document.body.appendChild(toastLayer);
  return toastLayer;
}

/**
 * 轻提示
 * @param {string|Node} message
 * @param {'info'|'success'|'warn'|'danger'|'error'} [type='info']
 * @param {number} [timeout=3200] 毫秒；传 0 表示不自动关闭
 * @returns {{close: () => void}}
 */
export function toast(message, type = 'info', timeout = 3200) {
  const layer = ensureToastLayer();
  const tone = type === 'error' ? 'danger' : type || 'info';
  const id = ++toastSeq;

  const iconName = tone === 'success' ? 'check' : tone === 'danger' ? 'alert' : tone === 'warn' ? 'alert' : 'info';

  const node = el(
    'div',
    { class: `ui-toast ui-toast--${tone}`, dataset: { id } },
    el('span', { class: 'ui-toast-icon' }, icon(iconName, 18)),
    el('div', { class: 'ui-toast-body' }, message instanceof Node ? message : String(message)),
    el(
      'button',
      { class: 'ui-toast-close', type: 'button', 'aria-label': '关闭提示', onClick: () => close() },
      icon('close', 14),
    ),
  );

  layer.appendChild(node);
  toastQueue.push(node);

  // 超过 4 条时挤掉最旧的，避免铺满屏幕
  while (toastQueue.length > 4) {
    const oldest = toastQueue.shift();
    if (oldest && oldest.parentNode) oldest.parentNode.removeChild(oldest);
  }

  // 入场动画（下一帧加 class 触发 transition）
  requestAnimationFrame(() => node.classList.add('is-in'));

  let timer = null;
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    if (timer) clearTimeout(timer);
    const idx = toastQueue.indexOf(node);
    if (idx >= 0) toastQueue.splice(idx, 1);
    node.classList.remove('is-in');
    node.classList.add('is-out');
    setTimeout(() => {
      if (node.parentNode) node.parentNode.removeChild(node);
    }, 220);
  }

  if (timeout > 0) timer = setTimeout(close, timeout);

  // 悬停暂停计时
  node.addEventListener('mouseenter', () => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  });
  node.addEventListener('mouseleave', () => {
    if (!closed && timeout > 0) timer = setTimeout(close, 1200);
  });

  return { close };
}

toast.info = (m, t) => toast(m, 'info', t);
toast.success = (m, t) => toast(m, 'success', t);
toast.warn = (m, t) => toast(m, 'warn', t);
toast.error = (m, t) => toast(m, 'danger', t);
toast.danger = (m, t) => toast(m, 'danger', t);

/* ==================================================================== */
/* 四、遮罩层 / 焦点管理                                                 */
/* ==================================================================== */

let layerStack = [];
let bodyLockCount = 0;

function lockBodyScroll() {
  bodyLockCount += 1;
  if (bodyLockCount === 1) {
    const sw = window.innerWidth - document.documentElement.clientWidth;
    document.body.style.overflow = 'hidden';
    if (sw > 0) document.body.style.paddingRight = `${sw}px`;
  }
}

function unlockBodyScroll() {
  bodyLockCount = Math.max(0, bodyLockCount - 1);
  if (bodyLockCount === 0) {
    document.body.style.overflow = '';
    document.body.style.paddingRight = '';
  }
}

/** 可聚焦元素选择器 */
const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** 创建一层遮罩，返回 { overlay, panel, close, ... } */
function createOverlay({ className = '', onClose, closeOnBackdrop = true, lockScroll = true, trapFocus = true }) {
  const overlay = el('div', { class: `ui-overlay ${className}`.trim() });
  let closed = false;

  const panel = el('div', { class: 'ui-overlay-panel', role: 'dialog', 'aria-modal': 'true' });
  // 注意：面板必须挂进遮罩层，否则内容不会上屏
  overlay.appendChild(panel);

  if (lockScroll) lockBodyScroll();
  document.body.appendChild(overlay);

  const entry = { overlay, panel, close: () => close() };

  function close() {
    if (closed) return;
    closed = true;
    overlay.classList.add('is-closing');
    if (trapFocus) document.removeEventListener('keydown', onKeydown, true);
    overlay.removeEventListener('mousedown', onBackdropDown);
    const idx = layerStack.indexOf(entry);
    if (idx >= 0) layerStack.splice(idx, 1);
    const finish = () => {
      if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
      if (lockScroll) unlockBodyScroll();
      if (typeof onClose === 'function') onClose();
    };
    // 尊重 prefers-reduced-motion：动画时长取 0
    const delay = prefersReducedMotion() ? 0 : 160;
    setTimeout(finish, delay);
  }

  entry.close = close;
  entry.isClosed = () => closed;

  function onBackdropDown(e) {
    if (!closeOnBackdrop) return;
    if (e.target === overlay) close();
  }
  overlay.addEventListener('mousedown', onBackdropDown);

  function focusables() {
    return Array.from(panel.querySelectorAll(FOCUSABLE)).filter(
      (n) => n.offsetParent !== null || n === document.activeElement,
    );
  }

  function onKeydown(e) {
    if (layerStack[layerStack.length - 1] !== entry) return;
    if (e.key === 'Escape') {
      e.stopPropagation();
      close();
      return;
    }
    if (e.key === 'Tab') {
      const list = focusables();
      if (!list.length) return;
      const first = list[0];
      const last = list[list.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  }

  if (trapFocus) document.addEventListener('keydown', onKeydown, true);
  layerStack.push(entry);

  return entry;
}

/** 是否开启了「减少动效」 */
export function prefersReducedMotion() {
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

/* ==================================================================== */
/* 五、确认框                                                            */
/* ==================================================================== */

/**
 * 确认对话框
 * @param {object} opts
 * @param {string} [opts.title='确认操作']
 * @param {string|Node} [opts.message]
 * @param {string} [opts.confirmText='确定']
 * @param {string} [opts.cancelText='取消']
 * @param {boolean} [opts.danger=false] 确认按钮是否红色
 * @returns {Promise<boolean>}
 */
export function confirmDialog({
  title = '确认操作',
  message = '',
  confirmText = '确定',
  cancelText = '取消',
  danger = false,
} = {}) {
  return new Promise((resolve) => {
    let settled = false;
    function settle(v) {
      if (settled) return;
      settled = true;
      resolve(v);
    }

    const confirmBtn = el(
      'button',
      {
        class: `btn ${danger ? 'btn-danger' : 'btn-primary'}`,
        type: 'button',
        onClick: () => {
          settle(true);
          overlay.close();
        },
      },
      confirmText,
    );

    const cancelBtn = el(
      'button',
      { class: 'btn btn-ghost', type: 'button', onClick: () => overlay.close() },
      cancelText,
    );

    const body = el(
      'div',
      { class: 'ui-dialog' },
      el('div', { class: 'ui-dialog-head' }, el('h3', { class: 'ui-dialog-title', text: title })),
      message
        ? el('div', { class: 'ui-dialog-body' }, message instanceof Node ? message : String(message))
        : null,
      el('div', { class: 'ui-dialog-foot' }, cancelBtn, confirmBtn),
    );

    const overlay = createOverlay({
      className: 'ui-overlay--dialog',
      onClose: () => settle(false),
    });
    overlay.panel.appendChild(body);
    overlay.panel.classList.add('ui-overlay-panel--dialog');

    // 危险操作默认聚焦「取消」，避免手快回车误删
    setTimeout(() => (danger ? cancelBtn : confirmBtn).focus(), 30);
  });
}

/* ==================================================================== */
/* 六、模态框                                                            */
/* ==================================================================== */

/**
 * 通用模态框
 * @param {object} opts
 * @param {string} [opts.title]
 * @param {Node|string} [opts.content]
 * @param {Node|string} [opts.footer]
 * @param {number} [opts.width=640]
 * @param {boolean} [opts.closeOnBackdrop=true]
 * @param {() => void} [opts.onClose]
 * @returns {{close: () => void, setContent: (n:any)=>void, setFooter: (n:any)=>void, setTitle:(s:string)=>void, el: HTMLElement, body: HTMLElement, footer: HTMLElement|null, panel: HTMLElement}}
 */
export function modal({
  title = '',
  content = null,
  footer = null,
  width = 640,
  closeOnBackdrop = true,
  onClose,
} = {}) {
  const overlay = createOverlay({ className: 'ui-overlay--modal', closeOnBackdrop, onClose });

  const titleEl = el('h2', { class: 'ui-modal-title', text: title });
  const closeBtn = el(
    'button',
    { class: 'ui-modal-close', type: 'button', 'aria-label': '关闭', onClick: () => apiClose() },
    icon('close', 18),
  );

  const header = el('div', { class: 'ui-modal-head' }, titleEl, closeBtn);
  const bodyEl = el('div', { class: 'ui-modal-body' });
  const footerEl = el('div', { class: 'ui-modal-foot' });

  const shell = el('div', { class: 'ui-modal' }, header, bodyEl);
  if (footer) {
    shell.appendChild(footerEl);
    appendChildren(footerEl, [footer]);
  }

  shell.style.width = `${Math.max(280, Number(width) || 640)}px`;
  overlay.panel.classList.add('ui-overlay-panel--modal');
  overlay.panel.appendChild(shell);

  mount(bodyEl, content);

  let closed = false;
  function apiClose() {
    if (closed) return;
    closed = true;
    overlay.close();
  }

  function setContent(node) {
    mount(bodyEl, node);
  }

  function setFooter(node) {
    if (!footerEl.parentNode) shell.appendChild(footerEl);
    mount(footerEl, node);
  }

  function setTitle(text) {
    titleEl.textContent = text ?? '';
    header.style.display = text ? '' : 'none';
  }

  if (!title) header.style.display = 'none';

  // 焦点落到第一个可交互元素
  setTimeout(() => {
    const focusable = bodyEl.querySelector(FOCUSABLE) || shell.querySelector(FOCUSABLE);
    if (focusable) focusable.focus();
  }, 40);

  return {
    close: apiClose,
    setContent,
    setFooter,
    setTitle,
    el: shell,
    body: bodyEl,
    footer: footer ? footerEl : null,
    panel: overlay.panel,
  };
}

/* ==================================================================== */
/* 七、Lightbox（核心看图体验）                                          */
/* ==================================================================== */

const MIN_SCALE = 0.2;
const MAX_SCALE = 8;

/**
 * 全屏看图器
 *
 * @param {Array<string|{url:string,title?:string}>} srcs
 * @param {number} [startIndex=0]
 * @param {object} [options]
 * @param {string} [options.title]  标题前缀
 * @param {boolean} [options.thumbs=true] 是否显示底部缩略图条
 * @param {boolean} [options.wheel=true] 是否允许滚轮缩放
 * @param {() => void} [options.onClose]
 * @returns {{close: () => void, index: () => number, go: (i:number)=>void}}
 */
export function lightbox(srcs, startIndex = 0, options = {}) {
  const { title = '', thumbs = true, wheel = true, onClose, onChange, ratingOf, onRating } = options || {};

  // 支持 lightbox([...]) 与 lightbox({items, index})
  let items = [];
  let index = startIndex;
  if (srcs && !Array.isArray(srcs) && Array.isArray(srcs.items)) {
    items = srcs.items;
    index = Number.isFinite(srcs.index) ? srcs.index : 0;
  } else {
    items = Array.isArray(srcs) ? srcs : [];
  }
  items = items
    .map((it) => (typeof it === 'string' ? { url: it, title: '' } : it))
    .filter((it) => it && it.url);

  if (!items.length) {
    toast('没有可查看的图片', 'warn');
    return { close() {}, index: () => -1, go() {} };
  }

  index = Math.min(Math.max(0, Number(index) || 0), items.length - 1);

  /* ---------- 缩放/平移状态 ---------- */
  const state = {
    scale: 1,
    x: 0, // 图片中心相对容器中心的偏移（px）
    y: 0,
    fitScale: 1, // 适窗缩放（图片按 contain 铺满时的像素/自然像素比）
    centerDX: 0, // 可见区中心相对舞台中心的偏移（避开工具条）
    centerDY: 0,
    naturalW: 0,
    naturalH: 0,
    dragging: false,
    startX: 0,
    startY: 0,
    startPosX: 0,
    startPosY: 0,
    moved: false,
  };

  /* ---------- DOM ---------- */
  const overlay = createOverlay({
    className: 'ui-overlay--lightbox',
    closeOnBackdrop: false,
    lockScroll: true,
    trapFocus: true,
    onClose: () => {
      detach();
      if (typeof onClose === 'function') onClose();
    },
  });

  const imgEl = el('img', { class: 'ui-lb-img', alt: '', draggable: false });
  const stage = el('div', { class: 'ui-lb-stage' }, imgEl);
  const spinnerEl = el('div', { class: 'ui-lb-spinner' }, spinner({ size: 28 }));
  const stageWrap = el('div', { class: 'ui-lb-stage-wrap' }, stage, spinnerEl);

  const titleEl = el('div', { class: 'ui-lb-title', text: title });
  const counterEl = el('div', { class: 'ui-lb-counter' });
  const hintEl = el('div', {
    class: 'ui-lb-hint',
    text: items.length > 1 ? '滚轮缩放 · 拖动平移 · ← → 切换 · 0 复位 · Esc 关闭' : '滚轮缩放 · 拖动平移 · 0 复位 · Esc 关闭',
  });

  const btnZoomOut = el(
    'button',
    { class: 'ui-lb-btn', type: 'button', title: '缩小（-）', onClick: () => zoomBy(1 / 1.25) },
    icon('zoomOut', 20),
  );
  const btnZoomIn = el(
    'button',
    { class: 'ui-lb-btn', type: 'button', title: '放大（+）', onClick: () => zoomBy(1.25) },
    icon('zoomIn', 20),
  );
  const btnReset = el(
    'button',
    { class: 'ui-lb-btn', type: 'button', title: '复位（0）', onClick: () => resetView(true) },
    icon('maximize', 20),
  );
  const zoomLabel = el('span', { class: 'ui-lb-zoomlabel', text: '100%' });
  const btnClose = el(
    'button',
    { class: 'ui-lb-btn ui-lb-btn--close', type: 'button', title: '关闭（Esc）', onClick: () => close() },
    icon('close', 20),
  );

  const ratingBar = typeof onRating === 'function'
    ? el('div', { class: 'ui-lb-rating' })
    : null;

  const topBar = el(
    'div',
    { class: 'ui-lb-top' },
    el('div', { class: 'ui-lb-heading' }, titleEl),
    el('div', { class: 'ui-lb-counter-wrap' }, counterEl),
  );

  const tools = el(
    'div',
    { class: 'ui-lb-tools' },
    btnZoomOut,
    zoomLabel,
    btnZoomIn,
    btnReset,
    el('span', { class: 'ui-lb-tool-divider' }),
    btnClose,
  );

  const btnPrev = el(
    'button',
    { class: 'ui-lb-nav ui-lb-nav--prev', type: 'button', title: '上一张（←）', onClick: () => go(index - 1) },
    icon('chevronLeft', 26),
  );
  const btnNext = el(
    'button',
    { class: 'ui-lb-nav ui-lb-nav--next', type: 'button', title: '下一张（→）', onClick: () => go(index + 1) },
    icon('chevronRight', 26),
  );

  let thumbStrip = null;
  if (thumbs && items.length > 1) {
    thumbStrip = el('div', { class: 'ui-lb-thumbs' });
    // 让舞台底部多留一条缩略图高度，图片不会被压住
    stageWrap.classList.add('has-thumbs');
  }

  const panel = el(
    'div',
    { class: 'ui-lb' },
    topBar,
    stageWrap,
    btnPrev,
    btnNext,
    ratingBar,
    el('div', { class: 'ui-lb-bottom' }, hintEl, tools),
    thumbStrip,
  );

  overlay.overlay.classList.add('ui-lb-overlay');
  overlay.panel.appendChild(panel);
  // lightbox 的 panel 要铺满，去掉 overlay 默认居中盒子限制
  overlay.panel.style.width = '100%';
  overlay.panel.style.height = '100%';

  document.body.classList.add('ui-lb-open');

  /* ---------- 缩略图 ---------- */
  function buildThumbs() {
    if (!thumbStrip) return;
    clear(thumbStrip);
    items.forEach((it, i) => {
      const t = el(
        'button',
        {
          class: 'ui-lb-thumb',
          type: 'button',
          title: it.title || `第 ${i + 1} 张`,
          'aria-label': `查看第 ${i + 1} 张`,
          onClick: () => go(i),
          onDblclick: () => go(i),
        },
        el('img', { src: it.url, alt: '', loading: 'lazy', draggable: false }),
      );
      thumbStrip.appendChild(t);
    });
  }

  function syncThumbs() {
    if (!thumbStrip) return;
    const nodes = thumbStrip.children;
    for (let i = 0; i < nodes.length; i++) {
      nodes[i].classList.toggle('is-active', i === index);
    }
    const active = nodes[index];
    if (active && active.scrollIntoView) {
      active.scrollIntoView({ block: 'nearest', inline: 'center', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
    }
  }

  /* ---------- 视图状态 ---------- */
  function applyTransform() {
    const pct = Math.round(state.scale * 100);
    // 盒子锁定为图片原始像素尺寸（宽高比 == 原图，永远不会被压扁）
    if (state.naturalW && state.naturalH) {
      imgEl.style.width = `${state.naturalW}px`;
      imgEl.style.height = `${state.naturalH}px`;
    }
    // left/top:50% + translate(-50%,-50%) 实现真正的双轴居中；
    // centerDX/DY 把图片移到「未被工具栏遮挡的可见区域」中央；
    // state.x/y 是叠加其上的拖动偏移
    imgEl.style.transform =
      `translate(-50%, -50%) translate(${state.centerDX + state.x}px, ${state.centerDY + state.y}px) scale(${state.scale})`;
    imgEl.classList.toggle('is-zoomed', state.scale > state.fitScale * 1.02);
    zoomLabel.textContent = `${pct}%`;
  }

  /**
   * 计算「适应窗口」缩放（单一等比倍率，保证竖图/横图都不失真）
   * 不放大超过原始像素，避免小图被拉糊。
   *
   * 关键：图片要在「未被工具栏遮挡的可见区域」内居中并适配，
   * 而不是在整个舞台里居中 —— 否则竖图下沿会被缩略图条压住。
   */
  function computeFit() {
    const wrap = stageWrap.getBoundingClientRect();
    const cs = getComputedStyle(stageWrap);
    const padT = parseFloat(cs.paddingTop) || 0;
    const padB = parseFloat(cs.paddingBottom) || 0;
    const padL = parseFloat(cs.paddingLeft) || 0;
    const padR = parseFloat(cs.paddingRight) || 0;

    const availW = Math.max(80, wrap.width - padL - padR);
    const availH = Math.max(80, wrap.height - padT - padB);

    // 可见区域中心相对舞台中心偏移多少（用于把图片挪到可见区中央）
    state.centerDX = (padL - padR) / 2;
    state.centerDY = (padT - padB) / 2;

    if (!state.naturalW || !state.naturalH) {
      state.fitScale = 1;
      return;
    }
    const fit = Math.min(availW / state.naturalW, availH / state.naturalH);
    // 上限 1：小图不放大；下限兜底防止极端比例算成 0
    state.fitScale = Math.max(0.01, Math.min(fit, 1));
  }

  /** 复位到适窗并居中；animate 为 true 时带过渡 */
  function resetView(animate = false) {
    computeFit();
    state.scale = state.fitScale || 1;
    state.x = 0;
    state.y = 0;
    if (animate) withTransition(applyTransform);
    else applyTransform();
  }

  /** 临时开启过渡（缩放按钮、双击时更顺滑） */
  function withTransition(fn, ms = 180) {
    if (prefersReducedMotion()) {
      fn();
      return;
    }
    imgEl.classList.add('is-animating');
    fn();
    setTimeout(() => imgEl.classList.remove('is-animating'), ms);
  }

  /**
   * 围绕某点缩放
   * @param {number} factor 缩放倍数
   * @param {number} [cx] 屏幕坐标（相对 stage 中心）
   * @param {number} [cy]
   * @param {boolean} [animate]
   */
  function zoomBy(factor, cx = null, cy = null, animate = true) {
    const old = state.scale;
    const next = Math.min(MAX_SCALE, Math.max(MIN_SCALE, old * factor));
    if (Math.abs(next - old) < 0.0001) return;

    if (cx === null || cy === null) {
      state.scale = next;
      clampPan();
      if (animate) withTransition(applyTransform);
      else applyTransform();
      return;
    }

    // 以鼠标位置为锚点：锚点在图片上的位置保持不变
    const ratio = next / old;
    state.x = cx - (cx - state.x) * ratio;
    state.y = cy - (cy - state.y) * ratio;
    state.scale = next;
    clampPan();
    if (animate) withTransition(applyTransform);
    else applyTransform();
  }

  /**
   * 把平移限制在合理范围，避免图片被拖出屏幕
   * 未放大（显示尺寸小于舞台）时允许自由拖动，便于对比边缘细节；
   * 放大后按「图不出框」裁切，保证始终能看到内容。
   */
  function clampPan() {
    if (!state.naturalW || !state.naturalH) return;
    // 盒子=自然尺寸 + transform:scale，所以显示尺寸就是 natural*scale
    const dispW = state.naturalW * state.scale;
    const dispH = state.naturalH * state.scale;
    const wrap = stageWrap.getBoundingClientRect();

    if (dispW <= wrap.width) {
      // 比舞台窄：允许自由左右拖（不锁死），但别拖到完全离开视野
      const slack = (wrap.width - dispW) / 2 + dispW * 0.5;
      state.x = Math.min(slack, Math.max(-slack, state.x));
    } else {
      const maxX = (dispW - wrap.width) / 2;
      state.x = Math.min(maxX, Math.max(-maxX, state.x));
    }

    if (dispH <= wrap.height) {
      const slack = (wrap.height - dispH) / 2 + dispH * 0.5;
      state.y = Math.min(slack, Math.max(-slack, state.y));
    } else {
      const maxY = (dispH - wrap.height) / 2;
      state.y = Math.min(maxY, Math.max(-maxY, state.y));
    }
  }

  function showSpinner(on) {
    spinnerEl.classList.toggle('is-visible', !!on);
    imgEl.classList.toggle('is-loading', !!on);
  }

  let loadToken = 0;
  function loadImage(i, { keepView = false } = {}) {
    const it = items[i];
    if (!it) return;
    const token = ++loadToken;
    showSpinner(true);

    // 切换时先复位状态，防止上一张的缩放/位移残留
    if (!keepView) {
      state.scale = 1;
      state.x = 0;
      state.y = 0;
      imgEl.style.transform = 'translate(-50%, -50%) translate(0px, 0px) scale(1)';
    }

    imgEl.classList.remove('is-error');
    imgEl.src = it.url;

    const onLoad = () => {
      if (token !== loadToken) return;
      showSpinner(false);
      state.naturalW = imgEl.naturalWidth;
      state.naturalH = imgEl.naturalHeight;
      if (!keepView) resetView(false);
      else {
        computeFit();
        applyTransform();
      }
      updateCaption();
    };

    const onErr = () => {
      if (token !== loadToken) return;
      showSpinner(false);
      imgEl.classList.add('is-error');
      toast('图片加载失败，可能已被删除', 'danger');
    };

    imgEl.onload = onLoad;
    imgEl.onerror = onErr;

    // 已经缓存过的图片可能不再触发 onload
    if (imgEl.complete && imgEl.naturalWidth > 0) onLoad();
  }

  function updateCaption() {
    const it = items[index] || {};
    const t = it.title || '';
    titleEl.textContent = t || title || '';
    titleEl.style.display = t || title ? '' : 'none';

    counterEl.textContent = items.length > 1 ? `${index + 1} / ${items.length}` : '';
    counterEl.style.display = items.length > 1 ? '' : 'none';

    // 箭头「始终可见」：多于一张时常显可点；只有一张时保留占位但置灰，
    // 这样工具栏位置稳定、不会因为图片数量跳动。
    const multi = items.length > 1;
    btnPrev.style.display = '';
    btnNext.style.display = '';
    btnPrev.disabled = !multi;
    btnNext.disabled = !multi;
    btnPrev.setAttribute('aria-disabled', multi ? 'false' : 'true');
    btnNext.setAttribute('aria-disabled', multi ? 'false' : 'true');
    btnPrev.title = multi ? '上一张（←）' : '只有一张';
    btnNext.title = multi ? '下一张（→）' : '只有一张';

    syncThumbs();
    if (ratingBar) {
      const rating = Number(ratingOf?.(it, index) || 0);
      clear(ratingBar);
      ratingBar.append(
        el('button', {
          class: `ui-lb-rate${rating > 0 ? ' is-up' : ''}`, type: 'button', title: rating > 0 ? '取消点赞' : '点赞',
          'aria-pressed': String(rating > 0), onClick: () => {
            const pending = onRating(it, index, 1);
            updateCaption();
            Promise.resolve(pending).then(updateCaption);
          },
        }, icon('thumbsUp', 17), el('span', { text: '赞' })),
        el('button', {
          class: `ui-lb-rate${rating < 0 ? ' is-down' : ''}`, type: 'button', title: rating < 0 ? '取消倒赞' : '倒赞',
          'aria-pressed': String(rating < 0), onClick: () => {
            const pending = onRating(it, index, -1);
            updateCaption();
            Promise.resolve(pending).then(updateCaption);
          },
        }, icon('thumbsDown', 17), el('span', { text: '踩' })),
      );
    }
  }

  function go(i) {
    if (items.length < 2) return;
    const next = (i + items.length) % items.length;
    if (next === index) return;
    index = next;
    loadImage(index); // 切换时重新适应窗口
    onChange?.(items[index], index);
  }

  /* ---------- 事件 ---------- */

  // 滚轮缩放（以指针为锚点）
  function onWheel(e) {
    if (!wheel) return;
    e.preventDefault();
    const rect = stageWrap.getBoundingClientRect();
    const cx = e.clientX - (rect.left + rect.width / 2);
    const cy = e.clientY - (rect.top + rect.height / 2);
    // 触控板 pinch 会给 ctrlKey，需要更小的步进
    const step = e.ctrlKey ? 0.01 : 0.0016;
    const factor = Math.exp(-e.deltaY * step);
    zoomBy(factor, cx, cy, false);
  }
  stageWrap.addEventListener('wheel', onWheel, { passive: false });

  // 拖动平移（鼠标 + 触摸 + 触摸板拖拽）
  function onPointerDown(e) {
    if (e.button !== undefined && e.button !== 0) return;
    // 适窗比例下也允许拖动，便于对比边缘细节
    state.dragging = true;
    state.moved = false;
    state.startX = e.clientX;
    state.startY = e.clientY;
    state.startPosX = state.x;
    state.startPosY = state.y;
    stageWrap.classList.add('is-dragging');
    try {
      stageWrap.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
  }

  function onPointerMove(e) {
    if (!state.dragging) return;
    const dx = e.clientX - state.startX;
    const dy = e.clientY - state.startY;
    if (Math.abs(dx) > 3 || Math.abs(dy) > 3) state.moved = true;
    state.x = state.startPosX + dx;
    state.y = state.startPosY + dy;
    // 适窗比例下也允许拖动（自由平移），放大后同样按边界裁切
    clampPan();
    imgEl.style.transform =
      `translate(-50%, -50%) translate(${state.x}px, ${state.y}px) scale(${state.scale})`;
  }

  function onPointerUp(e) {
    if (!state.dragging) return;
    state.dragging = false;
    stageWrap.classList.remove('is-dragging');
    try {
      stageWrap.releasePointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
  }

  stageWrap.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('pointermove', onPointerMove, { passive: true });
  window.addEventListener('pointerup', onPointerUp, { passive: true });
  window.addEventListener('pointercancel', onPointerUp, { passive: true });

  // 双击：放大到 2×，已在放大状态则复位
  function onDblClick(e) {
    const rect = stageWrap.getBoundingClientRect();
    const cx = e.clientX - (rect.left + rect.width / 2);
    const cy = e.clientY - (rect.top + rect.height / 2);
    if (state.scale > state.fitScale * 1.05) {
      resetView(true);
    } else {
      zoomBy(2, cx, cy, true);
    }
  }
  stageWrap.addEventListener('dblclick', onDblClick);

  // 触屏双指捏合缩放
  let pinchStart = null;
  function onTouchStart(e) {
    if (e.touches.length !== 2) return;
    const [a, b] = e.touches;
    pinchStart = {
      dist: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY),
      scale: state.scale,
      cx: (a.clientX + b.clientX) / 2,
      cy: (a.clientY + b.clientY) / 2,
    };
  }
  function onTouchMove(e) {
    if (e.touches.length !== 2 || !pinchStart) return;
    e.preventDefault();
    const [a, b] = e.touches;
    const dist = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
    const factor = dist / (pinchStart.dist || 1);
    const rect = stageWrap.getBoundingClientRect();
    const cx = pinchStart.cx - (rect.left + rect.width / 2);
    const cy = pinchStart.cy - (rect.top + rect.height / 2);
    state.scale = pinchStart.scale;
    zoomBy(factor, cx, cy, false);
  }
  function onTouchEnd() {
    pinchStart = null;
  }
  stageWrap.addEventListener('touchstart', onTouchStart, { passive: true });
  stageWrap.addEventListener('touchmove', onTouchMove, { passive: false });
  stageWrap.addEventListener('touchend', onTouchEnd, { passive: true });

  // 键盘
  function onKeydown(e) {
    // 只在最上层生效
    if (layerStack[layerStack.length - 1]?.overlay !== overlay.overlay) return;
    switch (e.key) {
      case 'Escape':
        e.preventDefault();
        close();
        break;
      case 'ArrowLeft':
      case 'a':
      case 'A':
        e.preventDefault();
        go(index - 1);
        break;
      case 'ArrowRight':
      case 'd':
      case 'D':
        e.preventDefault();
        go(index + 1);
        break;
      case '+':
      case '=':
        e.preventDefault();
        zoomBy(1.25);
        break;
      case '-':
      case '_':
        e.preventDefault();
        zoomBy(1 / 1.25);
        break;
      case '0':
        e.preventDefault();
        resetView(true);
        break;
      case '1':
        e.preventDefault();
        state.scale = 1;
        state.x = 0;
        state.y = 0;
        withTransition(applyTransform);
        break;
      default:
        break;
    }
  }
  // 用捕获阶段抢在 overlay 的 Esc 处理之前（overlay 自己也会 Esc 关闭，行为一致）
  document.addEventListener('keydown', onKeydown, true);

  // 点击空白处关闭（拖动后不算）
  function onStageClick(e) {
    if (state.moved) {
      state.moved = false;
      return;
    }
    if (e.target === stageWrap || e.target === stage) close();
  }
  stageWrap.addEventListener('click', onStageClick);

  // 窗口尺寸变化时重新适应（若处于适窗状态）
  let resizeTimer = null;
  function onResize() {
    if (resizeTimer) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      const wasFit = state.scale <= state.fitScale * 1.02;
      computeFit();
      if (wasFit) resetView(false);
      else {
        clampPan();
        applyTransform();
      }
    }, 120);
  }
  window.addEventListener('resize', onResize);

  function detach() {
    document.removeEventListener('keydown', onKeydown, true);
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', onPointerUp);
    window.removeEventListener('pointercancel', onPointerUp);
    window.removeEventListener('resize', onResize);
    document.body.classList.remove('ui-lb-open');
    if (resizeTimer) clearTimeout(resizeTimer);
    // 释放图片引用，避免大图常驻内存
    imgEl.removeAttribute('src');
  }

  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    overlay.close();
  }

  /* ---------- 初始化 ---------- */
  buildThumbs();
  loadImage(index);
  updateCaption();
  setTimeout(() => {
    panel.focus?.();
    btnClose.focus?.();
  }, 30);

  return {
    close,
    index: () => index,
    go,
  };
}

/* ==================================================================== */
/* 八、骨架屏 / 空状态 / 加载                                             */
/* ==================================================================== */

/**
 * 骨架屏
 * @param {number} [count=3] 占位块数量
 * @returns {HTMLElement}
 */
export function skeleton(count = 3) {
  const wrap = el('div', { class: 'ui-skeleton-wrap', 'aria-busy': 'true', 'aria-live': 'polite' });
  const n = Math.max(1, Number(count) || 1);
  for (let i = 0; i < n; i++) {
    wrap.appendChild(
      el(
        'div',
        { class: 'ui-skeleton' },
        el('div', { class: 'ui-skeleton-line ui-skeleton-line--w40' }),
        el('div', { class: 'ui-skeleton-line' }),
        el('div', { class: 'ui-skeleton-line ui-skeleton-line--w70' }),
      ),
    );
  }
  return wrap;
}

/**
 * 加载指示器
 * @param {object} [opts]
 * @param {number} [opts.size=20]
 * @param {string} [opts.label]
 * @param {boolean} [opts.block=false] 是否占满父容器居中
 * @returns {HTMLElement}
 */
export function spinner({ size = 20, label = '', block = false } = {}) {
  const node = el(
    'div',
    { class: `ui-spinner ${block ? 'ui-spinner--block' : ''}`.trim(), role: 'status' },
    el('span', { class: 'ui-spinner-ring', style: { width: `${size}px`, height: `${size}px` } }),
    label ? el('span', { class: 'ui-spinner-label', text: label }) : null,
  );
  return node;
}

/**
 * 空状态
 * @param {object} opts
 * @param {string|Node|SVGElement} [opts.icon]
 * @param {string} [opts.title]
 * @param {string} [opts.desc]
 * @param {Node} [opts.action]
 * @returns {HTMLElement}
 */
export function emptyState({ icon: iconProp = 'box', title = '暂无内容', desc = '', action = null } = {}) {
  let iconNode = null;
  if (iconProp instanceof Node) iconNode = iconProp;
  else if (typeof iconProp === 'string') iconNode = icon(iconProp, 32);

  return el(
    'div',
    { class: 'ui-empty' },
    iconNode ? el('div', { class: 'ui-empty-icon' }, iconNode) : null,
    el('div', { class: 'ui-empty-title', text: title }),
    desc ? el('div', { class: 'ui-empty-desc', text: desc }) : null,
    action ? el('div', { class: 'ui-empty-action' }, action) : null,
  );
}

/* ==================================================================== */
/* 九、格式化                                                            */
/* ==================================================================== */

/** 把各种时间输入转成 Date；非法返回 null */
function toDate(v) {
  if (v === null || v === undefined || v === '') return null;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v;
  if (typeof v === 'number') {
    // 小于 1e12 视为秒级时间戳
    const ms = v < 1e12 ? v * 1000 : v;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

const pad2 = (n) => String(n).padStart(2, '0');

export const fmt = {
  /** 2026-12-17 */
  date(v) {
    const d = toDate(v);
    if (!d) return '—';
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  },

  /** 14:03 */
  time(v) {
    const d = toDate(v);
    if (!d) return '—';
    return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  },

  /** 2026-12-17 14:03 */
  datetime(v) {
    const d = toDate(v);
    if (!d) return '—';
    return `${this.date(d)} ${this.time(d)}`;
  },

  /** 相对时间：刚刚 / 3 分钟前 / 昨天 / 5 天前 → 超过 30 天回落到日期 */
  relative(v) {
    const d = toDate(v);
    if (!d) return '—';
    const diff = Date.now() - d.getTime();
    const abs = Math.abs(diff);
    const future = diff < 0;

    if (abs < 60 * 1000) return '刚刚';
    if (abs < 60 * 60 * 1000) {
      const n = Math.floor(abs / (60 * 1000));
      return future ? `${n} 分钟后` : `${n} 分钟前`;
    }
    if (abs < 24 * 60 * 60 * 1000) {
      const n = Math.floor(abs / (60 * 60 * 1000));
      return future ? `${n} 小时后` : `${n} 小时前`;
    }
    const days = Math.floor(abs / (24 * 60 * 60 * 1000));
    if (days === 1) return future ? '明天' : '昨天';
    if (days < 30) return future ? `${days} 天后` : `${days} 天前`;
    return this.date(d);
  },

  /** 文件大小：968 B / 12.3 KB / 1.2 MB / 1.05 GB */
  bytes(n) {
    const num = Number(n);
    if (!Number.isFinite(num) || num < 0) return '—';
    if (num < 1024) return `${Math.round(num)} B`;
    const units = ['KB', 'MB', 'GB', 'TB'];
    let val = num / 1024;
    let i = 0;
    while (val >= 1024 && i < units.length - 1) {
      val /= 1024;
      i++;
    }
    const digits = val >= 100 ? 0 : val >= 10 ? 1 : 2;
    return `${val.toFixed(digits).replace(/\.?0+$/, '')} ${units[i]}`;
  },

  /** 耗时：820 毫秒 / 3.4 秒 / 2 分 12 秒 */
  duration(ms) {
    const n = Number(ms);
    if (!Number.isFinite(n) || n < 0) return '—';
    if (n < 1000) return `${Math.round(n)} 毫秒`;
    if (n < 60 * 1000) {
      const s = n / 1000;
      return `${s >= 10 ? Math.round(s) : s.toFixed(1)} 秒`;
    }
    const m = Math.floor(n / 60000);
    const s = Math.round((n % 60000) / 1000);
    if (m < 60) return s ? `${m} 分 ${s} 秒` : `${m} 分`;
    const h = Math.floor(m / 60);
    return `${h} 小时 ${m % 60} 分`;
  },

  /** 数字千分位 */
  number(n) {
    const num = Number(n);
    if (!Number.isFinite(num)) return '—';
    return num.toLocaleString('zh-CN');
  },

  /** 截断文本 */
  truncate(s, len = 40) {
    const str = String(s ?? '');
    return str.length > len ? `${str.slice(0, len)}…` : str;
  },
};

/* ==================================================================== */
/* 十、小组件                                                            */
/* ==================================================================== */

/**
 * 徽标
 * @param {string} text
 * @param {'default'|'success'|'warn'|'danger'|'info'} [tone='default']
 * @returns {HTMLElement}
 */
export function badge(text, tone = 'default') {
  const t = ['success', 'warn', 'danger', 'info'].includes(tone) ? tone : 'default';
  return el('span', { class: `badge badge--${t}`, text: String(text ?? '') });
}

/**
 * 进度条
 * @param {number} [ratio=0] 0~1
 * @returns {{ el: HTMLElement, set: (r:number)=>void, get: () => number }}
 */
export function progressBar(ratio = 0) {
  const fill = el('div', { class: 'ui-progress-fill' });
  const root = el('div', { class: 'ui-progress', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100' }, fill);

  let current = 0;
  function set(r) {
    const v = Math.min(1, Math.max(0, Number(r) || 0));
    current = v;
    const pct = Math.round(v * 1000) / 10;
    fill.style.width = `${pct}%`;
    root.setAttribute('aria-valuenow', String(Math.round(v * 100)));
    root.classList.toggle('is-full', v >= 0.999);
  }
  set(ratio);

  return { el: root, set, get: () => current };
}

/**
 * 选择文件
 * @param {object} [opts]
 * @param {string} [opts.accept] 例如 'image/*'
 * @param {boolean} [opts.multiple=false]
 * @returns {Promise<File[]>} 用户取消返回 []
 */
export function filePicker({ accept = '', multiple = false } = {}) {
  return new Promise((resolve) => {
    const input = el('input', {
      type: 'file',
      accept,
      multiple: !!multiple,
      style: { display: 'none' },
    });

    let settled = false;
    const finish = (files) => {
      if (settled) return;
      settled = true;
      input.remove();
      resolve(files);
    };

    input.addEventListener('change', () => {
      finish(Array.from(input.files || []));
    });

    // 取消选择时不会触发 change，用窗口重新聚焦兜底
    const onFocus = () => {
      setTimeout(() => {
        if (!settled) finish([]);
        window.removeEventListener('focus', onFocus);
      }, 400);
    };

    document.body.appendChild(input);
    window.addEventListener('focus', onFocus, { once: true });
    input.click();
  });
}

/**
 * 拖放上传区
 * @param {object} opts
 * @param {(files: File[]) => void} opts.onFiles
 * @param {string} [opts.accept]  例如 'image/*'
 * @param {boolean} [opts.multiple=true]
 * @param {string} [opts.hint]
 * @returns {HTMLElement}
 */
export function dragDropZone({ onFiles, accept = 'image/*', multiple = true, hint = '拖入图片，或点击选择' } = {}) {
  const zone = el(
    'div',
    { class: 'ui-dropzone', tabindex: '0', role: 'button', 'aria-label': hint },
    el('div', { class: 'ui-dropzone-icon' }, icon('upload', 26)),
    el('div', { class: 'ui-dropzone-hint', text: hint }),
  );

  let depth = 0;

  const matchesAccept = (file) => {
    if (!accept || accept === '*') return true;
    return accept.split(',').some((rule) => {
      const r = rule.trim();
      if (!r) return true;
      if (r.endsWith('/*')) return file.type.startsWith(r.slice(0, -1));
      if (r.startsWith('.')) return file.name.toLowerCase().endsWith(r.toLowerCase());
      return file.type === r;
    });
  };

  function deliver(fileList) {
    let files = Array.from(fileList || []);
    if (!files.length) return;
    const allowed = files.filter(matchesAccept);
    if (allowed.length !== files.length) {
      toast(`已忽略 ${files.length - allowed.length} 个不支持的文件类型`, 'warn');
    }
    if (!allowed.length) return;
    if (!multiple) files = allowed.slice(0, 1);
    else files = allowed;
    try {
      onFiles?.(files);
    } catch (err) {
      console.error('[ui] onFiles 回调异常', err);
    }
  }

  zone.addEventListener('dragenter', (e) => {
    e.preventDefault();
    depth++;
    zone.classList.add('is-over');
  });
  zone.addEventListener('dragover', (e) => {
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  });
  zone.addEventListener('dragleave', (e) => {
    e.preventDefault();
    depth = Math.max(0, depth - 1);
    if (depth === 0) zone.classList.remove('is-over');
  });
  zone.addEventListener('drop', (e) => {
    e.preventDefault();
    depth = 0;
    zone.classList.remove('is-over');
    deliver(e.dataTransfer?.files);
  });

  zone.addEventListener('click', async () => {
    const files = await filePicker({ accept, multiple });
    if (files.length) deliver(files);
  });

  zone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      zone.click();
    }
  });

  return zone;
}

/* ==================================================================== */
/* 十一、杂项工具（页面里高频使用）                                       */
/* ==================================================================== */

/** 防抖 */
export function debounce(fn, wait = 240) {
  let timer = null;
  const wrapped = (...args) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      fn(...args);
    }, wait);
  };
  wrapped.cancel = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  return wrapped;
}

/** 节流（首帧立即执行） */
export function throttle(fn, wait = 120) {
  let last = 0;
  let timer = null;
  return (...args) => {
    const now = Date.now();
    const remain = wait - (now - last);
    if (remain <= 0) {
      last = now;
      fn(...args);
    } else if (!timer) {
      timer = setTimeout(() => {
        last = Date.now();
        timer = null;
        fn(...args);
      }, remain);
    }
  };
}

/** 复制文本到剪贴板（带降级） */
export async function copyText(text) {
  const str = String(text ?? '');
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(str);
      return true;
    }
  } catch {
    /* 继续降级 */
  }
  try {
    const ta = el('textarea', {
      value: str,
      style: { position: 'fixed', top: '-1000px', opacity: '0' },
      readonly: true,
    });
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

/** 按钮：统一风格的快捷构造 */
export function button(label, { onClick, variant = 'ghost', size = '', iconName = '', type = 'button', disabled = false } = {}) {
  const cls = ['btn', variant ? `btn-${variant}` : '', size ? `btn-${size}` : ''].filter(Boolean).join(' ');
  return el(
    'button',
    { class: cls, type, disabled, onClick },
    iconName ? icon(iconName, size === 'sm' ? 15 : 17) : null,
    label ? el('span', { text: label }) : null,
  );
}

/** 由内容自动撑高的文本域（日志/长提示词场景） */
export function autoGrowTextarea(textarea, maxHeight = 320) {
  const resize = () => {
    textarea.style.height = 'auto';
    textarea.style.height = `${Math.min(maxHeight, textarea.scrollHeight)}px`;
  };
  textarea.addEventListener('input', resize);
  requestAnimationFrame(resize);
  return resize;
}

/**
 * 下载 Blob（不依赖 api.js，页面直接可用）
 * @param {Blob} blob
 * @param {string} filename
 */
export function download(blob, filename = 'download') {
  const url = URL.createObjectURL(blob);
  const a = el('a', { href: url, download: filename, style: { display: 'none' } });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

/** 安全地把 URL 转成 <img> 可用的地址（原样透传，后端已是相对路径） */
export function imgUrl(url) {
  return url || '';
}

/* ==================================================================== */
/* 十二、导出聚合（ctx.ui 用）                                           */
/* ==================================================================== */

const ui = {
  el,
  html,
  clear,
  mount,
  escapeHtml,
  icon,
  icons,
  iconNames,
  toast,
  confirmDialog,
  modal,
  lightbox,
  skeleton,
  spinner,
  emptyState,
  fmt,
  badge,
  progressBar,
  filePicker,
  dragDropZone,
  debounce,
  throttle,
  copyText,
  button,
  autoGrowTextarea,
  download,
  prefersReducedMotion,
  imgUrl,
};

export default ui;
