/**
 * 参考图库页面
 * ------------------------------------------------------------------
 * 列表（#/refs）：套系卡片网格 + 搜索 + 新建
 * 详情（#/refs/:id）：套系信息、批量上传、逐张命名与场景标注、删除
 *
 * 一个套系 = 一组同场景/同机位的替换目标图，工作台可以整选也可以挑张。
 */

import { api } from '../api.js';
import {
  el, icon, toast, confirmDialog, modal, lightbox, skeleton, emptyState,
  fmt, badge, progressBar, dragDropZone,
} from '../ui.js';

const CSS = `
.refs { display: flex; flex-direction: column; gap: 16px; }
.refs-bar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.refs-search { position: relative; flex: 0 0 280px; }
.refs-search .input { padding-left: 32px; width: 100%; }
.refs-search svg { position: absolute; left: 9px; top: 50%; transform: translateY(-50%); color: #9ca3af; }
.refs-tip { font-size: 12px; color: #6b7280; display: flex; align-items: center; gap: 6px; }
.refs-grid { display: grid; gap: 12px; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); }
.refs-card { background: #fff; border: 1px solid #e5e7eb; border-radius: 8px; overflow: hidden; cursor: pointer;
             transition: transform 180ms, box-shadow 180ms; display: flex; flex-direction: column; }
.refs-card:hover { transform: translateY(-2px); box-shadow: 0 6px 16px rgba(16,24,40,.10); }
.refs-cover { position: relative; aspect-ratio: 1; background: #eef2f8; }
.refs-cover img { width: 100%; height: 100%; object-fit: cover; display: block; }
.refs-cover-count { position: absolute; right: 8px; bottom: 8px; background: rgba(17,24,39,.7);
                    color: #fff; font-size: 11px; padding: 2px 7px; border-radius: 10px; }
.refs-card-body { padding: 10px 12px; display: flex; flex-direction: column; gap: 4px; }
.refs-name { font-size: 14px; font-weight: 600; color: #1f2937; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.refs-sub { font-size: 12px; color: #6b7280; }

.refs-detail { display: flex; flex-direction: column; gap: 16px; }
.refs-panel { background: #fff; border: 1px solid #e5e7eb; border-radius: 8px; padding: 16px; }
.refs-panel-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 14px; flex-wrap: wrap; }
.refs-panel-title { font-size: 13px; font-weight: 600; color: #1f2937; }
.refs-fields { display: grid; gap: 12px; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); }
.refs-field { display: flex; flex-direction: column; gap: 5px; }
.refs-field > span { font-size: 12px; color: #6b7280; }
.refs-title-code { font-size: 20px; font-weight: 700; color: #1f2937; }

.refs-images { display: grid; gap: 10px; grid-template-columns: repeat(auto-fill, minmax(180px, 1fr)); }
.refs-item { border: 1px solid #e5e7eb; border-radius: 8px; overflow: hidden; background: #fff;
             display: flex; flex-direction: column; }
.refs-item img { width: 100%; aspect-ratio: 1; object-fit: cover; display: block; cursor: zoom-in; background: #eef2f8; }
.refs-item-body { padding: 8px; display: flex; flex-direction: column; gap: 6px; }
.refs-item input { width: 100%; box-sizing: border-box; height: 28px; font-size: 12px; padding: 0 7px;
                   border: 1px solid #e5e7eb; border-radius: 4px; outline: none; }
.refs-item input:focus { border-color: #2563eb; box-shadow: 0 0 0 3px #eff6ff; }
.refs-item-row { display: flex; gap: 6px; align-items: center; }
.refs-item-row .btn { height: 28px; padding: 0 7px; }
.refs-scene { flex: 1; }
.refs-upload { display: flex; flex-direction: column; gap: 10px; }
.refs-danger { border: 1px solid #fecaca; background: #fef2f2; border-radius: 8px; padding: 14px 16px;
               display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.refs-danger-text { font-size: 12px; color: #991b1b; }
`;

const SCENES = ['街拍', '棚拍', '模特上脚', '平铺', '细节', '户外'];

function ensureStyle() {
  if (document.querySelector('style[data-refs-style]')) return;
  const s = document.createElement('style');
  s.setAttribute('data-refs-style', '1');
  s.textContent = CSS;
  document.head.appendChild(s);
}

export default function mount(container, ctx) {
  ensureStyle();
  const state = { timers: [] };
  const root = el('div', { class: 'refs' });
  container.appendChild(root);
  const id = ctx.params?.id;

  if (id) renderDetail(id);
  else renderList();

  /* ================================================================ */
  /* 列表                                                              */
  /* ================================================================ */

  async function renderList() {
    root.replaceChildren();
    const grid = el('div', { class: 'refs-grid' });
    const hint = el('div', { style: { fontSize: '12px', color: '#6b7280' } });
    const search = el('input', { class: 'input', placeholder: '搜索套系名 / 分类', type: 'search' });

    root.append(
      el('div', { class: 'refs-bar' },
        el('div', { class: 'refs-search' }, icon('search', 16), search),
        el('div', { class: 'refs-tip' }, icon('info', 14),
          el('span', { text: '一个套系 = 一组同场景/同机位的替换目标图' })),
        el('div', { style: { flex: '1' } }),
        el('button', { class: 'btn', type: 'button', onClick: () => renderList() }, icon('refresh', 15), el('span', { text: '刷新' })),
        el('button', { class: 'btn btn-primary', type: 'button', onClick: () => openCreate() },
          icon('plus', 15), el('span', { text: '新建套系' }))),
      hint,
      grid,
    );

    let timer = null;
    async function load(q = '') {
      grid.replaceChildren(skeleton(4));
      try {
        const r = await api.get(`/api/ref-sets${q ? `?q=${encodeURIComponent(q)}` : ''}`);
        const items = r.items || [];
        grid.replaceChildren();
        hint.textContent = q ? `“${q}” 命中 ${items.length} 套` : `共 ${items.length} 套`;
        if (!items.length) {
          grid.append(emptyState({
            icon: 'images',
            title: q ? '没有匹配的套系' : '参考图库是空的',
            desc: q ? '换个关键词试试' : '把准备替换的参考图按整套传上来，工作台就能一键取用',
            action: q ? null : el('button', { class: 'btn btn-primary', type: 'button', onClick: () => openCreate() }, '新建套系'),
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
    state.timers.push(() => clearTimeout(timer));

    await load();
  }

  function cardOf(s) {
    return el('div', { class: 'refs-card', onClick: () => navigateTo(`#/refs/${s.id}`) },
      el('div', { class: 'refs-cover' },
        s.cover ? el('img', { src: s.cover, alt: s.name, loading: 'lazy' }) : el('div'),
        el('span', { class: 'refs-cover-count', text: `${s.imageCount ?? 0} 张` })),
      el('div', { class: 'refs-card-body' },
        el('div', { class: 'refs-name', text: s.name, title: s.name }),
        el('div', { class: 'refs-sub', text: s.category || '未分类' })),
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
    const nameInp = el('input', { class: 'input', placeholder: '例如 街拍-白墙系列 / 棚拍-浅灰背景' });
    const catInp = el('input', { class: 'input', placeholder: '街拍 / 棚拍 / 户外' });
    const noteInp = el('textarea', { class: 'input', rows: 2, placeholder: '这套图的共同特征（可选）' });
    const err = el('div', { style: { fontSize: '12px', color: '#dc2626' } });

    const body = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px' } },
      el('div', { class: 'refs-fields' },
        field('套系名称 *', nameInp), field('分类', catInp)),
      field('备注', noteInp), err);

    const m = modal({ title: '新建参考图套系', content: body, width: 540 });

    async function submit() {
      if (!nameInp.value.trim()) {
        err.textContent = '套系名称必填';
        nameInp.focus();
        return;
      }
      try {
        const r = await api.post('/api/ref-sets', {
          name: nameInp.value.trim(),
          category: catInp.value.trim(),
          note: noteInp.value.trim(),
        });
        m.close();
        toast('套系已创建，去传图吧', 'success');
        navigateTo(`#/refs/${r.set.id}`);
      } catch (e) {
        err.textContent = e.message;
      }
    }

    m.setFooter(el('div', { style: { display: 'flex', gap: '8px', justifyContent: 'flex-end', width: '100%' } },
      el('button', { class: 'btn', type: 'button', onClick: () => m.close() }, '取消'),
      el('button', { class: 'btn btn-primary', type: 'button', onClick: submit }, '创建')));

    nameInp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') submit();
    });
  }

  function field(label, control) {
    return el('label', { class: 'refs-field' }, el('span', { text: label }), control);
  }

  /* ================================================================ */
  /* 详情                                                              */
  /* ================================================================ */

  async function renderDetail(setId) {
    root.replaceChildren(skeleton(3));
    let data;
    try {
      data = await api.get(`/api/ref-sets/${setId}`);
    } catch (err) {
      root.replaceChildren(emptyState({
        icon: 'alert',
        title: '套系加载失败',
        desc: err.message,
        action: el('button', { class: 'btn', type: 'button', onClick: () => navigateTo('#/refs') }, '返回列表'),
      }));
      return;
    }
    const set = data.set;
    root.replaceChildren();
    root.append(buildHeader(set), buildUploadPanel(set), buildImagesPanel(set), buildDanger(set));
  }

  function buildHeader(set) {
    const nameInp = el('input', { class: 'input', value: set.name });
    const catInp = el('input', { class: 'input', value: set.category || '' });
    const noteInp = el('textarea', { class: 'input', rows: 2 });
    noteInp.value = set.note || '';
    const statusEl = el('span', { style: { fontSize: '12px', color: '#6b7280' } });

    const saveBtn = el('button', { class: 'btn btn-primary', type: 'button' }, icon('check', 15), el('span', { text: '保存修改' }));
    saveBtn.addEventListener('click', async () => {
      saveBtn.disabled = true;
      try {
        await api.patch(`/api/ref-sets/${set.id}`, {
          name: nameInp.value.trim(),
          category: catInp.value.trim(),
          note: noteInp.value.trim(),
        });
        statusEl.textContent = `已保存 ${fmt.time(new Date())}`;
        toast('已保存', 'success');
      } catch (err) {
        toast(`保存失败：${err.message}`, 'danger');
      } finally {
        saveBtn.disabled = false;
      }
    });

    return el('div', { class: 'refs-panel' },
      el('div', { class: 'refs-panel-head' },
        el('div', {},
          el('button', {
            class: 'btn btn-sm', type: 'button', style: { marginBottom: '8px' },
            onClick: () => navigateTo('#/refs'),
          }, icon('arrowLeft', 14), el('span', { text: '返回图库' })),
          el('div', { style: { display: 'flex', alignItems: 'center', gap: '10px' } },
            el('span', { class: 'refs-title-code', text: set.name }),
            badge(`${set.images?.length || 0} 张`, 'info'))),
        el('div', { style: { display: 'flex', alignItems: 'center', gap: '10px' } }, statusEl, saveBtn)),
      el('div', { class: 'refs-fields', style: { marginTop: '14px' } },
        field('套系名称', nameInp), field('分类', catInp)),
      el('div', { style: { marginTop: '12px' } }, field('备注', noteInp)),
    );
  }

  function buildUploadPanel(set) {
    const wrap = el('div', { style: { display: 'none' } });
    const bar = progressBar(0);
    wrap.append(bar.el);
    const stat = el('div', { style: { fontSize: '12px', color: '#6b7280' } });
    let pending = [];

    const list = el('div', { style: { display: 'none', flexWrap: 'wrap', gap: '6px' } });
    const upBtn = el('button', { class: 'btn btn-primary btn-sm', type: 'button', style: { display: 'none' } },
      icon('upload', 14), el('span', { text: '上传' }));

    const zone = dragDropZone({
      accept: 'image/*',
      multiple: true,
      hint: '把参考图拖进来，或点击选择（可多选）',
      onFiles: (files) => {
        pending = files;
        renderPending();
      },
    });

    function renderPending() {
      list.replaceChildren();
      if (!pending.length) {
        list.style.display = 'none';
        upBtn.style.display = 'none';
        return;
      }
      list.style.display = 'flex';
      upBtn.style.display = '';
      upBtn.querySelector('span').textContent = `上传 ${pending.length} 张`;
      for (const [i, f] of pending.entries()) {
        list.append(el('span', { class: 'badge', text: `${i + 1}. ${f.name}`, title: f.name }));
      }
    }

    upBtn.addEventListener('click', async () => {
      if (!pending.length) return;
      upBtn.disabled = true;
      wrap.style.display = '';
      stat.textContent = '上传中…';
      const form = new FormData();
      for (const f of pending) {
        form.append('file', f, f.name);
        form.append(`title:${f.name}`, f.name.replace(/\.[^.]+$/, ''));
      }
      try {
        const r = await api.upload(`/api/ref-sets/${set.id}/images`, form, (p) => bar.set(p));
        toast(`上传成功 ${r.images.length} 张`, 'success');
        pending = [];
        renderPending();
        bar.set(0);
        wrap.style.display = 'none';
        await renderDetail(set.id);
      } catch (err) {
        toast(`上传失败：${err.message}`, 'danger');
        stat.textContent = '上传失败';
      } finally {
        upBtn.disabled = false;
      }
    });

    return el('div', { class: 'refs-panel refs-upload' },
      el('div', { class: 'refs-panel-head' },
        el('div', { class: 'refs-panel-title', text: '上传参考图' }),
        el('div', { style: { fontSize: '12px', color: '#6b7280' }, text: '同一套图的机位/场景尽量一致，替换效果更稳' })),
      zone, list, wrap, stat, el('div', { style: { display: 'flex', justifyContent: 'flex-end' } }, upBtn),
    );
  }

  function buildImagesPanel(set) {
    const imgs = set.images || [];
    const grid = el('div', { class: 'refs-images' });

    if (!imgs.length) {
      grid.append(emptyState({ icon: 'image', title: '这套还没有图片', desc: '上传后可逐张命名和标注场景' }));
    }

    for (const im of imgs) {
      const titleInp = el('input', { value: im.title || '', placeholder: '图片名称' });
      const sceneInp = el('input', { class: 'refs-scene', value: im.scene || '', placeholder: '场景', list: 'refs-scene-list' });

      const save = async () => {
        const t = titleInp.value.trim();
        const sc = sceneInp.value.trim();
        if (t === (im.title || '') && sc === (im.scene || '')) return;
        try {
          await api.patch(`/api/ref-images/${im.id}`, { title: t, scene: sc });
          im.title = t;
          im.scene = sc;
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
        class: 'btn btn-danger btn-sm', type: 'button', title: '删除',
        onClick: async () => {
          const ok = await confirmDialog({
            title: '删除参考图',
            message: `确定删除「${im.title || im.fileName}」？`,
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

      grid.append(el('div', { class: 'refs-item' },
        el('img', {
          src: im.url,
          alt: im.title || '',
          loading: 'lazy',
          onClick: () => lightbox(imgs.map((x) => ({ url: x.url, title: x.title })), imgs.indexOf(im)),
        }),
        el('div', { class: 'refs-item-body' },
          titleInp,
          el('div', { class: 'refs-item-row' }, sceneInp, del)),
      ));
    }

    const datalist = el('datalist', { id: 'refs-scene-list' }, SCENES.map((s) => el('option', { value: s })));

    return el('div', { class: 'refs-panel' },
      el('div', { class: 'refs-panel-head' },
        el('div', { class: 'refs-panel-title', text: `参考图 · ${imgs.length} 张` }),
        el('div', { style: { fontSize: '12px', color: '#6b7280' }, text: '名称和场景改完失焦即保存' })),
      datalist,
      grid);
  }

  function buildDanger(set) {
    return el('div', { class: 'refs-danger' },
      el('div', { class: 'refs-danger-text' },
        el('div', { style: { fontWeight: '600', marginBottom: '3px' }, text: '删除这个套系' }),
        el('div', { text: `会同时删除其中 ${set.images?.length || 0} 张参考图，且不可恢复。已加入项目的图片会保留（项目存的是副本）。` })),
      el('button', {
        class: 'btn btn-danger', type: 'button',
        onClick: async () => {
          const ok = await confirmDialog({
            title: '删除套系',
            message: `确定删除「${set.name}」及全部 ${set.images?.length || 0} 张图？此操作不可恢复。`,
            confirmText: '确认删除',
            danger: true,
          });
          if (!ok) return;
          try {
            await api.del(`/api/ref-sets/${set.id}`);
            toast('已删除', 'success');
            navigateTo('#/refs');
          } catch (err) {
            toast(`删除失败：${err.message}`, 'danger');
          }
        },
      }, icon('trash', 15), el('span', { text: '删除套系' })));
  }

  return {
    destroy() {
      for (const t of state.timers) {
        if (typeof t === 'function') t();
        else clearTimeout(t);
      }
    },
  };
}
