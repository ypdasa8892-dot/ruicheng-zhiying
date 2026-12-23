/**
 * 总产出库（v2）public/js/pages/outputs.js
 * ------------------------------------------------------------------
 * 把所有已生成的结果图集中起来做「评分盘点」：
 *   1. 顶部统计：点赞 / 倒赞 / 未评价数量，以及好评率比例条
 *   2. 筛选：日期区间（from/to）+ 评分（全部 / 未评价 / 点赞 / 倒赞）
 *   3. 分页：服务端分页（page / size）
 *   4. 下载：勾选批量下载、按当前筛选全部下载（GET /api/outputs/download.zip）
 *   5. 图卡：缩略图、查看大图（lightbox）、赞 / 踩切换、单张下载
 *
 * 预期接口（后端待实现，字段已做多种别名兼容）：
 *   GET  /api/outputs?page&size&from&to&rating        -> { items, counts, ratio, total? }
 *        rating: '' | 'none' | '1' | '-1'
 *   POST /api/generations/:id/images/:imageId/rating  -> { rating: 1 | -1 | 0 }
 *   GET  /api/outputs/download.zip?from&to&rating&images=genId:imageId,...
 *
 * 对外只暴露：export default function mount(container, ctx) -> { destroy() }
 */

import { api as apiModule } from '../api.js';
import * as uiDefault from '../ui.js';
import {
  el, icon, toast, confirmDialog, lightbox, fmt, skeleton, emptyState, download as downloadBlob,
} from '../ui.js';

/* ==================================================================== */
/* 常量                                                                 */
/* ==================================================================== */

/** ui.js 命名空间：用于探测 thumbsUp/thumbsDown/calendar 图标是否已提供 */
let uiNs = null;

const PAGE_SIZE = 24;

/** 评分筛选项（rating 参数取值与后端约定） */
const RATING_SEG = [
  { value: '', label: '全部' },
  { value: 'none', label: '未评价' },
  { value: '1', label: '点赞' },
  { value: '-1', label: '倒赞' },
];

/** 评分状态 → 展示 */
const RATING_LABEL = { 1: '已点赞', '-1': '已倒赞', 0: '未评价' };

const SITE_PLACEHOLDER =
  'data:image/svg+xml;charset=utf-8,' +
  encodeURIComponent(
    "<svg xmlns='http://www.w3.org/2000/svg' width='240' height='240'><rect width='240' height='240' fill='#f1f5f9'/><path d='M96 150l24-30 20 24 16-18 24 30z' fill='#cbd5e1'/><circle cx='104' cy='92' r='12' fill='#cbd5e1'/></svg>",
  );

/** 选中项 / 图卡的唯一键 */
function keyOf(genId, imgId) {
  return `${genId}:${imgId}`;
}

/** 数字兜底 */
function num(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * 把后端元素里的评分规范成 1 / -1 / 0。
 * 后端契约为数值 1 | -1 | 0；这里额外兼容 'up' / 'down' / 'unrated' 字符串写法，
 * 避免历史上返回字符串的实现导致「全部显示未评价」。
 */
function normalizeRating(v) {
  if (v === null || v === undefined || v === '') return 0;
  const s = String(v).trim().toLowerCase();
  if (s === 'up' || s === 'like' || s === 'liked') return 1;
  if (s === 'down' || s === 'dislike' || s === 'disliked') return -1;
  if (s === 'none' || s === 'unrated' || s === 'null') return 0;
  const n = Number(v);
  if (n === 1) return 1;
  if (n === -1) return -1;
  return 0;
}

/* -------------------------------------------------------------------- */
/* 图标：优先用 ui.js 的 thumbsUp / thumbsDown / calendar；            */
/* 若该图标尚未合入（ui.iconNames 里没有），退回本地 inline SVG，        */
/* 两种都能跑，且不需要修改 ui.js。                                     */
/* -------------------------------------------------------------------- */

/** 判断 ui.js 是否已提供某个图标 */
function hasIcon(name) {
  try {
    const names = (uiNs && uiNs.iconNames) || null;
    return Array.isArray(names) && names.includes(name);
  } catch {
    return false;
  }
}

/** 赞 / 踩图标：优先 ui.icon，否则 inline */
function thumbIcon(up, size = 15) {
  const name = up ? 'thumbsUp' : 'thumbsDown';
  if (hasIcon(name) && uiNs && typeof uiNs.icon === 'function') {
    try {
      return uiNs.icon(name, size);
    } catch {
      /* 落到 inline */
    }
  }
  return thumbSvg(up, size);
}

function thumbSvg(up, size = 15) {
  const d = up
    ? 'M7 10v10H4a1 1 0 0 1-1-1v-8a1 1 0 0 1 1-1h3zm3 0h4.6a2 2 0 0 1 1.96 2.4l-1.2 6A2 2 0 0 1 13.4 20H10V10zM10 10l3-6a2 2 0 0 1 1.8 2.9L14 10'
    : 'M17 14V4h3a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1h-3zm-3 0H9.4a2 2 0 0 1-1.96-2.4l1.2-6A2 2 0 0 1 10.6 4H14v10zM14 14l-3 6a2 2 0 0 1-1.8-2.9L10 14';
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.8');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('d', d);
  svg.appendChild(p);
  return svg;
}

function calendarIcon(size = 14) {
  if (hasIcon('calendar') && uiNs && typeof uiNs.icon === 'function') {
    try {
      return uiNs.icon('calendar', size);
    } catch {
      /* 落到 inline */
    }
  }
  return calendarSvg(size);
}

function calendarSvg(size = 14) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.8');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  for (const [tag, attrs] of [
    ['rect', { x: '3', y: '5', width: '18', height: '16', rx: '2' }],
    ['path', { d: 'M8 3v4M16 3v4M3 10h18' }],
  ]) {
    const n = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    svg.appendChild(n);
  }
  return svg;
}

/* ==================================================================== */
/* 局部样式（data-outputsstyle，全部 .out 前缀）                          */
/* ==================================================================== */

const STYLE = `
.out{display:flex;flex-direction:column;gap:16px;color:#1f2937;font-size:13px;line-height:1.5}
.out *{box-sizing:border-box}
.out-head{display:flex;align-items:flex-end;gap:12px;flex-wrap:wrap}
.out-title{margin:0;font-size:20px;font-weight:650;color:#0f172a;letter-spacing:.2px}
.out-sub{margin:3px 0 0;color:#64748b;font-size:12.5px}
.out-spacer{flex:1 1 auto}
.out-head-actions{display:flex;gap:8px;flex-wrap:wrap}

/* ---- 按钮 ---- */
.out-btn{height:36px;padding:0 14px;border-radius:8px;border:1px solid #e3e8ef;background:#fff;color:#1f2937;font-size:13px;
  font-weight:500;font-family:inherit;display:inline-flex;align-items:center;justify-content:center;gap:6px;cursor:pointer;
  white-space:nowrap;transition:background .15s,border-color .15s,box-shadow .15s,color .15s}
.out-btn:hover:not(:disabled){background:#f8fafc;border-color:#c7d2e0}
.out-btn:focus-visible{outline:none;border-color:#2563eb;box-shadow:0 0 0 3px rgba(37,99,235,.16)}
.out-btn:disabled{opacity:.45;cursor:not-allowed}
.out-btn--primary{background:#2563eb;border-color:#2563eb;color:#fff}
.out-btn--primary:hover:not(:disabled){background:#1d4ed8;border-color:#1d4ed8}
.out-btn--sm{height:30px;padding:0 10px;font-size:12.5px;border-radius:7px}
.out-btn--icon{width:32px;height:32px;padding:0;border-radius:7px}

/* ---- 统计条 ---- */
.out-stats{display:grid;grid-template-columns:repeat(3,minmax(0,1fr)) minmax(0,1.5fr);gap:12px}
.out-stat{background:#fff;border:1px solid #e3e8ef;border-radius:8px;padding:12px 14px;box-shadow:0 1px 2px rgba(16,24,40,.04);
  display:flex;flex-direction:column;gap:6px;min-width:0}
.out-stat-label{color:#64748b;font-size:12px;display:flex;align-items:center;gap:6px}
.out-stat-value{font-size:24px;font-weight:680;color:#0f172a;font-variant-numeric:tabular-nums;line-height:1.15}
.out-stat-value--up{color:#15803d}
.out-stat-value--down{color:#dc2626}
.out-stat-note{margin:0;font-size:11.5px;color:#94a3b8}

/* 比例条 */
.out-ratio{display:flex;flex-direction:column;gap:7px;min-width:0}
.out-ratio-bar{display:flex;height:10px;border-radius:5px;overflow:hidden;background:#e2e8f0;min-width:80px}
.out-ratio-up{background:#22c55e;transition:width .35s ease}
.out-ratio-down{background:#ef4444;transition:width .35s ease}
.out-ratio-none{background:#cbd5e1;transition:width .35s ease}
.out-ratio-legend{display:flex;align-items:center;gap:12px;flex-wrap:wrap;font-size:11.5px;color:#64748b}
.out-legend-dot{width:8px;height:8px;border-radius:2px;display:inline-block;margin-right:4px;vertical-align:middle}
.out-legend-dot--up{background:#22c55e}
.out-legend-dot--down{background:#ef4444}
.out-legend-dot--none{background:#cbd5e1}

/* ---- 筛选 ---- */
.out-filters{display:flex;align-items:center;gap:16px;flex-wrap:wrap;background:#fff;border:1px solid #e3e8ef;border-radius:8px;
  padding:10px 12px;box-shadow:0 1px 2px rgba(16,24,40,.04)}
.out-filter{display:flex;align-items:center;gap:8px;flex-wrap:wrap;min-width:0}
.out-filter-label{color:#94a3b8;font-size:12px;font-weight:500;display:inline-flex;align-items:center;gap:5px}
.out-seg{display:inline-flex;align-items:center;gap:2px;background:#f1f5f9;border-radius:8px;padding:3px;flex-wrap:wrap}
.out-seg-btn{height:28px;padding:0 12px;border:none;border-radius:6px;background:transparent;color:#475569;font-size:12.5px;
  font-weight:500;font-family:inherit;cursor:pointer;white-space:nowrap;transition:background .15s,color .15s,box-shadow .15s}
.out-seg-btn:hover{background:rgba(255,255,255,.75)}
.out-seg-btn.is-active{background:#fff;color:#2563eb;box-shadow:0 1px 2px rgba(16,24,40,.12)}
.out-seg-btn:focus-visible{outline:2px solid #2563eb;outline-offset:1px}

.out-date{height:36px;padding:0 10px;border:1px solid #e3e8ef;border-radius:8px;background:#fff;color:#1f2937;font-size:13px;
  font-family:inherit;outline:none;transition:border-color .15s,box-shadow .15s;min-width:140px}
.out-date:hover{border-color:#cbd5e1}
.out-date:focus{border-color:#2563eb;box-shadow:0 0 0 3px rgba(37,99,235,.15)}
.out-date-sep{color:#94a3b8;font-size:12px}

/* ---- 工具条 ---- */
.out-toolbar{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.out-check-all{display:inline-flex;align-items:center;gap:7px;font-size:12.5px;color:#475569;cursor:pointer;user-select:none}
.out-checkbox{width:16px;height:16px;accent-color:#2563eb;cursor:pointer;margin:0;flex:0 0 auto}
.out-selcount{color:#2563eb;font-size:12.5px;font-weight:500}
.out-toolbar-note{color:#94a3b8;font-size:12px}

/* ---- 卡片网格 ---- */
.out-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(196px,1fr));gap:14px}
.out-card{position:relative;background:#fff;border:1px solid #e3e8ef;border-radius:8px;overflow:hidden;
  box-shadow:0 1px 2px rgba(16,24,40,.04);display:flex;flex-direction:column;transition:border-color .15s,box-shadow .15s,transform .15s}
.out-card:hover{border-color:#c7d2e0;box-shadow:0 4px 14px rgba(16,24,40,.09)}
.out-card.is-selected{border-color:#2563eb;box-shadow:0 0 0 2px rgba(37,99,235,.16)}
.out-card.is-up{border-color:#86efac}
.out-card.is-down{border-color:#fca5a5}

.out-thumb{position:relative;display:block;width:100%;aspect-ratio:1/1;background:#f1f5f9;border:none;padding:0;
  cursor:zoom-in;overflow:hidden;font-family:inherit}
.out-thumb img{width:100%;height:100%;object-fit:cover;display:block;transition:transform .25s ease}
.out-thumb:hover img{transform:scale(1.04)}
.out-thumb:focus-visible{outline:2px solid #2563eb;outline-offset:-2px}

.out-badge{position:absolute;top:8px;left:8px;height:20px;padding:0 7px;border-radius:5px;background:rgba(15,23,42,.72);
  color:#fff;font-size:11px;font-weight:500;display:inline-flex;align-items:center;gap:4px;backdrop-filter:blur(4px);pointer-events:none}
.out-badge--up{background:rgba(21,128,61,.9)}
.out-badge--down{background:rgba(185,28,28,.9)}

.out-pick{position:absolute;top:8px;right:8px;width:22px;height:22px;display:flex;align-items:center;justify-content:center;
  background:rgba(255,255,255,.92);border-radius:5px;box-shadow:0 1px 3px rgba(16,24,40,.2);cursor:pointer}
.out-pick input{width:15px;height:15px;accent-color:#2563eb;cursor:pointer;margin:0}

.out-body{padding:9px 10px 10px;display:flex;flex-direction:column;gap:6px;min-width:0}
.out-meta{display:flex;flex-direction:column;gap:2px;min-width:0}
.out-meta-main{font-size:12.5px;font-weight:550;color:#1f2937;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.out-meta-sub{font-size:11.5px;color:#94a3b8;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.out-actions{display:flex;align-items:center;gap:6px;margin-top:2px}
.out-actions .out-spacer{flex:1 1 auto}

.out-vote{height:28px;padding:0 9px;border-radius:6px;border:1px solid #e3e8ef;background:#fff;color:#64748b;font-size:12px;
  font-family:inherit;font-weight:500;display:inline-flex;align-items:center;gap:5px;cursor:pointer;transition:all .15s}
.out-vote:hover:not(:disabled){background:#f8fafc;border-color:#cbd5e1;color:#334155}
.out-vote:focus-visible{outline:none;border-color:#2563eb;box-shadow:0 0 0 3px rgba(37,99,235,.16)}
.out-vote:disabled{opacity:.55;cursor:progress}
.out-vote--up.is-on{background:#f0fdf4;border-color:#86efac;color:#15803d;font-weight:600}
.out-vote--down.is-on{background:#fef2f2;border-color:#fca5a5;color:#b91c1c;font-weight:600}

/* ---- 分页 ---- */
.out-pager{display:flex;align-items:center;gap:8px;flex-wrap:wrap;justify-content:center;padding:4px 0 2px}
.out-pager-note{color:#64748b;font-size:12.5px;margin-right:auto}
.out-page-btn{min-width:32px;height:32px;padding:0 9px;border-radius:7px;border:1px solid #e3e8ef;background:#fff;color:#475569;
  font-size:12.5px;font-family:inherit;font-weight:500;display:inline-flex;align-items:center;justify-content:center;gap:4px;
  cursor:pointer;transition:all .15s;font-variant-numeric:tabular-nums}
.out-page-btn:hover:not(:disabled){background:#f8fafc;border-color:#c7d2e0}
.out-page-btn:focus-visible{outline:none;border-color:#2563eb;box-shadow:0 0 0 3px rgba(37,99,235,.16)}
.out-page-btn:disabled{opacity:.4;cursor:not-allowed}
.out-page-btn.is-active{background:#2563eb;border-color:#2563eb;color:#fff}
.out-page-gap{color:#cbd5e1;padding:0 2px;font-size:12px}

/* ---- 状态 ---- */
.out-placeholder{padding:8px}
.out-err{padding:26px 16px;text-align:center;color:#dc2626;font-size:13px;display:flex;flex-direction:column;align-items:center;gap:10px}
.out-notready{padding:26px 18px;display:flex;flex-direction:column;align-items:center;gap:10px;text-align:center}
.out-notready-title{font-weight:600;color:#0f172a;font-size:14px}
.out-notready-desc{color:#64748b;font-size:12.5px;max-width:560px;line-height:1.65}
.out-notready-code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11.5px;background:#f1f5f9;
  border:1px solid #e3e8ef;border-radius:6px;padding:8px 12px;color:#334155;text-align:left;line-height:1.7;
  white-space:pre-wrap;word-break:break-all;max-width:100%}
.out-loading{opacity:.55;transition:opacity .15s}
.out-skel-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(196px,1fr));gap:14px}
.out-skel-card{border:1px solid #e3e8ef;border-radius:8px;overflow:hidden;background:#fff}
.out-skel-img{width:100%;aspect-ratio:1/1;background:linear-gradient(90deg,#eef2f7 25%,#e2e8f0 37%,#eef2f7 63%);
  background-size:400% 100%;animation:out-shimmer 1.4s ease infinite}
.out-skel-line{height:10px;border-radius:5px;margin:10px;background:linear-gradient(90deg,#eef2f7 25%,#e2e8f0 37%,#eef2f7 63%);
  background-size:400% 100%;animation:out-shimmer 1.4s ease infinite}
@keyframes out-shimmer{0%{background-position:100% 50%}100%{background-position:0 50%}}

@media (prefers-reduced-motion:reduce){
  .out-skel-img,.out-skel-line{animation:none}
  .out-thumb img,.out-ratio-up,.out-ratio-down,.out-ratio-none{transition:none}
}
@media (max-width:900px){
  .out-stats{grid-template-columns:repeat(2,minmax(0,1fr))}
  .out-stat--ratio{grid-column:1 / -1}
  .out-grid,.out-skel-grid{grid-template-columns:repeat(auto-fill,minmax(150px,1fr))}
  .out-filters{gap:10px}
}
@media (max-width:560px){
  .out-stats{grid-template-columns:minmax(0,1fr)}
  .out-grid,.out-skel-grid{grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
  .out-meta-sub{display:none}
  .out-pager-note{width:100%;margin:0 0 4px;text-align:center}
  .out-page-btn{min-width:30px;height:30px;padding:0 7px}
}
`;

function ensureStyle() {
  if (typeof document === 'undefined') return;
  if (document.querySelector('style[data-outputsstyle]')) return;
  const style = document.createElement('style');
  style.setAttribute('data-outputsstyle', '');
  style.textContent = STYLE;
  document.head.appendChild(style);
}

/* ==================================================================== */
/* 数据规范化                                                            */
/* ==================================================================== */

/**
 * 后端 items 的元素形状尚未最终确定，这里按多种别名兼容，
 * 统一输出 { key, generationId, imageId, url, width, height, rating, createdAt, sku, project, title, kind }
 */
function normalizeItem(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const gen = raw.generation && typeof raw.generation === 'object' ? raw.generation : {};
  const image = raw.image && typeof raw.image === 'object' ? raw.image : {};
  const item = raw.item && typeof raw.item === 'object' ? raw.item : {};
  const project = raw.project && typeof raw.project === 'object' ? raw.project : {};
  const sku = raw.sku && typeof raw.sku === 'object' ? raw.sku : {};

  const generationId = String(
    raw.generationId ?? raw.generation_id ?? gen.id ?? raw.genId ?? '',
  );
  let imageId = String(raw.imageId ?? raw.image_id ?? image.id ?? '');
  const url = String(raw.url ?? image.url ?? raw.publicUrl ?? raw.src ?? '');
  if (!url) return null;

  // 老数据个别没有 imageId，用 url 兜底保证 key 唯一
  if (!imageId) imageId = url.replace(/^.*\//, '').replace(/[?#].*$/, '');

  const createdAt = raw.createdAt ?? raw.created_at ?? gen.createdAt ?? gen.created_at ?? raw.finishedAt ?? '';
  const ratingRaw = raw.rating ?? raw.ratingValue ?? image.rating ?? gen.rating ?? 0;

  const width = num(raw.width ?? image.width, 0);
  const height = num(raw.height ?? image.height, 0);
  const skuCode = String(
    raw.skuCode ?? raw.sku_code ?? sku.code ?? project.skuCode ?? project.sku_code ?? item.skuCode ?? '',
  );
  const projectName = String(raw.projectName ?? project.name ?? '');
  const model = String(raw.model ?? gen.model ?? '');
  const kind = String(raw.kind ?? gen.kind ?? 'generate');

  const titleParts = [skuCode || projectName || '产出图'];
  if (createdAt) titleParts.push(fmt.datetime(createdAt));
  if (width && height) titleParts.push(`${width}×${height}`);

  return {
    key: keyOf(generationId, imageId),
    generationId,
    imageId,
    url,
    width,
    height,
    rating: normalizeRating(ratingRaw),
    createdAt,
    sku: skuCode,
    project: projectName,
    model,
    kind,
    title: titleParts.filter(Boolean).join(' · '),
    raw,
  };
}

/** 统计数字规范化 */
function normalizeCounts(c) {
  const src = c && typeof c === 'object' ? c : {};
  const like = num(src.like ?? src.liked ?? src.up ?? src.likeCount ?? src.upCount, 0);
  const dislike = num(src.dislike ?? src.disliked ?? src.down ?? src.dislikeCount ?? src.downCount, 0);
  const unrated = num(src.unrated ?? src.none ?? src.noRating ?? 0, 0);
  const total = num(src.total ?? src.all, 0) || like + dislike + unrated;
  return { like, dislike, unrated, total };
}

/** 好评率：优先用后端 ratio，否则用 counts 现算；返回 0~1 */
function computeRatio(ratioRaw, counts) {
  const r = Number(ratioRaw);
  if (Number.isFinite(r)) {
    // 兼容后端给 0~1 或 0~100 两种口径
    if (r > 1) return Math.min(1, r / 100);
    return Math.min(1, Math.max(0, r));
  }
  const rated = counts.like + counts.dislike;
  return rated > 0 ? counts.like / rated : 0;
}

/** 分页页码（带省略） */
function pageList(current, totalPages) {
  if (totalPages <= 7) {
    return Array.from({ length: totalPages }, (_, i) => i + 1);
  }
  const out = [1];
  const start = Math.max(2, current - 1);
  const end = Math.min(totalPages - 1, current + 1);
  if (start > 2) out.push('…');
  for (let p = start; p <= end; p += 1) out.push(p);
  if (end < totalPages - 1) out.push('…');
  out.push(totalPages);
  return out;
}

/* ==================================================================== */
/* 页面                                                                 */
/* ==================================================================== */

/**
 * @param {HTMLElement} container
 * @param {{params?:object,user?:object,navigate?:Function,api?:object,ui?:object,store?:object}} ctx
 */
export default function mount(container, ctx = {}) {
  if (!container) throw new Error('outputs: 缺少挂载容器');
  ensureStyle();

  const api = ctx.api || apiModule;
  uiNs = (ctx.ui && typeof ctx.ui === 'object' ? ctx.ui : null) || uiDefault;
  const uiLightbox = (uiNs && uiNs.lightbox) || lightbox;
  const uiDownload = (uiNs && uiNs.download) || downloadBlob;
  const params = ctx.params || {};

  /* ---------------- 状态 ---------------- */
  const state = {
    page: Math.max(1, num(params.page, 1)),
    size: PAGE_SIZE,
    from: typeof params.from === 'string' ? params.from : '',
    to: typeof params.to === 'string' ? params.to : '',
    rating: RATING_SEG.some((s) => s.value === params.rating) ? String(params.rating) : '',
    items: [],
    counts: { like: 0, dislike: 0, unrated: 0, total: 0 },
    ratio: 0,
    total: null,          // 服务端返回的总条数；未知时用「本页是否满页」判断
    selected: new Set(),
    loading: false,
    loaded: false,
    error: '',
    notReady: false,
    busyVote: new Set(),
    downloading: false,
  };

  let destroyed = false;
  let debounceTimer = null;

  /* ---------------- 骨架 ---------------- */
  const statsEl = el('section', { class: 'out-stats' });
  const filterEl = el('section', { class: 'out-filters' });
  const toolbarEl = el('section', { class: 'out-toolbar' });
  const gridEl = el('section', { class: 'out-grid' });
  const pagerEl = el('nav', { class: 'out-pager', 'aria-label': '分页' });

  const btnRefresh = el(
    'button',
    { class: 'out-btn', type: 'button', title: '重新加载', onClick: () => load({ silent: false }) },
    icon('refresh', 16),
    '刷新',
  );

  const root = el(
    'div',
    { class: 'out' },
    el(
      'header',
      { class: 'out-head' },
      el(
        'div',
        {},
        el('h1', { class: 'out-title' }, '总产出库'),
        el('p', { class: 'out-sub' }, '汇总所有已生成的产出图，逐张评价点赞 / 倒赞，并集中打包下载。'),
      ),
      el('div', { class: 'out-spacer' }),
      el('div', { class: 'out-head-actions' }, btnRefresh),
    ),
    statsEl,
    filterEl,
    toolbarEl,
    gridEl,
    pagerEl,
  );

  if (container.replaceChildren) container.replaceChildren(root);
  else {
    container.textContent = '';
    container.appendChild(root);
  }

  /* ================================================================ */
  /* 顶部统计                                                          */
  /* ================================================================ */

  function renderStats() {
    const c = state.counts;
    const ratioPct = Math.round(state.ratio * 1000) / 10;
    const rated = c.like + c.dislike;
    const total = c.total || c.like + c.dislike + c.unrated;

    const upShare = total > 0 ? (c.like / total) * 100 : 0;
    const downShare = total > 0 ? (c.dislike / total) * 100 : 0;

    statsEl.replaceChildren(
      el(
        'article',
        { class: 'out-stat' },
        el('span', { class: 'out-stat-label' }, icon('images', 14), '总产出'),
        el('span', { class: 'out-stat-value' }, fmt.number(total)),
        el('p', { class: 'out-stat-note' }, `已评价 ${fmt.number(rated)} 张 · 未评价 ${fmt.number(c.unrated)} 张`),
      ),
      el(
        'article',
        { class: 'out-stat' },
        el('span', { class: 'out-stat-label' }, thumbIcon(true, 14), '点赞'),
        el('span', { class: 'out-stat-value out-stat-value--up' }, fmt.number(c.like)),
        el('p', { class: 'out-stat-note' }, `占全部产出 ${total ? ((c.like / total) * 100).toFixed(1) : '0.0'}%`),
      ),
      el(
        'article',
        { class: 'out-stat' },
        el('span', { class: 'out-stat-label' }, thumbIcon(false, 14), '倒赞'),
        el('span', { class: 'out-stat-value out-stat-value--down' }, fmt.number(c.dislike)),
        el('p', { class: 'out-stat-note' }, `占全部产出 ${total ? ((c.dislike / total) * 100).toFixed(1) : '0.0'}%`),
      ),
      el(
        'article',
        { class: 'out-stat out-stat--ratio' },
        el('span', { class: 'out-stat-label' }, '好评率'),
        el('div', { class: 'out-ratio' },
          el('span', { class: 'out-stat-value', style: { fontSize: '22px' } }, `${ratioPct.toFixed(1)}%`),
          el('div', { class: 'out-ratio-bar', title: `点赞 ${c.like} / 倒赞 ${c.dislike} / 未评价 ${c.unrated}` },
            el('i', { class: 'out-ratio-up', style: { width: `${upShare}%` } }),
            el('i', { class: 'out-ratio-down', style: { width: `${downShare}%` } }),
            el('i', { class: 'out-ratio-none', style: { width: `${Math.max(0, 100 - upShare - downShare)}%` } }),
          ),
          el('div', { class: 'out-ratio-legend' },
            el('span', {}, el('i', { class: 'out-legend-dot out-legend-dot--up' }), `赞 ${fmt.number(c.like)}`),
            el('span', {}, el('i', { class: 'out-legend-dot out-legend-dot--down' }), `踩 ${fmt.number(c.dislike)}`),
            el('span', {}, el('i', { class: 'out-legend-dot out-legend-dot--none' }), `未评 ${fmt.number(c.unrated)}`),
          ),
        ),
      ),
    );
  }

  /* ================================================================ */
  /* 筛选                                                              */
  /* ================================================================ */

  const ratingBtns = new Map();

  function buildRatingSeg() {
    const wrap = el('div', { class: 'out-seg', role: 'group', 'aria-label': '评分筛选' });
    for (const opt of RATING_SEG) {
      const btn = el(
        'button',
        {
          class: `out-seg-btn${state.rating === opt.value ? ' is-active' : ''}`,
          type: 'button',
          'aria-pressed': String(state.rating === opt.value),
          onClick: () => {
            if (state.rating === opt.value) return;
            state.rating = opt.value;
            for (const [v, b] of ratingBtns) {
              const on = v === state.rating;
              b.classList.toggle('is-active', on);
              b.setAttribute('aria-pressed', String(on));
            }
            state.page = 1;
            syncHash();
            load({ silent: false });
          },
        },
        opt.label,
      );
      ratingBtns.set(opt.value, btn);
      wrap.appendChild(btn);
    }
    return wrap;
  }

  const fromInput = el('input', {
    class: 'out-date',
    type: 'date',
    value: state.from,
    'aria-label': '起始日期',
    onChange: () => onDateChange('from', fromInput.value),
  });

  const toInput = el('input', {
    class: 'out-date',
    type: 'date',
    value: state.to,
    'aria-label': '结束日期',
    onChange: () => onDateChange('to', toInput.value),
  });

  const btnClearDate = el(
    'button',
    { class: 'out-btn out-btn--sm', type: 'button', title: '清除日期筛选', onClick: () => {
      fromInput.value = '';
      toInput.value = '';
      if (!state.from && !state.to) return;
      state.from = '';
      state.to = '';
      state.page = 1;
      syncHash();
      load({ silent: false });
    } },
    '清除',
  );

  function onDateChange(which, value) {
    const v = String(value || '');
    if (state[which] === v) return;
    state[which] = v;
    state.page = 1;
    syncHash();
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      if (!destroyed) load({ silent: false });
    }, 300);
  }

  filterEl.replaceChildren(
    el(
      'div',
      { class: 'out-filter' },
      el('span', { class: 'out-filter-label' }, calendarIcon(14), '日期'),
      fromInput,
      el('span', { class: 'out-date-sep' }, '至'),
      toInput,
      btnClearDate,
    ),
    el('div', { class: 'out-filter' }, el('span', { class: 'out-filter-label' }, icon('filter', 13), '评分'), buildRatingSeg()),
  );

  /* ================================================================ */
  /* 工具条（全选 / 批量下载 / 全部下载）                                */
  /* ================================================================ */

  const checkAll = el('input', {
    class: 'out-checkbox',
    type: 'checkbox',
    'aria-label': '全选当前页',
    onChange: () => {
      const on = !!checkAll.checked;
      state.selected.clear();
      if (on) for (const it of state.items) state.selected.add(it.key);
      refreshSelectionUi();
    },
  });

  const selCountEl = el('span', { class: 'out-selcount' });

  const btnDownloadSel = el(
    'button',
    { class: 'out-btn', type: 'button', disabled: true, onClick: () => downloadSelected() },
    icon('download', 16),
    '下载选中',
  );

  const btnDownloadAll = el(
    'button',
    { class: 'out-btn out-btn--primary', type: 'button', onClick: () => downloadAll() },
    icon('download', 16),
    '全部下载',
  );

  const toolbarNote = el('span', { class: 'out-toolbar-note' });

  toolbarEl.replaceChildren(
    el('label', { class: 'out-check-all' }, checkAll, '全选本页'),
    selCountEl,
    el('div', { class: 'out-spacer' }),
    btnDownloadSel,
    btnDownloadAll,
    toolbarNote,
  );

  function refreshSelectionUi() {
    const n = state.selected.size;
    selCountEl.textContent = n > 0 ? `已选 ${n} 张` : '';
    btnDownloadSel.disabled = n === 0 || state.downloading;
    btnDownloadSel.replaceChildren(icon('download', 16), document.createTextNode(n > 0 ? `下载选中（${n}）` : '下载选中'));

    const pageKeys = state.items.map((i) => i.key);
    const selectedOnPage = pageKeys.filter((k) => state.selected.has(k)).length;
    checkAll.checked = pageKeys.length > 0 && selectedOnPage === pageKeys.length;
    checkAll.indeterminate = selectedOnPage > 0 && selectedOnPage < pageKeys.length;
    checkAll.disabled = pageKeys.length === 0;

    for (const card of gridEl.querySelectorAll('.out-card')) {
      const k = card.dataset.key;
      if (!k) continue;
      card.classList.toggle('is-selected', state.selected.has(k));
      const cb = card.querySelector('.out-pick input');
      if (cb) cb.checked = state.selected.has(k);
    }
  }

  /* ================================================================ */
  /* 图卡                                                              */
  /* ================================================================ */

  function buildCard(it) {
    const card = el('article', {
      class: `out-card${state.selected.has(it.key) ? ' is-selected' : ''}${it.rating === 1 ? ' is-up' : ''}${it.rating === -1 ? ' is-down' : ''}`,
      dataset: { key: it.key },
    });

    /* 缩略图 → lightbox */
    const img = el('img', {
      src: it.url,
      alt: it.title,
      loading: 'lazy',
      decoding: 'async',
    });
    img.addEventListener('error', () => {
      if (img.dataset.failed === '1') return;
      img.dataset.failed = '1';
      img.src = SITE_PLACEHOLDER;
    });

    const badge = el('span', {
      class: `out-badge${it.rating === 1 ? ' out-badge--up' : it.rating === -1 ? ' out-badge--down' : ''}`,
      style: it.rating ? undefined : { display: 'none' },
    }, it.rating === 1 ? thumbIcon(true, 11) : it.rating === -1 ? thumbIcon(false, 11) : null,
      it.rating === 1 ? '赞' : it.rating === -1 ? '踩' : '');

    const thumbBtn = el(
      'button',
      {
        class: 'out-thumb',
        type: 'button',
        title: '查看大图',
        onClick: () => openViewer(it),
      },
      img,
      badge,
    );

    /* 勾选 */
    const pickBox = el('input', {
      class: 'out-checkbox',
      type: 'checkbox',
      checked: state.selected.has(it.key),
      'aria-label': '选择这张图',
      onChange: (ev) => {
        if (ev.target.checked) state.selected.add(it.key);
        else state.selected.delete(it.key);
        card.classList.toggle('is-selected', state.selected.has(it.key));
        refreshSelectionUi();
      },
    });

    /* 元信息 */
    const mainText = it.sku || it.project || (it.generationId ? `产出 ${it.generationId.slice(0, 8)}` : '产出图');
    const subParts = [];
    if (it.createdAt) subParts.push(fmt.relative(it.createdAt));
    if (it.width && it.height) subParts.push(`${it.width}×${it.height}`);
    if (it.model) subParts.push(it.model);

    /* 赞 / 踩 */
    const upBtn = el(
      'button',
      {
        class: `out-vote out-vote--up${it.rating === 1 ? ' is-on' : ''}`,
        type: 'button',
        title: it.rating === 1 ? '取消点赞' : '点赞',
        'aria-pressed': String(it.rating === 1),
        onClick: () => vote(it, 1, upBtn, downBtn, card, badge),
      },
      thumbIcon(true, 13),
      '赞',
    );

    const downBtn = el(
      'button',
      {
        class: `out-vote out-vote--down${it.rating === -1 ? ' is-on' : ''}`,
        type: 'button',
        title: it.rating === -1 ? '取消倒赞' : '倒赞',
        'aria-pressed': String(it.rating === -1),
        onClick: () => vote(it, -1, upBtn, downBtn, card, badge),
      },
      thumbIcon(false, 13),
      '踩',
    );

    const dlBtn = el(
      'button',
      {
        class: 'out-btn out-btn--icon',
        type: 'button',
        title: '下载这张图',
        onClick: () => downloadOne(it, dlBtn),
      },
      icon('download', 15),
    );

    card.append(
      thumbBtn,
      el('div', { class: 'out-pick' }, pickBox),
      el(
        'div',
        { class: 'out-body' },
        el(
          'div',
          { class: 'out-meta' },
          el('span', { class: 'out-meta-main', title: mainText }, mainText),
          el('span', { class: 'out-meta-sub', title: it.title }, subParts.join(' · ') || '—'),
        ),
        el('div', { class: 'out-actions' }, upBtn, downBtn, el('div', { class: 'out-spacer' }), dlBtn),
      ),
    );

    // 暴露给 vote 更新用
    card._it = it;
    card._upBtn = upBtn;
    card._downBtn = downBtn;
    card._badge = badge;
    return card;
  }

  /** 打开大图浏览（当前页所有图片，从这张开始） */
  function openViewer(target) {
    const startIndex = Math.max(0, state.items.findIndex((i) => i.key === target.key));
    const list = state.items.map((i) => ({
      url: i.url,
      title: i.title,
      caption: i.rating === 1 ? '👍' : i.rating === -1 ? '👎' : '',
    }));
    try {
      uiLightbox(list, startIndex, { title: '产出图预览' });
    } catch (err) {
      // 降级：新窗口打开
      toast(`打开预览失败：${err?.message || err}`, 'danger');
    }
  }

  /* ================================================================ */
  /* 评分                                                              */
  /* ================================================================ */

  async function vote(it, dir, upBtn, downBtn, card, badge) {
    if (destroyed) return;
    const prev = it.rating;
    // 再次点击同一方向 → 取消评价（rating 0）
    const next = prev === dir ? 0 : dir;

    if (state.busyVote.has(it.key)) return;
    state.busyVote.add(it.key);
    upBtn.disabled = true;
    downBtn.disabled = true;

    const applyLocal = (value) => {
      // 统计增量：把旧值撤掉、新值加上
      const c = state.counts;
      if (prev === 1) c.like = Math.max(0, c.like - 1);
      if (prev === -1) c.dislike = Math.max(0, c.dislike - 1);
      if (prev === 0) c.unrated = Math.max(0, c.unrated - 1);
      if (value === 1) c.like += 1;
      if (value === -1) c.dislike += 1;
      if (value === 0) c.unrated += 1;
      state.ratio = computeRatio(undefined, c);

      it.rating = value;
      upBtn.classList.toggle('is-on', value === 1);
      downBtn.classList.toggle('is-on', value === -1);
      upBtn.setAttribute('aria-pressed', String(value === 1));
      downBtn.setAttribute('aria-pressed', String(value === -1));
      upBtn.title = value === 1 ? '取消点赞' : '点赞';
      downBtn.title = value === -1 ? '取消倒赞' : '倒赞';
      card.classList.toggle('is-up', value === 1);
      card.classList.toggle('is-down', value === -1);

      badge.className = `out-badge${value === 1 ? ' out-badge--up' : value === -1 ? ' out-badge--down' : ''}`;
      badge.style.display = value ? '' : 'none';
      badge.replaceChildren(
        value === 1 ? thumbIcon(true, 11) : value === -1 ? thumbIcon(false, 11) : document.createTextNode(''),
        document.createTextNode(value === 1 ? '赞' : value === -1 ? '踩' : ''),
      );

      renderStats();
    };

    applyLocal(next); // 乐观更新

    try {
      await api.post(
        `/api/generations/${encodeURIComponent(it.generationId)}/images/${encodeURIComponent(it.imageId)}/rating`,
        { rating: next },
      );
      if (destroyed) return;
      if (next === 0) toast('已取消评价', 'info', 1400);
      else toast(next === 1 ? '已点赞' : '已倒赞', next === 1 ? 'success' : 'warn', 1400);
      // 评分会改变筛选归组（如「未评价」筛选下点赞后应消失），静默重载
      if (state.rating) load({ silent: true });
    } catch (err) {
      if (destroyed) return;
      applyLocal(prev); // 回滚
      toast(`评价失败：${err?.message || err}`, 'danger');
    } finally {
      state.busyVote.delete(it.key);
      if (!destroyed) {
        upBtn.disabled = false;
        downBtn.disabled = false;
      }
    }
  }

  /* ================================================================ */
  /* 下载                                                              */
  /* ================================================================ */

  function baseQuery() {
    const q = {};
    if (state.from) q.from = state.from;
    if (state.to) q.to = state.to;
    if (state.rating) q.rating = state.rating;
    return q;
  }

  function toQueryString(q) {
    const sp = new URLSearchParams();
    for (const [k, v] of Object.entries(q)) {
      if (v === undefined || v === null || v === '') continue;
      sp.append(k, String(v));
    }
    const s = sp.toString();
    return s ? `?${s}` : '';
  }

  function stampName(prefix) {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    return `${prefix}-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}.zip`;
  }

  async function fetchZip(query, filename, btn, idleLabel) {
    if (state.downloading) return;
    state.downloading = true;
    const targets = [btnDownloadSel, btnDownloadAll];
    const prevLabel = btn ? btn.textContent : '';
    for (const b of targets) b.disabled = true;
    if (btn) btn.replaceChildren(icon('download', 16), document.createTextNode('打包中…'));

    try {
      const blob = await api.getBlob(`/api/outputs/download.zip${toQueryString(query)}`);
      if (destroyed) return;
      if (!blob || !blob.size) {
        toast('没有可下载的图片', 'warn');
        return;
      }
      uiDownload(blob, filename);
      toast(`已开始下载（${fmt.bytes(blob.size)}）`, 'success');
    } catch (err) {
      if (destroyed) return;
      const msg = err?.message || String(err);
      if (err?.status === 404) {
        toast('下载接口未就绪（GET /api/outputs/download.zip）', 'warn');
      } else {
        toast(`下载失败：${msg}`, 'danger');
      }
    } finally {
      state.downloading = false;
      if (!destroyed) {
        refreshSelectionUi();
        btnDownloadAll.disabled = false;
        if (btn) btn.replaceChildren(icon('download', 16), document.createTextNode(idleLabel || prevLabel));
      }
    }
  }

  /** 全部下载：沿用当前筛选 */
  async function downloadAll() {
    const scope = [];
    if (state.from || state.to) scope.push('日期筛选内');
    if (state.rating) scope.push(`「${RATING_SEG.find((s) => s.value === state.rating)?.label || ''}」`);
    const total = state.total ?? state.counts.total;
    const ok = await confirmDialog({
      title: '下载全部产出图',
      message: `将按当前筛选${scope.length ? `（${scope.join(' / ')}）` : '（不筛选，即全部产出）'}打包为 zip 下载${total ? `，共约 ${fmt.number(total)} 张` : ''}。图片较多时可能需要等待一会儿，确定继续吗？`,
      confirmText: '开始打包',
      cancelText: '取消',
    });
    if (!ok) return;
    await fetchZip(baseQuery(), stampName('产出图'), btnDownloadAll, '全部下载');
  }

  /** 批量下载：只看勾选的图 */
  async function downloadSelected() {
    const n = state.selected.size;
    if (!n) return;
    const images = Array.from(state.selected).join(',');
    await fetchZip({ ...baseQuery(), images }, stampName(`选中${n}张`), btnDownloadSel, `下载选中（${n}）`);
  }

  /** 单张下载：直接拿原图 */
  async function downloadOne(it, btn) {
    if (btn.disabled) return;
    btn.disabled = true;
    try {
      const blob = await api.getBlob(it.url);
      if (destroyed) return;
      const ext = (it.url.match(/\.(png|jpe?g|webp)$/i) || [])[1] || 'png';
      const base = (it.sku || it.generationId || 'output').toString().replace(/[^\w\u4e00-\u9fa5-]+/g, '_');
      uiDownload(blob, `${base}-${String(it.imageId).slice(-6)}.${ext}`);
    } catch (err) {
      if (destroyed) return;
      toast(`下载失败：${err?.message || err}`, 'danger');
    } finally {
      if (!destroyed) btn.disabled = false;
    }
  }

  /* ================================================================ */
  /* 分页                                                              */
  /* ================================================================ */

  function totalPages() {
    if (state.total && state.total > 0) return Math.max(1, Math.ceil(state.total / state.size));
    // 服务端未给 total：用是否满页推断（满页则假设还有下一页）
    return state.items.length < state.size ? state.page : state.page + 1;
  }

  function goto(p) {
    const target = Math.max(1, Math.floor(num(p, 1)));
    if (target === state.page) return;
    state.page = target;
    syncHash();
    load({ silent: false });
    if (typeof window !== 'undefined') window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function renderPager() {
    const last = totalPages();
    const total = state.total ?? state.counts.total;
    const canPrev = state.page > 1;
    const canNext = state.page < last;

    pagerEl.replaceChildren(
      el(
        'span',
        { class: 'out-pager-note' },
        `第 ${state.page} / ${last} 页`,
        total ? ` · 共 ${fmt.number(total)} 张` : state.items.length ? ` · 本页 ${state.items.length} 张` : '',
      ),
      el(
        'button',
        { class: 'out-page-btn', type: 'button', disabled: !canPrev, title: '上一页', onClick: () => goto(state.page - 1) },
        icon('chevronLeft', 14),
      ),
      ...pageList(state.page, last).map((p) =>
        p === '…'
          ? el('span', { class: 'out-page-gap' }, '…')
          : el(
              'button',
              {
                class: `out-page-btn${p === state.page ? ' is-active' : ''}`,
                type: 'button',
                'aria-current': p === state.page ? 'page' : undefined,
                onClick: () => goto(p),
              },
              String(p),
            ),
      ),
      el(
        'button',
        { class: 'out-page-btn', type: 'button', disabled: !canNext, title: '下一页', onClick: () => goto(state.page + 1) },
        icon('chevronRight', 14),
      ),
    );
  }

  /* ================================================================ */
  /* 状态渲染                                                          */
  /* ================================================================ */

  function renderSkeleton() {
    const cards = [];
    for (let i = 0; i < 8; i += 1) {
      cards.push(
        el('div', { class: 'out-skel-card' },
          el('div', { class: 'out-skel-img' }),
          el('div', { class: 'out-skel-line', style: { width: '62%' } }),
          el('div', { class: 'out-skel-line', style: { width: '40%' } }),
        ),
      );
    }
    gridEl.replaceChildren(...cards);
    gridEl.className = 'out-grid';
    pagerEl.replaceChildren();
  }

  function renderEmpty() {
    const filtered = state.from || state.to || state.rating;
    gridEl.replaceChildren(
      el('div', { class: 'out-placeholder', style: { gridColumn: '1 / -1' } },
        emptyState({
          icon: 'images',
          title: filtered ? '没有符合条件的产出图' : '还没有产出图',
          desc: filtered
            ? '试试放宽日期区间，或把评分筛选切回「全部」。'
            : '去工作台生成一批图，产出会自动汇总到这里。',
          action: filtered
            ? el('button', {
                class: 'out-btn', type: 'button',
                onClick: () => {
                  state.from = ''; state.to = ''; state.rating = ''; state.page = 1;
                  fromInput.value = ''; toInput.value = '';
                  for (const [v, b] of ratingBtns) {
                    const on = v === '';
                    b.classList.toggle('is-active', on);
                    b.setAttribute('aria-pressed', String(on));
                  }
                  syncHash();
                  load({ silent: false });
                },
              }, '清除筛选')
            : null,
        }),
      ),
    );
    pagerEl.replaceChildren();
  }

  function renderNotReady() {
    gridEl.replaceChildren(
      el('div', { class: 'out-placeholder', style: { gridColumn: '1 / -1' } },
        el('div', { class: 'out-notready' },
          el('div', { class: 'out-notready-title' }, '总产出库接口尚未就绪'),
          el('p', { class: 'out-notready-desc' },
            '页面已按约定契约实现，后端补上以下三个接口后即可正常使用：'),
          el('pre', { class: 'out-notready-code' },
            'GET  /api/outputs?page&size&from&to&rating\n' +
            '     -> { items: [...], counts: { like, dislike, unrated, total }, ratio, total }\n\n' +
            'POST /api/generations/:id/images/:imageId/rating\n' +
            '     body { rating: 1 | -1 | 0 }\n\n' +
            'GET  /api/outputs/download.zip?from&to&rating&images=genId:imageId,...'),
          el('button', { class: 'out-btn out-btn--primary', type: 'button', onClick: () => load({ silent: false }) }, '重新检查'),
        ),
      ),
    );
    pagerEl.replaceChildren();
  }

  function renderError() {
    gridEl.replaceChildren(
      el('div', { class: 'out-placeholder', style: { gridColumn: '1 / -1' } },
        el('div', { class: 'out-err' },
          el('div', {}, `加载失败：${state.error}`),
          el('button', { class: 'out-btn out-btn--primary', type: 'button', onClick: () => load({ silent: false }) }, '重试'),
        ),
      ),
    );
    pagerEl.replaceChildren();
  }

  function renderGrid() {
    gridEl.className = 'out-grid';
    if (state.notReady) return renderNotReady();
    if (state.error) return renderError();
    if (!state.items.length) return renderEmpty();
    gridEl.replaceChildren(...state.items.map(buildCard));
    refreshSelectionUi();
  }

  /* ================================================================ */
  /* 数据加载                                                          */
  /* ================================================================ */

  async function load(opts = {}) {
    if (destroyed || state.loading) return;
    state.loading = true;
    const silent = !!opts.silent;

    if (!state.loaded) renderSkeleton();
    gridEl.classList.toggle('out-loading', silent);
    btnRefresh.disabled = true;

    try {
      const query = { page: state.page, size: state.size, ...baseQuery() };
      const res = await api.get('/api/outputs', query);
      if (destroyed) return;

      const rawItems = Array.isArray(res?.items) ? res.items : [];
      state.items = rawItems.map(normalizeItem).filter(Boolean);
      state.counts = normalizeCounts(res?.counts);
      state.ratio = computeRatio(res?.ratio, state.counts);
      state.total = Number.isFinite(Number(res?.total))
        ? Number(res.total)
        : Number.isFinite(Number(res?.counts?.total))
          ? Number(res.counts.total)
          : null;

      state.error = '';
      state.notReady = false;
      state.loaded = true;

      // 清理选中项：只保留仍在当前列表里的（切筛选/翻页后不残留旧勾选）
      const present = new Set(state.items.map((i) => i.key));
      for (const k of Array.from(state.selected)) {
        if (!present.has(k)) state.selected.delete(k);
      }

      renderStats();
      renderGrid();
      renderPager();
      refreshSelectionUi();
    } catch (err) {
      if (destroyed) return;
      const msg = err?.message || String(err);
      const notReady = err?.status === 404 || /接口不存在|not found/i.test(msg);
      state.error = notReady ? '' : msg;
      state.notReady = notReady;

      if (notReady) {
        // 接口未实现：统计条归零，正文给出契约提示
        state.items = [];
        state.counts = { like: 0, dislike: 0, unrated: 0, total: 0 };
        state.ratio = 0;
        renderStats();
        renderNotReady();
        if (!silent) toast('总产出库接口尚未就绪', 'warn');
      } else {
        renderError();
        if (!silent) toast(`加载失败：${msg}`, 'danger');
      }
    } finally {
      state.loading = false;
      btnRefresh.disabled = false;
      gridEl.classList.remove('out-loading');
    }
  }

  /* ================================================================ */
  /* URL 同步（便于分享/刷新保持筛选）                                   */
  /* ================================================================ */

  function syncHash() {
    if (typeof window === 'undefined' || !window.location) return;
    const q = new URLSearchParams();
    if (state.page > 1) q.set('page', String(state.page));
    if (state.from) q.set('from', state.from);
    if (state.to) q.set('to', state.to);
    if (state.rating) q.set('rating', state.rating);
    const qs = q.toString();
    const next = `#/outputs${qs ? `?${qs}` : ''}`;
    if (window.location.hash !== next) {
      try {
        history.replaceState(null, '', next);
      } catch {
        /* 某些环境不允许改 hash，忽略 */
      }
    }
  }

  /* ---------------- 启动 ---------------- */
  renderStats();
  renderSkeleton();
  load({ silent: true });

  /* ---------------- 销毁 ---------------- */
  return {
    destroy() {
      if (destroyed) return;
      destroyed = true;
      if (debounceTimer) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
      state.selected.clear();
      state.busyVote.clear();
      state.items = [];
      if (root.parentNode) root.parentNode.removeChild(root);
    },
  };
}
