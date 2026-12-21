/**
 * 全局动效增强：在 app.css 之后注入，统一提升手感。
 * 全部包在 prefers-reduced-motion: no-preference 里，系统开了"减少动态"则整体失效。
 */
(function injectMotion() {
  if (document.querySelector('style[data-motion]')) return;
  const css = `
@media (prefers-reduced-motion: no-preference) {
  /* ---------- 1. 统一的缓动与时长 ---------- */
  :root {
    --m-ease: cubic-bezier(.2,.8,.2,1);
    --m-spring: cubic-bezier(.34,1.56,.64,1);
    --m-fast: 140ms;
    --m-base: 220ms;
    --m-slow: 320ms;
  }

  /* ---------- 2. 按钮与可点元素的按压反馈 ---------- */
  .btn {
    transition: background var(--m-fast) var(--m-ease),
                color var(--m-fast) var(--m-ease),
                border-color var(--m-fast) var(--m-ease),
                box-shadow var(--m-fast) var(--m-ease),
                transform var(--m-fast) var(--m-ease);
    will-change: transform;
  }
  .btn:hover:not(:disabled) { transform: translateY(-1px); }
  .btn:active:not(:disabled) { transform: translateY(0) scale(.985); }
  .btn-primary:hover:not(:disabled) { box-shadow: 0 4px 12px rgba(37,99,235,.28); }
  .btn-danger:hover:not(:disabled) { box-shadow: 0 4px 12px rgba(220,38,38,.22); }

  /* ---------- 3. 导航项 ---------- */
  .nav-item {
    transition: background var(--m-fast) var(--m-ease),
                color var(--m-fast) var(--m-ease),
                padding-left var(--m-base) var(--m-ease);
    position: relative;
  }
  .nav-item::before {
    content: '';
    position: absolute;
    left: 0; top: 50%;
    width: 3px; height: 0;
    background: var(--c-primary, #2563eb);
    border-radius: 0 2px 2px 0;
    transform: translateY(-50%);
    transition: height var(--m-base) var(--m-spring);
  }
  .nav-item:hover::before { height: 40%; }
  .nav-item.is-active::before { height: 62%; }

  /* ---------- 4. 卡片进场与悬浮 ---------- */
  @keyframes mFadeUp {
    from { opacity: 0; transform: translateY(8px); }
    to   { opacity: 1; transform: none; }
  }
  .wb-card, .wb-proj-card, .skus-card, .refs-card, .wb-sku-item {
    animation: mFadeUp 300ms var(--m-ease) both;
  }
  /* 网格逐个延迟，形成瀑布感（只对前 12 个生效，避免长列表拖慢） */
  .wb-grid > *:nth-child(1),  .wb-proj-grid > *:nth-child(1),
  .skus-grid > *:nth-child(1), .refs-grid > *:nth-child(1) { animation-delay: 0ms; }
  .wb-grid > *:nth-child(2),  .wb-proj-grid > *:nth-child(2),
  .skus-grid > *:nth-child(2), .refs-grid > *:nth-child(2) { animation-delay: 30ms; }
  .wb-grid > *:nth-child(3),  .wb-proj-grid > *:nth-child(3),
  .skus-grid > *:nth-child(3), .refs-grid > *:nth-child(3) { animation-delay: 60ms; }
  .wb-grid > *:nth-child(4),  .wb-proj-grid > *:nth-child(4),
  .skus-grid > *:nth-child(4), .refs-grid > *:nth-child(4) { animation-delay: 90ms; }
  .wb-grid > *:nth-child(5),  .wb-proj-grid > *:nth-child(5),
  .skus-grid > *:nth-child(5), .refs-grid > *:nth-child(5) { animation-delay: 120ms; }
  .wb-grid > *:nth-child(6),  .wb-proj-grid > *:nth-child(6),
  .skus-grid > *:nth-child(6), .refs-grid > *:nth-child(6) { animation-delay: 150ms; }
  .wb-grid > *:nth-child(n+7), .wb-proj-grid > *:nth-child(n+7),
  .skus-grid > *:nth-child(n+7), .refs-grid > *:nth-child(n+7) { animation-delay: 170ms; }

  /* ---------- 5. 图片淡入，避免"啪"地出现 ---------- */
  @keyframes mImgIn { from { opacity: 0; } to { opacity: 1; } }
  img { animation: mImgIn 260ms var(--m-ease) both; }

  /* ---------- 6. 弹窗 / 遮罩 ---------- */
  @keyframes mOverlayIn { from { opacity: 0; } to { opacity: 1; } }
  @keyframes mPanelIn {
    from { opacity: 0; transform: translateY(12px) scale(.985); }
    to   { opacity: 1; transform: none; }
  }
  .ui-overlay { animation: mOverlayIn 180ms var(--m-ease) both; }
  .ui-modal, .ui-overlay-panel > * { animation: mPanelIn 240ms var(--m-ease) both; }

  /* ---------- 7. Toast ---------- */
  @keyframes mToastIn {
    from { opacity: 0; transform: translateY(-10px) scale(.96); }
    to   { opacity: 1; transform: none; }
  }
  .ui-toast, [class*="toast"] { animation: mToastIn 220ms var(--m-ease) both; }

  /* ---------- 8. 输入控件聚焦 ---------- */
  .input, input[type=text], input[type=search], input[type=password],
  textarea, select {
    transition: border-color var(--m-fast) var(--m-ease),
                box-shadow var(--m-fast) var(--m-ease),
                background var(--m-fast) var(--m-ease);
  }
  .input:focus, input:focus, textarea:focus, select:focus {
    box-shadow: 0 0 0 3px rgba(37,99,235,.12);
  }

  /* ---------- 9. 表格行 ---------- */
  .table tbody tr { transition: background var(--m-fast) var(--m-ease); }

  /* ---------- 10. 骨架屏微光 ---------- */
  @keyframes mShimmer {
    0%   { background-position: -200% 0; }
    100% { background-position: 200% 0; }
  }
  .skeleton, .ui-skeleton {
    background-image: linear-gradient(90deg, #eef2f8 0%, #f8fafc 50%, #eef2f8 100%);
    background-size: 200% 100%;
    animation: mShimmer 1.5s linear infinite;
  }

  /* ---------- 11. 进度条生长 ---------- */
  .ui-progress-fill, .wb-mini-bar > i, .wb-proj-bar > i {
    transition: width var(--m-slow) var(--m-ease);
  }

  /* ---------- 12. 折叠/展开 ---------- */
  .app-shell, .sidebar, .wb-col-detail {
    transition: width var(--m-slow) var(--m-ease),
                flex-basis var(--m-slow) var(--m-ease),
                grid-template-columns var(--m-slow) var(--m-ease);
  }

  /* ---------- 13. 顶部栏状态点呼吸 ---------- */
  @keyframes mPulse {
    0%, 100% { opacity: 1; transform: scale(1); }
    50%      { opacity: .55; transform: scale(.88); }
  }
  .status-dot.is-busy, [class*="status"][class*="busy"] { animation: mPulse 1.6s var(--m-ease) infinite; }

  /* ---------- 14. 拖拽经过高亮 ---------- */
  .skus-slot, .ui-dropzone { transition: border-color var(--m-base) var(--m-ease),
                                          background var(--m-base) var(--m-ease),
                                          transform var(--m-base) var(--m-ease); }
}

/* ---------- 管理员导航分组 ---------- */
.nav-divider {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 10px 8px 4px;
  font-size: 11px;
  color: #9ca3af;
  letter-spacing: .5px;
  user-select: none;
}
.nav-divider::after {
  content: '';
  flex: 1;
  height: 1px;
  background: #e5e7eb;
}
.app-shell.is-collapsed .nav-divider { justify-content: center; }
.app-shell.is-collapsed .nav-divider span { display: none; }
.app-shell.is-collapsed .nav-divider::after { display: none; }

/* ---------- 15. 减少动态：只保留必要的状态反馈 ---------- */
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    animation-duration: .01ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: .01ms !important;
    scroll-behavior: auto !important;
  }
}
`;
  const style = document.createElement('style');
  style.setAttribute('data-motion', '1');
  style.textContent = css;
  document.head.appendChild(style);
})();
