/**
 * SKU 管理页面（v2）
 * ------------------------------------------------------------------
 * 列表（#/skus）：左侧 SKU 类型分类栏（鞋款 / 衣装 / 裤装）+ 搜索 + 卡片网格 + 新建
 * 详情（#/skus/:id）：款号/名称就地编辑、颜色版本管理、
 *                    按「颜色版本 × 角度」分组的素材上传与管理（拖拽排序、改角度、删除）
 *
 * 鞋款角度：45° / 左侧 / 右侧 / 鞋底（后端规范值 view_45 / left / right / sole）
 * 建档要快：先选颜色版本 → 点角度格 → 选图，一张即上传；
 *          也可以一次拖入多张，批量设角度后一键上传。
 */

import { api } from '../api.js';
import {
  el, icon, toast, confirmDialog, modal, lightbox, skeleton, emptyState,
  fmt, badge, progressBar, filePicker, dragDropZone,
} from '../ui.js';

/* ==================================================================== */
/* 常量                                                                  */
/* ==================================================================== */

const TYPES = [
  { key: 'shoes', label: '鞋款', icon: 'box' },
  { key: 'apparel', label: '衣装', icon: 'layers' },
  { key: 'pants', label: '裤装', icon: 'columns' },
  { key: 'accessories', label: '配饰', icon: 'sparkles' },
];

const TYPE_LABEL = Object.fromEntries(TYPES.map((t) => [t.key, t.label]));

/** 角度词表：鞋款用 v2 规范值；衣装/裤装用通用视角 */
const ANGLES_BY_TYPE = {
  shoes: [
    ['view_45', '45°'],
    ['left', '左侧'],
    ['right', '右侧'],
    ['sole', '鞋底'],
    ['front', '正面'],
    ['back', '背面'],
    ['top', '俯视'],
    ['detail', '细节'],
    ['other', '其他'],
  ],
  apparel: [
    ['front', '正面'],
    ['back', '背面'],
    ['side', '侧面'],
    ['detail', '细节'],
    ['flat', '平铺'],
    ['other', '其他'],
  ],
  pants: [
    ['front', '正面'],
    ['side', '侧面'],
    ['back', '背面'],
    ['detail', '细节'],
    ['flat', '平铺'],
    ['other', '其他'],
  ],
  accessories: [
    ['front', '正面'],
    ['side', '侧面'],
    ['back', '背面'],
    ['detail', '细节'],
    ['worn', '上身/佩戴'],
    ['flat', '平铺'],
    ['other', '其他'],
  ],
};

/** 上传面板主推的角度格（其余角度仍可在图片卡上改选） */
const SLOTS_BY_TYPE = {
  shoes: ['view_45', 'left', 'right', 'sole'],
  apparel: ['front', 'back', 'side', 'detail'],
  pants: ['front', 'side', 'back', 'detail'],
  accessories: ['front', 'side', 'back', 'detail'],
};

function anglesOf(type) {
  return ANGLES_BY_TYPE[type] || ANGLES_BY_TYPE.shoes;
}

function angleLabel(type, angle) {
  const hit = anglesOf(type).find(([k]) => k === angle);
  return hit ? hit[1] : angle || '未标注';
}

/** 当前类型词表里没有、但历史数据可能出现的角度，给人能看懂的标签 */
const LEGACY_ANGLE_LABEL = {
  view_45: '45°',
  left: '左侧',
  right: '右侧',
  sole: '鞋底',
  side_left: '侧面（左）',
  side_right: '侧面（右）',
  side: '侧面',
  front: '正面',
  back: '背面',
  top: '俯视',
  detail: '细节',
  flat: '平铺',
  worn: '上身/佩戴',
  other: '其他',
};

function unknownAngleLabel(type, angle) {
  const known = LEGACY_ANGLE_LABEL[angle];
  if (known) return `${known}（非本类型视角）`;
  return String(angle);
}

function slotsOf(type) {
  return SLOTS_BY_TYPE[type] || SLOTS_BY_TYPE.shoes;
}

/** 提交给后端前把未知角度归一 */
function normalizeAngle(type, angle) {
  if (!angle) return 'other';
  const known = anglesOf(type).some(([k]) => k === angle);
  return known ? angle : 'other';
}

/** 按文件名猜角度，猜不到返回 '' */
function guessAngle(type, fileName) {
  const s = String(fileName || '').toLowerCase();
  if (type === 'accessories') {
    // 配饰常见命名：正面/侧面/背面/细节/上身（模特佩戴）/平铺
    const acc = [
      [['正面', 'front'], 'front'],
      [['背面', '后', 'back'], 'back'],
      [['侧面', '侧', 'side'], 'side'],
      [['上身', '佩戴', '模特', 'worn', 'onmodel', 'on_model'], 'worn'],
      [['平铺', 'flat', 'lay'], 'flat'],
      [['细节', 'detail'], 'detail'],
    ];
    for (const [words, key] of acc) {
      if (words.some((w) => s.includes(w))) return key;
    }
    return '';
  }
  const table = type === 'shoes'
    ? [
      [['45', 'three_quarter', '三视图', '斜'], 'view_45'],
      [['左', 'left'], 'left'],
      [['右', 'right'], 'right'],
      [['鞋底', '底', 'sole', 'outsole'], 'sole'],
      [['正面', 'front'], 'front'],
      [['背面', '后', 'back'], 'back'],
      [['俯视', '顶视', 'top'], 'top'],
      [['细节', 'detail'], 'detail'],
    ]
    : [
      [['正面', 'front'], 'front'],
      [['背面', '后', 'back'], 'back'],
      [['侧面', '侧', 'side'], 'side'],
      [['平铺', 'flat'], 'flat'],
      [['细节', 'detail'], 'detail'],
    ];
  for (const [words, key] of table) {
    if (words.some((w) => s.includes(w))) return key;
  }
  return '';
}

/* ==================================================================== */
/* 局部样式                                                              */
/* ==================================================================== */

const CSS = `
.skus { display: flex; flex-direction: column; gap: 16px; }

.skus-layout { display: grid; grid-template-columns: 176px minmax(0, 1fr); gap: 16px; align-items: start; }
@media (max-width: 900px) { .skus-layout { grid-template-columns: minmax(0, 1fr); } }

.skus-side { background: #fff; border: 1px solid #e2e8f0; border-radius: 8px; padding: 8px;
             box-shadow: 0 1px 2px rgba(15,23,42,.04); display: flex; flex-direction: column; gap: 2px; }
@media (max-width: 900px) { .skus-side { flex-direction: row; overflow-x: auto; gap: 4px; } }
.skus-side-head { font-size: 11px; font-weight: 600; color: #94a3b8; padding: 6px 8px 4px; letter-spacing: .3px; }
@media (max-width: 900px) { .skus-side-head { display: none; } }
.skus-side-item { display: flex; align-items: center; gap: 8px; padding: 8px; border-radius: 6px;
                  font-size: 13px; color: #334155; cursor: pointer; border: none; background: none;
                  text-align: left; width: 100%; transition: background 160ms, color 160ms; white-space: nowrap; }
.skus-side-item:hover { background: #f1f5f9; }
.skus-side-item.is-on { background: #eff4ff; color: #2563eb; font-weight: 600; }
.skus-side-item svg { flex: 0 0 auto; opacity: .85; }
.skus-side-count { margin-left: auto; font-size: 11px; color: #64748b; background: #f1f5f9;
                   border-radius: 999px; padding: 1px 7px; }
.skus-side-item.is-on .skus-side-count { background: #dbe6fe; color: #2563eb; }

.skus-main { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
.skus-bar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.skus-search { position: relative; flex: 0 0 280px; max-width: 100%; }
.skus-search .input { padding-left: 32px; width: 100%; }
.skus-search svg { position: absolute; left: 9px; top: 50%; transform: translateY(-50%); color: #94a3b8; pointer-events: none; }
.skus-hint { font-size: 12px; color: #64748b; }

.skus-grid { display: grid; gap: 12px; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); }
.skus-card { background: #fff; border: 1px solid #e2e8f0; border-radius: 8px; overflow: hidden;
             cursor: pointer; display: flex; flex-direction: column; box-shadow: 0 1px 2px rgba(15,23,42,.04);
             transition: transform 180ms cubic-bezier(.2,.8,.2,1), box-shadow 180ms, border-color 180ms; }
.skus-card:hover { transform: translateY(-2px); box-shadow: 0 6px 16px rgba(15,23,42,.10); border-color: #cbd5e1; }
.skus-cover { position: relative; aspect-ratio: 1 / 1; background: #eef2f8; overflow: hidden; }
.skus-cover img { width: 100%; height: 100%; object-fit: cover; display: block; }
.skus-fill { width: 100%; height: 100%; }
.skus-fill img { width: 100%; height: 100%; object-fit: cover; display: block; }
.skus-cover-ph { width: 100%; height: 100%; display: flex; align-items: center; justify-content: center; color: #b6c2d4; }
.skus-cover-count { position: absolute; right: 8px; bottom: 8px; background: rgba(15,23,42,.72); color: #fff;
                    font-size: 11px; padding: 2px 7px; border-radius: 999px; }
.skus-cover-type { position: absolute; left: 8px; top: 8px; background: rgba(255,255,255,.92); color: #334155;
                   font-size: 11px; padding: 2px 7px; border-radius: 999px; border: 1px solid #e2e8f0; }
.skus-card-body { padding: 10px 12px; display: flex; flex-direction: column; gap: 3px; }
.skus-code { font-size: 14px; font-weight: 700; color: #0f172a; letter-spacing: .2px;
             white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.skus-name { font-size: 12px; color: #64748b; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.skus-tags { display: flex; gap: 4px; flex-wrap: wrap; margin-top: 4px; }

.skus-detail { display: flex; flex-direction: column; gap: 16px; }
.skus-panel { background: #fff; border: 1px solid #e2e8f0; border-radius: 8px; padding: 16px;
              box-shadow: 0 1px 2px rgba(15,23,42,.04); }
.skus-panel-head { display: flex; align-items: center; justify-content: space-between; gap: 8px;
                   margin-bottom: 14px; flex-wrap: wrap; }
.skus-panel-title { font-size: 13px; font-weight: 600; color: #0f172a; display: flex; align-items: center; gap: 6px; }
.skus-panel-sub { font-size: 12px; color: #94a3b8; }
.skus-head-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.skus-head-label { font-size: 12px; color: #64748b; white-space: nowrap; flex: 0 0 auto; }
.skus-head-select { width: auto; min-width: 96px; flex: 0 0 auto; }
.skus-version-select { width: auto; min-width: 110px; flex: 0 0 auto; }

.skus-title-row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.skus-title-code { font-size: 22px; font-weight: 700; color: #0f172a; }
.skus-title-name { font-size: 14px; color: #64748b; }

.skus-inline { border-radius: 4px; padding: 2px 4px; margin: 0 -4px; cursor: text;
               transition: background 140ms, box-shadow 140ms; }
.skus-inline:hover { background: #f1f5f9; box-shadow: inset 0 -1px 0 #cbd5e1; }
.skus-inline.is-empty { color: #94a3b8; font-weight: 400; font-size: 13px; }
.skus-inline-input { font: inherit; color: inherit; height: 30px; padding: 0 6px; border-radius: 4px;
                     border: 1px solid #2563eb; box-shadow: 0 0 0 3px rgba(37,99,235,.16);
                     outline: none; background: #fff; min-width: 120px; }

.skus-fields { display: grid; gap: 12px; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); }
.skus-field { display: flex; flex-direction: column; gap: 5px; min-width: 0; }
.skus-field > span { font-size: 12px; color: #64748b; }
.skus-field .input, .skus-field .select { width: 100%; }

.skus-versions { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.skus-version { display: inline-flex; align-items: center; gap: 5px; background: #f1f5f9; border: 1px solid #e2e8f0;
                border-radius: 999px; padding: 3px 4px 3px 10px; font-size: 12px; color: #334155; }
.skus-version.is-on { background: #eff4ff; border-color: #bfd3fe; color: #2563eb; }
.skus-version-x { display: inline-flex; align-items: center; justify-content: center; width: 18px; height: 18px;
                  border: none; border-radius: 50%; background: transparent; color: #94a3b8; cursor: pointer; }
.skus-version-x:hover { background: #fee2e2; color: #dc2626; }
.skus-version-add { display: inline-flex; align-items: center; gap: 4px; height: 26px; padding: 0 8px;
                    border: 1px dashed #cbd5e1; border-radius: 999px; background: #fff; color: #2563eb;
                    font-size: 12px; cursor: pointer; }
.skus-version-add:hover { border-color: #2563eb; background: #eff4ff; }

.skus-slots { display: grid; gap: 10px; grid-template-columns: repeat(4, minmax(0, 1fr)); }
@media (max-width: 1100px) { .skus-slots { grid-template-columns: repeat(2, minmax(0,1fr)); } }
@media (max-width: 560px) { .skus-slots { grid-template-columns: minmax(0,1fr); } }
.skus-slot { position: relative; display: flex; flex-direction: column; align-items: stretch;
             border: 1.5px dashed #cbd5e1; border-radius: 8px; background: #f8fafc; cursor: pointer;
             overflow: hidden; padding: 0; text-align: left; font: inherit;
             transition: border-color 180ms, background 180ms, transform 180ms, box-shadow 180ms; }
.skus-slot:hover { border-color: #2563eb; background: #eff6ff; transform: translateY(-1px);
                   box-shadow: 0 6px 16px rgba(37,99,235,.10); }
.skus-slot.is-over { border-color: #2563eb; background: #dbeafe; box-shadow: 0 0 0 3px #bfdbfe; }
.skus-slot.is-done { border-style: solid; border-color: #e2e8f0; background: #fff; }
.skus-slot-head { display: flex; align-items: center; gap: 6px; padding: 8px 10px 0; }
.skus-slot-label { font-size: 12px; font-weight: 600; color: #334155; }
.skus-slot-badge { margin-left: auto; font-size: 10px; color: #16a34a; background: #f0fdf4;
                   border: 1px solid #bbf7d0; border-radius: 999px; padding: 1px 6px; }
.skus-slot-body { aspect-ratio: 4 / 3; display: flex; align-items: center; justify-content: center;
                  padding: 6px 8px 8px; overflow: hidden; }
.skus-slot-body img { width: 100%; height: 100%; object-fit: contain; background: #fff; border-radius: 4px; }
.skus-slot-ph { display: flex; flex-direction: column; align-items: center; gap: 4px; color: #93b4e8; }
.skus-slot-cta { font-size: 11px; color: #2563eb; }

.skus-queue { display: flex; flex-direction: column; gap: 8px; margin-top: 12px; }
.skus-queue-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
                   padding: 8px 10px; background: #f8fafc; border-radius: 6px; font-size: 12px; color: #64748b; }
.skus-queue-head .select { width: auto; min-width: 110px; height: 30px; }
.skus-queue-list { display: flex; flex-direction: column; gap: 6px; max-height: 260px; overflow: auto; }
.skus-queue-row { display: flex; align-items: center; gap: 8px; padding: 6px 8px; border: 1px solid #e2e8f0;
                  border-radius: 6px; background: #fff; }
.skus-queue-name { flex: 1; min-width: 0; font-size: 12px; color: #334155;
                   white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.skus-queue-row .select { height: 28px; font-size: 12px; width: auto; min-width: 96px; }
.skus-queue-x { border: none; background: none; color: #94a3b8; cursor: pointer; padding: 2px; display: inline-flex; }
.skus-queue-x:hover { color: #dc2626; }
.skus-queue-foot { display: flex; align-items: center; gap: 8px; justify-content: flex-end; }

.skus-progress { display: flex; flex-direction: column; gap: 6px; margin-top: 10px; }

.skus-group { margin-bottom: 16px; }
.skus-group:last-child { margin-bottom: 0; }
.skus-group-head { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; flex-wrap: wrap; }
.skus-group-name { font-size: 13px; font-weight: 600; color: #0f172a; }
.skus-group-actions { margin-left: auto; display: flex; align-items: center; gap: 6px; }
.skus-group-actions .select { height: 30px; width: auto; min-width: 96px; font-size: 12px; }

.skus-assets { display: grid; gap: 10px; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); }
.skus-asset { position: relative; border: 1px solid #e2e8f0; border-radius: 8px; overflow: hidden;
              background: #fff; display: flex; flex-direction: column; transition: box-shadow 160ms, border-color 160ms; }
.skus-asset.is-drag { opacity: .4; }
.skus-asset.is-over { border-color: #2563eb; box-shadow: 0 0 0 3px #bfdbfe; }
.skus-asset-img { position: relative; aspect-ratio: 1 / 1; background: #eef2f8; cursor: zoom-in; }
.skus-asset-img img { width: 100%; height: 100%; object-fit: cover; display: block; }
.skus-asset-ph { width: 100%; height: 100%; display: flex; align-items: center; justify-content: center; color: #b6c2d4; }
.skus-asset-angle { position: absolute; left: 6px; top: 6px; background: rgba(15,23,42,.72); color: #fff;
                    font-size: 10px; padding: 1px 6px; border-radius: 999px; }
.skus-asset-bar { display: flex; align-items: center; gap: 4px; padding: 6px; border-top: 1px solid #eef2f6; }
.skus-asset-bar .select { flex: 1; min-width: 0; height: 26px; font-size: 11px; padding: 0 4px; }
.skus-asset-bar .btn { height: 26px; padding: 0 6px; }
.skus-asset-meta { padding: 0 6px 6px; font-size: 10px; color: #94a3b8; }

.skus-danger { border: 1px solid #fecaca; background: #fef2f2; border-radius: 8px; padding: 14px 16px;
               display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.skus-danger-text { font-size: 12px; color: #991b1b; line-height: 1.7; }
.skus-danger-text b { display: block; margin-bottom: 3px; }

.skus-note { display: flex; align-items: flex-start; gap: 6px; font-size: 12px; color: #64748b; line-height: 1.7; }
`;

function ensureStyle() {
  if (document.querySelector('style[data-skus-style], style[data-skustyle]')) return;
  const s = document.createElement('style');
  s.setAttribute('data-skus-style', '1');
  s.setAttribute('data-skustyle', '1');
  s.textContent = CSS;
  document.head.appendChild(s);
}

/* ==================================================================== */
/* 小工具                                                                */
/* ==================================================================== */

function navOr(ctx, hash) {
  if (ctx && typeof ctx.navigate === 'function') ctx.navigate(hash);
  else location.hash = hash;
}

/** 带失败占位的图片 */
function thumb(url, alt, { onClick, cls = '', size = 22 } = {}) {
  const wrap = el('div', { class: cls || 'skus-fill' });
  const ph = () => {
    wrap.replaceChildren(el('div', { class: 'skus-asset-ph' }, icon('image', size)));
  };
  if (!url) {
    ph();
    return wrap;
  }
  const img = el('img', { src: url, alt: alt || '', loading: 'lazy' });
  img.addEventListener('error', ph);
  if (onClick) {
    wrap.style.cursor = 'zoom-in';
    wrap.addEventListener('click', onClick);
  }
  wrap.append(img);
  return wrap;
}

/** 就地编辑：点一下变输入框，回车/失焦保存，Esc 取消 */
function inlineEdit(value, { placeholder = '点击填写', onSave, cls = '' } = {}) {
  const node = el('span', {
    class: `skus-inline ${cls}${value ? '' : ' is-empty'}`.trim(),
    text: value || placeholder,
    title: '点击编辑',
  });
  let current = value || '';
  const sync = () => {
    node.textContent = current || placeholder;
    node.classList.toggle('is-empty', !current);
  };
  node.addEventListener('click', () => {
    const input = el('input', { class: 'skus-inline-input', value: current });
    let done = false;
    const restore = () => {
      sync();
      if (input.parentNode) input.replaceWith(node);
    };
    const commit = async () => {
      if (done) return;
      done = true;
      const next = input.value.trim();
      if (next === current) {
        restore();
        return;
      }
      try {
        await onSave(next);
        current = next;
        restore();
      } catch (err) {
        toast(`保存失败：${err.message}`, 'danger');
        restore();
      }
    };
    input.addEventListener('blur', commit);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        commit();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        done = true;
        restore();
      }
    });
    node.replaceWith(input);
    input.focus();
    input.select();
  });
  return node;
}

/** 下拉选择（选项来自角度表，附带未知值兜底） */
function angleSelect(type, current, onChange) {
  const opts = anglesOf(type).slice();
  if (current && !opts.some(([k]) => k === current)) {
    opts.push([current, unknownAngleLabel(type, current)]);
  }
  const sel = el('select', { class: 'select', title: '角度' },
    opts.map(([k, t]) => el('option', { value: k, text: t })));
  sel.value = current || 'other';
  sel.addEventListener('click', (e) => e.stopPropagation());
  sel.addEventListener('change', () => onChange(sel.value));
  return sel;
}

function versionSelect(sku, current, onChange, { allowEmpty = true } = {}) {
  const names = (sku.colorVersions || []).map((v) => v.name);
  const opts = [];
  if (allowEmpty) opts.push(el('option', { value: '', text: '未指定配色' }));
  for (const n of names) opts.push(el('option', { value: n, text: n }));
  if (current && !names.includes(current)) opts.push(el('option', { value: current, text: current }));
  const sel = el('select', { class: 'select', title: '颜色版本' }, opts);
  sel.value = current || '';
  sel.addEventListener('click', (e) => e.stopPropagation());
  sel.addEventListener('change', () => onChange(sel.value));
  return sel;
}

function fieldRow(label, control) {
  return el('label', { class: 'skus-field' }, el('span', { text: label }), control);
}

/* ==================================================================== */
/* 页面                                                                  */
/* ==================================================================== */

export default function mount(container, ctx) {
  ensureStyle();

  const state = {
    destroyed: false,
    timers: new Set(),
    sku: null,
    items: [],
    total: 0,
    query: '',
    typeFilter: '',
  };

  const root = el('div', { class: 'skus' });
  container.appendChild(root);

  const go = (hash) => navOr(ctx, hash);

  const later = (fn, ms) => {
    const t = setTimeout(() => {
      state.timers.delete(t);
      if (!state.destroyed) fn();
    }, ms);
    state.timers.add(t);
    return t;
  };

  const id = ctx && ctx.params ? ctx.params.id : '';

  if (id) renderDetail(id);
  else renderList();

  /* ================================================================ */
  /* 一、列表                                                          */
  /* ================================================================ */

  async function renderList() {
    root.replaceChildren();
    state.sku = null;

    const side = el('aside', { class: 'skus-side' });
    const grid = el('div', { class: 'skus-grid' });
    const hint = el('div', { class: 'skus-hint' });
    const search = el('input', {
      class: 'input',
      type: 'search',
      placeholder: '搜索款号 / 名称 / 品牌 / 系列',
      value: state.query,
    });

    const bar = el('div', { class: 'skus-bar' },
      el('div', { class: 'skus-search' }, icon('search', 16), search),
      el('div', { style: { flex: '1' } }),
      el('button', {
        class: 'btn btn-ghost', type: 'button',
        onClick: () => load(state.query),
      }, icon('refresh', 15), el('span', { text: '刷新' })),
      el('button', {
        class: 'btn btn-primary', type: 'button',
        onClick: () => openCreate(),
      }, icon('plus', 15), el('span', { text: '新建 SKU' })),
    );

    root.append(
      el('div', { class: 'skus-layout' },
        side,
        el('div', { class: 'skus-main' }, bar, hint, grid)),
    );

    let searchTimer = null;
    search.addEventListener('input', () => {
      if (searchTimer) clearTimeout(searchTimer);
      searchTimer = later(() => {
        state.query = search.value.trim();
        load(state.query);
      }, 300);
    });

    renderSide(side, () => {
      renderSide(side);
      renderGrid(grid, hint);
    });

    await load(state.query);

    function renderSide(host, onPick) {
      host.replaceChildren(el('div', { class: 'skus-side-head', text: 'SKU 类型' }));
      const totalAll = state.items.length;
      const mk = (key, label, iconName, count) => {
        const active = state.typeFilter === key;
        const btn = el('button', {
          class: `skus-side-item${active ? ' is-on' : ''}`,
          type: 'button',
          onClick: () => {
            if (state.typeFilter === key) return;
            state.typeFilter = key;
            if (typeof onPick === 'function') onPick();
          },
        },
          icon(iconName, 15),
          el('span', { text: label }),
          el('span', { class: 'skus-side-count', text: String(count) }),
        );
        return btn;
      };
      host.append(mk('', '全部', 'grid', totalAll));
      for (const t of TYPES) {
        host.append(mk(t.key, t.label, t.icon, state.items.filter((s) => (s.type || 'shoes') === t.key).length));
      }
    }

    async function load(q) {
      grid.replaceChildren(skeleton(6));
      hint.textContent = '加载中…';
      try {
        const r = await api.get('/api/skus', { q: q || '', page: 1, size: 200 });
        state.items = Array.isArray(r.items) ? r.items : [];
        state.total = Number(r.total) || state.items.length;
        renderSide(side, () => {
          renderSide(side);
          renderGrid(grid, hint);
        });
        renderGrid(grid, hint);
      } catch (err) {
        grid.replaceChildren();
        hint.textContent = '';
        grid.append(emptyState({
          icon: 'alert',
          title: 'SKU 列表加载失败',
          desc: err.message,
          action: el('button', { class: 'btn', type: 'button', onClick: () => load(state.query) }, '重试'),
        }));
      }
    }

    function renderGrid(host, hintEl) {
      host.replaceChildren();
      const list = state.typeFilter
        ? state.items.filter((s) => (s.type || 'shoes') === state.typeFilter)
        : state.items;
      const typeName = state.typeFilter ? TYPE_LABEL[state.typeFilter] : '';
      hintEl.textContent = state.query
        ? `“${state.query}” 命中 ${list.length} 款`
        : `${typeName ? `${typeName} · ` : ''}共 ${state.typeFilter ? list.length : state.total} 款`;

      if (!list.length) {
        host.append(emptyState({
          icon: state.typeFilter ? TYPES.find((t) => t.key === state.typeFilter)?.icon || 'box' : 'box',
          title: state.query ? '没有匹配的 SKU' : `还没有${typeName || ''} SKU`,
          desc: state.query
            ? '换个款号 / 名称 / 品牌关键词试试'
            : '拍摄白底图后在这里建档，工作台才能选到产品',
          action: state.query
            ? el('button', {
              class: 'btn', type: 'button',
              onClick: () => {
                search.value = '';
                state.query = '';
                load('');
              },
            }, '清空搜索')
            : el('button', { class: 'btn btn-primary', type: 'button', onClick: () => openCreate() }, '新建 SKU'),
        }));
        return;
      }
      for (const s of list) host.append(cardOf(s));
    }
  }

  function cardOf(s) {
    const type = s.type || 'shoes';
    return el('div', {
      class: 'skus-card',
      role: 'link',
      tabindex: '0',
      onClick: () => go(`#/skus/${s.id}`),
      onKeydown: (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          go(`#/skus/${s.id}`);
        }
      },
    },
      el('div', { class: 'skus-cover' },
        s.cover
          ? thumb(s.cover, s.code)
          : el('div', { class: 'skus-cover-ph' }, icon('image', 30)),
        el('span', { class: 'skus-cover-type', text: TYPE_LABEL[type] || type }),
        el('span', { class: 'skus-cover-count', text: `${s.assetCount ?? 0} 张` })),
      el('div', { class: 'skus-card-body' },
        el('div', { class: 'skus-code', text: s.code, title: s.code }),
        el('div', { class: 'skus-name', text: s.name || '未命名', title: s.name || '' }),
        el('div', { class: 'skus-tags' },
          s.category ? badge(s.category, 'info') : null,
          s.colors ? badge(s.colors) : null,
          s.brand ? badge(s.brand) : null)),
    );
  }

  /* ================================================================ */
  /* 二、新建                                                          */
  /* ================================================================ */

  function openCreate() {
    const f = {
      code: el('input', { class: 'input', placeholder: '必填，例如 RC-2026-001' }),
      name: el('input', { class: 'input', placeholder: '例如 轻量缓震跑鞋' }),
      brand: el('input', { class: 'input' }),
      series: el('input', { class: 'input' }),
      category: el('input', { class: 'input', placeholder: '跑鞋 / 板鞋 / 风衣' }),
      colors: el('input', { class: 'input', placeholder: '米白 / 雾灰（斜杠分隔即建立颜色版本）' }),
      note: el('textarea', { class: 'input', rows: 2 }),
    };
    let type = state.typeFilter || 'shoes';

    const typeRow = el('div', { class: 'skus-versions' });
    const renderTypes = () => {
      typeRow.replaceChildren();
      for (const t of TYPES) {
        const on = type === t.key;
        typeRow.append(el('button', {
          class: `skus-version${on ? ' is-on' : ''}`,
          type: 'button',
          onClick: () => {
            type = t.key;
            renderTypes();
          },
        }, icon(t.icon, 13), el('span', { text: t.label })));
      }
    };
    renderTypes();

    const err = el('div', { style: { fontSize: '12px', color: '#dc2626', minHeight: '16px' } });

    const body = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px' } },
      el('div', {}, el('div', { style: { fontSize: '12px', color: '#64748b', marginBottom: '5px' }, text: 'SKU 类型' }), typeRow),
      el('div', { class: 'skus-fields' },
        fieldRow('款号 *', f.code), fieldRow('名称', f.name), fieldRow('品牌', f.brand),
        fieldRow('系列', f.series), fieldRow('品类', f.category), fieldRow('配色', f.colors)),
      fieldRow('备注', f.note), err);

    const m = modal({ title: '新建 SKU', content: body, width: 660 });

    async function submit() {
      const code = f.code.value.trim();
      if (!code) {
        err.textContent = '款号必填';
        f.code.focus();
        return;
      }
      const colors = f.colors.value.trim();
      const colorVersions = colors
        .split(/[\/、,，;；|]+/)
        .map((s) => s.trim())
        .filter(Boolean)
        .map((name) => ({ name }));
      err.textContent = '';
      try {
        const r = await api.post('/api/skus', {
          code,
          name: f.name.value.trim(),
          brand: f.brand.value.trim(),
          series: f.series.value.trim(),
          category: f.category.value.trim(),
          colors,
          type,
          note: f.note.value.trim(),
          colorVersions,
        });
        m.close();
        toast('SKU 已创建，接着传白底图', 'success');
        go(`#/skus/${r.sku.id}`);
      } catch (e) {
        err.textContent = e.message;
      }
    }

    m.setFooter(el('div', { style: { display: 'flex', gap: '8px', justifyContent: 'flex-end', width: '100%' } },
      el('button', { class: 'btn btn-ghost', type: 'button', onClick: () => m.close() }, '取消'),
      el('button', { class: 'btn btn-primary', type: 'button', onClick: submit }, '创建并建档')));

    f.code.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') submit();
    });
  }

  /* ================================================================ */
  /* 三、详情                                                          */
  /* ================================================================ */

  async function renderDetail(skuId) {
    root.replaceChildren(skeleton(3));
    let sku;
    try {
      const r = await api.get(`/api/skus/${skuId}`);
      sku = r.sku;
    } catch (err) {
      root.replaceChildren(emptyState({
        icon: 'alert',
        title: 'SKU 加载失败',
        desc: err.message,
        action: el('button', { class: 'btn', type: 'button', onClick: () => go('#/skus') }, '返回列表'),
      }));
      return;
    }
    if (state.destroyed) return;
    state.sku = sku;
    root.replaceChildren();
    root.append(
      el('div', { class: 'skus-detail' },
        buildHeader(sku),
        buildUploadPanel(sku),
        buildAssetsPanel(sku),
        buildDanger(sku)),
    );
  }

  function patchSku(sku, patch) {
    return api.patch(`/api/skus/${sku.id}`, patch).then((r) => {
      Object.assign(sku, r.sku || {});
      return r;
    });
  }

  function buildHeader(sku) {
    const type = sku.type || 'shoes';
    const assets = sku.assets || [];

    const codeText = inlineEdit(sku.code, {
      onSave: async (v) => {
        if (!v) throw new Error('款号不能为空');
        await patchSku(sku, { code: v });
        toast('款号已更新', 'success');
      },
      cls: 'skus-title-code',
    });
    const nameText = inlineEdit(sku.name, {
      onSave: async (v) => {
        await patchSku(sku, { name: v });
        toast('名称已更新', 'success');
      },
      cls: 'skus-title-name',
      placeholder: '点击填写名称',
    });

    const typeSel = el('select', { class: 'select skus-head-select', title: 'SKU 类型' },
      TYPES.map((t) => el('option', { value: t.key, text: t.label })));
    typeSel.value = type;
    typeSel.addEventListener('change', async () => {
      const next = typeSel.value;
      // 防止把非法值写进后端（例如脚本/输入法导致空值）
      if (!TYPES.some((t) => t.key === next)) {
        typeSel.value = type;
        toast('无效的 SKU 类型', 'danger');
        return;
      }
      typeSel.disabled = true;
      try {
        await patchSku(sku, { type: next });
        toast(`已切换为「${TYPE_LABEL[next]}」`, 'success');
        await renderDetail(sku.id);
      } catch (err) {
        toast(`切换失败：${err.message}`, 'danger');
        typeSel.disabled = false;
        typeSel.value = type;
      }
    });

    const fields = {};
    const mk = (key, label, ph = '') => {
      const inp = el('input', { class: 'input', value: sku[key] || '', placeholder: ph });
      fields[key] = inp;
      return fieldRow(label, inp);
    };
    const noteInp = el('textarea', { class: 'input', rows: 2, placeholder: '拍摄/工艺备注' });
    noteInp.value = sku.note || '';

    const statusEl = el('span', { class: 'skus-panel-sub' });
    const saveBtn = el('button', { class: 'btn btn-primary', type: 'button' },
      icon('check', 15), el('span', { text: '保存修改' }));
    saveBtn.addEventListener('click', async () => {
      saveBtn.disabled = true;
      statusEl.textContent = '保存中…';
      const patch = {};
      for (const [k, inp] of Object.entries(fields)) patch[k] = inp.value.trim();
      patch.note = noteInp.value.trim();
      try {
        await patchSku(sku, patch);
        statusEl.textContent = `已保存 ${fmt.time(new Date())}`;
        toast('已保存', 'success');
      } catch (err) {
        statusEl.textContent = '';
        toast(`保存失败：${err.message}`, 'danger');
      } finally {
        saveBtn.disabled = false;
      }
    });

    return el('div', { class: 'skus-panel' },
      el('div', { class: 'skus-panel-head' },
        el('div', { style: { minWidth: '0' } },
          el('button', {
            class: 'btn btn-ghost btn-sm', type: 'button',
            style: { marginBottom: '8px' },
            onClick: () => go('#/skus'),
          }, icon('arrowLeft', 14), el('span', { text: '返回列表' })),
          el('div', { class: 'skus-title-row' },
            codeText,
            nameText,
            badge(TYPE_LABEL[type] || type, 'info'),
            badge(`${assets.length} 张白底图`),
            sku.series ? badge(sku.series) : null)),
        el('div', { class: 'skus-head-actions' },
          el('span', { class: 'skus-head-label', text: '类型' }),
          typeSel, statusEl, saveBtn)),
      el('div', { class: 'skus-fields', style: { marginTop: '14px' } },
        mk('brand', '品牌'), mk('series', '系列'),
        mk('category', '品类'), mk('colors', '配色（旧字段）')),
      el('div', { style: { marginTop: '12px' } }, fieldRow('备注', noteInp)),
      el('div', { style: { marginTop: '14px' } },
        el('div', { style: { fontSize: '12px', color: '#64748b', marginBottom: '6px' }, text: '颜色版本（素材按版本分组）' }),
        buildVersionsEditor(sku)),
    );
  }

  /* ---------------- 颜色版本 ---------------- */

  function buildVersionsEditor(sku) {
    const wrap = el('div', { class: 'skus-versions' });

    async function saveVersions(names) {
      try {
        await patchSku(sku, { colorVersions: names.map((name) => ({ name })) });
        toast('颜色版本已更新', 'success');
        await renderDetail(sku.id);
      } catch (err) {
        toast(`更新失败：${err.message}`, 'danger');
      }
    }

    const render = () => {
      wrap.replaceChildren();
      const versions = sku.colorVersions || [];
      if (!versions.length) {
        wrap.append(el('span', { style: { fontSize: '12px', color: '#94a3b8' }, text: '还没有颜色版本，上传的素材会归入「未指定配色」' }));
      }
      for (const v of versions) {
        const used = (sku.assets || []).filter((a) => a.colorVersion === v.name).length;
        wrap.append(el('span', { class: 'skus-version' },
          el('span', { text: used ? `${v.name} · ${used} 张` : v.name }),
          el('button', {
            class: 'skus-version-x', type: 'button', title: '移除该版本（素材保留，需重新归类）',
            onClick: async () => {
              const ok = await confirmDialog({
                title: '移除颜色版本',
                message: used
                  ? `「${v.name}」下还有 ${used} 张素材，移除版本后这些素材会保留但标记为旧版本。确定移除？`
                  : `确定移除颜色版本「${v.name}」？`,
                confirmText: '移除',
                danger: true,
              });
              if (!ok) return;
              await saveVersions(versions.filter((x) => x.id !== v.id).map((x) => x.name));
            },
          }, icon('close', 12))));
      }
      wrap.append(el('button', {
        class: 'skus-version-add', type: 'button',
        onClick: () => {
          const inp = el('input', { class: 'input', placeholder: '例如 米白 / 雾灰', style: { width: '160px', height: '28px' } });
          const m = modal({
            title: '添加颜色版本',
            content: el('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
              el('div', { style: { fontSize: '12px', color: '#64748b' }, text: '一个颜色版本 = 一组同款不同配色的白底图，工作台可按版本取图。' }),
              inp),
            width: 420,
          });
          const add = async () => {
            const name = inp.value.trim();
            if (!name) {
              inp.focus();
              return;
            }
            const names = (sku.colorVersions || []).map((v) => v.name);
            if (names.includes(name)) {
              toast('该颜色版本已存在', 'warn');
              return;
            }
            m.close();
            await saveVersions([...names, name]);
          };
          inp.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') add();
          });
          m.setFooter(el('div', { style: { display: 'flex', gap: '8px', justifyContent: 'flex-end', width: '100%' } },
            el('button', { class: 'btn btn-ghost', type: 'button', onClick: () => m.close() }, '取消'),
            el('button', { class: 'btn btn-primary', type: 'button', onClick: add }, '添加')));
          setTimeout(() => inp.focus(), 40);
        },
      }, icon('plus', 12), el('span', { text: '添加版本' })));
    };

    render();
    return wrap;
  }

  /* ---------------- 上传面板 ---------------- */

  function buildUploadPanel(sku) {
    const type = sku.type || 'shoes';
    const angles = anglesOf(type);
    const slots = slotsOf(type);
    const assets = sku.assets || [];
    const versions = sku.colorVersions || [];

    /** 当前上传目标颜色版本 */
    let targetVersion = versions[0] ? versions[0].name : '';

    const bar = progressBar(0);
    const progressWrap = el('div', { class: 'skus-progress', style: { display: 'none' } }, bar.el);
    const stat = el('div', { class: 'skus-panel-sub' });

    const versionSel = el('select', { class: 'select skus-version-select', title: '上传到哪个颜色版本' });
    const renderVersionOptions = () => {
      versionSel.replaceChildren();
      versionSel.append(el('option', { value: '', text: '未指定配色' }));
      for (const v of versions) versionSel.append(el('option', { value: v.name, text: v.name }));
      if (targetVersion && !versions.some((v) => v.name === targetVersion)) {
        versionSel.append(el('option', { value: targetVersion, text: targetVersion }));
      }
      versionSel.value = targetVersion;
    };
    renderVersionOptions();
    const versionHint = el('span', { text: `· 目标版本：${targetVersion || '未指定配色'}` });
    versionSel.addEventListener('change', () => {
      targetVersion = versionSel.value;
      versionHint.textContent = `· 目标版本：${targetVersion || '未指定配色'}`;
      renderSlots();
    });

    /* ---- 单角度快传 ---- */

    const slotGrid = el('div', { class: 'skus-slots' });

    async function uploadFiles(files, angle, version) {
      const list = Array.from(files || []).filter(Boolean);
      if (!list.length) return;
      progressWrap.style.display = '';
      bar.set(0);
      stat.textContent = `正在上传 ${list.length} 张 · ${angleLabel(type, angle)}${version ? ` · ${version}` : ''}…`;
      const form = new FormData();
      for (const f of list) {
        form.append('file', f, f.name);
        form.append(`angle:${f.name}`, normalizeAngle(type, angle));
        if (version) form.append(`color:${f.name}`, version);
      }
      try {
        const r = await api.upload(`/api/skus/${sku.id}/assets`, form, (p) => bar.set(p));
        const n = (r.assets || []).length;
        bar.set(1);
        toast(`已上传 ${n} 张`, 'success');
        stat.textContent = '';
        progressWrap.style.display = 'none';
        await renderDetail(sku.id);
      } catch (err) {
        progressWrap.style.display = 'none';
        stat.textContent = '';
        toast(`上传失败：${err.message}`, 'danger');
      }
    }

    function renderSlots() {
      slotGrid.replaceChildren();
      for (const key of slots) {
        const list = assets.filter((a) => a.angle === key && (a.colorVersion || '') === (targetVersion || ''));
        const done = list.length > 0;
        const cell = el('div', {
          class: `skus-slot${done ? ' is-done' : ''}`,
          role: 'button',
          tabindex: '0',
          title: `点击选择图片上传到「${angleLabel(type, key)}」`,
          onClick: async () => {
            const files = await filePicker({ accept: 'image/*', multiple: true });
            if (files.length) uploadFiles(files, key, targetVersion);
          },
          onKeydown: (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              cell.click();
            }
          },
          onDragover: (e) => {
            e.preventDefault();
            if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
            cell.classList.add('is-over');
          },
          onDragleave: () => cell.classList.remove('is-over'),
          onDrop: (e) => {
            e.preventDefault();
            cell.classList.remove('is-over');
            const files = [...(e.dataTransfer?.files || [])];
            if (files.length) uploadFiles(files, key, targetVersion);
          },
        },
          el('div', { class: 'skus-slot-head' },
            el('span', { class: 'skus-slot-label', text: angleLabel(type, key) }),
            done ? el('span', { class: 'skus-slot-badge', text: `${list.length} 张` }) : null),
          el('div', { class: 'skus-slot-body' },
            done
              ? el('img', { src: list[0].url, alt: angleLabel(type, key), loading: 'lazy' })
              : el('div', { class: 'skus-slot-ph' },
                icon('image', 30),
                el('span', { class: 'skus-slot-cta', text: '点击或拖入' }))),
        );
        slotGrid.append(cell);
      }
    }
    renderSlots();

    /* ---- 批量队列 ---- */

    let queue = []; // [{ file, angle }]
    const queueList = el('div', { class: 'skus-queue-list' });
    const queueWrap = el('div', { class: 'skus-queue', style: { display: 'none' } });

    const batchAngleSel = el('select', { class: 'select', title: '批量角度' },
      el('option', { value: '__auto', text: '自动识别（按文件名）' }),
      angles.map(([k, t]) => el('option', { value: k, text: t })));

    const uploadBtn = el('button', { class: 'btn btn-primary btn-sm', type: 'button' },
      icon('upload', 14), el('span', { text: '上传' }));

    const clearBtn = el('button', { class: 'btn btn-ghost btn-sm', type: 'button' }, '清空');

    const zone = dragDropZone({
      accept: 'image/*',
      multiple: true,
      hint: '把白底图拖进来，或点击选择（可多选，支持一次 6 张）',
      onFiles: (files) => {
        for (const f of files) {
          queue.push({ file: f, angle: guessAngle(type, f.name) || 'other' });
        }
        renderQueue();
      },
    });

    function renderQueue() {
      queueWrap.style.display = queue.length ? '' : 'none';
      queueList.replaceChildren();
      uploadBtn.querySelector('span').textContent = queue.length ? `上传 ${queue.length} 张` : '上传';
      uploadBtn.disabled = !queue.length;
      queue.forEach((item, i) => {
        const sel = angleSelect(type, item.angle, (v) => {
          item.angle = v;
        });
        queueList.append(el('div', { class: 'skus-queue-row' },
          el('span', { class: 'skus-queue-name', text: `${i + 1}. ${item.file.name}`, title: item.file.name }),
          sel,
          el('button', {
            class: 'skus-queue-x', type: 'button', title: '移出队列',
            onClick: () => {
              queue.splice(i, 1);
              renderQueue();
            },
          }, icon('close', 13))));
      });
    }
    renderQueue();

    batchAngleSel.addEventListener('change', () => {
      if (batchAngleSel.value === '__auto') {
        queue.forEach((it) => {
          it.angle = guessAngle(type, it.file.name) || 'other';
        });
      } else {
        queue.forEach((it) => {
          it.angle = batchAngleSel.value;
        });
      }
      renderQueue();
    });

    clearBtn.addEventListener('click', () => {
      queue = [];
      renderQueue();
    });

    uploadBtn.addEventListener('click', async () => {
      if (!queue.length) return;
      const list = queue.slice();
      progressWrap.style.display = '';
      bar.set(0);
      stat.textContent = `正在上传 ${list.length} 张…`;
      uploadBtn.disabled = true;
      const form = new FormData();
      for (const it of list) {
        form.append('file', it.file, it.file.name);
        form.append(`angle:${it.file.name}`, normalizeAngle(type, it.angle));
        if (targetVersion) form.append(`color:${it.file.name}`, targetVersion);
      }
      try {
        const r = await api.upload(`/api/skus/${sku.id}/assets`, form, (p) => bar.set(p));
        bar.set(1);
        toast(`已上传 ${(r.assets || []).length} 张`, 'success');
        queue = [];
        stat.textContent = '';
        progressWrap.style.display = 'none';
        await renderDetail(sku.id);
      } catch (err) {
        progressWrap.style.display = 'none';
        stat.textContent = '';
        toast(`上传失败：${err.message}`, 'danger');
        uploadBtn.disabled = false;
      }
    });

    queueWrap.append(
      el('div', { class: 'skus-queue-head' },
        el('span', { text: '批量角度' }), batchAngleSel,
        versionHint),
      queueList,
      el('div', { class: 'skus-queue-foot' }, clearBtn, uploadBtn));

    return el('div', { class: 'skus-panel' },
      el('div', { class: 'skus-panel-head' },
        el('div', { class: 'skus-panel-title' },
          icon('image', 15), el('span', { text: '白底图上传' }),
          badge(`${assets.length} 张`)),
        el('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
          el('span', { style: { fontSize: '12px', color: '#64748b' }, text: '上传到' }),
          versionSel)),
      slotGrid,
      zone,
      queueWrap,
      progressWrap,
      stat,
      el('div', { class: 'skus-note', style: { marginTop: '10px' } },
        icon('info', 14),
        el('span', {
          text: type === 'shoes'
            ? '鞋款角度固定为 45° / 左侧 / 右侧 / 鞋底。点格子单张上传最快；一次选多张时可批量设角度后一键上传，文件名含「45/左/右/鞋底」会自动识别。'
            : type === 'accessories'
              ? '配饰按正面、侧面、背面、细节分组，另有「上身/佩戴」可选。点格子单张上传最快；多选时批量设角度后一键上传，文件名含「上身/佩戴/细节」会自动识别。'
              : '衣装 / 裤装按正面、侧面、背面、细节分组。点格子单张上传最快；多选时批量设角度后一键上传。',
        })),
    );
  }

  /* ---------------- 素材网格（按颜色版本分组） ---------------- */

  function buildAssetsPanel(sku) {
    const type = sku.type || 'shoes';
    const assets = sku.assets || [];
    const versions = (sku.colorVersions || []).map((v) => v.name);

    const panel = el('div', { class: 'skus-panel' },
      el('div', { class: 'skus-panel-head' },
        el('div', { class: 'skus-panel-title' }, icon('layers', 15),
          el('span', { text: '素材管理' }), badge(`${assets.length} 张`)),
        el('div', { class: 'skus-panel-sub', text: '拖拽可排序 · 点图看大图' })));

    if (!assets.length) {
      panel.append(emptyState({
        icon: 'image',
        title: '还没有白底图',
        desc: '上传后工作台才能看到产品的细节',
      }));
      return panel;
    }

    /* 分组顺序：先按颜色版本顺序，再放未在列表里的版本 */
    const map = new Map();
    for (const a of assets) {
      const key = a.colorVersion || '';
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(a);
    }
    const keys = [];
    for (const v of versions) if (map.has(v)) keys.push(v);
    for (const k of map.keys()) if (!keys.includes(k)) keys.push(k);

    for (const key of keys) {
      const group = map.get(key);
      panel.append(buildGroup(sku, type, key, group));
    }

    return panel;
  }

  function buildGroup(sku, type, versionName, group) {
    /* 组内排序：按 sort 升序 */
    const list = group.slice().sort((a, b) => (a.sort || 0) - (b.sort || 0));
    const grid = el('div', { class: 'skus-assets' });
    let dragId = null;

    const rerender = () => renderDetail(sku.id);

    const groupAngleSel = el('select', { class: 'select', title: '补传角度' },
      anglesOf(type).map(([k, t]) => el('option', { value: k, text: t })));

    const addBtn = el('button', { class: 'btn btn-sm', type: 'button' },
      icon('plus', 13), el('span', { text: '补传到此版本' }));
    addBtn.addEventListener('click', async () => {
      const files = await filePicker({ accept: 'image/*', multiple: true });
      if (!files.length) return;
      const form = new FormData();
      for (const f of files) {
        form.append('file', f, f.name);
        form.append(`angle:${f.name}`, groupAngleSel.value);
        if (versionName) form.append(`color:${f.name}`, versionName);
      }
      addBtn.disabled = true;
      try {
        const r = await api.upload(`/api/skus/${sku.id}/assets`, form);
        toast(`已上传 ${(r.assets || []).length} 张`, 'success');
        await rerender();
      } catch (err) {
        toast(`上传失败：${err.message}`, 'danger');
        addBtn.disabled = false;
      }
    });

    list.forEach((a, index) => {
      const img = thumb(a.url, angleLabel(type, a.angle), {
        cls: 'skus-asset-img',
        onClick: () => lightbox(
          list.map((x) => ({ url: x.url, title: angleLabel(type, x.angle) })),
          list.indexOf(a),
        ),
      });
      img.append(el('span', { class: 'skus-asset-angle', text: angleLabel(type, a.angle) }));

      const sel = angleSelect(type, a.angle, async (value) => {
        sel.disabled = true;
        try {
          await api.patch(`/api/sku-assets/${a.id}`, { angle: value });
          a.angle = value;
          toast('角度已更新', 'success');
          await rerender();
        } catch (err) {
          toast(`更新失败：${err.message}`, 'danger');
          sel.disabled = false;
        }
      });
      // 类型与素材角度不匹配时给出提示，避免误改
      if (a.angle && !anglesOf(type).some(([k]) => k === a.angle)) {
        sel.title = `这张图的角度「${unknownAngleLabel(type, a.angle)}」不属于当前 SKU 类型，建议改选`;
        sel.style.borderColor = '#fbbf24';
      }

      const del = el('button', {
        class: 'btn btn-danger btn-sm', type: 'button', title: '删除这张图',
        onClick: async (e) => {
          e.stopPropagation();
          const ok = await confirmDialog({
            title: '删除白底图',
            message: `确定删除这张「${angleLabel(type, a.angle)}」图？删除后不可恢复。`,
            confirmText: '删除',
            danger: true,
          });
          if (!ok) return;
          try {
            await api.del(`/api/sku-assets/${a.id}`);
            toast('已删除', 'success');
            await rerender();
          } catch (err) {
            toast(`删除失败：${err.message}`, 'danger');
          }
        },
      }, icon('trash', 13));

      const card = el('div', {
        class: 'skus-asset',
        draggable: 'true',
        title: '拖拽调整顺序',
        onDragstart: (e) => {
          dragId = a.id;
          if (e.dataTransfer) {
            e.dataTransfer.effectAllowed = 'move';
            e.dataTransfer.setData('text/plain', a.id);
          }
          card.classList.add('is-drag');
        },
        onDragend: () => {
          card.classList.remove('is-drag');
          dragId = null;
        },
        onDragover: (e) => {
          if (!dragId || dragId === a.id) return;
          e.preventDefault();
          card.classList.add('is-over');
        },
        onDragleave: () => card.classList.remove('is-over'),
        onDrop: async (e) => {
          e.preventDefault();
          card.classList.remove('is-over');
          if (!dragId || dragId === a.id) return;
          const order = list.map((x) => x.id);
          const from = order.indexOf(dragId);
          const to = order.indexOf(a.id);
          dragId = null;
          if (from < 0 || to < 0) return;
          order.splice(to, 0, order.splice(from, 1)[0]);
          try {
            await Promise.all(order.map((assetId, i) => api.patch(`/api/sku-assets/${assetId}`, { sort: i + 1 })));
            toast('顺序已更新', 'success');
            await rerender();
          } catch (err) {
            toast(`排序失败：${err.message}`, 'danger');
          }
        },
      },
        img,
        el('div', { class: 'skus-asset-bar' }, sel, del),
        el('div', { class: 'skus-asset-meta', text: `${fmt.bytes(a.bytes || 0)} · #${index + 1}` }),
      );
      grid.append(card);
    });

    return el('div', { class: 'skus-group' },
      el('div', { class: 'skus-group-head' },
        el('span', { class: 'skus-group-name', text: versionName || '未指定配色' }),
        badge(`${list.length} 张`),
        el('div', { class: 'skus-group-actions' }, groupAngleSel, addBtn)),
      grid);
  }

  /* ---------------- 危险区 ---------------- */

  function buildDanger(sku) {
    return el('div', { class: 'skus-danger' },
      el('div', { class: 'skus-danger-text' },
        el('b', { text: '删除这个 SKU' }),
        el('div', { text: '会同时删除它的全部白底图，且不可恢复。已引用它的项目不受影响（保留款号快照）。' })),
      el('button', {
        class: 'btn btn-danger', type: 'button',
        onClick: async () => {
          const ok = await confirmDialog({
            title: '删除 SKU',
            message: `确定删除 ${sku.code} 及其 ${(sku.assets || []).length} 张白底图？此操作不可恢复。`,
            confirmText: '确认删除',
            danger: true,
          });
          if (!ok) return;
          try {
            await api.del(`/api/skus/${sku.id}`);
            toast('SKU 已删除', 'success');
            go('#/skus');
          } catch (err) {
            toast(`删除失败：${err.message}`, 'danger');
          }
        },
      }, icon('trash', 15), el('span', { text: '删除 SKU' })));
  }

  /* ---------------- 卸载 ---------------- */

  return {
    destroy() {
      state.destroyed = true;
      for (const t of state.timers) clearTimeout(t);
      state.timers.clear();
      state.items = [];
    },
  };
}
