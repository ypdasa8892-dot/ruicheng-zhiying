/**
 * SKU 管理页面
 * ------------------------------------------------------------------
 * 列表（#/skus）：搜索 + 卡片网格 + 新建
 * 详情（#/skus/:id）：字段就地编辑、多角度白底图批量上传、角度标注、排序、删除
 *
 * 建档要快：一次多选 → 批量设角度 → 一键上传 → 立即出现在网格里
 */

import { api } from '../api.js';
import {
  el, icon, toast, confirmDialog, modal, lightbox, skeleton, emptyState, spinner,
  fmt, badge, progressBar, filePicker,
} from '../ui.js';

const CSS = `
.skus { display: flex; flex-direction: column; gap: 16px; }
.skus-bar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.skus-search { position: relative; flex: 0 0 280px; }
.skus-search .input { padding-left: 32px; width: 100%; }
.skus-search svg { position: absolute; left: 9px; top: 50%; transform: translateY(-50%); color: #9ca3af; }
.skus-grid { display: grid; gap: 12px; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); }
.skus-card { background: #fff; border: 1px solid #e5e7eb; border-radius: 8px; overflow: hidden;
             cursor: pointer; transition: transform 180ms, box-shadow 180ms, border-color 180ms;
             display: flex; flex-direction: column; }
.skus-card:hover { transform: translateY(-2px); box-shadow: 0 6px 16px rgba(16,24,40,.10); }
.skus-cover { position: relative; aspect-ratio: 1; background: #eef2f8; }
.skus-cover img { width: 100%; height: 100%; object-fit: cover; display: block; }
.skus-cover-count { position: absolute; right: 8px; bottom: 8px; background: rgba(17,24,39,.7);
                    color: #fff; font-size: 11px; padding: 2px 7px; border-radius: 10px; }
.skus-card-body { padding: 10px 12px; display: flex; flex-direction: column; gap: 3px; }
.skus-code { font-size: 14px; font-weight: 700; color: #1f2937; letter-spacing: .2px; }
.skus-name { font-size: 12px; color: #6b7280; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.skus-tags { display: flex; gap: 4px; flex-wrap: wrap; margin-top: 4px; }

.skus-detail { display: flex; flex-direction: column; gap: 16px; }
.skus-panel { background: #fff; border: 1px solid #e5e7eb; border-radius: 8px; padding: 16px; }
.skus-panel-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 14px; }
.skus-panel-title { font-size: 13px; font-weight: 600; color: #1f2937; }
.skus-fields { display: grid; gap: 12px; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); }
.skus-field { display: flex; flex-direction: column; gap: 5px; }
.skus-field > span { font-size: 12px; color: #6b7280; }
.skus-field .input { width: 100%; }
.skus-title-row { display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; }
.skus-title-code { font-size: 22px; font-weight: 700; color: #1f2937; }
.skus-title-name { font-size: 14px; color: #6b7280; }

.skus-assets { display: grid; gap: 10px; grid-template-columns: repeat(auto-fill, minmax(160px, 1fr)); }
.skus-asset { position: relative; border: 1px solid #e5e7eb; border-radius: 8px; overflow: hidden; background: #eef2f8; }
.skus-asset img { width: 100%; aspect-ratio: 1; object-fit: cover; display: block; cursor: zoom-in; }
.skus-asset-bar { display: flex; align-items: center; gap: 4px; padding: 6px; background: #fff; }
.skus-asset-bar select { flex: 1; min-width: 0; height: 26px; font-size: 11px; border: 1px solid #e5e7eb;
                         border-radius: 4px; padding: 0 4px; outline: none; }
.skus-asset-bar .btn { height: 26px; padding: 0 6px; }
.skus-asset.is-drag { opacity: .4; }
.skus-asset.is-over { border-color: #2563eb; box-shadow: 0 0 0 2px #dbeafe; }

.skus-upload { display: flex; flex-direction: column; gap: 12px; }
.skus-angle-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
                  padding: 8px 10px; background: #f8fafc; border-radius: 6px; font-size: 12px; color: #6b7280; }

/* ---- 六视角上传格 ---- */
.skus-slots { display: grid; gap: 12px; grid-template-columns: repeat(3, minmax(0,1fr)); }
@media (max-width: 1100px) { .skus-slots { grid-template-columns: repeat(2, minmax(0,1fr)); } }
@media (max-width: 680px) { .skus-slots { grid-template-columns: minmax(0,1fr); } }

.skus-slot { position: relative; border: 1.5px dashed #cbd5e1; border-radius: 10px; background: #f8fafc;
             cursor: pointer; overflow: hidden; display: flex; flex-direction: column;
             transition: border-color 200ms cubic-bezier(.2,.8,.2,1), background 200ms, transform 200ms,
                         box-shadow 200ms; }
.skus-slot:hover { border-color: #2563eb; background: #eff6ff; transform: translateY(-2px);
                   box-shadow: 0 6px 16px rgba(37,99,235,.10); }
.skus-slot:active { transform: translateY(0) scale(.995); }
.skus-slot.is-over { border-color: #2563eb; background: #dbeafe; box-shadow: 0 0 0 3px #bfdbfe; }
.skus-slot.is-done { border-style: solid; border-color: #e5e7eb; background: #fff; }
.skus-slot.is-done:hover { border-color: #93c5fd; }

.skus-slot-head { display: flex; align-items: center; gap: 7px; padding: 10px 12px 0; }
.skus-slot-no { font-size: 11px; font-weight: 600; color: #64748b; background: #eef2f8;
                border-radius: 4px; padding: 1px 6px; }
.skus-slot-label { font-size: 13px; font-weight: 600; color: #334155; }
.skus-slot-multi { font-size: 10px; color: #2563eb; background: #eff6ff; border-radius: 10px; padding: 1px 7px; }
.skus-slot-badge { margin-left: auto; font-size: 10px; color: #16a34a; background: #f0fdf4;
                   border-radius: 10px; padding: 2px 8px; }

.skus-slot-body { flex: 1; display: flex; flex-direction: column; align-items: center;
                  justify-content: center; padding: 8px 12px 14px; min-height: 148px; gap: 6px; }
.skus-slot-body > svg { width: 108px; height: 108px; opacity: .95; transition: transform 260ms cubic-bezier(.2,.8,.2,1); }
.skus-slot:hover .skus-slot-body > svg { transform: scale(1.06); }
.skus-slot-img { width: 100%; aspect-ratio: 4/3; object-fit: contain; border-radius: 6px;
                 background: #fff; display: block; cursor: zoom-in;
                 animation: skusFadeIn 280ms cubic-bezier(.2,.8,.2,1) both; }
.skus-slot-cta { display: flex; align-items: center; gap: 5px; font-size: 12px; color: #2563eb; font-weight: 500; }

.skus-slot-tip { display: flex; align-items: flex-start; gap: 6px; font-size: 12px;
                 color: #6b7280; line-height: 1.6; padding: 2px 2px 0; }
.skus-slot-icon { display: flex; color: #2563eb; }

@keyframes skusFadeIn { from { opacity: 0; transform: scale(.97); } to { opacity: 1; transform: none; } }

.skus-danger { border: 1px solid #fecaca; background: #fef2f2; border-radius: 8px; padding: 14px 16px;
               display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.skus-danger-text { font-size: 12px; color: #991b1b; }
`;

function ensureStyle() {
  if (document.querySelector('style[data-skus-style]')) return;
  const s = document.createElement('style');
  s.setAttribute('data-skus-style', '1');
  s.textContent = CSS;
  document.head.appendChild(s);
}

const ANGLES = [
  ['front', '正面'],
  ['side_left', '侧面（左）'],
  ['side_right', '侧面（右）'],
  ['back', '背面'],
  ['top', '俯视'],
  ['sole', '鞋底'],
  ['detail', '细节'],
  ['side', '侧面（旧）'],
  ['other', '其他'],
];

/** 只保留界面主推的六个视角（细节位可多张） */
const SLOTS = [
  { key: 'front', label: '正面', no: '01', multi: false },
  { key: 'side_left', label: '侧面（左）', no: '02', multi: false },
  { key: 'side_right', label: '侧面（右）', no: '03', multi: false },
  { key: 'back', label: '背面', no: '04', multi: false },
  { key: 'top', label: '俯视', no: '05', multi: false },
  { key: 'sole', label: '鞋底', no: '06', multi: false },
  { key: 'detail', label: '细节', no: '07', multi: true },
];

const ANGLE_LABEL = Object.fromEntries(ANGLES);

const TONE_BY_ANGLE = {
  front: 'info', side_left: 'success', side_right: 'success', back: 'warn',
  top: 'default', sole: 'default', detail: 'info', other: 'default',
};

export default function mount(container, ctx) {
  ensureStyle();
  const state = {
    destroyed: false,
    timers: [],
    sku: null,
    uploading: false,
  };
  const root = el('div', { class: 'skus' });
  container.appendChild(root);
  const id = ctx.params?.id;

  if (id) renderDetail(id);
  else renderList();

  /* ================================================================ */
  /* 列表                                                              */
  /* ================================================================ */

  async function renderList() {
    root.replaceChildren();
    const grid = el('div', { class: 'skus-grid' });
    const search = el('input', { class: 'input', placeholder: '搜索款号 / 名称 / 品牌', type: 'search' });

    const bar = el('div', { class: 'skus-bar' },
      el('div', { class: 'skus-search' }, icon('search', 16), search),
      el('div', { style: { flex: '1' } }),
      el('button', { class: 'btn', type: 'button', onClick: () => renderList() }, icon('refresh', 15), el('span', { text: '刷新' })),
      el('button', { class: 'btn btn-primary', type: 'button', onClick: () => openCreate() },
        icon('plus', 15), el('span', { text: '新建 SKU' })),
    );

    const hint = el('div', { style: { fontSize: '12px', color: '#6b7280' } });
    root.append(bar, hint, grid);

    let timer = null;
    async function load(q = '') {
      grid.replaceChildren(skeleton(4));
      try {
        const r = await api.get(`/api/skus${q ? `?q=${encodeURIComponent(q)}` : ''}`);
        const items = r.items || [];
        grid.replaceChildren();
        hint.textContent = q ? `“${q}” 命中 ${items.length} 款` : `共 ${r.total ?? items.length} 款`;
        if (!items.length) {
          grid.append(emptyState({
            icon: 'box',
            title: q ? '没有匹配的款号' : '还没有建过 SKU',
            desc: q ? '换个关键词试试' : '拍摄白底图后在这里建档，工作台才能选到产品',
            action: q ? null : el('button', { class: 'btn btn-primary', type: 'button', onClick: () => openCreate() }, '新建 SKU'),
          }));
          return;
        }
        for (const s of items) grid.append(cardOf(s));
      } catch (err) {
        grid.replaceChildren();
        grid.append(emptyState({ icon: 'alert', title: '加载失败', desc: err.message }));
      }
    }

    search.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(() => load(search.value.trim()), 300);
    });
    state.timers.push({ close: () => clearTimeout(timer) });

    await load();
  }

  function cardOf(s) {
    return el('div', {
      class: 'skus-card',
      onClick: () => navigateTo(`#/skus/${s.id}`),
    },
      el('div', { class: 'skus-cover' },
        s.cover ? el('img', { src: s.cover, alt: s.code, loading: 'lazy' }) : el('div'),
        el('span', { class: 'skus-cover-count', text: `${s.assetCount ?? 0} 张` })),
      el('div', { class: 'skus-card-body' },
        el('div', { class: 'skus-code', text: s.code }),
        el('div', { class: 'skus-name', text: s.name || '未命名', title: s.name || '' }),
        el('div', { class: 'skus-tags' },
          s.category ? badge(s.category, 'info') : null,
          s.colors ? badge(s.colors) : null,
          s.brand ? badge(s.brand) : null)),
    );
  }

  function navigateTo(hash) {
    if (ctx.navigate) ctx.navigate(hash);
    else location.hash = hash;
  }

  /* ================================================================ */
  /* 新建                                                              */
  /* ================================================================ */

  function openCreate() {
    const f = {
      code: el('input', { class: 'input', placeholder: '必填，例如 RC-2026-001' }),
      name: el('input', { class: 'input', placeholder: '例如 轻量缓震跑鞋' }),
      brand: el('input', { class: 'input' }),
      series: el('input', { class: 'input' }),
      category: el('input', { class: 'input', placeholder: '跑鞋 / 板鞋 / 靴子' }),
      colors: el('input', { class: 'input', placeholder: '米白 / 雾灰' }),
      note: el('textarea', { class: 'input', rows: 2 }),
    };
    const err = el('div', { style: { fontSize: '12px', color: '#dc2626' } });

    const body = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px' } },
      el('div', { class: 'skus-fields' },
        field('款号 *', f.code), field('名称', f.name), field('品牌', f.brand),
        field('系列', f.series), field('品类', f.category), field('配色', f.colors)),
      field('备注', f.note), err);

    const m = modal({ title: '新建 SKU', content: body, width: 620 });

    async function submit() {
      if (!f.code.value.trim()) {
        err.textContent = '款号必填';
        f.code.focus();
        return;
      }
      try {
        const r = await api.post('/api/skus', {
          code: f.code.value.trim(),
          name: f.name.value.trim(),
          brand: f.brand.value.trim(),
          series: f.series.value.trim(),
          category: f.category.value.trim(),
          colors: f.colors.value.trim(),
          note: f.note.value.trim(),
        });
        m.close();
        toast('SKU 已创建', 'success');
        navigateTo(`#/skus/${r.sku.id}`);
      } catch (e) {
        err.textContent = e.message;
      }
    }

    m.setFooter(el('div', { style: { display: 'flex', gap: '8px', justifyContent: 'flex-end', width: '100%' } },
      el('button', { class: 'btn', type: 'button', onClick: () => m.close() }, '取消'),
      el('button', { class: 'btn btn-primary', type: 'button', onClick: submit }, '创建并建档')));

    f.code.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') submit();
    });
  }

  function field(label, control) {
    return el('label', { class: 'skus-field' }, el('span', { text: label }), control);
  }

  /* ================================================================ */
  /* 详情                                                              */
  /* ================================================================ */

  async function renderDetail(skuId) {
    root.replaceChildren(skeleton(3));
    let data;
    try {
      data = await api.get(`/api/skus/${skuId}`);
    } catch (err) {
      root.replaceChildren(emptyState({
        icon: 'alert',
        title: 'SKU 加载失败',
        desc: err.message,
        action: el('button', { class: 'btn', type: 'button', onClick: () => navigateTo('#/skus') }, '返回列表'),
      }));
      return;
    }
    const sku = data.sku;
    state.sku = sku;
    root.replaceChildren();
    root.append(buildDetailHeader(sku), buildUploadPanel(sku), buildAssetsPanel(sku), buildDanger(sku));
  }

  function buildDetailHeader(sku) {
    const titleRow = el('div', { class: 'skus-title-row' },
      el('span', { class: 'skus-title-code', text: sku.code }),
      el('span', { class: 'skus-title-name', text: sku.name || '' }),
      badge(`${sku.assets?.length || 0} 张白底图`, 'info'),
    );

    const inputs = {};
    const make = (key, label, ph = '') => {
      const inp = el('input', { class: 'input', value: sku[key] || '', placeholder: ph });
      inputs[key] = inp;
      return field(label, inp);
    };

    const noteInp = el('textarea', { class: 'input', rows: 2 });
    noteInp.value = sku.note || '';
    inputs.note = noteInp;

    const saveBtn = el('button', { class: 'btn btn-primary', type: 'button' }, icon('check', 15), el('span', { text: '保存修改' }));
    const statusEl = el('span', { style: { fontSize: '12px', color: '#6b7280' } });

    saveBtn.addEventListener('click', async () => {
      const patch = {};
      for (const [k, inp] of Object.entries(inputs)) patch[k] = inp.value.trim();
      saveBtn.disabled = true;
      try {
        const r = await api.patch(`/api/skus/${sku.id}`, patch);
        Object.assign(sku, r.sku);
        statusEl.textContent = `已保存 ${fmt.time(new Date())}`;
        titleRow.replaceChildren(
          el('span', { class: 'skus-title-code', text: sku.code }),
          el('span', { class: 'skus-title-name', text: sku.name || '' }),
          badge(`${sku.assets?.length || 0} 张白底图`, 'info'),
        );
        toast('已保存', 'success');
      } catch (err) {
        toast(`保存失败：${err.message}`, 'danger');
      } finally {
        saveBtn.disabled = false;
      }
    });

    return el('div', { class: 'skus-panel' },
      el('div', { class: 'skus-panel-head' },
        el('div', {},
          el('button', {
            class: 'btn btn-sm', type: 'button',
            style: { marginBottom: '8px' },
            onClick: () => navigateTo('#/skus'),
          }, icon('arrowLeft', 14), el('span', { text: '返回列表' })),
          titleRow),
        el('div', { style: { display: 'flex', alignItems: 'center', gap: '10px' } }, statusEl, saveBtn)),
      el('div', { class: 'skus-fields', style: { marginTop: '14px' } },
        make('code', '款号 *'), make('name', '名称'), make('brand', '品牌'),
        make('series', '系列'), make('category', '品类'), make('colors', '配色')),
      el('div', { style: { marginTop: '12px' } }, field('备注', noteInp)),
    );
  }

  /** 六视角的手绘线稿（内联 SVG，不依赖外部资源） */
  function shoeSketch(key) {
    const stroke = 'currentColor';
    const common = {
      fill: 'none', stroke, 'stroke-width': '1.6',
      'stroke-linecap': 'round', 'stroke-linejoin': 'round',
    };
    const paths = {
      // 正面：正对镜头，鞋头宽、鞋领收窄
      front: [
        el('path', { ...common, d: 'M36 46c0-7 6-11 24-11s24 4 24 11l2 20c1 9-8 16-26 16s-27-7-26-16z' }),
        el('path', { ...common, d: 'M44 44c8-4 24-4 32 0' }),
        el('path', { ...common, d: 'M42 62c10-4 26-4 36 0' }),
        el('rect', { ...common, x: '54', y: '50', width: '12', height: '9', rx: '2' }),
        el('path', { ...common, d: 'M32 84h56' }),
      ],
      // 侧面（左）：鞋头朝左，有鞋帮高度与后跟
      side_left: [
        el('path', { ...common, d: 'M16 78c0-4 3-7 9-9l12-4c4-2 7-5 11-9l7-8c3-3 6-4 9-3l9 4c4 2 8 6 12 11l9 12c2 3 3 5 3 7 0 3-3 5-9 5H25c-6 0-9-2-9-6z' }),
        el('path', { ...common, d: 'M16 86h84' }),
        el('path', { ...common, d: 'M40 62c8 5 18 7 28 7' }),
        el('path', { ...common, d: 'M55 45c3 3 6 6 8 10' }),
        el('path', { ...common, d: 'M72 58l10 12' }),
      ],
      // 侧面（右）：镜像
      side_right: [
        el('path', { ...common, d: 'M104 78c0-4-3-7-9-9l-12-4c-4-2-7-5-11-9l-7-8c-3-3-6-4-9-3l-9 4c-4 2-8 6-12 11l-9 12c-2 3-3 5-3 7 0 3 3 5 9 5h64c6 0 9-2 9-6z' }),
        el('path', { ...common, d: 'M20 86h84' }),
        el('path', { ...common, d: 'M80 62c-8 5-18 7-28 7' }),
        el('path', { ...common, d: 'M65 45c-3 3-6 6-8 10' }),
        el('path', { ...common, d: 'M48 58l-10 12' }),
      ],
      // 背面：后跟 + 鞋领开口
      back: [
        el('path', { ...common, d: 'M38 44c0-6 5-9 22-9s22 3 22 9l3 26c1 8-9 14-25 14s-26-6-25-14z' }),
        el('path', { ...common, d: 'M46 46c8 5 20 5 28 0' }),
        el('path', { ...common, d: 'M40 66c12 5 28 5 40 0' }),
        el('path', { ...common, d: 'M50 84h20' }),
        el('path', { ...common, d: 'M34 88h52' }),
      ],
      // 俯视
      top: [
        el('path', { ...common, d: 'M22 58c10-16 26-22 38-22s28 6 38 22c-10 12-24 16-38 16s-28-4-38-16z' }),
        el('path', { ...common, d: 'M48 52c6-3 18-3 24 0' }),
        el('rect', { ...common, x: '56', y: '48', width: '10', height: '8', rx: '1.5' }),
        el('path', { ...common, d: 'M40 62c12 5 36 5 48 0' }),
      ],
      // 鞋底
      sole: [
        el('path', { ...common, d: 'M22 56c10-14 26-20 38-20s28 6 38 20c-10 14-24 20-38 20s-28-6-38-20z' }),
        el('path', { ...common, d: 'M34 48c8 6 38 6 46 0' }),
        el('path', { ...common, d: 'M34 64c8-6 38-6 46 0' }),
        el('path', { ...common, d: 'M44 54l4 4m12-4l4 4m12-4l4 4' }),
      ],
      // 细节：放大镜 + 扣件
      detail: [
        el('circle', { ...common, cx: '56', cy: '56', r: '24' }),
        el('path', { ...common, d: 'M73 73l14 14' }),
        el('rect', { ...common, x: '46', y: '50', width: '20', height: '14', rx: '2' }),
        el('path', { ...common, d: 'M50 57h12' }),
      ],
    };
    return el('svg', {
      viewBox: '0 0 120 120', width: '100%', height: '100%',
      style: { color: '#93b4e8' }, 'aria-hidden': 'true',
    }, paths[key] || paths.front);
  }

  /* ---------------- 上传 ---------------- */

  /** 六视角上传面板：每个视角一个格子，上传后立即显示缩略图 */
  function buildUploadPanel(sku) {
    const assets = sku.assets || [];
    const filled = (key) => assets.filter((a) => a.angle === key);
    const filledCount = SLOTS.filter((s) => filled(s.key).length > 0).length;

    const progressWrap = el('div', { style: { display: 'none' } });
    const bar = progressBar(0);
    progressWrap.append(bar.el);
    const stat = el('div', { style: { fontSize: '12px', color: '#6b7280' } });

    /** 每次点某个视角 → 选图 → 直接上传到该视角 */
    async function pickFor(slot) {
      const files = await filePicker({ accept: 'image/*', multiple: slot.multi });
      if (!files.length) return;
      progressWrap.style.display = '';
      stat.textContent = `正在上传到「${slot.label}」…`;
      bar.set(0);

      const form = new FormData();
      for (const f of files) {
        form.append('file', f, f.name);
        form.append(`angle:${f.name}`, slot.key);
      }
      try {
        const r = await api.upload(`/api/skus/${sku.id}/assets`, form, (p) => bar.set(p));
        toast(`「${slot.label}」已上传 ${r.assets.length} 张`, 'success');
        bar.set(0);
        progressWrap.style.display = 'none';
        await renderDetail(sku.id);
      } catch (err) {
        toast(`上传失败：${err.message}`, 'danger');
        stat.textContent = '上传失败';
        progressWrap.style.display = 'none';
      }
    }

    /** 批量上传：按文件名关键词自动匹配视角 */
    async function pickBatch() {
      const files = await filePicker({ accept: 'image/*', multiple: true });
      if (!files.length) return;

      // 文件名里出现「正面 / front」这类关键词就自动落到对应视角，否则按顺序填空位
      const KEYWORDS = [
        [['正面', 'front'], 'front'],
        [['左侧', '左', 'side_left', 'left'], 'side_left'],
        [['右侧', '右', 'side_right', 'right'], 'side_right'],
        [['背面', '后跟', 'back'], 'back'],
        [['俯视', '顶视', 'top'], 'top'],
        [['鞋底', '底', 'sole'], 'sole'],
        [['细节', 'detail'], 'detail'],
      ];
      const emptyOrder = SLOTS.filter((s) => !filled(s.key).length && !s.multi).map((s) => s.key);
      const form = new FormData();
      const assigned = [];
      let autoIdx = 0;

      for (const f of files) {
        const lower = f.name.toLowerCase();
        let key = null;
        for (const [words, k] of KEYWORDS) {
          if (words.some((w) => lower.includes(w))) { key = k; break; }
        }
        if (!key) {
          const sameCount = assigned.filter((a) => a.key === 'detail').length;
          // 剩余的都当细节（细节可多张）
          key = emptyOrder[autoIdx] || (sameCount ? 'detail' : emptyOrder[autoIdx++] || 'detail');
          if (emptyOrder[autoIdx]) autoIdx++;
        }
        assigned.push({ file: f, key });
        form.append('file', f, f.name);
        form.append(`angle:${f.name}`, key);
      }

      progressWrap.style.display = '';
      stat.textContent = `批量上传 ${files.length} 张…`;
      bar.set(0);
      try {
        const r = await api.upload(`/api/skus/${sku.id}/assets`, form, (p) => bar.set(p));
        toast(`批量上传成功 ${r.assets.length} 张`, 'success');
        bar.set(0);
        progressWrap.style.display = 'none';
        await renderDetail(sku.id);
      } catch (err) {
        toast(`上传失败：${err.message}`, 'danger');
        stat.textContent = '上传失败';
        progressWrap.style.display = 'none';
      }
    }

    const grid = el('div', { class: 'skus-slots' });

    for (const slot of SLOTS) {
      const list = filled(slot.key);
      const isDone = list.length > 0;
      const cell = el('div', {
        class: `skus-slot${isDone ? ' is-done' : ''}${slot.multi ? ' is-multi' : ''}`,
        onClick: () => pickFor(slot),
        onDragover: (e) => { e.preventDefault(); cell.classList.add('is-over'); },
        onDragleave: () => cell.classList.remove('is-over'),
        onDrop: async (e) => {
          e.preventDefault();
          cell.classList.remove('is-over');
          const files = [...(e.dataTransfer?.files || [])];
          if (!files.length) return;
          const form = new FormData();
          for (const f of files) {
            form.append('file', f, f.name);
            form.append(`angle:${f.name}`, slot.key);
          }
          progressWrap.style.display = '';
          stat.textContent = `正在上传到「${slot.label}」…`;
          bar.set(0);
          try {
            const r = await api.upload(`/api/skus/${sku.id}/assets`, form, (p) => bar.set(p));
            toast(`「${slot.label}」已上传 ${r.assets.length} 张`, 'success');
            bar.set(0);
            progressWrap.style.display = 'none';
            await renderDetail(sku.id);
          } catch (err) {
            toast(`上传失败：${err.message}`, 'danger');
            progressWrap.style.display = 'none';
          }
        },
      },
        el('div', { class: 'skus-slot-head' },
          el('span', { class: 'skus-slot-no', text: slot.no }),
          el('span', { class: 'skus-slot-label', text: slot.label }),
          slot.multi ? el('span', { class: 'skus-slot-multi', text: '可多张' }) : null,
          isDone ? el('span', { class: 'skus-slot-badge',
            text: slot.multi ? `${list.length} 张` : '已上传' }) : null),
        el('div', { class: 'skus-slot-body' },
          isDone
            ? el('img', { class: 'skus-slot-img', src: list[0].url, alt: slot.label, loading: 'lazy' })
            : shoeSketch(slot.key),
          isDone ? null : el('div', { class: 'skus-slot-cta' },
            icon('plus', 15), el('span', { text: '点击上传' })),
        ),
      );
      grid.append(cell);
    }

    return el('div', { class: 'skus-panel skus-upload' },
      el('div', { class: 'skus-panel-head' },
        el('div', { style: { display: 'flex', alignItems: 'center', gap: '8px' } },
          el('span', { class: 'skus-slot-icon' }, icon('image', 16)),
          el('div', { class: 'skus-panel-title', text: '六视角实拍图' }),
          el('span', { class: 'badge', text: `${filledCount} / ${SLOTS.length}` })),
        el('button', { class: 'btn btn-sm', type: 'button', onClick: () => pickBatch() },
          icon('upload', 14), el('span', { text: '批量上传' }))),
      grid,
      progressWrap,
      stat,
      el('div', { class: 'skus-slot-tip' },
        icon('info', 14),
        el('span', {
          text: '点每个视角单独上传；「细节」可上传多张。也可拖入图片，批量上传会按文件名（正面/侧面/背面…）自动归位。支持 JPG、PNG、WebP。',
        })),
    );
  }

  /* ---------------- 图片网格 ---------------- */

  function buildAssetsPanel(sku) {
    const assets = sku.assets || [];
    const grid = el('div', { class: 'skus-assets' });

    if (!assets.length) {
      grid.append(emptyState({ icon: 'image', title: '还没有白底图', desc: '上传后工作台才能看到这只鞋的细节' }));
    }

    let dragId = null;

    for (const a of assets) {
      const sel = el('select', {},
        ANGLES.map(([v, t]) => el('option', { value: v, text: t, selected: a.angle === v })));
      sel.addEventListener('change', async () => {
        try {
          await api.patch(`/api/sku-assets/${a.id}`, { angle: sel.value });
          toast('角度已更新', 'success');
        } catch (err) {
          toast(`更新失败：${err.message}`, 'danger');
        }
      });

      const del = el('button', {
        class: 'btn btn-danger btn-sm', type: 'button', title: '删除这张图',
        onClick: async (e) => {
          e.stopPropagation();
          const ok = await confirmDialog({
            title: '删除白底图',
            message: `确定删除这张 ${ANGLES.find(([v]) => v === a.angle)?.[1] || ''} 图？`,
            confirmText: '删除',
            danger: true,
          });
          if (!ok) return;
          try {
            await api.del(`/api/sku-assets/${a.id}`);
            toast('已删除', 'success');
            await renderDetail(sku.id);
          } catch (err) {
            toast(`删除失败：${err.message}`, 'danger');
          }
        },
      }, icon('trash', 13));

      const node = el('div', {
        class: 'skus-asset',
        draggable: 'true',
        dataId: a.id,
        onDragstart: (e) => {
          dragId = a.id;
          e.dataTransfer.effectAllowed = 'move';
          node.classList.add('is-drag');
        },
        onDragend: () => {
          node.classList.remove('is-drag');
          dragId = null;
        },
        onDragover: (e) => {
          e.preventDefault();
          if (dragId && dragId !== a.id) node.classList.add('is-over');
        },
        onDragleave: () => node.classList.remove('is-over'),
        onDrop: async (e) => {
          e.preventDefault();
          node.classList.remove('is-over');
          if (!dragId || dragId === a.id) return;
          const order = assets.map((x) => x.id);
          const from = order.indexOf(dragId);
          const to = order.indexOf(a.id);
          if (from < 0 || to < 0) return;
          order.splice(to, 0, order.splice(from, 1)[0]);
          try {
            await Promise.all(order.map((id, i) => api.patch(`/api/sku-assets/${id}`, { sort: i + 1 })));
            toast('顺序已更新', 'success');
            await renderDetail(sku.id);
          } catch (err) {
            toast(`排序失败：${err.message}`, 'danger');
          }
        },
      },
        el('img', {
          src: a.url,
          alt: a.angle,
          loading: 'lazy',
          onClick: () => lightbox(assets.map((x) => ({ url: x.url, title: ANGLES.find(([v]) => v === x.angle)?.[1] || '' })), assets.indexOf(a)),
        }),
        el('div', { class: 'skus-asset-bar' }, sel, del),
      );
      grid.append(node);
    }

    return el('div', { class: 'skus-panel' },
      el('div', { class: 'skus-panel-head' },
        el('div', { class: 'skus-panel-title', text: `白底图 · ${assets.length} 张` }),
        el('div', { style: { fontSize: '12px', color: '#6b7280' }, text: '拖拽卡片可调整顺序' })),
      grid);
  }

  /* ---------------- 危险区 ---------------- */

  function buildDanger(sku) {
    return el('div', { class: 'skus-danger' },
      el('div', { class: 'skus-danger-text' },
        el('div', { style: { fontWeight: '600', marginBottom: '3px' }, text: '删除这个 SKU' }),
        el('div', { text: '会同时删除它的全部白底图，且不可恢复。已经引用它的项目不受影响（保留款号快照）。' })),
      el('button', {
        class: 'btn btn-danger', type: 'button',
        onClick: async () => {
          const ok = await confirmDialog({
            title: '删除 SKU',
            message: `确定删除 ${sku.code} 及其 ${sku.assets?.length || 0} 张白底图？此操作不可恢复。`,
            confirmText: '确认删除',
            danger: true,
          });
          if (!ok) return;
          try {
            await api.del(`/api/skus/${sku.id}`);
            toast('已删除', 'success');
            navigateTo('#/skus');
          } catch (err) {
            toast(`删除失败：${err.message}`, 'danger');
          }
        },
      }, icon('trash', 15), el('span', { text: '删除 SKU' })));
  }

  return {
    destroy() {
      state.destroyed = true;
      for (const t of state.timers) {
        if (typeof t === 'function') t();
        else if (t && typeof t.close === 'function') t.close();
        else {
          clearTimeout(t);
          clearInterval(t);
        }
      }
    },
  };
}
