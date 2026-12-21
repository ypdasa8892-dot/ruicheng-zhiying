/**
 * 参考图库页面（v2）
 * ------------------------------------------------------------------
 * 列表（#/refs）：左侧多级文件夹树（可新建 / 重命名 / 删除）+ 搜索 + 套系卡片网格 + 新建套系
 * 详情（#/refs/:id）：套系信息就地编辑、文件夹归属、批量上传（带统一命名前缀）、
 *                    逐张改 title / scene / 删除、整组勾选、删除整套
 *
 * 一个套系 = 一组同场景 / 同机位的替换目标图；工作台既能整选一套，也能进套里挑几张。
 *
 * 依赖后端：GET /api/ref-sets 返回 { items, folders }；
 *          POST /api/ref-folders { name, parentId }；套系用 folderId 归属。
 *          PATCH  /api/ref-folders/:id { name }  → 重命名；
 *          DELETE /api/ref-folders/:id          → 删文件夹，套系保留（回未归类）、子文件夹提升一级。
 *          后端未部署这两条路由时前端会给出 404 友好提示，不会报错崩溃。
 */

import { api } from '../api.js';
import {
  el, icon, toast, confirmDialog, modal, lightbox, skeleton, emptyState,
  fmt, badge, progressBar, dragDropZone,
} from '../ui.js';

/* ==================================================================== */
/* 常量                                                                  */
/* ==================================================================== */

const SCENES = ['街拍', '棚拍', '模特上脚', '平铺', '细节', '户外'];

const ROOT = '';
const UNFILED = '__root';

/**
 * 后端接口开关（与 lead 确认：PATCH/DELETE /api/ref-folders/:id 已排期补上）。
 * 若某天接口回 404，这里置 false 即可让按钮退回"提示缺失"而不是报错。
 */
const MISSING = {
  renameFolder: false, // PATCH /api/ref-folders/:id { name }
  deleteFolder: false, // DELETE /api/ref-folders/:id（套系保留、子文件夹提升一级）
};

/* ==================================================================== */
/* 局部样式                                                              */
/* ==================================================================== */

const CSS = `
.refs { display: flex; flex-direction: column; gap: 16px; }

.refs-layout { display: grid; grid-template-columns: 208px minmax(0, 1fr); gap: 16px; align-items: start; }
@media (max-width: 900px) { .refs-layout { grid-template-columns: minmax(0, 1fr); } }

.refs-side { background: #fff; border: 1px solid #e2e8f0; border-radius: 8px; padding: 8px;
             box-shadow: 0 1px 2px rgba(15,23,42,.04); display: flex; flex-direction: column; gap: 2px; }
.refs-side-head { display: flex; align-items: center; gap: 6px; padding: 4px 6px 8px; }
.refs-side-title { font-size: 11px; font-weight: 600; color: #94a3b8; letter-spacing: .3px; flex: 1; }
.refs-side-new { display: inline-flex; align-items: center; justify-content: center; width: 22px; height: 22px;
                 border: 1px solid #e2e8f0; border-radius: 5px; background: #fff; color: #2563eb; cursor: pointer; }
.refs-side-new:hover { border-color: #2563eb; background: #eff4ff; }

.refs-tree { display: flex; flex-direction: column; gap: 1px; max-height: 60vh; overflow: auto; }
@media (max-width: 900px) { .refs-tree { max-height: none; } }
.refs-tree-row { display: flex; align-items: center; gap: 6px; padding: 7px 8px; border-radius: 6px;
                 border: none; background: none; font: inherit; font-size: 13px; color: #334155;
                 cursor: pointer; text-align: left; width: 100%; transition: background 160ms, color 160ms; }
.refs-tree-row:hover { background: #f1f5f9; }
.refs-tree-row.is-on { background: #eff4ff; color: #2563eb; font-weight: 600; }
.refs-tree-row svg { flex: 0 0 auto; opacity: .8; }
.refs-tree-name { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.refs-tree-count { font-size: 11px; color: #64748b; background: #f1f5f9; border-radius: 999px; padding: 1px 7px; }
.refs-tree-row.is-on .refs-tree-count { background: #dbe6fe; color: #2563eb; }
.refs-tree-acts { display: flex; gap: 2px; opacity: 0; transition: opacity 160ms; }
.refs-tree-row:hover .refs-tree-acts { opacity: 1; }
.refs-tree-act { display: inline-flex; align-items: center; justify-content: center; width: 20px; height: 20px;
                 border: none; border-radius: 4px; background: transparent; color: #94a3b8; cursor: pointer; }
.refs-tree-act:hover { background: #e2e8f0; color: #334155; }
.refs-tree-act:disabled { opacity: .35; cursor: not-allowed; }
.refs-tree-empty { font-size: 12px; color: #94a3b8; padding: 8px; line-height: 1.7; }

.refs-main { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
.refs-bar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.refs-search { position: relative; flex: 0 0 280px; max-width: 100%; }
.refs-search .input { padding-left: 32px; width: 100%; }
.refs-search svg { position: absolute; left: 9px; top: 50%; transform: translateY(-50%); color: #94a3b8; pointer-events: none; }
.refs-tip { font-size: 12px; color: #64748b; display: flex; align-items: center; gap: 6px; line-height: 1.6; }
.refs-hint { font-size: 12px; color: #64748b; }
.refs-crumb { display: flex; align-items: center; gap: 4px; font-size: 12px; color: #64748b; flex-wrap: wrap; }
.refs-crumb b { color: #0f172a; font-weight: 600; }

.refs-grid { display: grid; gap: 12px; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); }
.refs-card { background: #fff; border: 1px solid #e2e8f0; border-radius: 8px; overflow: hidden; cursor: pointer;
             display: flex; flex-direction: column; box-shadow: 0 1px 2px rgba(15,23,42,.04);
             transition: transform 180ms cubic-bezier(.2,.8,.2,1), box-shadow 180ms, border-color 180ms; }
.refs-card:hover { transform: translateY(-2px); box-shadow: 0 6px 16px rgba(15,23,42,.10); border-color: #cbd5e1; }
.refs-cover { position: relative; aspect-ratio: 1 / 1; background: #eef2f8; overflow: hidden; }
.refs-cover img { width: 100%; height: 100%; object-fit: cover; display: block; }
.refs-fill { width: 100%; height: 100%; }
.refs-fill img { width: 100%; height: 100%; object-fit: cover; display: block; }
.refs-cover-ph { width: 100%; height: 100%; display: flex; align-items: center; justify-content: center; color: #b6c2d4; }
.refs-cover-count { position: absolute; right: 8px; bottom: 8px; background: rgba(15,23,42,.72); color: #fff;
                    font-size: 11px; padding: 2px 7px; border-radius: 999px; }
.refs-cover-folder { position: absolute; left: 8px; top: 8px; display: inline-flex; align-items: center; gap: 3px;
                     background: rgba(255,255,255,.93); color: #334155; font-size: 11px; padding: 2px 7px;
                     border-radius: 999px; border: 1px solid #e2e8f0; max-width: 72%;
                     overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.refs-card-body { padding: 10px 12px; display: flex; flex-direction: column; gap: 4px; }
.refs-name { font-size: 14px; font-weight: 600; color: #0f172a;
             white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.refs-sub { font-size: 12px; color: #64748b; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.refs-card-meta { font-size: 11px; color: #94a3b8; }

.refs-panel { background: #fff; border: 1px solid #e2e8f0; border-radius: 8px; padding: 16px;
              box-shadow: 0 1px 2px rgba(15,23,42,.04); }
.refs-panel-head { display: flex; align-items: center; justify-content: space-between; gap: 8px;
                   margin-bottom: 14px; flex-wrap: wrap; }
.refs-panel-title { font-size: 13px; font-weight: 600; color: #0f172a; display: flex; align-items: center; gap: 6px; }
.refs-panel-sub { font-size: 12px; color: #94a3b8; }
.refs-title-row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.refs-title-name { font-size: 20px; font-weight: 700; color: #0f172a; }
.refs-inline { border-radius: 4px; padding: 2px 4px; margin: 0 -4px; cursor: text;
               transition: background 140ms, box-shadow 140ms; }
.refs-inline:hover { background: #f1f5f9; box-shadow: inset 0 -1px 0 #cbd5e1; }
.refs-inline.is-empty { color: #94a3b8; font-weight: 400; font-size: 13px; }
.refs-inline-input { font: inherit; color: inherit; height: 30px; padding: 0 6px; border-radius: 4px;
                     border: 1px solid #2563eb; box-shadow: 0 0 0 3px rgba(37,99,235,.16);
                     outline: none; background: #fff; min-width: 160px; }
.refs-fields { display: grid; gap: 12px; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); }
.refs-field { display: flex; flex-direction: column; gap: 5px; min-width: 0; }
.refs-field > span { font-size: 12px; color: #64748b; }
.refs-field .input, .refs-field .select { width: 100%; }

.refs-upload { display: flex; flex-direction: column; gap: 10px; }
.refs-prefix { display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
               padding: 8px 10px; background: #f8fafc; border-radius: 6px; }
.refs-prefix-label { font-size: 12px; color: #64748b; }
.refs-prefix .input { width: auto; min-width: 180px; flex: 1; height: 32px; }
.refs-pending { display: flex; flex-wrap: wrap; gap: 6px; }
.refs-pending-chip { display: inline-flex; align-items: center; gap: 5px; background: #f1f5f9;
                     border: 1px solid #e2e8f0; border-radius: 999px; padding: 2px 8px;
                     font-size: 11px; color: #334155; max-width: 100%; }
.refs-pending-chip span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 180px; }
.refs-pending-x { border: none; background: none; padding: 0; color: #94a3b8; cursor: pointer; display: inline-flex; }
.refs-pending-x:hover { color: #dc2626; }
.refs-progress { display: flex; flex-direction: column; gap: 6px; }

.refs-images { display: grid; gap: 10px; grid-template-columns: repeat(auto-fill, minmax(160px, 1fr)); }
.refs-item { border: 1px solid #e2e8f0; border-radius: 8px; overflow: hidden; background: #fff;
             display: flex; flex-direction: column; transition: box-shadow 160ms, border-color 160ms; position: relative; }
.refs-item:hover { border-color: #cbd5e1; box-shadow: 0 4px 12px rgba(15,23,42,.07); }
.refs-item.is-on { border-color: #2563eb; box-shadow: 0 0 0 3px #bfdbfe; }
.refs-item-img { position: relative; aspect-ratio: 1 / 1; background: #eef2f8; cursor: zoom-in; }
.refs-item-img img { width: 100%; height: 100%; object-fit: cover; display: block; }
.refs-item-ph { width: 100%; height: 100%; display: flex; align-items: center; justify-content: center; color: #b6c2d4; }
.refs-item-scene { position: absolute; left: 6px; top: 6px; background: rgba(15,23,42,.72); color: #fff;
                   font-size: 10px; padding: 1px 6px; border-radius: 999px; }
.refs-item-check { position: absolute; right: 6px; top: 6px; width: 20px; height: 20px; border-radius: 50%;
                   border: 2px solid #fff; background: rgba(15,23,42,.35); color: #fff;
                   display: inline-flex; align-items: center; justify-content: center; cursor: pointer; }
.refs-item.is-on .refs-item-check { background: #2563eb; border-color: #fff; }
.refs-item-body { padding: 8px; display: flex; flex-direction: column; gap: 6px; }
.refs-item-body .input { height: 28px; font-size: 12px; padding: 0 7px; }
.refs-item-row { display: flex; align-items: center; gap: 6px; }
.refs-item-row .input { flex: 1; min-width: 0; }
.refs-item-row .btn { height: 28px; padding: 0 7px; flex: 0 0 auto; }
.refs-item-meta { font-size: 10px; color: #94a3b8; padding: 0 2px; }

.refs-selbar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
               padding: 8px 10px; background: #eff4ff; border: 1px solid #bfd3fe; border-radius: 6px;
               font-size: 12px; color: #1e40af; }
.refs-selbar .btn { height: 28px; }
.refs-selbar .select { height: 28px; width: auto; min-width: 110px; font-size: 12px; }

.refs-danger { border: 1px solid #fecaca; background: #fef2f2; border-radius: 8px; padding: 14px 16px;
               display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.refs-danger-text { font-size: 12px; color: #991b1b; line-height: 1.7; }
.refs-danger-text b { display: block; margin-bottom: 3px; }
`;

function ensureStyle() {
  if (document.querySelector('style[data-refs-style], style[data-refstyle]')) return;
  const s = document.createElement('style');
  s.setAttribute('data-refs-style', '1');
  s.setAttribute('data-refstyle', '1');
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

function thumb(url, alt, { onClick, cls = '', size = 22 } = {}) {
  const wrap = el('div', { class: cls || 'refs-fill' });
  const ph = () => {
    wrap.replaceChildren(el('div', { class: 'refs-item-ph' }, icon('image', size)));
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

function inlineEdit(value, { placeholder = '点击填写', onSave, cls = '' } = {}) {
  const node = el('span', {
    class: `refs-inline ${cls}${value ? '' : ' is-empty'}`.trim(),
    text: value || placeholder,
    title: '点击编辑',
  });
  let current = value || '';
  const sync = () => {
    node.textContent = current || placeholder;
    node.classList.toggle('is-empty', !current);
  };
  node.addEventListener('click', () => {
    const input = el('input', { class: 'refs-inline-input', value: current });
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

function fieldRow(label, control) {
  return el('label', { class: 'refs-field' }, el('span', { text: label }), control);
}

/** 把 [{id,name,parent_id}] 扁平表转成树 */
function buildTree(folders) {
  const byParent = new Map();
  for (const f of folders || []) {
    const pid = f.parent_id || f.parentId || '';
    if (!byParent.has(pid)) byParent.set(pid, []);
    byParent.get(pid).push(f);
  }
  return byParent;
}

/** 文件夹的后代 id 集合（含自身），用于按文件夹过滤时的级联显示 */
function descendantsOf(byParent, id, acc = new Set()) {
  if (!id || acc.has(id)) return acc;
  acc.add(id);
  for (const child of byParent.get(id) || []) descendantsOf(byParent, child.id, acc);
  return acc;
}

/** 从根到某文件夹的路径名 */
function pathOf(folders, id) {
  const byId = new Map((folders || []).map((f) => [f.id, f]));
  const names = [];
  let cur = byId.get(id);
  let guard = 0;
  while (cur && guard++ < 50) {
    names.unshift(cur.name);
    cur = byId.get(cur.parent_id || cur.parentId || '');
  }
  return names;
}

/* ==================================================================== */
/* 页面                                                                  */
/* ==================================================================== */

export default function mount(container, ctx) {
  ensureStyle();

  const state = {
    destroyed: false,
    timers: new Set(),
    items: [],
    folders: [],
    query: '',
    /** '' = 全部套系；'__root' = 未归类；其他 = 文件夹 id */
    activeFolder: '',
    set: null,
    selected: new Set(),
  };

  const root = el('div', { class: 'refs' });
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
    state.set = null;
    state.selected.clear();

    const side = el('aside', { class: 'refs-side' });
    const grid = el('div', { class: 'refs-grid' });
    const hint = el('div', { class: 'refs-hint' });
    const crumb = el('div', { class: 'refs-crumb' });

    const search = el('input', {
      class: 'input',
      type: 'search',
      placeholder: '搜索套系名 / 分类',
      value: state.query,
    });

    const bar = el('div', { class: 'refs-bar' },
      el('div', { class: 'refs-search' }, icon('search', 16), search),
      el('div', { class: 'refs-tip' }, icon('info', 14),
        el('span', { text: '参考图一般按整套存放：一个套系 = 一组同场景/同机位的替换目标图' })),
      el('div', { style: { flex: '1' } }),
      el('button', {
        class: 'btn btn-ghost', type: 'button',
        onClick: () => load(state.query),
      }, icon('refresh', 15), el('span', { text: '刷新' })),
      el('button', {
        class: 'btn btn-primary', type: 'button',
        onClick: () => openCreate(),
      }, icon('plus', 15), el('span', { text: '新建套系' })),
    );

    root.append(
      el('div', { class: 'refs-layout' },
        side,
        el('div', { class: 'refs-main' }, bar, crumb, hint, grid)),
    );

    let searchTimer = null;
    search.addEventListener('input', () => {
      if (searchTimer) clearTimeout(searchTimer);
      searchTimer = later(() => {
        state.query = search.value.trim();
        load(state.query);
      }, 300);
    });

    await load(state.query);

    async function load(q) {
      grid.replaceChildren(skeleton(6));
      hint.textContent = '加载中…';
      try {
        const r = await api.get('/api/ref-sets', { q: q || '' });
        state.items = Array.isArray(r.items) ? r.items : [];
        state.folders = Array.isArray(r.folders) ? r.folders : [];
        renderSide();
        renderGrid();
      } catch (err) {
        grid.replaceChildren();
        hint.textContent = '';
        crumb.replaceChildren();
        renderSide();
        grid.append(emptyState({
          icon: 'alert',
          title: '参考图库加载失败',
          desc: err.message,
          action: el('button', { class: 'btn', type: 'button', onClick: () => load(state.query) }, '重试'),
        }));
      }
    }

    function renderSide() {
      const byParent = buildTree(state.folders);
      side.replaceChildren();

      side.append(el('div', { class: 'refs-side-head' },
        el('span', { class: 'refs-side-title', text: '文件夹' }),
        el('button', {
          class: 'refs-side-new', type: 'button', title: '新建一级文件夹',
          onClick: () => newFolder(''),
        }, icon('plus', 13))));

      const tree = el('div', { class: 'refs-tree' });

      const mkRow = (key, label, count, { depth = 0, iconName = 'folder', folderId = null } = {}) => {
        const active = state.activeFolder === key;
        const acts = folderId
          ? el('span', { class: 'refs-tree-acts' },
            el('button', {
              class: 'refs-tree-act', type: 'button', title: '新建子文件夹',
              onClick: (e) => {
                e.stopPropagation();
                newFolder(folderId);
              },
            }, icon('plus', 12)),
            el('button', {
              class: 'refs-tree-act', type: 'button',
              title: MISSING.renameFolder ? '重命名（后端缺 PATCH /api/ref-folders/:id）' : '重命名文件夹',
              onClick: (e) => {
                e.stopPropagation();
                if (MISSING.renameFolder) {
                  toast('后端暂未提供文件夹重命名接口', 'warn');
                  return;
                }
                renameFolder(folderId, label);
              },
            }, icon('edit', 12)),
            el('button', {
              class: 'refs-tree-act', type: 'button',
              title: MISSING.deleteFolder ? '删除（后端缺 DELETE /api/ref-folders/:id）' : '删除文件夹',
              onClick: (e) => {
                e.stopPropagation();
                if (MISSING.deleteFolder) {
                  toast('后端暂未提供文件夹删除接口', 'warn');
                  return;
                }
                deleteFolder(folderId, label);
              },
            }, icon('trash', 12)))
          : null;

        return el('button', {
          class: `refs-tree-row${active ? ' is-on' : ''}`,
          type: 'button',
          style: { paddingLeft: `${8 + depth * 14}px` },
          title: label,
          onClick: () => {
            if (state.activeFolder === key) return;
            state.activeFolder = key;
            renderSide();
            renderGrid();
          },
        },
          icon(iconName, 14),
          el('span', { class: 'refs-tree-name', text: label }),
          count > 0 ? el('span', { class: 'refs-tree-count', text: String(count) }) : null,
          acts);
      };

      const countIn = (folderId) => {
        if (!folderId) return state.items.filter((s) => !s.folderId).length;
        const set = descendantsOf(byParent, folderId);
        return state.items.filter((s) => s.folderId && set.has(s.folderId)).length;
      };

      tree.append(mkRow('', '全部套系', state.items.length, { iconName: 'images' }));
      tree.append(mkRow(UNFILED, '未归类', countIn(''), { iconName: 'folder' }));

      const walk = (pid, depth) => {
        for (const f of byParent.get(pid) || []) {
          tree.append(mkRow(f.id, f.name, countIn(f.id), { depth, folderId: f.id }));
          walk(f.id, depth + 1);
        }
      };
      walk('', 0);

      if (!state.folders.length) {
        tree.append(el('div', { class: 'refs-tree-empty', text: '还没有文件夹。点上方「＋」建分组，例如「街拍-2026春夏」。' }));
      }

      side.append(tree);
    }

    function renderGrid() {
      grid.replaceChildren();
      crumb.replaceChildren();

      const byParent = buildTree(state.folders);
      let list = state.items;
      let folderLabel = '全部套系';

      if (state.activeFolder === UNFILED) {
        list = list.filter((s) => !s.folderId);
        folderLabel = '未归类';
      } else if (state.activeFolder) {
        const set = descendantsOf(byParent, state.activeFolder);
        list = list.filter((s) => s.folderId && set.has(s.folderId));
        const path = pathOf(state.folders, state.activeFolder);
        folderLabel = path[path.length - 1] || '文件夹';
        crumb.append(el('span', { text: '全部套系' }));
        for (const [i, name] of path.entries()) {
          crumb.append(el('span', { text: '/' }));
          crumb.append(i === path.length - 1 ? el('b', { text: name }) : el('span', { text: name }));
        }
      }

      hint.textContent = state.query
        ? `“${state.query}” 命中 ${list.length} 套`
        : `${folderLabel} · ${list.length} 套`;

      if (!list.length) {
        grid.append(emptyState({
          icon: 'images',
          title: state.query ? '没有匹配的套系' : (state.activeFolder ? '这个文件夹还是空的' : '参考图库是空的'),
          desc: state.query
            ? '换个套系名 / 分类关键词试试'
            : '把准备替换的参考图按整套传上来，工作台就能一键取用',
          action: state.query
            ? el('button', {
              class: 'btn', type: 'button',
              onClick: () => {
                search.value = '';
                state.query = '';
                load('');
              },
            }, '清空搜索')
            : el('button', { class: 'btn btn-primary', type: 'button', onClick: () => openCreate() }, '新建套系'),
        }));
        return;
      }
      for (const s of list) grid.append(cardOf(s));
    }
  }

  function cardOf(s) {
    const folderName = s.folderId
      ? (pathOf(state.folders, s.folderId).pop() || '')
      : '';
    return el('div', {
      class: 'refs-card',
      role: 'link',
      tabindex: '0',
      onClick: () => go(`#/refs/${s.id}`),
      onKeydown: (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          go(`#/refs/${s.id}`);
        }
      },
    },
      el('div', { class: 'refs-cover' },
        s.cover ? thumb(s.cover, s.name) : el('div', { class: 'refs-cover-ph' }, icon('images', 30)),
        folderName ? el('span', { class: 'refs-cover-folder' }, icon('folder', 10), el('span', { text: folderName })) : null,
        el('span', { class: 'refs-cover-count', text: `${s.imageCount ?? 0} 张` })),
      el('div', { class: 'refs-card-body' },
        el('div', { class: 'refs-name', text: s.name, title: s.name }),
        el('div', { class: 'refs-sub', text: s.category || '未分类', title: s.category || '' }),
        el('div', { class: 'refs-card-meta', text: `更新于 ${fmt.relative(s.updatedAt) || '—'}` })),
    );
  }

  /* ---------------- 文件夹 ---------------- */

  function newFolder(parentId) {
    const inp = el('input', { class: 'input', placeholder: '例如 街拍-2026春夏' });
    const err = el('div', { style: { fontSize: '12px', color: '#dc2626', minHeight: '16px' } });
    const parentName = parentId ? (pathOf(state.folders, parentId).join(' / ')) : '';

    const m = modal({
      title: parentId ? `在「${parentName}」下新建文件夹` : '新建文件夹',
      content: el('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
        el('div', { style: { fontSize: '12px', color: '#64748b' }, text: '文件夹用于给套系分组，可多级嵌套。' }),
        inp, err),
      width: 420,
    });

    const submit = async () => {
      const name = inp.value.trim();
      if (!name) {
        err.textContent = '文件夹名称必填';
        inp.focus();
        return;
      }
      err.textContent = '';
      try {
        await api.post('/api/ref-folders', { name, parentId: parentId || null });
        m.close();
        toast('文件夹已创建', 'success');
        await reloadFolders();
      } catch (e) {
        err.textContent = e.message;
      }
    };

    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') submit();
    });

    m.setFooter(el('div', { style: { display: 'flex', gap: '8px', justifyContent: 'flex-end', width: '100%' } },
      el('button', { class: 'btn btn-ghost', type: 'button', onClick: () => m.close() }, '取消'),
      el('button', { class: 'btn btn-primary', type: 'button', onClick: submit }, '创建')));

    setTimeout(() => inp.focus(), 40);
  }

  /** 改名：PATCH /api/ref-folders/:id { name } */
  function renameFolder(folderId, currentName) {
    const inp = el('input', { class: 'input', value: currentName || '' });
    const err = el('div', { style: { fontSize: '12px', color: '#dc2626', minHeight: '16px' } });

    const m = modal({
      title: '重命名文件夹',
      content: el('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } }, inp, err),
      width: 420,
    });

    const submit = async () => {
      const name = inp.value.trim();
      if (!name) {
        err.textContent = '文件夹名称不能为空';
        inp.focus();
        return;
      }
      if (name === currentName) {
        m.close();
        return;
      }
      err.textContent = '';
      try {
        await api.patch(`/api/ref-folders/${folderId}`, { name });
        m.close();
        toast('文件夹已重命名', 'success');
        await reloadFolders();
      } catch (e) {
        err.textContent = e.status === 404
          ? '后端尚未部署 PATCH /api/ref-folders/:id（404），请等后端更新后再试'
          : e.message;
      }
    };

    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') submit();
    });
    m.setFooter(el('div', { style: { display: 'flex', gap: '8px', justifyContent: 'flex-end', width: '100%' } },
      el('button', { class: 'btn btn-ghost', type: 'button', onClick: () => m.close() }, '取消'),
      el('button', { class: 'btn btn-primary', type: 'button', onClick: submit }, '保存')));
    setTimeout(() => { inp.focus(); inp.select(); }, 40);
  }

  /**
   * 删除文件夹：DELETE /api/ref-folders/:id
   * 后端语义（与 lead 约定）：套系保留（回到未归类），子文件夹提升一级。
   */
  async function deleteFolder(folderId, label) {
    const byParent = buildTree(state.folders);
    const childCount = (byParent.get(folderId) || []).length;
    const subtree = descendantsOf(byParent, folderId);
    const inside = state.items.filter((s) => s.folderId && subtree.has(s.folderId)).length;

    const lines = [
      el('div', { text: `确定删除文件夹「${label || ''}」？` }),
      el('div', { style: { marginTop: '6px', color: '#64748b' }, text:
        `其中的 ${inside} 个套系会被保留并移到「未归类」` +
        (childCount ? `，${childCount} 个子文件夹会提升一级。` : '。') }),
    ];

    const ok = await confirmDialog({
      title: '删除文件夹',
      message: el('div', {}, lines),
      confirmText: '确认删除',
      danger: true,
    });
    if (!ok) return;

    try {
      await api.del(`/api/ref-folders/${folderId}`);
      toast('文件夹已删除，套系已移到未归类', 'success');
      // 当前正停留在被删文件夹里 → 回到「全部套系」
      if (state.activeFolder === folderId) state.activeFolder = '';
      await reloadFolders();
    } catch (e) {
      toast(
        e.status === 404
          ? '后端尚未部署 DELETE /api/ref-folders/:id（404），请等后端更新后再试'
          : `删除失败：${e.message}`,
        'danger',
      );
    }
  }

  /** 拉取最新文件夹 + 套系列表并重绘列表区（详情页里只刷新 folders 缓存） */
  async function reloadFolders() {
    const r = await api.get('/api/ref-sets', { q: state.query || '' });
    state.items = Array.isArray(r.items) ? r.items : [];
    state.folders = Array.isArray(r.folders) ? r.folders : [];
    // 选中的文件夹若已不存在，回到「全部套系」，避免空视图
    if (state.activeFolder && state.activeFolder !== UNFILED
      && !state.folders.some((f) => f.id === state.activeFolder)) {
      state.activeFolder = '';
    }
    if (!(ctx.params && ctx.params.id)) renderList();
  }

  /* ---------------- 新建套系 ---------------- */

  function openCreate() {
    const nameInp = el('input', { class: 'input', placeholder: '例如 街拍-白墙系列 / 棚拍-浅灰背景' });
    const catInp = el('input', { class: 'input', placeholder: '街拍 / 棚拍 / 户外' });
    const noteInp = el('textarea', { class: 'input', rows: 2, placeholder: '这套图的共同特征（可选）' });

    const folderSel = el('select', { class: 'select' });
    folderSel.append(el('option', { value: '', text: '（未归类）' }));
    const walk = (pid, depth) => {
      for (const f of state.folders.filter((x) => (x.parent_id || x.parentId || '') === pid)) {
        folderSel.append(el('option', {
          value: f.id,
          text: `${'　'.repeat(depth)}${f.name}`,
        }));
        walk(f.id, depth + 1);
      }
    };
    walk('', 0);
    const preset = state.activeFolder && state.activeFolder !== UNFILED ? state.activeFolder : '';
    folderSel.value = preset || '';

    const err = el('div', { style: { fontSize: '12px', color: '#dc2626', minHeight: '16px' } });

    const body = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px' } },
      el('div', { class: 'refs-fields' },
        fieldRow('套系名称 *', nameInp),
        fieldRow('分类', catInp),
        fieldRow('所属文件夹', folderSel)),
      fieldRow('备注', noteInp), err);

    const m = modal({ title: '新建参考图套系', content: body, width: 580 });

    const submit = async () => {
      const name = nameInp.value.trim();
      if (!name) {
        err.textContent = '套系名称必填';
        nameInp.focus();
        return;
      }
      err.textContent = '';
      try {
        const r = await api.post('/api/ref-sets', {
          name,
          category: catInp.value.trim(),
          note: noteInp.value.trim(),
          folderId: folderSel.value || null,
        });
        m.close();
        toast('套系已创建，去传图吧', 'success');
        go(`#/refs/${r.set.id}`);
      } catch (e) {
        err.textContent = e.message;
      }
    };

    nameInp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') submit();
    });

    m.setFooter(el('div', { style: { display: 'flex', gap: '8px', justifyContent: 'flex-end', width: '100%' } },
      el('button', { class: 'btn btn-ghost', type: 'button', onClick: () => m.close() }, '取消'),
      el('button', { class: 'btn btn-primary', type: 'button', onClick: submit }, '创建并传图')));

    setTimeout(() => nameInp.focus(), 40);
  }

  /* ================================================================ */
  /* 二、详情                                                          */
  /* ================================================================ */

  async function renderDetail(setId) {
    root.replaceChildren(skeleton(3));
    let set;
    let folders = [];
    try {
      const [r, f] = await Promise.all([
        api.get(`/api/ref-sets/${setId}`),
        api.get('/api/ref-sets', { q: '' }).catch(() => ({ folders: [] })),
      ]);
      set = r.set;
      folders = Array.isArray(f.folders) ? f.folders : [];
    } catch (err) {
      root.replaceChildren(emptyState({
        icon: 'alert',
        title: '套系加载失败',
        desc: err.message,
        action: el('button', { class: 'btn', type: 'button', onClick: () => go('#/refs') }, '返回图库'),
      }));
      return;
    }
    if (state.destroyed) return;
    state.set = set;
    state.folders = folders;
    state.selected.clear();
    root.replaceChildren();
    root.append(
      el('div', { style: { display: 'flex', flexDirection: 'column', gap: '16px' } },
        buildHeader(set, folders),
        buildUploadPanel(set),
        buildImagesPanel(set),
        buildDanger(set)),
    );
  }

  function patchSet(set, patch) {
    return api.patch(`/api/ref-sets/${set.id}`, patch).then((r) => {
      Object.assign(set, r.set || {});
      return r;
    });
  }

  function buildHeader(set, folders) {
    const imgs = set.images || [];

    const nameNode = inlineEdit(set.name, {
      onSave: async (v) => {
        if (!v) throw new Error('套系名称不能为空');
        await patchSet(set, { name: v });
        toast('套系名称已更新', 'success');
      },
      cls: 'refs-title-name',
    });

    const catInp = el('input', { class: 'input', value: set.category || '', placeholder: '街拍 / 棚拍 / 户外' });
    const noteInp = el('textarea', { class: 'input', rows: 2, placeholder: '这套图的共同特征（可选）' });
    noteInp.value = set.note || '';

    const path = set.folderId ? pathOf(folders, set.folderId) : [];
    const folderSel = el('select', { class: 'select' });
    folderSel.append(el('option', { value: '', text: '（未归类）' }));
    const walk = (pid, depth) => {
      for (const f of folders.filter((x) => (x.parent_id || x.parentId || '') === pid)) {
        folderSel.append(el('option', {
          value: f.id,
          text: `${'　'.repeat(depth)}${f.name}`,
        }));
        walk(f.id, depth + 1);
      }
    };
    walk('', 0);
    folderSel.value = set.folderId || '';

    const statusEl = el('span', { class: 'refs-panel-sub' });
    const saveBtn = el('button', { class: 'btn btn-primary', type: 'button' }, icon('check', 15), el('span', { text: '保存修改' }));
    saveBtn.addEventListener('click', async () => {
      saveBtn.disabled = true;
      statusEl.textContent = '保存中…';
      try {
        await patchSet(set, {
          category: catInp.value.trim(),
          note: noteInp.value.trim(),
          folderId: folderSel.value || null,
        });
        statusEl.textContent = `已保存 ${fmt.time(new Date())}`;
        toast('已保存', 'success');
      } catch (err) {
        statusEl.textContent = '';
        toast(`保存失败：${err.message}`, 'danger');
      } finally {
        saveBtn.disabled = false;
      }
    });

    return el('div', { class: 'refs-panel' },
      el('div', { class: 'refs-panel-head' },
        el('div', { style: { minWidth: '0' } },
          el('div', { style: { display: 'flex', gap: '6px', marginBottom: '8px' } },
            el('button', {
              class: 'btn btn-ghost btn-sm', type: 'button',
              onClick: () => go('#/refs'),
            }, icon('arrowLeft', 14), el('span', { text: '返回图库' }))),
          el('div', { class: 'refs-title-row' },
            nameNode,
            badge(`${imgs.length} 张`, 'info'),
            set.category ? badge(set.category) : null,
            path.length ? el('span', { class: 'refs-panel-sub', text: `位置：${path.join(' / ')}` }) : null)),
        el('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } }, statusEl, saveBtn)),
      el('div', { class: 'refs-fields', style: { marginTop: '14px' } },
        fieldRow('分类', catInp),
        fieldRow('所属文件夹', folderSel),
        fieldRow('图片数量', el('input', { class: 'input', value: `${imgs.length} 张`, readonly: 'readonly' }))),
      el('div', { style: { marginTop: '12px' } }, fieldRow('备注', noteInp)),
    );
  }

  /* ---------------- 上传面板 ---------------- */

  function buildUploadPanel(set) {
    const bar = progressBar(0);
    const progressWrap = el('div', { class: 'refs-progress', style: { display: 'none' } }, bar.el);
    const stat = el('div', { class: 'refs-panel-sub' });

    let pending = [];

    const prefixInp = el('input', {
      class: 'input',
      placeholder: '命名前缀（可空），例如 街拍-01',
    });
    const prefixHint = el('span', { class: 'refs-prefix-label', text: '应用到所有待传图片的标题前缀' });

    const pendingBox = el('div', { class: 'refs-pending' });

    const uploadBtn = el('button', {
      class: 'btn btn-primary btn-sm',
      type: 'button',
      disabled: true,
    }, icon('upload', 14), el('span', { text: '上传' }));

    const clearBtn = el('button', { class: 'btn btn-ghost btn-sm', type: 'button' }, '清空');

    const zone = dragDropZone({
      accept: 'image/*',
      multiple: true,
      hint: '把参考图拖进来，或点击选择（可多选，一次 6 张也没问题）',
      onFiles: (files) => {
        pending.push(...files);
        renderPending();
      },
    });

    function titleFor(file) {
      const base = file.name.replace(/\.[^.]+$/, '');
      const prefix = prefixInp.value.trim();
      if (!prefix) return base;
      // 序号已经在前缀里就不重复加
      return /\d$/.test(prefix) ? `${prefix}` : `${prefix}-${base}`;
    }

    function renderPending() {
      pendingBox.replaceChildren();
      uploadBtn.disabled = !pending.length;
      uploadBtn.querySelector('span').textContent = pending.length ? `上传 ${pending.length} 张` : '上传';
      pending.forEach((f, i) => {
        pendingBox.append(el('span', { class: 'refs-pending-chip' },
          el('span', { text: `${i + 1}. ${f.name}`, title: f.name }),
          el('button', {
            class: 'refs-pending-x', type: 'button', title: '移出队列',
            onClick: () => {
              pending.splice(i, 1);
              renderPending();
            },
          }, icon('close', 11))));
      });
    }
    renderPending();

    prefixInp.addEventListener('input', () => {
      prefixHint.textContent = prefixInp.value.trim()
        ? `标题将带前缀：${prefixInp.value.trim()}-…`
        : '应用到所有待传图片的标题前缀';
    });

    clearBtn.addEventListener('click', () => {
      pending = [];
      renderPending();
    });

    uploadBtn.addEventListener('click', async () => {
      if (!pending.length) return;
      const list = pending.slice();
      uploadBtn.disabled = true;
      progressWrap.style.display = '';
      stat.textContent = `正在上传 ${list.length} 张…`;
      bar.set(0);

      const form = new FormData();
      for (const f of list) {
        form.append('file', f, f.name);
        form.append(`title:${f.name}`, titleFor(f));
      }
      try {
        const r = await api.upload(`/api/ref-sets/${set.id}/images`, form, (p) => bar.set(p));
        bar.set(1);
        toast(`已上传 ${(r.images || []).length} 张`, 'success');
        pending = [];
        renderPending();
        stat.textContent = '';
        progressWrap.style.display = 'none';
        await renderDetail(set.id);
      } catch (err) {
        progressWrap.style.display = 'none';
        stat.textContent = '';
        toast(`上传失败：${err.message}`, 'danger');
        uploadBtn.disabled = false;
      }
    });

    return el('div', { class: 'refs-panel refs-upload' },
      el('div', { class: 'refs-panel-head' },
        el('div', { class: 'refs-panel-title' }, icon('upload', 15), el('span', { text: '上传参考图' })),
        el('div', { class: 'refs-panel-sub', text: '同一套图的机位 / 场景尽量一致，替换效果更稳' })),
      el('div', { class: 'refs-prefix' },
        el('span', { class: 'refs-prefix-label', text: '命名前缀' }),
        prefixInp,
        prefixHint),
      zone,
      pendingBox,
      el('div', { class: 'refs-progress', style: { display: 'flex', justifyContent: 'flex-end', gap: '8px' } },
        clearBtn, uploadBtn),
      progressWrap,
      stat,
    );
  }

  /* ---------------- 图片网格 ---------------- */

  function buildImagesPanel(set) {
    const imgs = set.images || [];
    const panel = el('div', { class: 'refs-panel' });

    const selbar = el('div', { class: 'refs-selbar', style: { display: 'none' } });
    const batchSceneSel = el('select', { class: 'select', title: '批量场景' },
      SCENES.map((s) => el('option', { value: s, text: s })));
    batchSceneSel.value = SCENES[0];

    const selCount = el('span');

    const applySceneBtn = el('button', { class: 'btn btn-sm btn-ghost', type: 'button' },
      icon('check', 13), el('span', { text: '应用场景' }));
    const clearSelBtn = el('button', { class: 'btn btn-sm btn-ghost', type: 'button' }, '取消选择');

    const renderSelbar = () => {
      const n = state.selected.size;
      selbar.style.display = n ? '' : 'none';
      selCount.textContent = `已选 ${n} 张`;
      const all = imgs.length > 0 && n === imgs.length;
      const label = toggleAllBtn.querySelector('span');
      if (label) label.textContent = all ? '取消全选' : '全选';
    };

    applySceneBtn.addEventListener('click', async () => {
      const ids = [...state.selected];
      if (!ids.length) return;
      applySceneBtn.disabled = true;
      try {
        await Promise.all(ids.map((imgId) => api.patch(`/api/ref-images/${imgId}`, { scene: batchSceneSel.value })));
        toast(`已为 ${ids.length} 张设置场景「${batchSceneSel.value}」`, 'success');
        await renderDetail(set.id);
      } catch (err) {
        toast(`批量设置失败：${err.message}`, 'danger');
        applySceneBtn.disabled = false;
      }
    });

    clearSelBtn.addEventListener('click', () => {
      state.selected.clear();
      for (const fn of setOnFns.values()) fn(false);
      renderSelbar();
    });

    selbar.append(selCount, el('div', { style: { flex: '1' } }), batchSceneSel, applySceneBtn, clearSelBtn);

    /** 每张图的选中状态改写函数，避免为了勾选整页重渲染（会丢上传队列） */
    const setOnFns = new Map();

    const grid = el('div', { class: 'refs-images' });

    if (!imgs.length) {
      grid.append(emptyState({
        icon: 'image',
        title: '这套还没有图片',
        desc: '上传后可逐张命名、标注场景，也能整组勾选批量改场景',
      }));
    }

    const allOn = () => imgs.length > 0 && state.selected.size === imgs.length;
    const toggleAllBtn = el('button', { class: 'btn btn-sm btn-ghost', type: 'button' },
      icon('check', 13), el('span', { text: '全选' }));
    toggleAllBtn.addEventListener('click', () => {
      const turnOn = !allOn();
      state.selected.clear();
      if (turnOn) for (const im of imgs) state.selected.add(im.id);
      for (const [imgId, fn] of setOnFns) fn(state.selected.has(imgId));
      renderSelbar();
    });

    for (const im of imgs) {
      const on = state.selected.has(im.id);

      const titleInp = el('input', {
        class: 'input',
        value: im.title || '',
        placeholder: '图片名称',
        title: '改完失焦保存',
      });
      const sceneInp = el('input', {
        class: 'input',
        value: im.scene || '',
        placeholder: '场景',
        list: 'refs-scene-list',
        title: '场景标签，如 街拍 / 棚拍 / 细节 / 模特上脚',
      });

      const save = async () => {
        const t = titleInp.value.trim();
        const sc = sceneInp.value.trim();
        if (t === (im.title || '') && sc === (im.scene || '')) return;
        try {
          await api.patch(`/api/ref-images/${im.id}`, { title: t, scene: sc });
          im.title = t;
          im.scene = sc;
          const cap = node.querySelector('.refs-item-scene');
          if (cap) {
            if (sc) cap.textContent = sc;
            else cap.remove();
          }
          toast('已保存', 'success');
        } catch (err) {
          toast(`保存失败：${err.message}`, 'danger');
        }
      };
      titleInp.addEventListener('blur', save);
      sceneInp.addEventListener('blur', save);
      titleInp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') titleInp.blur();
      });
      sceneInp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') sceneInp.blur();
      });

      const del = el('button', {
        class: 'btn btn-danger btn-sm', type: 'button', title: '删除这张图',
        onClick: async (e) => {
          e.stopPropagation();
          const ok = await confirmDialog({
            title: '删除参考图',
            message: `确定删除「${im.title || im.fileName || '这张图'}」？删除后不可恢复。`,
            confirmText: '删除',
            danger: true,
          });
          if (!ok) return;
          try {
            await api.del(`/api/ref-images/${im.id}`);
            toast('已删除', 'success');
            await renderDetail(set.id);
          } catch (err) {
            toast(`删除失败：${err.message}`, 'danger');
          }
        },
      }, icon('trash', 13));

      const imgWrap = thumb(im.url, im.title || '', {
        cls: 'refs-item-img',
        onClick: () => lightbox(
          imgs.map((x) => ({ url: x.url, title: x.title })),
          imgs.indexOf(im),
        ),
      });
      if (im.scene) imgWrap.append(el('span', { class: 'refs-item-scene', text: im.scene }));

      const check = el('button', {
        class: 'refs-item-check', type: 'button',
        title: on ? '取消选择' : '选择这张',
        'aria-pressed': on ? 'true' : 'false',
        onClick: (e) => {
          e.stopPropagation();
          if (state.selected.has(im.id)) state.selected.delete(im.id);
          else state.selected.add(im.id);
          setOn(im.id, state.selected.has(im.id));
          renderSelbar();
        },
      }, on ? icon('check', 12) : null);
      imgWrap.append(check);

      const node = el('div', { class: `refs-item${on ? ' is-on' : ''}` },
        imgWrap,
        el('div', { class: 'refs-item-body' },
          titleInp,
          el('div', { class: 'refs-item-row' }, sceneInp, del),
          el('div', { class: 'refs-item-meta', text: `${fmt.bytes(im.bytes || 0)} · #${(imgs.indexOf(im) + 1)}` })));

      const setOn = (imgId, flag) => {
        node.classList.toggle('is-on', flag);
        check.setAttribute('aria-pressed', flag ? 'true' : 'false');
        check.title = flag ? '取消选择' : '选择这张';
        check.replaceChildren(...(flag ? [icon('check', 12)] : []));
      };
      setOnFns.set(im.id, (flag) => setOn(im.id, flag));

      grid.append(node);
    }

    const datalist = el('datalist', { id: 'refs-scene-list' }, SCENES.map((s) => el('option', { value: s })));

    panel.append(
      el('div', { class: 'refs-panel-head' },
        el('div', { class: 'refs-panel-title' }, icon('images', 15),
          el('span', { text: '参考图' }), badge(`${imgs.length} 张`)),
        el('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
          el('span', { class: 'refs-panel-sub', text: '名称 / 场景改完失焦即保存' }),
          imgs.length ? toggleAllBtn : null)),
      selbar,
      datalist,
      grid,
    );

    renderSelbar();
    return panel;
  }

  /* ---------------- 危险区 ---------------- */

  function buildDanger(set) {
    return el('div', { class: 'refs-danger' },
      el('div', { class: 'refs-danger-text' },
        el('b', { text: '删除这个套系' }),
        el('div', { text: `会同时删除其中 ${(set.images || []).length} 张参考图，且不可恢复。已加入项目的图片会保留（项目存的是副本）。` })),
      el('button', {
        class: 'btn btn-danger', type: 'button',
        onClick: async () => {
          const ok = await confirmDialog({
            title: '删除套系',
            message: `确定删除「${set.name}」及全部 ${(set.images || []).length} 张图？此操作不可恢复。`,
            confirmText: '确认删除',
            danger: true,
          });
          if (!ok) return;
          try {
            await api.del(`/api/ref-sets/${set.id}`);
            toast('套系已删除', 'success');
            go('#/refs');
          } catch (err) {
            toast(`删除失败：${err.message}`, 'danger');
          }
        },
      }, icon('trash', 15), el('span', { text: '删除套系' })));
  }

  /* ---------------- 卸载 ---------------- */

  return {
    destroy() {
      state.destroyed = true;
      for (const t of state.timers) clearTimeout(t);
      state.timers.clear();
      state.selected.clear();
      state.items = [];
    },
  };
}
