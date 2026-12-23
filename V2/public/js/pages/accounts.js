/**
 * 账号管理（仅管理员可见）
 * ------------------------------------------------------------------
 * - 列出所有账号：账号名、姓名、角色、创建时间、最后登录
 * - 新增账号（可指定是否管理员）
 * - 编辑：改名 / 重置密码 / 升降管理员
 * - 删除账号（不能删自己，不能删最后一个管理员）
 *
 * 非管理员即使直接改 hash 也进不来：路由层拦截 + 后端 403 双保险。
 */

import { api } from '../api.js';
import {
  el, icon, toast, confirmDialog, modal, skeleton, emptyState, fmt, badge,
} from '../ui.js';

const CSS = `
.acc { display: flex; flex-direction: column; gap: 16px; }
.acc-bar { display: flex; align-items: center; gap: 10px; flex-wrap: wrap;
           background: #fff; border: 1px solid #e5e7eb; border-radius: 8px; padding: 14px 16px; }
.acc-title { font-size: 15px; font-weight: 600; color: #1f2937; }
.acc-sub { font-size: 12px; color: #6b7280; }

.acc-panel { background: #fff; border: 1px solid #e5e7eb; border-radius: 8px; overflow: hidden; }
.acc-head { display: grid; grid-template-columns: 1.4fr 1fr 100px 1.2fr 1fr; gap: 12px;
            padding: 11px 16px; background: #f8fafc; border-bottom: 1px solid #e5e7eb;
            font-size: 12px; color: #6b7280; font-weight: 500; }
.acc-row { display: grid; grid-template-columns: 1.4fr 1fr 100px 1.2fr 1fr; gap: 12px;
           padding: 12px 16px; border-bottom: 1px solid #f1f5f9; align-items: center;
           transition: background 160ms; }
.acc-row:hover { background: #f8fafc; }
.acc-row:last-child { border-bottom: none; }
.acc-row.is-self { background: #eff6ff; }
.acc-row.is-self:hover { background: #e0efff; }

.acc-user { display: flex; align-items: center; gap: 10px; min-width: 0; }
.acc-avatar { width: 32px; height: 32px; border-radius: 50%; background: #dbeafe; color: #1d4ed8;
              display: flex; align-items: center; justify-content: center; font-size: 13px;
              font-weight: 600; flex: 0 0 auto; }
.acc-avatar.is-admin { background: #1d4ed8; color: #fff; }
.acc-uname { min-width: 0; }
.acc-ucode { font-size: 13px; font-weight: 600; color: #1f2937; white-space: nowrap;
             overflow: hidden; text-overflow: ellipsis; }
.acc-unote { font-size: 11px; color: #9ca3af; }
.acc-cell { font-size: 12px; color: #4b5563; min-width: 0; overflow: hidden;
            text-overflow: ellipsis; white-space: nowrap; }
.acc-ops { display: flex; gap: 6px; justify-content: flex-end; }
.acc-ops .btn { height: 28px; padding: 0 8px; font-size: 12px; }

@media (max-width: 980px) {
  .acc-head { display: none; }
  .acc-row { grid-template-columns: 1fr; gap: 6px; padding: 14px 16px; position: relative; }
  .acc-cell::before { content: attr(data-label) '：'; color: #9ca3af; }
  .acc-ops { justify-content: flex-start; margin-top: 6px; }
}

.acc-tip { display: flex; align-items: flex-start; gap: 8px; font-size: 12px; color: #6b7280;
           background: #f8fafc; border: 1px solid #e5e7eb; border-radius: 8px; padding: 12px 14px;
           line-height: 1.7; }
`;

function ensureStyle() {
  if (document.querySelector('style[data-acc-style]')) return;
  const s = document.createElement('style');
  s.setAttribute('data-acc-style', '1');
  s.textContent = CSS;
  document.head.appendChild(s);
}

export default function mount(container, ctx) {
  ensureStyle();

  const root = el('div', { class: 'acc' });
  container.appendChild(root);

  const state = { users: [], loading: true, destroyed: false };

  async function load() {
    try {
      const r = await api.get('/api/users');
      state.users = r.users || [];
      state.loading = false;
    } catch (err) {
      state.loading = false;
      toast(`账号列表加载失败：${err.message}`, 'danger');
    }
    render();
  }

  function render() {
    root.replaceChildren();
    const me = ctx.user || {};

    const bar = el('div', { class: 'acc-bar' },
      el('div', {},
        el('div', { class: 'acc-title', text: '账号管理' }),
        el('div', { class: 'acc-sub', text: `共 ${state.users.length} 个账号 · 只有管理员能看到这个页面` })),
      el('div', { style: { flex: '1' } }),
      el('button', { class: 'btn btn-sm', type: 'button', onClick: () => load() },
        icon('refresh', 14), el('span', { text: '刷新' })),
      el('button', { class: 'btn btn-primary btn-sm', type: 'button', onClick: () => openCreate() },
        icon('plus', 14), el('span', { text: '新增账号' })),
    );

    if (state.loading) {
      root.append(bar, skeleton(3));
      return;
    }

    if (!state.users.length) {
      root.append(bar, emptyState({ icon: 'user', title: '还没有账号', desc: '点右上角新增' }));
      return;
    }

    const head = el('div', { class: 'acc-head' },
      el('span', { text: '账号' }),
      el('span', { text: '姓名' }),
      el('span', { text: '角色' }),
      el('span', { text: '最后登录' }),
      el('span', { style: { textAlign: 'right' }, text: '操作' }),
    );

    const rows = el('div');
    for (const u of state.users) {
      const isSelf = u.id === me.id;
      const initial = (u.name || u.username || '?').slice(0, 1).toUpperCase();
      rows.append(el('div', { class: `acc-row${isSelf ? ' is-self' : ''}` },
        el('div', { class: 'acc-user' },
          el('span', { class: `acc-avatar${u.isAdmin ? ' is-admin' : ''}`, text: initial }),
          el('div', { class: 'acc-uname' },
            el('div', { class: 'acc-ucode', text: u.username }),
            isSelf ? el('div', { class: 'acc-unote', text: '当前登录账号' }) : null)),
        el('div', { class: 'acc-cell', dataset: { label: '姓名' }, text: u.name || '—' }),
        el('div', { class: 'acc-cell', dataset: { label: '角色' } },
          u.isAdmin ? badge('管理员', 'info') : badge('成员')),
        el('div', { class: 'acc-cell', dataset: { label: '最后登录' },
          text: u.lastLoginAt ? fmt.relative(u.lastLoginAt) : '从未登录' }),
        el('div', { class: 'acc-ops' },
          el('button', {
            class: 'btn btn-sm', type: 'button', title: '编辑',
            onClick: () => openEdit(u),
          }, icon('edit', 13), el('span', { text: '编辑' })),
          el('button', {
            class: 'btn btn-danger btn-sm', type: 'button', title: isSelf ? '不能删除自己' : '删除账号',
            disabled: isSelf,
            onClick: () => removeUser(u),
          }, icon('trash', 13)),
        ),
      ));
    }

    root.append(
      bar,
      el('div', { class: 'acc-panel' }, head, rows),
      el('div', { class: 'acc-tip' },
        icon('info', 15),
        el('span', {
          text: '同一账号可以在多台电脑同时登录，互不影响。建议给每位成员单独开账号，便于追溯改动；删除账号会同时使其登录态失效，但其创建的素材与项目会保留。',
        })),
    );
  }

  /* ---------------- 新增 ---------------- */

  function openCreate() {
    const username = el('input', { class: 'input', placeholder: '3-32 位字母、数字、下划线或点' });
    const name = el('input', { class: 'input', placeholder: '真实姓名（可选）' });
    const password = el('input', { class: 'input', type: 'password', placeholder: '至少 6 位' });
    const isAdmin = el('input', { type: 'checkbox' });
    const err = el('div', { style: { fontSize: '12px', color: '#dc2626' } });

    const m = modal({
      title: '新增账号',
      content: el('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px' } },
        field('登录账号 *', username),
        field('姓名', name),
        field('初始密码 *', password),
        el('label', { style: { display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px', color: '#374151' } },
          isAdmin,
          el('span', { text: '设为管理员（可管理账号与通道）' })),
        err),
      width: 480,
    });

    const submit = async () => {
      if (!username.value.trim()) { err.textContent = '请填写登录账号'; username.focus(); return; }
      if ((password.value || '').length < 6) { err.textContent = '初始密码至少 6 位'; password.focus(); return; }
      try {
        await api.post('/api/users', {
          username: username.value.trim(),
          name: name.value.trim(),
          password: password.value,
          isAdmin: isAdmin.checked,
        });
        m.close();
        toast('账号已创建', 'success');
        await load();
      } catch (e) { err.textContent = e.message; }
    };

    m.setFooter(el('div', { style: { display: 'flex', gap: '8px', justifyContent: 'flex-end', width: '100%' } },
      el('button', { class: 'btn', type: 'button', onClick: () => m.close() }, '取消'),
      el('button', { class: 'btn btn-primary', type: 'button', onClick: submit }, '创建')));
    username.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
  }

  /* ---------------- 编辑 ---------------- */

  function openEdit(u) {
    const me = ctx.user || {};
    const isSelf = u.id === me.id;

    const name = el('input', { class: 'input', value: u.name || '' });
    const password = el('input', { class: 'input', type: 'password', placeholder: '留空表示不修改密码' });
    const isAdmin = el('input', { type: 'checkbox', checked: u.isAdmin });
    const err = el('div', { style: { fontSize: '12px', color: '#dc2626' } });
    const hint = el('div', { style: { fontSize: '12px', color: '#9ca3af' } });

    if (isSelf) {
      hint.textContent = '这是你自己的账号：可以改密码，但不能取消自己的管理员身份（避免把自己锁在外面）。';
    }

    const m = modal({
      title: `编辑账号 · ${u.username}`,
      content: el('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px' } },
        el('div', { style: { fontSize: '12px', color: '#6b7280' }, text: `登录账号：${u.username}（不可修改）` }),
        field('姓名', name),
        field('重置密码', password),
        el('label', { style: { display: 'flex', alignItems: 'center', gap: '8px', fontSize: '13px', color: '#374151' } },
          isAdmin,
          el('span', { text: '管理员（可管理账号与通道）' })),
        hint, err),
      width: 500,
    });

    if (isSelf) isAdmin.disabled = true;

    const submit = async () => {
      if (password.value && password.value.length < 6) {
        err.textContent = '密码至少 6 位';
        password.focus();
        return;
      }
      try {
        const patch = { name: name.value.trim() };
        if (password.value) patch.password = password.value;
        if (!isSelf) patch.isAdmin = isAdmin.checked;
        await api.patch(`/api/users/${u.id}`, patch);
        m.close();
        toast(password.value ? '已保存，该账号需重新登录' : '已保存', 'success');
        await load();
      } catch (e) { err.textContent = e.message; }
    };

    m.setFooter(el('div', { style: { display: 'flex', gap: '8px', justifyContent: 'flex-end', width: '100%' } },
      el('button', { class: 'btn', type: 'button', onClick: () => m.close() }, '取消'),
      el('button', { class: 'btn btn-primary', type: 'button', onClick: submit }, '保存')));
  }

  /* ---------------- 删除 ---------------- */

  async function removeUser(u) {
    const ok = await confirmDialog({
      title: '删除账号',
      message: `确定删除账号「${u.username}」？该账号会立即失效，但其创建的素材与项目会保留。`,
      confirmText: '确认删除',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.del(`/api/users/${u.id}`);
      toast('账号已删除', 'success');
      await load();
    } catch (e) {
      toast(`删除失败：${e.message}`, 'danger');
    }
  }

  function field(label, control) {
    return el('label', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
      el('span', { style: { fontSize: '12px', color: '#6b7280' }, text: label }),
      control);
  }

  load();

  return {
    destroy() {
      state.destroyed = true;
    },
  };
}
