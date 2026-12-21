/**
 * 工作台页面
 * ------------------------------------------------------------------
 * 三栏结构：项目区（左）/ 图卡网格（中）/ 详情返修面板（右）
 *
 * 核心能力：
 *   1. 新建 / 切换项目，选产品
 *   2. 从参考图库整套或按张挑图加入项目
 *   3. 单张 / 批量写提示词 → 编辑确认 → 单张 / 批量生成
 *   4. 打开大图框选问题区域，逐框填写问题，提交返修重绘
 *   5. 轮次回溯、定稿、打包导出
 *
 * 实时刷新策略：
 *   - SSE 收到任意 job 事件后 400ms 防抖刷新当前项目
 *   - 每 2.5s 轮询兜底（SSE 被代理缓冲时仍能更新）
 *   - 刷新前比对数据签名，无变化不重绘；若焦点在输入框内则跳过本轮
 */

import { api } from '../api.js';
import {
  el, icon, toast, confirmDialog, modal, lightbox, skeleton, emptyState, spinner,
  fmt, badge, progressBar, filePicker, debounce, download, autoGrowTextarea,
} from '../ui.js';
import { store } from '../store.js';

/* ==================================================================== */
/* 样式（作用域限定在 .wb 下，只在首次挂载时注入一次）                     */
/* ==================================================================== */

const CSS = `
/* 高度链：.view(可滚动) → .route-view(占满) → .wb(三栏各自滚动)
   工作台是"仪表盘"型页面，整页滚动会让三栏错位，所以这里把 .view 的
   滚动交还给三个列，页面本身不滚动。:has() 现代浏览器均支持。 */
.view:has(.wb) { padding: 12px; overflow: hidden; }
.view:has(.wb) .route-view { height: 100%; max-width: none; }
.wb { --wb-gap: 14px; display: grid; grid-template-columns: 236px minmax(0, 1fr) 316px;
      gap: var(--wb-gap); height: 100%; min-height: 0; align-items: stretch; }
/* 详情栏折叠后，把空间全让给图卡网格 */
.wb.is-collapsed { grid-template-columns: 236px minmax(0, 1fr) 0; }
.wb.is-collapsed .wb-col-detail { display: none; }
@media (max-width: 1180px) {
  .wb, .wb.is-collapsed { grid-template-columns: 210px minmax(0, 1fr) 0 !important; }
  .wb .wb-col-detail { display: none; }
}
@media (max-width: 900px) {
  /* 单列：注意要用 .wb.is-collapsed 同名选择器，否则会被上面的折叠规则反压 */
  .wb, .wb.is-collapsed { grid-template-columns: minmax(0, 1fr) !important; height: auto; }
  .wb .wb-col-projects, .wb.is-collapsed .wb-col-projects { display: none; }
  .view:has(.wb) { overflow: auto; padding: 10px; }
  .view:has(.wb) .route-view { height: auto; }
  .wb-grid { grid-template-columns: repeat(auto-fill, minmax(160px, 1fr)); }
  .wb-toolbar { gap: 6px; }
  .wb-toolbar-info { flex: 1 1 100%; margin-right: 0; }
  .wb-toolbar .btn { flex: 1 1 auto; justify-content: center; min-height: 40px; }
}
.wb-col { background: var(--panel, #fff); border-radius: 8px; border: 1px solid var(--border, #e5e7eb);
          box-shadow: 0 1px 2px rgba(16,24,40,.06); display: flex; flex-direction: column;
          min-height: 0; overflow: hidden; }
.wb-col-head { display: flex; align-items: center; justify-content: space-between; gap: 8px;
               padding: 12px 14px; border-bottom: 1px solid var(--border, #e5e7eb); flex: 0 0 auto; }
.wb-col-title { font-size: 13px; font-weight: 600; color: var(--text, #1f2937); letter-spacing: .2px; }
.wb-col-body { flex: 1 1 auto; overflow: auto; min-height: 0; }

/* 左：项目列表 */
.wb-projects { padding: 8px; display: flex; flex-direction: column; gap: 4px; }
.wb-project { display: flex; gap: 10px; padding: 8px; border-radius: 6px; cursor: pointer;
              border: 1px solid transparent; transition: background 160ms, border-color 160ms; }
.wb-project:hover { background: var(--bg, #f4f6fa); }
.wb-project.is-active { background: #eff6ff; border-color: #bfdbfe; }
.wb-project-cover { width: 44px; height: 44px; border-radius: 6px; object-fit: cover;
                    background: #eef2f8; flex: 0 0 auto; }
.wb-project-main { min-width: 0; flex: 1; display: flex; flex-direction: column; gap: 3px; }
.wb-project-name { font-size: 13px; font-weight: 600; color: var(--text, #1f2937);
                   white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.wb-project-meta { font-size: 11px; color: var(--text-2, #6b7280); display: flex; gap: 6px; align-items: center; }
.wb-mini-bar { height: 3px; border-radius: 2px; background: #e5e7eb; overflow: hidden; }
.wb-mini-bar > i { display: block; height: 100%; background: #2563eb; transition: width 260ms; }

/* 中：工具条 + 网格 */
.wb-toolbar { display: flex; align-items: center; gap: 8px; padding: 10px 14px;
              border-bottom: 1px solid var(--border, #e5e7eb); flex-wrap: wrap; flex: 0 0 auto; }
.wb-toolbar-info { display: flex; align-items: center; gap: 10px; min-width: 0; margin-right: auto; }
.wb-sku-thumb { width: 32px; height: 32px; border-radius: 6px; object-fit: cover; background: #eef2f8; flex: 0 0 auto; }
.wb-toolbar-name { font-size: 14px; font-weight: 600; color: var(--text, #1f2937);
                   white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 260px; }
.wb-toolbar-sub { font-size: 11px; color: var(--text-2, #6b7280); }
.wb-spacer { flex: 1 1 auto; }

.wb-grid { padding: 12px; display: grid; gap: 10px;
           grid-template-columns: repeat(auto-fill, minmax(212px, 1fr)); align-content: start; }

/* 图卡 */
.wb-card { border: 1px solid var(--border, #e5e7eb); border-radius: 8px; background: #fff;
           display: flex; flex-direction: column; overflow: hidden; transition: box-shadow 180ms, transform 180ms, border-color 180ms; }
.wb-card:hover { transform: translateY(-2px); box-shadow: 0 6px 16px rgba(16,24,40,.10); }
.wb-card.is-selected { border-color: #2563eb; box-shadow: 0 0 0 2px #dbeafe; }
.wb-card-media { position: relative; aspect-ratio: 4 / 5; background: #eef2f8; overflow: hidden; cursor: zoom-in; }
.wb-card-media img { width: 100%; height: 100%; object-fit: cover; display: block; }
.wb-card-media .wb-media-empty { position: absolute; inset: 0; display: flex; align-items: center;
                                 justify-content: center; color: #9ca3af; }
.wb-card-badge { position: absolute; top: 8px; left: 8px; }
.wb-card-round { position: absolute; top: 8px; right: 8px; background: rgba(17,24,39,.66); color: #fff;
                 font-size: 11px; padding: 2px 7px; border-radius: 10px; }
.wb-card-thumbstrip { position: absolute; left: 0; right: 0; bottom: 0; display: flex; gap: 4px; padding: 6px;
                      background: linear-gradient(transparent, rgba(17,24,39,.55)); }
.wb-card-thumbstrip img { width: 32px; height: 32px; border-radius: 4px; object-fit: cover;
                          border: 1px solid rgba(255,255,255,.7); cursor: pointer; }
.wb-card-body { padding: 10px; display: flex; flex-direction: column; gap: 8px; flex: 1; }
.wb-card-title { font-size: 12px; color: var(--text-2, #6b7280); white-space: nowrap;
                 overflow: hidden; text-overflow: ellipsis; }
.wb-prompt { font-size: 12px; line-height: 1.5; color: var(--text, #1f2937); background: #f8fafc;
             border: 1px solid #e5e7eb; border-radius: 6px; padding: 8px; max-height: 84px; overflow: auto;
             white-space: pre-wrap; word-break: break-word; cursor: text; }
.wb-prompt.is-empty { color: #9ca3af; font-style: italic; }
.wb-prompt-edit { width: 100%; box-sizing: border-box; font-size: 12px; line-height: 1.5; padding: 8px;
                  border: 1px solid #2563eb; border-radius: 6px; resize: vertical; min-height: 84px;
                  font-family: inherit; outline: none; }
.wb-card-actions { display: flex; gap: 6px; flex-wrap: wrap; margin-top: auto; }
.wb-card-actions .btn { flex: 1 1 auto; min-width: 0; justify-content: center; font-size: 12px; padding: 0 8px; height: 32px; }
.wb-card-err { font-size: 11px; color: #dc2626; background: #fef2f2; border-radius: 4px; padding: 5px 7px;
               word-break: break-word; max-height: 60px; overflow: auto; }

.wb-running { display: flex; align-items: center; gap: 8px; font-size: 12px; color: #2563eb; }
.wb-indeterminate { position: relative; height: 3px; background: #dbeafe; border-radius: 2px; overflow: hidden; flex: 1; }
.wb-indeterminate::after { content: ''; position: absolute; top: 0; bottom: 0; width: 40%; background: #2563eb;
                           animation: wb-slide 1.4s cubic-bezier(.4,0,.2,1) infinite; }
@keyframes wb-slide { 0% { left: -40%; } 100% { left: 100%; } }

/* 右：详情 */
.wb-detail { padding: 14px; display: flex; flex-direction: column; gap: 12px; }
.wb-detail-img { width: 100%; border-radius: 6px; background: #eef2f8; display: block; cursor: zoom-in; }
.wb-detail-row { display: flex; justify-content: space-between; font-size: 12px; color: var(--text-2, #6b7280); gap: 8px; }
.wb-detail-row b { color: var(--text, #1f2937); font-weight: 600; }
.wb-timeline { display: flex; flex-direction: column; gap: 6px; }
.wb-round { display: flex; align-items: center; gap: 8px; padding: 7px 9px; border: 1px solid #e5e7eb;
            border-radius: 6px; cursor: pointer; font-size: 12px; transition: background 160ms, border-color 160ms; }
.wb-round:hover { background: #f8fafc; }
.wb-round.is-active { border-color: #2563eb; background: #eff6ff; }
.wb-round-dot { width: 8px; height: 8px; border-radius: 50%; background: #9ca3af; flex: 0 0 auto; }
.wb-round-dot.done { background: #16a34a; }
.wb-round-dot.failed { background: #dc2626; }
.wb-round-dot.running { background: #2563eb; }
.wb-round-main { flex: 1; min-width: 0; }
.wb-round-sub { font-size: 11px; color: var(--text-3, #9ca3af); }

/* 选图器（modal 内） */
.wb-picker { display: grid; grid-template-columns: 220px minmax(0, 1fr); gap: 12px; min-height: 420px; max-height: 60vh; }
.wb-picker-sets { border-right: 1px solid #e5e7eb; padding-right: 8px; overflow: auto; display: flex; flex-direction: column; gap: 2px; }
.wb-picker-set { padding: 8px 10px; border-radius: 6px; cursor: pointer; font-size: 13px; display: flex;
                 justify-content: space-between; gap: 8px; align-items: center; }
.wb-picker-set:hover { background: #f4f6fa; }
.wb-picker-set.is-active { background: #eff6ff; color: #1d4ed8; font-weight: 600; }
.wb-picker-set span { font-size: 11px; color: #9ca3af; font-weight: 400; }
.wb-picker-imgs { overflow: auto; }
.wb-picker-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(120px, 1fr)); gap: 8px; }
.wb-pick { position: relative; border: 2px solid transparent; border-radius: 6px; overflow: hidden;
           cursor: pointer; background: #eef2f8; aspect-ratio: 1; }
.wb-pick img { width: 100%; height: 100%; object-fit: cover; display: block; }
.wb-pick.is-on { border-color: #2563eb; }
.wb-pick-check { position: absolute; top: 6px; right: 6px; width: 20px; height: 20px; border-radius: 50%;
                 background: rgba(255,255,255,.9); display: flex; align-items: center; justify-content: center;
                 color: transparent; font-size: 12px; }
.wb-pick.is-on .wb-pick-check { background: #2563eb; color: #fff; }
.wb-pick-cap { position: absolute; left: 0; right: 0; bottom: 0; font-size: 10px; padding: 3px 5px;
               background: linear-gradient(transparent, rgba(17,24,39,.7)); color: #fff;
               white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

/* 框选返修 */
.wb-annot { position: fixed; inset: 0; z-index: 900; background: #0f172a; display: flex; flex-direction: column; }
.wb-annot-bar { display: flex; align-items: center; gap: 8px; padding: 10px 16px; background: #111827;
                color: #e5e7eb; flex: 0 0 auto; border-bottom: 1px solid #1f2937; flex-wrap: wrap; }
.wb-annot-title { font-size: 13px; font-weight: 600; margin-right: 8px; white-space: nowrap; }
.wb-annot-hint { font-size: 12px; color: #9ca3af; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
                 max-width: 320px; }
.wb-annot-bar .btn { white-space: nowrap; flex: 0 0 auto; }
.wb-annot .btn { background: #1f2937; color: #e5e7eb; border-color: #374151; }
.wb-annot .btn:hover { background: #374151; }
.wb-annot .btn-primary { background: #2563eb; border-color: #2563eb; color: #fff; }
.wb-annot .btn-primary:disabled { opacity: .45; cursor: not-allowed; }
.wb-annot-stage { flex: 1 1 auto; min-height: 0; display: flex; align-items: center; justify-content: center;
                  padding: 16px; overflow: hidden; }
.wb-frame { position: relative; display: inline-block; line-height: 0; max-width: 100%; max-height: 100%; }
.wb-frame img { display: block; max-width: 100%; max-height: calc(100vh - 140px); width: auto; height: auto; user-select: none; }
.wb-canvas { position: absolute; inset: 0; width: 100%; height: 100%; cursor: crosshair; touch-action: none; }
.wb-annot-side { width: 320px; flex: 0 0 auto; background: #111827; border-left: 1px solid #1f2937;
                 overflow: auto; padding: 12px; display: flex; flex-direction: column; gap: 8px; }
.wb-annot-list { display: flex; flex-direction: column; gap: 8px; }
.wb-annot-item { background: #1f2937; border: 1px solid #374151; border-radius: 6px; padding: 8px;
                 color: #e5e7eb; font-size: 12px; display: flex; flex-direction: column; gap: 6px; }
.wb-annot-item-head { display: flex; align-items: center; justify-content: space-between; }
.wb-annot-no { background: #facc15; color: #111827; font-weight: 700; border-radius: 4px;
               padding: 1px 6px; font-size: 11px; }
.wb-annot-item textarea { width: 100%; box-sizing: border-box; background: #0f172a; color: #e5e7eb;
                          border: 1px solid #374151; border-radius: 4px; padding: 6px; font-size: 12px;
                          font-family: inherit; resize: vertical; min-height: 46px; outline: none; }
.wb-annot-empty { color: #6b7280; font-size: 12px; text-align: center; padding: 28px 12px; line-height: 1.7; }

/* 浮动问题输入 */
.wb-issue-pop { position: fixed; z-index: 950; background: #fff; border-radius: 8px;
                box-shadow: 0 12px 32px rgba(0,0,0,.35); padding: 12px; width: 280px; }
.wb-issue-pop h4 { margin: 0 0 8px; font-size: 13px; color: #1f2937; }
.wb-issue-pop textarea { width: 100%; box-sizing: border-box; font-size: 12px; padding: 7px;
                         border: 1px solid #d1d5db; border-radius: 6px; resize: vertical; min-height: 64px;
                         font-family: inherit; outline: none; }
.wb-issue-pop textarea:focus { border-color: #2563eb; box-shadow: 0 0 0 3px #eff6ff; }
.wb-issue-pop-actions { display: flex; gap: 6px; justify-content: flex-end; margin-top: 8px; }

.wb-narrow-tip { font-size: 12px; color: #9ca3af; padding: 8px 4px; }

/* ---------- 项目总览（进入具体项目前的一级页） ---------- */
.wb-home { display: flex; flex-direction: column; gap: 14px; height: 100%; min-height: 0; }
.wb-home-bar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap;
               background: var(--panel,#fff); border: 1px solid var(--border,#e5e7eb);
               border-radius: 8px; padding: 12px 14px; flex: 0 0 auto; }
.wb-home-search { position: relative; flex: 0 0 260px; }
.wb-home-search .input { padding-left: 32px; width: 100%; box-sizing: border-box; }
.wb-home-search svg { position: absolute; left: 9px; top: 50%; transform: translateY(-50%); color: #9ca3af; }
.wb-home-body { flex: 1 1 auto; min-height: 0; display: grid; grid-template-columns: 240px minmax(0,1fr); gap: 14px; }
@media (max-width: 900px) { .wb-home-body { grid-template-columns: minmax(0,1fr); } }
.wb-tree { background: var(--panel,#fff); border: 1px solid var(--border,#e5e7eb); border-radius: 8px;
           padding: 10px; overflow: auto; display: flex; flex-direction: column; gap: 2px; }
.wb-tree-item { display: flex; align-items: center; gap: 6px; padding: 7px 9px; border-radius: 6px;
                cursor: pointer; font-size: 13px; color: #374151; transition: background 160ms; }
.wb-tree-item:hover { background: #f4f6fa; }
.wb-tree-item.is-active { background: #eff6ff; color: #1d4ed8; font-weight: 600; }
.wb-tree-item .wb-tree-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.wb-tree-item .wb-tree-num { font-size: 11px; color: #9ca3af; font-weight: 400; }
.wb-tree-item.is-active .wb-tree-num { color: #60a5fa; }
.wb-tree-item .wb-tree-act { opacity: 0; display: flex; gap: 2px; }
.wb-tree-item:hover .wb-tree-act { opacity: 1; }
.wb-tree-act button { border: none; background: transparent; cursor: pointer; padding: 2px;
                      border-radius: 4px; color: #9ca3af; display: flex; }
.wb-tree-act button:hover { background: #e5e7eb; color: #374151; }

.wb-proj-grid { display: grid; gap: 12px; align-content: start;
                grid-template-columns: repeat(auto-fill, minmax(240px,1fr)); }
.wb-proj-card { background: var(--panel,#fff); border: 1px solid var(--border,#e5e7eb); border-radius: 8px;
                overflow: hidden; cursor: pointer; display: flex; flex-direction: column;
                transition: transform 180ms, box-shadow 180ms; position: relative; }
.wb-proj-card:hover { transform: translateY(-2px); box-shadow: 0 6px 16px rgba(16,24,40,.1); }
.wb-proj-cover { aspect-ratio: 16/10; background: #eef2f8; overflow: hidden; position: relative; }
.wb-proj-cover img { width: 100%; height: 100%; object-fit: cover; display: block; }
.wb-proj-cover .wb-proj-empty { position: absolute; inset: 0; display: flex; align-items: center;
                                justify-content: center; color: #cbd5e1; }
.wb-proj-body { padding: 10px 12px; display: flex; flex-direction: column; gap: 5px; }
.wb-proj-name { font-size: 14px; font-weight: 600; color: #1f2937; white-space: nowrap;
                overflow: hidden; text-overflow: ellipsis; }
.wb-proj-meta { font-size: 11px; color: #6b7280; display: flex; gap: 6px; align-items: center;
                flex-wrap: nowrap; overflow: hidden; }
.wb-proj-meta > span { white-space: nowrap; flex: 0 0 auto; }
.wb-proj-meta > .badge { flex: 0 1 auto; overflow: hidden; text-overflow: ellipsis; max-width: 90px; }
.wb-proj-sku { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
.wb-proj-bar { height: 3px; border-radius: 2px; background: #e5e7eb; overflow: hidden; margin-top: 2px; }
.wb-proj-bar > i { display: block; height: 100%; background: #2563eb; }
.wb-proj-del { position: absolute; top: 8px; right: 8px; opacity: 0; transition: opacity 160ms; }
.wb-proj-card:hover .wb-proj-del { opacity: 1; }

/* 卡片悬浮操作条 */
.wb-proj-ops { position: absolute; top: 8px; right: 8px; display: flex; gap: 4px;
               opacity: 0; transition: opacity 160ms; }
.wb-proj-card:hover .wb-proj-ops { opacity: 1; }
.wb-proj-ops button { background: rgba(255,255,255,.95); border: 1px solid #e5e7eb; border-radius: 6px;
                      cursor: pointer; padding: 5px 6px; color: #4b5563; display: flex;
                      transition: background 140ms, color 140ms, border-color 140ms; }
.wb-proj-ops button:hover { background: #eff6ff; color: #1d4ed8; border-color: #bfdbfe; }
.wb-proj-ops button.is-danger { color: #dc2626; }
.wb-proj-ops button.is-danger:hover { background: #fef2f2; border-color: #fecaca; }
.wb-proj-note { font-size: 11px; color: #9ca3af; white-space: nowrap; overflow: hidden;
                text-overflow: ellipsis; }

/* SKU 选择器 */
.wb-sku-trigger { display: flex; align-items: center; gap: 10px; border: 1px solid #d1d5db;
                  border-radius: 6px; padding: 7px 10px; cursor: pointer; background: #fff;
                  transition: border-color 160ms, box-shadow 160ms; min-height: 46px; box-sizing: border-box; }
.wb-sku-trigger:hover { border-color: #93c5fd; }
.wb-sku-trigger:focus { outline: none; border-color: #2563eb; box-shadow: 0 0 0 3px #eff6ff; }
.wb-sku-thumb-slot { width: 32px; height: 32px; border-radius: 5px; background: #eef2f8;
                     flex: 0 0 auto; overflow: hidden; display: flex; align-items: center;
                     justify-content: center; color: #9ca3af; }
.wb-sku-thumb-slot img { width: 100%; height: 100%; object-fit: cover; display: block; }
.wb-sku-text { flex: 1; min-width: 0; }
.wb-sku-code { font-size: 13px; font-weight: 600; color: #1f2937; white-space: nowrap;
               overflow: hidden; text-overflow: ellipsis; }
.wb-sku-code.is-empty { font-weight: 400; color: #9ca3af; }
.wb-sku-name { font-size: 11px; color: #6b7280; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.wb-sku-caret { color: #9ca3af; flex: 0 0 auto; display: flex; }

.wb-sku-picker { display: flex; flex-direction: column; gap: 10px; }
.wb-sku-picker-head { display: flex; gap: 8px; align-items: center; }
.wb-sku-picker-layout { display: grid; grid-template-columns: 150px minmax(0,1fr); gap: 12px; min-height: 360px; }
.wb-sku-categories { border: 1px solid #e5e7eb; border-radius: 8px; padding: 6px; overflow: auto; }
.wb-sku-category { display: flex; justify-content: space-between; gap: 6px; padding: 9px 8px; border-radius: 6px; cursor: pointer; font-size: 12px; }
.wb-sku-category:hover { background: #f4f6fa; }
.wb-sku-category.is-active { background: #eff6ff; color: #1d4ed8; font-weight: 600; }
.wb-sku-category span:last-child { color: #9ca3af; font-weight: 400; }
.wb-sku-list { max-height: 52vh; overflow: auto; display: flex; flex-direction: column; gap: 2px;
               border: 1px solid #e5e7eb; border-radius: 8px; padding: 6px; }
.wb-sku-list.is-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(180px, 1fr)); align-content: start; gap: 8px; border: 0; padding: 0; }
.wb-sku-list.is-grid .wb-sku-item { display: flex; flex-direction: column; align-items: stretch; gap: 7px; padding: 8px; border: 1px solid #e5e7eb; }
.wb-sku-list.is-grid .wb-sku-item-thumb { width: 100%; height: 112px; }
.wb-sku-list.is-grid .wb-sku-item-text { min-height: 42px; }
.wb-sku-item { display: flex; align-items: center; gap: 10px; padding: 8px; border-radius: 6px;
               cursor: pointer; border: 1px solid transparent; transition: background 140ms, border-color 140ms; }
.wb-sku-item:hover { background: #f4f6fa; }
.wb-sku-item.is-active { background: #eff6ff; border-color: #bfdbfe; }
.wb-sku-item-thumb { width: 44px; height: 44px; border-radius: 6px; background: #eef2f8; flex: 0 0 auto;
                     overflow: hidden; display: flex; align-items: center; justify-content: center; color: #9ca3af; }
.wb-sku-item-thumb img { width: 100%; height: 100%; object-fit: cover; display: block; }
.wb-sku-item-text { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.wb-sku-item-code { font-size: 13px; font-weight: 600; color: #1f2937; }
.wb-sku-item-name { font-size: 12px; color: #6b7280; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.wb-sku-item-sub { font-size: 11px; color: #9ca3af; }
.wb-sku-check { color: #2563eb; display: flex; flex: 0 0 auto; }
.wb-sku-empty { padding: 28px 12px; text-align: center; font-size: 12px; color: #9ca3af; }
.wb-sku-nocover { flex: 0 0 auto; background: #fffbeb; color: #b45309; border: 1px solid #fde68a; }

/* 进入项目后的返回条 */
.wb-backbar { display: flex; align-items: center; gap: 8px; padding: 6px 0 0; }
.wb-breadcrumb { font-size: 12px; color: #6b7280; display: flex; align-items: center; gap: 6px; }
.wb-breadcrumb b { color: #1f2937; font-weight: 600; }

/* 画刷工具 */
.wb-tool-group { display: flex; gap: 2px; background: #1f2937; border-radius: 6px; padding: 2px; flex: 0 0 auto; }
.wb-tool-group button { border: none; background: transparent; color: #9ca3af; cursor: pointer;
                        padding: 5px 10px; border-radius: 4px; display: flex; align-items: center; gap: 4px;
                        font-size: 12px; white-space: nowrap; }
.wb-tool-group button:hover { background: #374151; color: #e5e7eb; }
.wb-tool-group button.is-on { background: #2563eb; color: #fff; }
.wb-brush-size { display: flex; align-items: center; gap: 6px; font-size: 12px; color: #9ca3af; white-space: nowrap; flex: 0 0 auto; }
.wb-brush-size input[type=range] { width: 72px; }
.wb-annot-item .wb-swatch { width: 12px; height: 12px; border-radius: 50%; flex: 0 0 auto; }

/* ============ v2 增补：多图预览 / 缩放 / 文件夹式选图 / 区域参考图 ============ */

/* 卡片多图切换 */
.wb-card-media .wb-card-nav { position: absolute; top: 50%; transform: translateY(-50%); width: 26px; height: 26px;
  border: none; border-radius: 50%; background: rgba(17,24,39,.55); color: #fff; cursor: pointer;
  display: flex; align-items: center; justify-content: center; opacity: 0; transition: opacity 160ms, background 160ms;
  z-index: 3; padding: 0; }
.wb-card-media:hover .wb-card-nav { opacity: 1; }
.wb-card-media .wb-card-nav:hover { background: rgba(37,99,235,.9); }
.wb-card-media .wb-card-nav--prev { left: 6px; }
.wb-card-media .wb-card-nav--next { right: 6px; }
.wb-card-nav[disabled] { opacity: 0 !important; pointer-events: none; }
.wb-card-index { position: absolute; bottom: 8px; right: 8px; z-index: 3; font-size: 11px; color: #fff;
  background: rgba(17,24,39,.66); border-radius: 10px; padding: 2px 8px; }
.wb-card-thumbstrip img.is-current { opacity: 1; border-color: #2563eb; box-shadow: 0 0 0 1px #2563eb; }

/* 详情大图 + 缩放 */
.wb-zoom-wrap { position: relative; border-radius: 6px; overflow: hidden; background: #eef2f8; }
.wb-zoom-stage { position: relative; display: flex; align-items: center; justify-content: center;
  height: 260px; overflow: hidden; }
.wb-zoom-img { max-width: 100%; max-height: 100%; display: block; cursor: zoom-in; user-select: none;
  transform-origin: center center; transition: transform 140ms ease-out; }
.wb-zoom-stage.is-zoomed .wb-zoom-img { cursor: grab; }
.wb-zoom-stage.is-dragging .wb-zoom-img { cursor: grabbing; transition: none; }
.wb-zoom-bar { position: absolute; left: 0; right: 0; bottom: 0; display: flex; align-items: center; gap: 4px;
  padding: 6px; background: linear-gradient(transparent, rgba(17,24,39,.55)); opacity: 0; transition: opacity 160ms; }
.wb-zoom-wrap:hover .wb-zoom-bar, .wb-zoom-wrap:focus-within .wb-zoom-bar { opacity: 1; }
.wb-zoom-bar .btn { height: 26px; min-width: 26px; padding: 0 6px; background: rgba(31,41,55,.85);
  border-color: rgba(255,255,255,.18); color: #e5e7eb; }
.wb-zoom-bar .btn:hover { background: #374151; }
.wb-zoom-label { color: #fff; font-size: 11px; min-width: 40px; text-align: center; font-variant-numeric: tabular-nums; }
.wb-zoom-bar .wb-zoom-flex { flex: 1; }
.wb-detail-idx { position: absolute; top: 8px; right: 8px; z-index: 2; font-size: 11px; color: #fff;
  background: rgba(17,24,39,.66); border-radius: 10px; padding: 2px 8px; }

/* 文件夹式参考图选择器 */
.wb-picker2 { display: grid; grid-template-columns: 166px minmax(0, 1fr); gap: 16px;
  min-height: 430px; max-height: min(62vh, 580px); }
.wb-picker2-side { display: flex; flex-direction: column; gap: 12px; min-height: 0; }
.wb-picker2-upload { width: 100%; }
.wb-picker2-tree { flex: 1 1 auto; border: 1px solid #e5e7eb; border-radius: 8px; padding: 6px;
  overflow: auto; background: #f8fafc; display: flex; flex-direction: column; gap: 1px; }
.wb-tree2-row { display: flex; align-items: center; gap: 6px; padding: 7px 9px; border-radius: 6px;
  cursor: pointer; font-size: 13px; color: #374151; transition: background 140ms; }
.wb-tree2-row:hover { background: #f4f6fa; }
.wb-tree2-row.is-active { background: #eff6ff; color: #1d4ed8; font-weight: 600; }
.wb-tree2-row .wb-tree2-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.wb-tree2-row .wb-tree2-num { font-size: 11px; color: #9ca3af; font-weight: 400; flex: 0 0 auto; }
.wb-tree2-row.is-active .wb-tree2-num { color: #60a5fa; }
.wb-tree2-sep { font-size: 11px; color: #9ca3af; padding: 8px 9px 4px; letter-spacing: .5px; }
.wb-picker2-main { display: flex; flex-direction: column; gap: 10px; min-width: 0; min-height: 0; overflow: auto; padding: 2px 4px 2px 0; }
.wb-crumbs { display: flex; align-items: center; gap: 4px; font-size: 12px; color: #6b7280; flex-wrap: wrap; }
.wb-crumbs button { border: none; background: none; color: #2563eb; cursor: pointer; padding: 2px 4px;
  font-size: 12px; border-radius: 4px; font-family: inherit; }
.wb-crumbs button:hover { background: #eff6ff; }
.wb-crumbs .wb-crumbs-sep { color: #d1d5db; }
.wb-crumbs .wb-crumbs-cur { color: #1f2937; font-weight: 600; }
.wb-picker2-list { flex: 1 1 auto; overflow: auto; min-height: 0; padding-right: 2px; }
.wb-folder-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 190px)); align-content: start; gap: 12px; }
.wb-folder-grid.is-hidden, .wb-refpick-grid.is-hidden { display: none; }
.wb-folder-card--preview { display: flex; flex-direction: column; align-items: stretch; gap: 0; overflow: hidden; padding: 0; }
.wb-folder-preview { display: grid; place-items: center; aspect-ratio: 1; background: #f8fafc; color: #9ca3af; }
.wb-folder-preview img { width: 100%; height: 100%; object-fit: contain; }
.wb-folder-meta { display: flex; align-items: center; justify-content: space-between; gap: 6px; padding: 9px 10px;
  border-top: 1px solid #e5e7eb; }
.wb-folder-card { display: flex; align-items: center; gap: 8px; padding: 10px; border: 1px solid #e5e7eb;
  border-radius: 6px; cursor: pointer; font-size: 12px; background: #fff; transition: border-color 140ms, background 140ms; }
.wb-folder-card:hover { border-color: #bfdbfe; background: #f8fbff; }
.wb-folder-card .wb-folder-ic { color: #f59e0b; display: flex; flex: 0 0 auto; }
.wb-folder-card .wb-folder-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.wb-folder-card .wb-folder-cnt { font-size: 11px; color: #9ca3af; flex: 0 0 auto; }
.wb-pick2-group { font-size: 11px; color: #9ca3af; margin: 10px 0 6px; }
.wb-pick2-group:first-child { margin-top: 0; }

/* 返修：区域参考图 */
.wb-annot-item .wb-region-ref { display: flex; gap: 6px; align-items: center; margin-top: 2px; flex-wrap: wrap; }
.wb-region-ref-chip { display: flex; align-items: center; gap: 6px; background: #0f172a;
  border: 1px solid #374151; border-radius: 5px; padding: 3px 6px 3px 3px; max-width: 100%; }
.wb-region-ref-chip img { width: 26px; height: 26px; border-radius: 3px; object-fit: cover; flex: 0 0 auto; }
.wb-region-ref-chip span { font-size: 11px; color: #9ca3af; overflow: hidden; text-overflow: ellipsis;
  white-space: nowrap; max-width: 110px; }
.wb-region-ref-chip button { border: none; background: none; color: #9ca3af; cursor: pointer;
  padding: 0 2px; display: flex; font-size: 12px; }
.wb-region-ref-chip button:hover { color: #f87171; }
.wb-annot .wb-region-noref { font-size: 11px; color: #6b7280; }
.wb-annot .btn-ref { background: #1f2937; color: #93c5fd; border: 1px dashed #3b82f6; font-size: 11px;
  padding: 3px 8px; height: 24px; border-radius: 5px; cursor: pointer; display: inline-flex;
  align-items: center; gap: 4px; font-family: inherit; }
.wb-annot .btn-ref:hover { background: #1e3a8a; color: #dbeafe; }

/* 参考图挑选弹层（返修里选 SKU 素材 / 图库） */
.wb-refpick { display: flex; flex-direction: column; gap: 10px; }
.wb-refpick-tabs { display: flex; gap: 4px; border-bottom: 1px solid #e5e7eb; padding-bottom: 8px; }
.wb-refpick-tabs button { border: 1px solid transparent; background: none; padding: 5px 12px; border-radius: 6px;
  cursor: pointer; font-size: 12px; color: #6b7280; font-family: inherit; }
.wb-refpick-tabs button:hover { background: #f4f6fa; }
.wb-refpick-tabs button.is-on { background: #eff6ff; color: #1d4ed8; border-color: #bfdbfe; font-weight: 600; }
.wb-refpick-body { max-height: 46vh; overflow: auto; }
.wb-refpick-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(132px, 1fr)); align-content: start; gap: 10px; }
.wb-refpick-item { position: relative; border: 2px solid transparent; border-radius: 6px; overflow: hidden;
  background: #eef2f8; aspect-ratio: 1; cursor: pointer; padding: 0; }
.wb-refpick-item img { width: 100%; height: 100%; object-fit: contain; display: block; }
.wb-refpick-item.is-on { border-color: #2563eb; }
.wb-refpick-item .wb-rf-cap { position: absolute; left: 0; right: 0; bottom: 0; font-size: 10px; padding: 3px 5px;
  background: linear-gradient(transparent, rgba(17,24,39,.72)); color: #fff;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.wb-picker2-empty { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 12px 0; }
@media (max-width: 760px) {
  .wb-picker2 { grid-template-columns: 1fr; min-height: 0; max-height: 65vh; }
  .wb-picker2-side { flex-direction: row; align-items: center; }
  .wb-picker2-upload { width: auto; flex: 0 0 auto; }
  .wb-picker2-tree { flex-direction: row; align-items: center; min-height: 42px; }
  .wb-folder-grid, .wb-refpick-grid { grid-template-columns: repeat(auto-fill, minmax(120px, 1fr)); }
}
.wb-drop { border: 1.5px dashed #cbd5e1; border-radius: 8px; padding: 22px; text-align: center;
  color: #6b7280; font-size: 12px; cursor: pointer; transition: border-color 140ms, background 140ms; }
.wb-drop:hover, .wb-drop.is-hot { border-color: #2563eb; background: #f8fbff; color: #1d4ed8; }
.wb-uploadbar { height: 4px; background: #e5e7eb; border-radius: 2px; overflow: hidden; margin-top: 8px; display: none; }
.wb-uploadbar.is-on { display: block; }
.wb-uploadbar i { display: block; height: 100%; width: 0; background: #2563eb; transition: width 160ms; }

/* 键盘提示 */
.wb-kbdhint { font-size: 11px; color: #9ca3af; display: flex; align-items: center; gap: 4px; }
.wb-kbdhint kbd { border: 1px solid #d1d5db; border-bottom-width: 2px; border-radius: 3px;
  padding: 0 4px; font-size: 10px; background: #f9fafb; font-family: inherit; color: #4b5563; }

/* ============ 颜色版本多选（按点选顺序，首个=单鞋主色） ============ */
.wb-cv { display: flex; flex-direction: column; gap: 8px; border: 1px solid #e5e7eb; border-radius: 8px;
  padding: 10px; background: #fbfcfe; }
.wb-cv-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.wb-cv-head .wb-cv-title { font-size: 12px; color: #374151; font-weight: 600; }
.wb-cv-hint { font-size: 11px; color: #6b7280; }
.wb-cv-hint b { color: #1d4ed8; font-weight: 600; }
.wb-cv-chips { display: flex; flex-wrap: wrap; gap: 6px; }
.wb-cv-chip { display: inline-flex; align-items: center; gap: 6px; border: 1px solid #d1d5db;
  background: #fff; color: #374151; border-radius: 14px; padding: 4px 10px; font-size: 12px;
  cursor: pointer; transition: all 140ms; font-family: inherit; user-select: none; }
.wb-cv-chip:hover { border-color: #93c5fd; background: #f8fbff; }
.wb-cv-chip.is-on { border-color: #2563eb; background: #eff6ff; color: #1d4ed8; font-weight: 600; }
.wb-cv-chip .wb-cv-sw { width: 12px; height: 12px; border-radius: 50%; border: 1px solid rgba(0,0,0,.12);
  flex: 0 0 auto; }
.wb-cv-chip .wb-cv-order { background: #2563eb; color: #fff; border-radius: 50%; width: 15px; height: 15px;
  font-size: 10px; display: inline-flex; align-items: center; justify-content: center; flex: 0 0 auto;
  font-weight: 700; line-height: 1; }
.wb-cv-chip.is-primary { box-shadow: 0 0 0 2px #bfdbfe; }
.wb-cv-tag { font-size: 10px; background: #2563eb; color: #fff; border-radius: 4px; padding: 1px 5px; }
.wb-cv-empty { font-size: 12px; color: #9ca3af; }
.wb-cv-selected { font-size: 12px; color: #1f2937; display: flex; align-items: center; gap: 6px;
  flex-wrap: wrap; border-top: 1px dashed #e5e7eb; padding-top: 8px; }
.wb-cv-selected .wb-cv-sq { background: #eef2f8; border-radius: 4px; padding: 2px 7px; font-size: 11px; }

/* 预览评分 */
.wb-rate { display: flex; align-items: center; gap: 4px; }
.wb-rate .btn { height: 26px; min-width: 26px; padding: 0 6px; background: rgba(31,41,55,.85);
  border-color: rgba(255,255,255,.18); color: #e5e7eb; }
.wb-rate .btn:hover { background: #374151; }
.wb-rate .btn.is-up { background: #16a34a; border-color: #16a34a; color: #fff; }
.wb-rate .btn.is-down { background: #dc2626; border-color: #dc2626; color: #fff; }
.wb-card-rate { position: absolute; left: 6px; bottom: 6px; z-index: 3; display: flex; gap: 3px; opacity: 0;
  transition: opacity 160ms; }
.wb-card-media:hover .wb-card-rate { opacity: 1; }
.wb-card-rate button { width: 24px; height: 24px; border-radius: 50%; border: none; cursor: pointer;
  background: rgba(17,24,39,.6); color: #e5e7eb; display: flex; align-items: center; justify-content: center;
  padding: 0; }
.wb-card-rate button:hover { background: rgba(37,99,235,.9); }
.wb-card-rate button.is-up { background: #16a34a; color: #fff; }
.wb-card-rate button.is-down { background: #dc2626; color: #fff; }

/* 输入快照 / 特殊标记 */
.wb-snapshot { display: flex; flex-direction: column; gap: 6px; }
.wb-snap-list { display: flex; flex-direction: column; gap: 4px; }
.wb-snap-item { display: flex; align-items: center; gap: 8px; font-size: 11px; color: #4b5563;
  background: #f8fafc; border: 1px solid #eef2f8; border-radius: 5px; padding: 4px 6px; }
.wb-snap-item img { width: 28px; height: 28px; border-radius: 3px; object-fit: cover; flex: 0 0 auto;
  background: #eef2f8; }
.wb-snap-item .wb-snap-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
.wb-snap-item .wb-snap-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  color: #1f2937; font-weight: 500; }
.wb-snap-item .wb-snap-meta { color: #9ca3af; font-size: 10px; overflow: hidden; text-overflow: ellipsis;
  white-space: nowrap; }
.wb-snap-role { font-size: 10px; border-radius: 4px; padding: 1px 5px; flex: 0 0 auto;
  background: #e0e7ff; color: #3730a3; }
.wb-snap-role.is-product { background: #dcfce7; color: #166534; }
.wb-snap-role.is-ref { background: #fef3c7; color: #92400e; }
.wb-marks { display: flex; flex-wrap: wrap; gap: 4px; }
.wb-mark { font-size: 11px; background: #eff6ff; color: #1d4ed8; border: 1px solid #bfdbfe;
  border-radius: 4px; padding: 1px 6px; }
`;

function ensureStyle() {
  if (document.querySelector('style[data-wb-style]')) return;
  const s = document.createElement('style');
  s.setAttribute('data-wb-style', '1');
  s.textContent = CSS;
  document.head.appendChild(s);
}

/* ==================================================================== */
/* 常量                                                                 */
/* ==================================================================== */

const STAGE_META = {
  prompt_pending: { text: '待写提示词', tone: 'default' },
  prompt_ready: { text: '待确认', tone: 'warn' },
  queued: { text: '排队中', tone: 'default' },
  generating: { text: '生成中', tone: 'info' },
  generated: { text: '已出图', tone: 'success' },
  fixing: { text: '返修中', tone: 'info' },
  approved: { text: '已定稿', tone: 'success' },
};

const PROMPT_STATUS = {
  idle: { text: '待编写', tone: 'default' },
  queued: { text: '排队中', tone: 'default' },
  running: { text: '编写中', tone: 'info' },
  done: { text: '已就绪', tone: 'success' },
  failed: { text: '编写失败', tone: 'danger' },
};

const GEN_STATUS = { queued: '排队中', running: '生成中', done: '完成', failed: '失败', canceled: '已取消' };

/**
 * 图片加载失败占位（内联 SVG，不额外发请求）。
 * 生成图可能被清理 / 项目被删，所有 <img> 都挂 onError 兜底，避免卡片塌成空白。
 */
const BROKEN_IMG = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="300"><rect width="240" height="300" fill="#eef2f8"/><g fill="none" stroke="#9ca3af" stroke-width="3"><rect x="78" y="118" width="84" height="66" rx="6"/><path d="M88 172l22-22 16 16 14-14 22 22"/></g><text x="120" y="212" font-size="13" fill="#9ca3af" text-anchor="middle" font-family="sans-serif">图片加载失败</text></svg>',
)}`;

/* ==================================================================== */
/* 页面                                                                 */
/* ==================================================================== */

export default function mount(container, ctx) {
  ensureStyle();

  const state = {
    projects: [],
    projectId: null,
    project: null,
    sku: null,
    items: [],
    selectedId: null,
    viewRound: {},          // itemId -> 正在查看的 generationId
    viewImage: {},          // itemId -> 正在预览第几张图（0 起）
    busy: new Set(),        // 正在提交的 itemId
    signature: '',
    destroyed: false,
    timers: [],
    unsubs: [],
  };

  const root = el('div', { class: 'wb' });
  container.appendChild(root);

  /** 一级页（项目总览）容器；null 表示当前在具体项目内 */
  const homeRoot = el('div', { class: 'wb-home' });
  homeRoot.style.display = 'none';
  container.appendChild(homeRoot);
  let inProject = false;

  function showHome() {
    inProject = false;
    homeRoot.style.display = '';
    root.style.display = 'none';
    renderHome();
  }

  function showProject() {
    inProject = true;
    homeRoot.style.display = 'none';
    root.style.display = '';
  }

  /* ---------------- 布局骨架 ---------------- */

  const projectListEl = el('div', { class: 'wb-projects' });
  const projectCountEl = el('span', { class: 'wb-toolbar-sub', text: '' });
  const leftCol = el(
    'aside',
    { class: 'wb-col wb-col-projects' },
    el(
      'div',
      { class: 'wb-col-head' },
      el('div', { class: 'wb-col-title', text: '项目' }, projectCountEl),
      el('button', { class: 'btn btn-primary btn-sm', type: 'button', onClick: () => openNewProject() },
        icon('plus', 14), el('span', { text: '新建' })),
    ),
    el('div', { class: 'wb-col-body' }, projectListEl),
  );

  const toolbarEl = el('div', { class: 'wb-toolbar' });
  const gridEl = el('div', { class: 'wb-grid' });
  const centerCol = el(
    'section',
    { class: 'wb-col', style: { minWidth: 0 } },
    toolbarEl,
    el('div', { class: 'wb-col-body' }, gridEl),
  );

  const detailEl = el('div', { class: 'wb-detail' });
  const rightCol = el(
    'aside',
    { class: 'wb-col wb-col-detail' },
    el('div', { class: 'wb-col-head' },
      el('div', { class: 'wb-col-title', text: '详情 / 返修' }),
      el('button', {
        class: 'btn btn-ghost btn-sm', type: 'button', title: '收起详情栏',
        onClick: () => {
          root.classList.add('is-collapsed');
          renderToolbar();
        },
      }, icon('chevronRight', 15))),
    el('div', { class: 'wb-col-body' }, detailEl),
  );

  root.append(leftCol, centerCol, rightCol);

  function expandDetail() {
    root.classList.remove('is-collapsed');
    renderToolbar();
  }

  /* ---------------- 数据加载 ---------------- */

  async function loadProjects() {
    try {
      const r = await api.get('/api/projects');
      state.projects = r.items || [];
      renderProjects();
    } catch (err) {
      toast(`项目列表加载失败：${err.message}`, 'danger');
    }
  }

  async function loadProject(id, { silent = false } = {}) {
    if (!id) {
      state.project = null;
      state.items = [];
      state.sku = null;
      renderAll();
      return;
    }
    try {
      const r = await api.get(`/api/projects/${id}`);
      const sig = signatureOf(r.items || []);
      const changedProject = state.projectId !== id;
      state.projectId = id;
      state.project = r.project;
      state.sku = r.sku;
      state.items = r.items || [];
      if (changedProject) {
        state.selectedId = null;
        state.viewRound = {};
        state.viewImage = {};
      }
      if (!state.selectedId || !state.items.some((i) => i.id === state.selectedId)) {
        state.selectedId = state.items[0]?.id || null;
      }
      // 静默刷新时：无变化不重绘；输入中不重绘
      if (!silent || changedProject || sig !== state.signature) {
        if (!silent || !isEditingInView()) {
          state.signature = sig;
          renderAll();
        }
      }
      if (silent) renderToolbar();
    } catch (err) {
      if (!silent) toast(`项目加载失败：${err.message}`, 'danger');
    }
  }

  function signatureOf(items) {
    return items
      .map((i) => [
        i.id, i.stage, i.promptStatus, i.promptConfirmed ? 1 : 0, i.roundCount,
        i.currentGenerationId || '', i.current?.status || '', i.imageCount,
        (i.prompt || '').length, i.promptError ? 1 : 0,
        i.current?.images?.length || 0,
      ].join(':'))
      .join('|');
  }

  function isEditingInView() {
    const a = document.activeElement;
    if (!a) return false;
    return (a.tagName === 'TEXTAREA' || a.tagName === 'INPUT') && root.contains(a);
  }

  /* ---------------- 顶部工具条 ---------------- */

  function renderToolbar() {
    toolbarEl.replaceChildren();
    if (!state.project) {
      toolbarEl.append(el('div', { class: 'wb-toolbar-info' },
        el('span', { class: 'wb-toolbar-sub', text: '先选择或新建一个项目' })));
      return;
    }
    const cover = state.sku?.assets?.[0]?.url;
    const info = el(
      'div',
      { class: 'wb-toolbar-info' },
      cover
        ? el('img', { class: 'wb-sku-thumb', src: cover, alt: '产品图', loading: 'lazy' })
        : el('div', { class: 'wb-sku-thumb' }),
      el('div', { style: { minWidth: 0 } },
        el('div', { class: 'wb-toolbar-name', text: state.project.name }),
        el('div', { class: 'wb-toolbar-sub', text: `${state.sku?.code || '未绑定产品'}${state.sku?.name ? ` · ${state.sku.name}` : ''} · ${state.items.length} 张` })),
    );

    const selectable = state.items.length > 0;
    const allSelected = state.selectedItems?.size === state.items.length && state.items.length > 0;

    const detailToggle = root.classList.contains('is-collapsed')
      ? el('button', { class: 'btn btn-ghost btn-sm', type: 'button', title: '展开详情栏', onClick: expandDetail },
          icon('chevronLeft', 15), el('span', { text: '详情' }))
      : null;

    toolbarEl.append(
      ...[
        info,
        el('label', { class: 'wb-toolbar-sub', style: { display: 'flex', alignItems: 'center', gap: '6px', cursor: selectable ? 'pointer' : 'default' } },
          el('input', {
            type: 'checkbox',
            checked: allSelected,
            disabled: !selectable,
            onChange: (e) => {
              state.selectedItems = e.target.checked ? new Set(state.items.map((i) => i.id)) : new Set();
              renderGrid();
            },
          }),
          el('span', { text: '全选' })),
        el('button', { class: 'btn btn-sm', type: 'button', disabled: !state.project, onClick: () => openPicker() },
          icon('plus', 14), el('span', { text: '添加参考图' })),
        el('button', { class: 'btn btn-sm', type: 'button', disabled: !selectable, onClick: () => batchPrompt() },
          icon('sparkles', 14), el('span', { text: '批量写提示词' })),
        el('button', { class: 'btn btn-primary btn-sm', type: 'button', disabled: !selectable, onClick: () => batchGenerate() },
          icon('play', 14), el('span', { text: '批量生成' })),
        el('button', { class: 'btn btn-sm', type: 'button', disabled: !state.items.length, onClick: () => exportZip() },
          icon('download', 14), el('span', { text: '导出 ZIP' })),
        detailToggle,
      ].filter(Boolean),
    );
  }

  /* ================================================================ */
  /* 一级页：项目总览（文件夹树 + 项目卡片）                            */
  /* ================================================================ */

  // 总览页状态
  const home = {
    projects: [],
    folders: [],
    activeFolder: '',   // '' = 全部；'root' = 未归类；其他 = 文件夹 id
    query: '',
    collapsed: new Set(),
  };

  async function loadHome() {
    try {
      const [p, f] = await Promise.all([api.get('/api/projects'), api.get('/api/project-folders')]);
      home.projects = p.items || [];
      home.folders = f.items || [];
    } catch (err) {
      toast(`项目加载失败：${err.message}`, 'danger');
    }
  }

  /** 按父级把文件夹组织成树 */
  function folderTree() {
    const byParent = new Map();
    for (const f of home.folders) {
      const key = f.parentId || '';
      if (!byParent.has(key)) byParent.set(key, []);
      byParent.get(key).push(f);
    }
    return byParent;
  }

  /** 某个文件夹（含子文件夹）下的项目总数 */
  function countInFolder(folderId, byParent, projects) {
    let n = projects.filter((p) => (p.folderId || '') === folderId).length;
    for (const child of byParent.get(folderId) || []) {
      n += countInFolder(child.id, byParent, projects);
    }
    return n;
  }

  async function renderHome() {
    homeRoot.replaceChildren();
    const byParent = folderTree();

    /* -------- 顶部工具条 -------- */
    const search = el('input', {
      class: 'input',
      type: 'search',
      placeholder: '搜索项目名 / 款号',
      value: home.query,
    });
    let searchTimer = null;
    search.addEventListener('input', () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        home.query = search.value.trim();
        renderProjectGrid();
      }, 240);
    });

    const bar = el('div', { class: 'wb-home-bar' },
      el('div', { class: 'wb-home-search' }, icon('search', 16), search),
      el('div', { style: { flex: '1' } }),
      el('button', { class: 'btn btn-sm', type: 'button', onClick: () => newFolder('') },
        icon('folder', 14), el('span', { text: '新建文件夹' })),
      el('button', { class: 'btn btn-primary btn-sm', type: 'button', onClick: () => openNewProject() },
        icon('plus', 14), el('span', { text: '新建项目' })),
    );

    /* -------- 左：文件夹树 -------- */
    const tree = el('div', { class: 'wb-tree' });

    const mkRow = (label, iconName, value, count, opts = {}) => {
      const active = home.activeFolder === value;
      const row = el('div', {
        class: `wb-tree-item${active ? ' is-active' : ''}`,
        style: opts.indent ? { paddingLeft: `${9 + opts.indent * 14}px` } : null,
        onClick: () => {
          home.activeFolder = value;
          renderHome();
        },
      },
        icon(iconName, 15),
        el('span', { class: 'wb-tree-name', text: label, title: label }),
        el('span', { class: 'wb-tree-num', text: String(count) }),
        opts.folderId
          ? el('span', { class: 'wb-tree-act' },
              el('button', {
                type: 'button', title: '重命名',
                onClick: (e) => { e.stopPropagation(); renameFolder(opts.folderId, label); },
              }, icon('edit', 13)),
              el('button', {
                type: 'button', title: '删除文件夹',
                onClick: (e) => { e.stopPropagation(); deleteFolder(opts.folderId, label, count); },
              }, icon('trash', 13)))
          : null,
        opts.canAdd
          ? el('span', { class: 'wb-tree-act' },
              el('button', {
                type: 'button', title: '在此新建子文件夹',
                onClick: (e) => { e.stopPropagation(); newFolder(opts.folderId || ''); },
              }, icon('plus', 13)))
          : null,
      );
      return row;
    };

    tree.append(mkRow('全部项目', 'grid', '', home.projects.length));
    tree.append(mkRow('未归类', 'layers', 'root',
      home.projects.filter((p) => !p.folderId).length));

    // 递归渲染文件夹
    const walk = (parentId, depth) => {
      for (const f of byParent.get(parentId) || []) {
        tree.append(mkRow(f.name, 'folder', f.id, countInFolder(f.id, byParent, home.projects), {
          folderId: f.id, indent: depth, canAdd: true,
        }));
        walk(f.id, depth + 1);
      }
    };
    walk('', 0);

    if (!home.folders.length) {
      tree.append(el('div', { class: 'wb-narrow-tip', style: { padding: '10px 9px' } },
        '还没有文件夹，点上方「新建文件夹」把项目归类'));
    }

    /* -------- 右：项目卡片 -------- */
    const gridWrap = el('div', { style: { overflow: 'auto', minHeight: 0 } });
    const grid = el('div', { class: 'wb-proj-grid' });
    gridWrap.append(grid);

    function visibleProjects() {
      let list = home.projects;
      if (home.activeFolder === 'root') list = list.filter((p) => !p.folderId);
      else if (home.activeFolder) list = list.filter((p) => p.folderId === home.activeFolder);
      const q = home.query.toLowerCase();
      if (q) {
        list = list.filter((p) =>
          (p.name || '').toLowerCase().includes(q) || (p.skuCode || '').toLowerCase().includes(q));
      }
      return list;
    }

    function renderProjectGrid() {
      grid.replaceChildren();
      const list = visibleProjects();
      if (!list.length) {
        grid.append(emptyState({
          icon: 'folder',
          title: home.query ? '没有匹配的项目' : '这里还没有项目',
          desc: home.query ? '换个关键词试试' : '新建项目后，选产品与参考图即可开始替换',
          action: home.query ? null
            : el('button', { class: 'btn btn-primary', type: 'button', onClick: () => openNewProject() }, '新建项目'),
        }));
        return;
      }
      for (const p of list) grid.append(projectCard(p));
    }

    homeRoot.append(bar, el('div', { class: 'wb-home-body' }, tree, gridWrap));
    renderProjectGrid();
  }

  function projectCard(p) {
    const ratio = p.itemCount ? p.doneCount / p.itemCount : 0;
    const folderName = home.folders.find((f) => f.id === p.folderId)?.name;
    const isRoot = !p.folderId;

    return el('div', {
      class: 'wb-proj-card',
      dataset: { pid: p.id },
      onClick: () => enterProject(p.id),
    },
      el('div', { class: 'wb-proj-cover' },
        p.cover
          ? el('img', { src: p.cover, alt: p.name, loading: 'lazy' })
          : el('div', { class: 'wb-proj-empty' }, icon('image', 26)),
        // 悬浮操作条：编辑 / 移动到文件夹 / 删除
        el('div', { class: 'wb-proj-ops' },
          el('button', {
            type: 'button', title: '编辑名称与备注',
            onClick: (e) => { e.stopPropagation(); editProject(p); },
          }, icon('edit', 14)),
          el('button', {
            type: 'button', title: '移动到文件夹',
            onClick: (e) => { e.stopPropagation(); moveProject(p); },
          }, icon('folder', 14)),
          isRoot ? null : el('button', {
            type: 'button', title: '移出文件夹（回到未归类）',
            onClick: (e) => { e.stopPropagation(); moveProjectTo(p, null); },
          }, icon('layers', 14)),
          el('button', {
            type: 'button', title: '删除项目', class: 'is-danger',
            onClick: (e) => { e.stopPropagation(); deleteProject(p); },
          }, icon('trash', 14)))),
      el('div', { class: 'wb-proj-body' },
        el('div', { class: 'wb-proj-name', text: p.name, title: p.name }),
        p.note ? el('div', { class: 'wb-proj-note', text: p.note, title: p.note }) : null,
        el('div', { class: 'wb-proj-meta' },
          el('span', { class: 'wb-proj-sku', text: p.skuCode || '未绑定产品', title: p.skuCode || '' }),
          el('span', { text: '·' }),
          el('span', { text: `${p.doneCount}/${p.itemCount} 出图` }),
          folderName ? el('span', { class: 'badge', text: folderName, title: folderName }) : null),
        el('div', { class: 'wb-proj-bar' }, el('i', { style: { width: `${Math.round(ratio * 100)}%` } }))),
    );
  }

  /** 编辑项目名称 / 备注 / 绑定产品 */
  function editProject(p) {
    const nameInput = el('input', { class: 'input', value: p.name });
    const noteInput = el('textarea', { class: 'input', rows: 3, placeholder: '备注（可选）' });
    noteInput.value = p.note || '';
    const err = el('div', { style: { fontSize: '12px', color: '#dc2626' } });

    // 颜色多选：初始值来自 project.colorVersions（后端补该字段后自动生效，缺省为 []）
    const colorPicker = createColorVersionPicker({
      value: (Array.isArray(p.colorVersions) ? p.colorVersions : []),
      skuId: p.skuId || '',
    });

    const skuField = el('div');
    const skuSel = createSkuPicker({
      value: p.skuId || '',
      label: p.skuCode || '',
      onChange: (id) => colorPicker.setSku(id || ''),
    });
    skuField.append(
      el('div', { style: { fontSize: '12px', color: '#6b7280', marginBottom: '6px' }, text: '绑定产品' }),
      skuSel,
    );

    const m = modal({
      title: '编辑项目',
      content: el('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px' } },
        field('项目名称', nameInput),
        field('备注', noteInput),
        skuField,
        el('div', {},
          el('div', { style: { fontSize: '12px', color: '#6b7280', marginBottom: '6px' }, text: '颜色版本（可多选）' }),
          colorPicker.el),
        err),
      width: 600,
    });

    const submit = async () => {
      const name = nameInput.value.trim();
      if (!name) { err.textContent = '项目名称不能为空'; nameInput.focus(); return; }
      try {
        const patch = {
          name,
          note: noteInput.value.trim(),
          // 颜色名称数组，顺序即优先级，首个为单鞋主色
          colorVersions: colorPicker.getValue(),
        };
        if (skuSel.getValue() !== undefined) patch.skuId = skuSel.getValue() || null;
        await api.patch(`/api/projects/${p.id}`, patch);
        m.close();
        toast('项目已更新', 'success');
        await loadHome();
        renderHome();
        // 如果正在看这个项目，同步刷新左栏
        if (state.projectId === p.id) await loadProject(p.id, { silent: true });
      } catch (e) { err.textContent = e.message; }
    };

    m.setFooter(el('div', { style: { display: 'flex', gap: '8px', justifyContent: 'flex-end', width: '100%' } },
      el('button', { class: 'btn', type: 'button', onClick: () => m.close() }, '取消'),
      el('button', { class: 'btn btn-primary', type: 'button', onClick: submit }, '保存')));
    nameInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
  }

  /** 移动到文件夹（含新建文件夹的快捷入口） */
  async function moveProject(p) {
    // 每次都重新拉一遍文件夹，避免用过期缓存（别处可能刚建了文件夹）
    try {
      const f = await api.get('/api/project-folders');
      home.folders = f.items || [];
    } catch {
      /* 用现有缓存兜底 */
    }

    const byParent = folderTree();
    const options = [];
    const walk = (parentId, depth, path) => {
      for (const f of byParent.get(parentId) || []) {
        const label = `${'　'.repeat(depth)}${depth ? '└ ' : ''}${f.name}`;
        options.push({ id: f.id, label, path: [...path, f.name].join(' / ') });
        walk(f.id, depth + 1, [...path, f.name]);
      }
    };
    walk('', 0, []);

    const sel = el('select', { class: 'input' },
      el('option', { value: '', text: '（未归类）', selected: !p.folderId }),
      options.map((o) => el('option', {
        value: o.id, text: o.label, title: o.path, selected: p.folderId === o.id,
      })),
    );

    const m = modal({
      title: '移动到文件夹',
      content: el('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
        el('div', { style: { fontSize: '12px', color: '#6b7280' }, text: `将「${p.name}」移动到：` }),
        sel,
        options.length ? null : el('div', { style: { fontSize: '12px', color: '#9ca3af' },
          text: '还没有任何文件夹，可先关闭这里，在左侧「新建文件夹」' })),
      width: 460,
    });

    const submit = async () => {
      await moveProjectTo(p, sel.value || null, m);
    };
    m.setFooter(el('div', { style: { display: 'flex', gap: '8px', justifyContent: 'flex-end', width: '100%' } },
      el('button', { class: 'btn', type: 'button', onClick: () => m.close() }, '取消'),
      el('button', { class: 'btn btn-primary', type: 'button', onClick: submit }, '移动')));
  }

  async function moveProjectTo(p, folderId, m) {
    try {
      await api.patch(`/api/projects/${p.id}`, { folderId: folderId || null });
      m?.close();
      toast(folderId ? '已移动到文件夹' : '已移出文件夹', 'success');
      await loadHome();
      renderHome();
    } catch (e) { toast(`移动失败：${e.message}`, 'danger'); }
  }

  /* -------- SKU 选择器（带缩略图 + 搜索的悬浮面板） -------- */

  /**
   * 返回一个控件：显示当前选中产品的缩略图 + 款号，点击展开可搜索的选择面板。
   * @returns {{ el: HTMLElement, getValue: () => string, setValue: (id:string, label?:string) => void }}
   */
  function createSkuPicker({ value = '', label = '', onChange } = {}) {
    let currentId = value || '';
    let currentLabel = label || '';

    const thumb = el('div', { class: 'wb-sku-thumb-slot' });
    const text = el('div', { class: 'wb-sku-text' });
    const trigger = el('div', {
      class: 'wb-sku-trigger',
      tabindex: '0',
      role: 'button',
      onClick: () => open(),
      onKeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } },
    },
      thumb,
      text,
      el('span', { class: 'wb-sku-caret' }, icon('chevronDown', 15)),
    );

    function paintThumb(url) {
      thumb.replaceChildren();
      if (url) thumb.append(el('img', { src: url, alt: '' }));
      else thumb.append(el('span', { class: 'wb-sku-thumb-empty' }, icon('box', 16)));
    }

    function paint() {
      text.replaceChildren();
      if (currentLabel) {
        text.append(
          el('div', { class: 'wb-sku-code', text: currentLabel.replace(' · ', ' · ').split(' · ')[0] }),
          currentLabel.includes(' · ')
            ? el('div', { class: 'wb-sku-name', text: currentLabel.split(' · ').slice(1).join(' · ') })
            : null,
        );
      } else {
        text.append(el('div', { class: 'wb-sku-code is-empty', text: '（暂不绑定产品）' }));
      }
    }

    paint();
    paintThumb('');

    // 初始有值时补拉一次缩略图
    if (currentId) {
      api.get(`/api/skus/${currentId}`).then((r) => {
        paintThumb(r.sku?.assets?.[0]?.url || '');
        if (r.sku) {
          currentLabel = `${r.sku.code}${r.sku.name ? ` · ${r.sku.name}` : ''}`;
          paint();
        }
      }).catch(() => {});
    }

    async function open() {
      let skus = [];
      try {
        const r = await api.get('/api/skus?size=200');
        skus = r.items || [];
      } catch (err) {
        toast(`产品列表加载失败：${err.message}`, 'danger');
        return;
      }

       const search = el('input', { class: 'input', type: 'search', placeholder: '搜索款号 / 名称 / 品牌', autofocus: true });
       const listEl = el('div', { class: 'wb-sku-list' });
       const categoriesEl = el('div', { class: 'wb-sku-categories' });
       let activeCategory = '全部';
      const m = modal({ title: '选择产品', content: null, width: 760 });

      function renderList() {
        const q = search.value.trim().toLowerCase();
         const filtered = skus.filter((s) => !q
          || (s.code || '').toLowerCase().includes(q)
          || (s.name || '').toLowerCase().includes(q)
          || (s.brand || '').toLowerCase().includes(q)
           || (s.category || '').toLowerCase().includes(q));
         const categoryFiltered = activeCategory === '全部'
           ? filtered
           : filtered.filter((s) => (s.category || '未分类') === activeCategory);
         listEl.replaceChildren();
         listEl.classList.add('is-grid');

        // 不绑定
         if (activeCategory === '全部' && !q) listEl.append(el('div', {
          class: `wb-sku-item${!currentId ? ' is-active' : ''}`,
          onClick: () => {
            currentId = '';
            currentLabel = '';
            paint();
            paintThumb('');
            m.close();
            onChange?.('');
          },
        },
          el('div', { class: 'wb-sku-item-thumb' }, icon('box', 18)),
           el('div', { class: 'wb-sku-item-text' },
             el('div', { class: 'wb-sku-item-code', text: '（暂不绑定产品）' })),
          ));

          if (!categoryFiltered.length) {
          listEl.append(el('div', { class: 'wb-sku-empty', text: q ? '没有匹配的产品' : '还没有建档任何 SKU' }));
          return;
        }

         for (const s of categoryFiltered) {
          const noCover = !s.cover;
          listEl.append(el('div', {
            class: `wb-sku-item${currentId === s.id ? ' is-active' : ''}${noCover ? ' is-nocover' : ''}`,
            onClick: () => {
              currentId = s.id;
              currentLabel = `${s.code}${s.name ? ` · ${s.name}` : ''}`;
              paint();
              paintThumb(s.cover || '');
              m.close();
              onChange?.(s.id);
            },
          },
            el('div', { class: 'wb-sku-item-thumb' },
              s.cover ? el('img', { src: s.cover, alt: s.code, loading: 'lazy' }) : icon('box', 18)),
            el('div', { class: 'wb-sku-item-text' },
              el('div', { class: 'wb-sku-item-code', text: s.code }),
              el('div', { class: 'wb-sku-item-name', text: [s.name, s.category, s.colors].filter(Boolean).join(' · ') }),
              el('div', { class: 'wb-sku-item-sub', text: `${s.assetCount || 0} 张白底图${s.brand ? ` · ${s.brand}` : ''}` })),
            noCover
              ? el('span', { class: 'badge wb-sku-nocover', text: '无白底图', title: '该款还没有上传任何白底图，建议先到 SKU 管理建档' })
              : null,
            currentId === s.id ? el('span', { class: 'wb-sku-check' }, icon('check', 15)) : null,
          ));
         }
         const cats = ['全部', ...new Set(filtered.map((s) => s.category || '未分类'))];
         categoriesEl.replaceChildren(...cats.map((category) => el('div', {
           class: `wb-sku-category${activeCategory === category ? ' is-active' : ''}`,
           onClick: () => { activeCategory = category; renderList(); },
         }, el('span', { text: category }), el('span', { text: String(category === '全部' ? filtered.length : filtered.filter((s) => (s.category || '未分类') === category).length) }))));
      }

      let t = null;
      search.addEventListener('input', () => {
        clearTimeout(t);
        t = setTimeout(renderList, 200);
      });

       const wrap = el('div', { class: 'wb-sku-picker' },
         el('div', { class: 'wb-sku-picker-head' },
           el('div', { class: 'wb-home-search', style: { flex: '1' } }, icon('search', 16), search)),
         el('div', { class: 'wb-sku-picker-layout' }, categoriesEl, listEl),
       );
      m.setContent(wrap);
      renderList();
      setTimeout(() => search.focus(), 60);
    }

    return {
      el: trigger,
      getValue: () => currentId,
      setValue: (id, text2 = '') => { currentId = id || ''; currentLabel = text2; paint(); },
    };
  }

  function enterProject(id) {
    state.selectedItems = new Set();
    if (ctx.navigate) ctx.navigate(`#/workbench?project=${id}`);
    else location.hash = `#/workbench?project=${id}`;
    showProject();
    loadProject(id);
  }

  /* -------- 文件夹操作 -------- */

  function newFolder(parentId) {
    const inp = el('input', { class: 'input', placeholder: '例如：2026 春季 / 客户A' });
    const err = el('div', { style: { fontSize: '12px', color: '#dc2626' } });
    const m = modal({
      title: parentId ? '新建子文件夹' : '新建文件夹',
      content: el('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
        el('div', { style: { fontSize: '12px', color: '#6b7280' }, text: '用文件夹把项目按批次 / 客户 / 季节归类' }),
        inp, err),
      width: 440,
    });
    const submit = async () => {
      const name = inp.value.trim();
      if (!name) { err.textContent = '请填写名称'; inp.focus(); return; }
      try {
        await api.post('/api/project-folders', { name, parentId: parentId || null });
        m.close();
        toast('文件夹已创建', 'success');
        await loadHome();
        renderHome();
      } catch (e) { err.textContent = e.message; }
    };
    m.setFooter(el('div', { style: { display: 'flex', gap: '8px', justifyContent: 'flex-end', width: '100%' } },
      el('button', { class: 'btn', type: 'button', onClick: () => m.close() }, '取消'),
      el('button', { class: 'btn btn-primary', type: 'button', onClick: submit }, '创建')));
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
  }

  function renameFolder(id, currentName) {
    const inp = el('input', { class: 'input', value: currentName });
    const m = modal({ title: '重命名文件夹', content: inp, width: 420 });
    const submit = async () => {
      const name = inp.value.trim();
      if (!name) return;
      try {
        await api.patch(`/api/project-folders/${id}`, { name });
        m.close();
        await loadHome();
        renderHome();
      } catch (e) { toast(e.message, 'danger'); }
    };
    m.setFooter(el('div', { style: { display: 'flex', gap: '8px', justifyContent: 'flex-end', width: '100%' } },
      el('button', { class: 'btn', type: 'button', onClick: () => m.close() }, '取消'),
      el('button', { class: 'btn btn-primary', type: 'button', onClick: submit }, '保存')));
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
  }

  async function deleteFolder(id, name, count) {
    const ok = await confirmDialog({
      title: '删除文件夹',
      message: `「${name}」里面有 ${count} 个项目。删除文件夹本身，项目会移到「未归类」，不会丢。`,
      confirmText: '删除文件夹',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.del(`/api/project-folders/${id}?mode=move`);
      toast('文件夹已删除，项目已移到未归类', 'success');
      if (home.activeFolder === id) home.activeFolder = '';
      await loadHome();
      renderHome();
    } catch (e) { toast(e.message, 'danger'); }
  }

  async function deleteProject(p) {
    const ok = await confirmDialog({
      title: '删除项目',
      message: `确定删除「${p.name}」？其中 ${p.itemCount} 条记录及全部生成图会一并删除，不可恢复。`,
      confirmText: '确认删除',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.del(`/api/projects/${p.id}`);
      toast('项目已删除', 'success');
      await loadHome();
      renderHome();
      await loadProjects();
    } catch (e) { toast(e.message, 'danger'); }
  }

  /* ---------------- 左栏项目列表（项目内快速切换） ---------------- */

  function renderProjects() {
    projectListEl.replaceChildren();
    projectCountEl.textContent = state.projects.length ? ` · ${state.projects.length}` : '';

    // 顶部「返回项目总览」
    projectListEl.append(el('div', {
      class: 'wb-project',
      onClick: () => backToHome(),
      style: { marginBottom: '4px' },
    },
      el('div', {
        class: 'wb-project-cover',
        style: { display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#6b7280' },
      }, icon('arrowLeft', 18)),
      el('div', { class: 'wb-project-main' },
        el('div', { class: 'wb-project-name', text: '返回项目总览' }),
        el('div', { class: 'wb-project-meta', text: '文件夹 / 项目管理' })),
    ));

    if (!state.projects.length) {
      projectListEl.append(emptyState({ icon: 'folder', title: '还没有项目', desc: '新建项目后开始替换工作' }));
      return;
    }
    for (const p of state.projects) {
      const ratio = p.itemCount ? p.doneCount / p.itemCount : 0;
      const node = el(
        'div',
        {
          class: `wb-project${p.id === state.projectId ? ' is-active' : ''}`,
          onClick: () => {
            if (state.projectId === p.id) return;
            if (ctx.navigate) ctx.navigate(`#/workbench?project=${p.id}`);
            else location.hash = `#/workbench?project=${p.id}`;
            loadProject(p.id);
          },
        },
        p.cover ? el('img', { class: 'wb-project-cover', src: p.cover, alt: '', loading: 'lazy' })
          : el('div', { class: 'wb-project-cover' }),
        el('div', { class: 'wb-project-main' },
          el('div', { class: 'wb-project-name', text: p.name, title: p.name }),
          el('div', { class: 'wb-project-meta' },
            el('span', { text: p.skuCode || '未绑定' }),
            el('span', { text: `· ${p.doneCount}/${p.itemCount}` })),
          el('div', { class: 'wb-mini-bar' }, el('i', { style: { width: `${Math.round(ratio * 100)}%` } }))),
      );
      projectListEl.append(node);
    }
  }

  function backToHome() {
    // 回到总览要清掉 hash 里的 project 参数
    if (ctx.navigate) ctx.navigate('#/workbench');
    else location.hash = '#/workbench';
    state.projectId = null;
    state.project = null;
    state.items = [];
    showHome();
    loadHome().then(renderHome);
  }

  /* ---------------- 中栏图卡 ---------------- */

  function renderGrid() {
    gridEl.replaceChildren();
    if (!state.project) {
      gridEl.append(emptyState({
        icon: 'grid',
        title: '还没有选定项目',
        desc: '左侧新建项目，或点开已有项目继续',
        action: el('button', { class: 'btn btn-primary', type: 'button', onClick: () => openNewProject() }, '新建项目'),
      }));
      return;
    }
    if (!state.items.length) {
      gridEl.append(emptyState({
        icon: 'images',
        title: '项目里还没有参考图',
        desc: '从参考图库整套导入，或只挑其中几张',
        action: el('button', { class: 'btn btn-primary', type: 'button', onClick: () => openPicker() }, '添加参考图'),
      }));
      return;
    }
    for (const item of state.items) gridEl.append(renderCard(item));
  }

  function projectImageEntries() {
    const entries = [];
    for (const projectItem of state.items) {
      const generations = [...(projectItem.history || [])];
      if (projectItem.current && !generations.some((generation) => generation.id === projectItem.current.id)) {
        generations.push(projectItem.current);
      }
      for (const generation of generations) {
        const images = generation?.images || [];
        images.forEach((image, imageIndex) => {
          if (!image?.url) return;
          const round = generation?.round ?? projectItem.roundCount ?? 0;
          entries.push({
            url: image.url,
            title: `${projectItem.refTitle || '参考图'} · 第 ${round} 轮 · ${imageIndex + 1}/${images.length}`,
            itemId: projectItem.id,
            generationId: generation.id,
            imageId: image.id,
            imageIndex,
          });
        });
      }
    }
    return entries;
  }

  function openProjectLightbox(item, gen, imageIndex = 0) {
    if (!gen) return;
    const entries = projectImageEntries();
    const start = entries.findIndex((entry) => entry.itemId === item.id
      && entry.generationId === gen.id && entry.imageIndex === imageIndex);
    if (start < 0) return;
    const generationFor = (entry) => {
      const owner = state.items.find((candidate) => candidate.id === entry.itemId);
      return owner?.history?.find((candidate) => candidate.id === entry.generationId)
        || (owner?.current?.id === entry.generationId ? owner.current : null);
    };
    lightbox(entries, start, {
      ratingOf: (entry) => {
        const owner = state.items.find((candidate) => candidate.id === entry.itemId);
        const generation = generationFor(entry);
        const image = generation?.images?.find((candidate) => candidate.id === entry.imageId);
        return imgRatingOf(generation, image?.id);
      },
      onRating: async (entry, _index, rating) => {
        const owner = state.items.find((candidate) => candidate.id === entry.itemId);
        const generation = generationFor(entry);
        const image = generation?.images?.find((candidate) => candidate.id === entry.imageId);
        if (owner && generation && image) await rateImage(owner, generation, image, rating);
      },
      onChange: (entry) => {
        const owner = state.items.find((candidate) => candidate.id === entry.itemId);
        if (!owner) return;
        state.selectedId = owner.id;
        state.viewImage[owner.id] = entry.imageIndex;
        if (entry.generationId === owner.current?.id) delete state.viewRound[owner.id];
        else state.viewRound[owner.id] = entry.generationId;
        renderGrid();
        renderDetail();
      },
      onClose: () => renderDetail(),
    });
  }

  function renderCard(item) {
    const stage = STAGE_META[item.stage] || STAGE_META.prompt_pending;
    const gen = currentGenOf(item);
    const imgs = gen?.images || [];
    const round = gen?.round ?? item.roundCount ?? 0;
    const busy = state.busy.has(item.id);
    const selected = state.selectedItems?.has(item.id);

    const curIdx = imgIndexOf(item);
    const rating = imgRatingOf(gen, imgs[curIdx]?.id);

    const media = el('div', { class: 'wb-card-media' },
      imgs.length
        ? el('img', {
            src: imgs[curIdx]?.url || imgs[0].url,
            alt: item.refTitle || '',
            loading: 'lazy',
            onError: (e) => { e.target.src = BROKEN_IMG; },
            onClick: () => openProjectLightbox(item, gen, curIdx),
          })
        : el('div', { class: 'wb-media-empty' },
            el('div', { style: { textAlign: 'center' } },
              el('div', { style: { marginBottom: '6px' } }, icon('image', 26)),
              el('div', { style: { fontSize: '11px' }, text: '尚未生成' }))),
      el('span', { class: 'wb-card-badge' }, badge(stage.text, stage.tone)),
      round > 0 ? el('span', { class: 'wb-card-round', text: `第 ${round} 轮` }) : null,

      // 多图：左右箭头 + 右下角序号
      imgs.length > 1
        ? el('div', {},
            el('button', {
              class: 'wb-card-nav wb-card-nav--prev', type: 'button', title: '上一张（←）',
              disabled: curIdx <= 0,
              onClick: (e) => { e.stopPropagation(); setImgIndex(item, curIdx - 1); },
            }, icon('chevronLeft', 15)),
            el('button', {
              class: 'wb-card-nav wb-card-nav--next', type: 'button', title: '下一张（→）',
              disabled: curIdx >= imgs.length - 1,
              onClick: (e) => { e.stopPropagation(); setImgIndex(item, curIdx + 1); },
            }, icon('chevronRight', 15)),
            el('span', { class: 'wb-card-index', text: `${curIdx + 1} / ${imgs.length}` }))
        : null,

      // 预览直接评分（点赞 / 倒赞，再点一次取消）
      imgs.length
        ? el('div', { class: 'wb-card-rate' },
            el('button', {
              type: 'button', title: '出图不错（点赞）',
              class: rating > 0 ? 'is-up' : '',
              onClick: (e) => { e.stopPropagation(); rateImage(item, gen, imgs[curIdx], 1); },
            }, icon('thumbsUp', 13)),
            el('button', {
              type: 'button', title: '这张不行（倒赞）',
              class: rating < 0 ? 'is-down' : '',
              onClick: (e) => { e.stopPropagation(); rateImage(item, gen, imgs[curIdx], -1); },
            }, icon('thumbsDown', 13)))
        : null,

      imgs.length > 1
        ? el('div', { class: 'wb-card-thumbstrip' },
            imgs.slice(0, 5).map((im, idx) => el('img', {
              src: im.url,
              alt: '',
              class: idx === curIdx ? 'is-current' : '',
              onError: (e) => { e.target.src = BROKEN_IMG; },
              onClick: (e) => { e.stopPropagation(); setImgIndex(item, idx); },
            })))
        : null,
    );

    const promptNode = el('div', { class: 'wb-prompt' + (item.prompt ? '' : ' is-empty'), title: '点击编辑提示词' });
    setPromptText(promptNode, item.prompt);
    promptNode.addEventListener('click', () => startEditPrompt(promptNode, item));

    const actions = el('div', { class: 'wb-card-actions' });
    buildActions(actions, item, gen, busy);

    const card = el(
      'article',
      {
        class: `wb-card${state.selectedId === item.id ? ' is-selected' : ''}`,
        dataId: item.id,
        onClick: () => {
          state.selectedId = item.id;
          renderGrid();
          renderDetail();
        },
      },
      media,
      el('div', { class: 'wb-card-body' },
        el('div', { style: { display: 'flex', alignItems: 'center', gap: '6px' } },
          el('input', {
            type: 'checkbox',
            checked: !!selected,
            onClick: (e) => e.stopPropagation(),
            onChange: (e) => {
              state.selectedItems = state.selectedItems || new Set();
              if (e.target.checked) state.selectedItems.add(item.id);
              else state.selectedItems.delete(item.id);
              renderToolbar();
            },
          }),
          el('div', { class: 'wb-card-title', text: item.refTitle || '未命名参考图', title: item.refTitle || '' })),
        promptNode,
        item.promptError ? el('div', { class: 'wb-card-err', text: item.promptError, title: item.promptError }) : null,
        gen?.error ? el('div', { class: 'wb-card-err', text: gen.error, title: gen.error }) : null,
        actions),
    );
    return card;
  }

  function setPromptText(node, text) {
    node.replaceChildren();
    if (!text) {
      node.textContent = '尚未编写提示词，点击可手动填写';
      node.classList.add('is-empty');
    } else {
      const short = text.length > 260 ? `${text.slice(0, 260)}…` : text;
      node.textContent = short;
      node.classList.remove('is-empty');
    }
  }

  function startEditPrompt(node, item) {
    if (node.dataset.editing === '1') return;
    node.dataset.editing = '1';
    const ta = el('textarea', { class: 'wb-prompt-edit' });
    ta.value = item.prompt || '';
    autoGrowTextarea(ta, 260);
    const save = async () => {
      const val = ta.value.trim();
      node.dataset.editing = '';
      if (val === (item.prompt || '')) {
        setPromptText(node, item.prompt);
        return;
      }
      try {
        const r = await api.patch(`/api/project-items/${item.id}`, { prompt: val, confirmed: true });
        item.prompt = r.item?.prompt ?? val;
        item.promptConfirmed = true;
        if (item.stage === 'prompt_pending') item.stage = 'prompt_ready';
        setPromptText(node, item.prompt);
        toast('提示词已保存', 'success');
        renderToolbar();
      } catch (err) {
        setPromptText(node, item.prompt);
        toast(`保存失败：${err.message}`, 'danger');
      }
    };
    ta.addEventListener('blur', save);
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        node.dataset.editing = '';
        ta.value = item.prompt || '';
        ta.blur();
      }
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) ta.blur();
    });
    node.replaceChildren(ta);
    ta.focus();
  }

  function buildActions(actions, item, gen, busy) {
    const add = (label, opts = {}) => {
      const btn = el('button', {
        class: `btn btn-sm${opts.primary ? ' btn-primary' : ''}${opts.danger ? ' btn-danger' : ''}`,
        type: 'button',
        disabled: !!opts.disabled || busy,
        onClick: (e) => {
          e.stopPropagation();
          opts.onClick?.();
        },
      }, opts.icon ? icon(opts.icon, 14) : null, el('span', { text: label }));
      actions.append(btn);
      return btn;
    };

    if (busy) {
      actions.append(spinner({ size: 16, label: '提交中' }));
      return;
    }

    const ps = item.promptStatus;
    if (ps === 'queued' || ps === 'running') {
      actions.append(el('div', { class: 'wb-running' }, spinner({ size: 16 }), el('span', { text: '提示词编写中' })));
      return;
    }
    if (item.stage === 'queued' || item.stage === 'generating' || gen?.status === 'running') {
      actions.append(
        el('div', { class: 'wb-running', style: { width: '100%' } },
          spinner({ size: 16 }),
          el('span', { text: '生成中' }),
          el('div', { class: 'wb-indeterminate' })),
      );
      return;
    }
    if (item.stage === 'fixing') {
      actions.append(el('div', { class: 'wb-running' }, spinner({ size: 16 }), el('span', { text: '返修处理中' })));
      return;
    }

    if (ps === 'failed') {
      add('重试写提示词', { icon: 'refresh', onClick: () => writePrompt([item.id]) });
    }

    if (!item.prompt) {
      add('写提示词', { icon: 'sparkles', primary: true, onClick: () => writePrompt([item.id]) });
    } else if (item.stage === 'prompt_pending' || item.stage === 'prompt_ready') {
      add('确认并生成', { icon: 'play', primary: true, onClick: () => confirmAndGenerate(item) });
      add('重新写', { icon: 'refresh', onClick: () => writePrompt([item.id]) });
    } else if (item.stage === 'generated' || item.stage === 'approved') {
      add('放大返修', { icon: 'maximize', primary: true, onClick: () => openAnnotate(item, gen) });
      add('重新生成', { icon: 'refresh', onClick: () => generateItems([item.id]) });
      if (item.stage !== 'approved') add('定稿', { icon: 'check', onClick: () => approve(item, gen) });
      else actions.append(el('span', { class: 'badge badge--success', text: '已定稿' }));
    } else {
      add('生成', { icon: 'play', primary: true, onClick: () => generateItems([item.id]) });
    }
  }

  /* ---------------- 可缩放看图（详情栏大图） ---------------- */

  /**
   * 带缩放的图片查看器（详情栏用）。
   *
   * 注意：这里**只做视觉缩放**（CSS transform: scale），不参与框选坐标换算；
   * 框选读的是 <img> 的真实渲染盒子，见 openAnnotate 顶部注释。
   *
   * @param {Array<{url:string,title?:string}>} images
   * @param {{index?:number, alt?:string, onChange?:(i:number)=>void, onRating?:Function, ratingOf?:Function}} opts
   */
  function zoomViewer(images, { index = 0, alt = '', onChange } = {}) {
    const list = (images || []).filter((i) => i?.url);
    let cur = Math.min(Math.max(0, index), Math.max(0, list.length - 1));
    let scale = 1;
    let tx = 0;
    let ty = 0;

    const img = el('img', { class: 'wb-zoom-img', alt, draggable: false, onError: (e) => { e.target.src = BROKEN_IMG; } });
    const stage = el('div', { class: 'wb-zoom-stage' }, img);
    const label = el('span', { class: 'wb-zoom-label', text: '100%' });
    const idxLabel = el('span', { class: 'wb-detail-idx' });
    const wrap = el('div', { class: 'wb-zoom-wrap' }, stage, idxLabel);

    const btnOut = el('button', { class: 'btn btn-sm', type: 'button', title: '缩小（-）' }, icon('zoomOut', 14));
    const btnIn = el('button', { class: 'btn btn-sm', type: 'button', title: '放大（+）' }, icon('zoomIn', 14));
    const btnReset = el('button', { class: 'btn btn-sm', type: 'button', title: '重置缩放（0）' }, icon('maximize', 14));
    const bar = el('div', { class: 'wb-zoom-bar' },
      btnOut, btnIn, btnReset, label,
      el('div', { class: 'wb-zoom-flex' }),
      el('span', { class: 'wb-kbdhint' },
        el('kbd', { text: '←' }), el('kbd', { text: '→' }), el('span', { text: '切换' })));
    wrap.append(bar);

    const MIN = 1;
    const MAX = 6;

    /** 平移边界：放大后保证图还在可视区内 */
    function clampPan() {
      const r = stage.getBoundingClientRect();
      const maxX = (r.width * (scale - 1)) / 2;
      const maxY = (r.height * (scale - 1)) / 2;
      tx = Math.min(maxX, Math.max(-maxX, tx));
      ty = Math.min(maxY, Math.max(-maxY, ty));
    }

    function apply() {
      if (scale > 1.01) clampPan();
      img.style.transform = `translate(${tx}px, ${ty}px) scale(${scale})`;
      label.textContent = `${Math.round(scale * 100)}%`;
      stage.classList.toggle('is-zoomed', scale > 1.01);
      btnOut.disabled = scale <= MIN + 0.001;
      btnIn.disabled = scale >= MAX - 0.001;
    }

    function reset() {
      scale = 1; tx = 0; ty = 0;
      apply();
    }

    function zoomBy(factor, cx = null, cy = null) {
      const prev = scale;
      scale = Math.min(MAX, Math.max(MIN, scale * factor));
      if (Math.abs(scale - prev) < 0.001) return;
      // 以鼠标位置为锚点缩放
      if (cx !== null && cy !== null && scale > 1) {
        const r = stage.getBoundingClientRect();
        const ox = cx - (r.left + r.width / 2);
        const oy = cy - (r.top + r.height / 2);
        const k = scale / prev;
        tx = ox - (ox - tx) * k;
        ty = oy - (oy - ty) * k;
      }
      apply();
    }

    function paint() {
      const it = list[cur];
      if (!it) {
        img.removeAttribute('src');
        idxLabel.textContent = '';
        return;
      }
      img.src = it.url;
      img.alt = it.title || alt;
      idxLabel.textContent = list.length > 1 ? `${cur + 1} / ${list.length}` : '';
    }

    function go(next) {
      if (!list.length) return;
      const c = Math.min(Math.max(0, next), list.length - 1);
      if (c === cur) return;
      cur = c;
      reset();
      paint();
      onChange?.(cur);
    }

    /* ---- 交互 ---- */
    btnIn.addEventListener('click', () => zoomBy(1.25));
    btnOut.addEventListener('click', () => zoomBy(1 / 1.25));
    btnReset.addEventListener('click', () => reset());

    stage.addEventListener('wheel', (e) => {
      e.preventDefault();
      zoomBy(e.deltaY < 0 ? 1.15 : 1 / 1.15, e.clientX, e.clientY);
    }, { passive: false });

    stage.addEventListener('dblclick', (e) => {
      if (scale > 1.01) reset();
      else zoomBy(2, e.clientX, e.clientY);
    });

    // 适配态允许自由平移；放大后再按舞台边界夹紧。
    let drag = null;
    stage.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      drag = { x: e.clientX, y: e.clientY, tx, ty };
      stage.classList.add('is-dragging');
      stage.setPointerCapture(e.pointerId);
    });
    stage.addEventListener('pointermove', (e) => {
      if (!drag) return;
      tx = drag.tx + (e.clientX - drag.x);
      ty = drag.ty + (e.clientY - drag.y);
      apply();
    });
    const endDrag = (e) => {
      if (!drag) return;
      drag = null;
      stage.classList.remove('is-dragging');
      try { stage.releasePointerCapture(e.pointerId); } catch {}
    };
    stage.addEventListener('pointerup', endDrag);
    stage.addEventListener('pointercancel', endDrag);

    // 未放大时点图 → 全屏看图
    img.addEventListener('click', () => {
      if (scale > 1.01 || !list.length) return;
      lightbox(list.map((i) => ({ url: i.url, title: i.title || '' })), cur);
    });

    paint();
    apply();

    return { el: wrap, index: () => cur, go, reset, img, stage };
  }

  /* ---------------- 多图预览：下标记忆 + 键盘切换 ---------------- */

  /** 当前卡片正在预览第几张（按 itemId 记忆，0 起，越界自动收敛） */
  function imgIndexOf(item) {
    const n = currentGenOf(item)?.images?.length || 0;
    const i = state.viewImage[item.id] || 0;
    return n ? Math.min(Math.max(0, i), n - 1) : 0;
  }

  /** 切换卡片预览的图片序号（并同步右栏大图） */
  function setImgIndex(item, next, { syncDetail = true } = {}) {
    const n = currentGenOf(item)?.images?.length || 0;
    if (!n) return;
    const clamped = Math.min(Math.max(0, next), n - 1);
    if ((state.viewImage[item.id] || 0) === clamped) return;
    state.viewImage[item.id] = clamped;
    renderGrid();
    if (syncDetail && state.selectedId === item.id) renderDetail();
  }

  /**
   * 键盘 ← / → 快速切换预览。
   * - 弹层（返修 / 看图 / 弹窗）打开时不接管，避免和 lightbox 快捷键打架；
   * - 焦点在输入框内不接管；
   * - 优先切「同一轮的多张图」，到边界再切上/下一张图卡，
   *   这样连续按 → 可以把整个项目从头翻到尾。
   */
  function onGlobalKey(e) {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    if (!inProject || !state.items.length) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (document.querySelector('.wb-annot, .ui-overlay, .wb-issue-pop')) return;
    const a = document.activeElement;
    if (a && (a.tagName === 'TEXTAREA' || a.tagName === 'INPUT' || a.isContentEditable)) return;
    if (a?.closest?.('.ui-overlay, .wb-annot')) return;

    const dir = e.key === 'ArrowRight' ? 1 : -1;
    const item = state.items.find((i) => i.id === state.selectedId) || state.items[0];
    if (!item) return;

    const idx = state.items.indexOf(item);
    const imgs = currentGenOf(item)?.images || [];

    if (imgs.length > 1) {
      const nxt = imgIndexOf(item) + dir;
      if (nxt >= 0 && nxt < imgs.length) {
        e.preventDefault();
        setImgIndex(item, nxt);
        return;
      }
    }
    const target = state.items[idx + dir];
    if (!target) return;
    e.preventDefault();
    state.selectedId = target.id;
    state.viewImage[target.id] = 0;
    expandDetail();
    renderGrid();
    renderDetail();
    gridEl.querySelector(`[data-id="${target.id}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  function currentGenOf(item) {
    const wanted = state.viewRound[item.id];
    // '__original__' 是"看原图"的虚拟轮次，不对应任何 generation
    if (wanted && wanted !== '__original__') {
      const g = (item.history || []).find((x) => x.id === wanted);
      if (g) return g;
    }
    return item.current || null;
  }

  /* ---------------- 右栏详情 ---------------- */

  /**
   * 一行「输入图快照」。
   *
   * 后端 `generation.meta.actualInputs` 目前只稳定提供 `{name, mime, bytes}`；
   * lead 要求展示 `(name, angle, colorVersion, role, url)`，所以这里**逐字段降级**：
   * - 有 url 才显示缩略图，没有就显示占位色块；
   * - angle / colorVersion / role 缺失就不显示对应片段，绝不因为缺字段报错；
   * - role 用来区分「产品白底图」和「参考图」，值可能是 'product' | 'ref' 或中文。
   */
  function snapshotRow(asset) {
    const a = asset || {};
    const role = String(a.role || '');
    const isProduct = /product|sku|产品|白底/i.test(role);
    const metaParts = [
      a.angle ? `角度 ${a.angle}` : '',
      a.colorVersion ? `色 ${a.colorVersion}` : '',
      a.bytes ? `${Math.max(1, Math.round(a.bytes / 1024))} KB` : '',
      a.mime ? String(a.mime).replace('image/', '') : '',
    ].filter(Boolean);

    return el('div', { class: 'wb-snap-item' },
      a.url
        ? el('img', { src: a.url, alt: a.title || a.name || '', loading: 'lazy', onError: (e) => { e.target.src = BROKEN_IMG; } })
        : el('div', { class: 'wb-snap-placeholder', 'aria-hidden': 'true' }, icon('image', 16)),
      el('div', { class: 'wb-snap-main' },
        el('div', { class: 'wb-snap-name', text: a.title || a.name || '未命名输入图', title: a.title || a.name || '' }),
        metaParts.length ? el('div', { class: 'wb-snap-meta', text: metaParts.join(' · ') }) : null),
      role
        ? el('span', { class: `wb-snap-role${isProduct ? ' is-product' : ' is-ref'}`, text: role })
        : null,
    );
  }

  function renderDetail() {
    detailEl.replaceChildren();
    const item = state.items.find((i) => i.id === state.selectedId);
    if (!item) {
      detailEl.append(emptyState({ icon: 'layers', title: '未选中图片', desc: '点左侧任意图卡查看详情' }));
      return;
    }
    const gen = currentGenOf(item);
    const imgs = gen?.images || [];
    const round = gen?.round ?? item.roundCount ?? 0;
    const viewingOriginal = state.viewRound[item.id] === '__original__';
    const curImgIdx = imgIndexOf(item);
    const curImage = imgs[curImgIdx] || imgs[0];

    // 大图：缩放 / 平移 / 双击放大 / 重置，并和多图切换联动
    const viewerImages = viewingOriginal && item.refUrl
      ? [{ url: item.refUrl, title: `原图 · ${item.refTitle || ''}` }]
      : imgs.map((im, k) => ({ url: im.url, title: `第 ${round} 轮 · ${k + 1}/${imgs.length}` }));

    if (viewerImages.length) {
      const viewer = zoomViewer(viewerImages, {
        index: viewingOriginal ? 0 : curImgIdx,
        alt: viewingOriginal ? '原图' : (item.refTitle || ''),
        onChange: (i) => {
          if (viewingOriginal) return;
          if ((state.viewImage[item.id] || 0) !== i) {
            state.viewImage[item.id] = i;
            renderGrid();
            renderDetail();
          }
        },
      });
      detailEl.append(viewer.el);
    } else {
      detailEl.append(el('div', {
        class: 'wb-detail-img',
        style: { aspectRatio: '3/4', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#9ca3af' },
      }, icon('image', 30)));
    }

    // 预览直接评分（放在大图下方，和卡片上的评分同一份状态）
    if (!viewingOriginal && curImage) {
      const r = imgRatingOf(gen, curImage.id);
      detailEl.append(el('div', { class: 'wb-rate', style: { justifyContent: 'flex-end' } },
        el('span', { class: 'wb-toolbar-sub', style: { marginRight: '4px' }, text: '这张怎么样' }),
        el('button', {
          class: `btn btn-sm${r > 0 ? ' is-up' : ''}`, type: 'button', title: '出图不错（点赞）',
          onClick: () => rateImage(item, gen, curImage, 1),
        }, icon('thumbsUp', 14), el('span', { text: '赞' })),
        el('button', {
          class: `btn btn-sm${r < 0 ? ' is-down' : ''}`, type: 'button', title: '这张不行（倒赞）',
          onClick: () => rateImage(item, gen, curImage, -1),
        }, icon('thumbsDown', 14), el('span', { text: '踩' }))));
    }

    detailEl.append(
      el('div', { class: 'wb-detail-row' }, el('span', { text: '参考图' }),
        el('b', { text: item.refTitle || '未命名', title: item.refTitle || '' })),
      el('div', { class: 'wb-detail-row' }, el('span', { text: '状态' }),
        el('b', { text: (STAGE_META[item.stage] || {}).text || item.stage })),
      el('div', { class: 'wb-detail-row' }, el('span', { text: '轮次' }),
        el('b', { text: viewingOriginal ? '原图' : round ? `第 ${round} 轮` : '—' })),
      el('div', { class: 'wb-detail-row' }, el('span', { text: '图片' }),
        el('b', { text: viewingOriginal ? '参考原图' : imgs.length > 1 ? `${curImgIdx + 1} / ${imgs.length} 张` : imgs.length ? '1 / 1 张' : '—' })),
      el('div', { class: 'wb-detail-row' }, el('span', { text: '模型' }),
        el('b', { text: viewingOriginal ? '—' : gen?.model || '—' })),
      el('div', { class: 'wb-detail-row' }, el('span', { text: '耗时' }),
        el('b', { text: viewingOriginal ? '—' : gen?.durationMs ? fmt.duration(gen.durationMs) : '—' })),
    );

    // 提示词特殊标记（后端写在 item.promptNote.specialMarkers）
    const markers = item.promptNote?.specialMarkers || [];
    if (markers.length) {
      detailEl.append(el('div', { class: 'wb-detail-row' }, el('span', { text: '特殊标记' }),
        el('div', { class: 'wb-marks' }, markers.map((m) => el('span', { class: 'wb-mark', text: String(m) })))));
    }

    // 本轮实际喂给模型的输入图（generation.meta.actualInputs）
    const actualInputs = gen?.meta?.actualInputs || [];
    if (!viewingOriginal && actualInputs.length) {
      detailEl.append(
        el('div', { class: 'wb-col-title', style: { marginTop: '4px' }, text: `输入图 · ${actualInputs.length}` }),
        el('div', { class: 'wb-snapshot' },
          el('div', { class: 'wb-snap-list' },
            actualInputs.map((a) => snapshotRow(a)))),
      );
    }

    // 历史轮次（含「原图」一项，方便对照参考图）
    const history = item.history || (gen ? [gen] : []);
    if (history.length) {
      detailEl.append(el('div', { class: 'wb-col-title', style: { marginTop: '4px' }, text: '历史轮次' }));
      const tl = el('div', { class: 'wb-timeline' });

      // 原图：始终排在最前，用真实参考图对照成片有没有跑偏
      tl.append(el('div', {
        class: `wb-round${viewingOriginal ? ' is-active' : ''}`,
        onClick: () => {
          state.viewRound[item.id] = '__original__';
          renderGrid();
          renderDetail();
        },
      },
        el('span', { class: 'wb-round-dot', style: { background: '#94a3b8' } }),
        el('div', { class: 'wb-round-main' },
          el('div', { text: '原图' }),
          el('div', { class: 'wb-round-sub', text: `${item.refTitle || '参考图'} · 替换前的底图` })),
        item.refUrl
          ? el('img', {
              src: item.refUrl,
              alt: '原图',
              style: { width: '34px', height: '34px', borderRadius: '4px', objectFit: 'cover', cursor: 'zoom-in' },
              onClick: (e) => {
                e.stopPropagation();
                lightbox([{ url: item.refUrl, title: item.refTitle || '原图' }], 0);
              },
            })
          : null,
      ));

      for (const g of history) {
        const dot = g.status === 'done' ? 'done' : g.status === 'failed' ? 'failed' : g.status === 'running' ? 'running' : '';
        tl.append(el('div', {
          class: `wb-round${gen && g.id === gen.id ? ' is-active' : ''}`,
          onClick: () => {
            state.viewRound[item.id] = g.id;
            renderGrid();
            renderDetail();
          },
        },
          el('span', { class: `wb-round-dot ${dot}` }),
          el('div', { class: 'wb-round-main' },
            el('div', { text: `第 ${g.round} 轮 · ${g.kind === 'fix' ? '返修' : '生成'}` }),
            el('div', { class: 'wb-round-sub', text: `${GEN_STATUS[g.status] || g.status} · ${g.images?.length || 0} 张${g.durationMs ? ` · ${fmt.duration(g.durationMs)}` : ''}` })),
          g.images?.length ? el('span', { class: 'badge', text: `${g.images.length}P` }) : null,
        ));
      }
      detailEl.append(tl);
    }

    // 框选记录
    const regions = (gen?.regions || []).filter((r) => r.issue);
    if (regions.length) {
      detailEl.append(el('div', { class: 'wb-col-title', style: { marginTop: '4px' }, text: `框选记录 · ${regions.length}` }));
      for (const [i, r] of regions.entries()) {
        detailEl.append(el('div', { class: 'wb-round' },
          el('span', { class: 'badge', text: `${i + 1}` }),
          el('div', { class: 'wb-round-main' },
            el('div', { style: { fontSize: '12px', color: '#1f2937', whiteSpace: 'normal' }, text: r.issue }),
            el('div', { class: 'wb-round-sub', text: r.status === 'resolved' ? '已修复' : r.status === 'analyzed' ? '已分析' : '待处理' })),
        ));
      }
    }

    // 提示词全文
    detailEl.append(el('div', { class: 'wb-col-title', style: { marginTop: '4px' }, text: '提示词' }));
    const promptBox = el('div', { class: 'wb-prompt', style: { maxHeight: '200px' } });
    promptBox.textContent = gen?.prompt || item.prompt || '（空）';
    detailEl.append(promptBox);

    if (imgs.length) {
      detailEl.append(el('div', { style: { display: 'flex', gap: '6px', marginTop: '4px' } },
        el('button', {
          class: 'btn btn-primary btn-sm', type: 'button', style: { flex: '1' },
          onClick: () => openAnnotate(item, gen),
        }, icon('maximize', 14), el('span', { text: '框选返修' })),
        el('button', {
          class: 'btn btn-sm', type: 'button',
          onClick: () => openProjectLightbox(item, gen, curImgIdx),
        }, icon('eye', 14), el('span', { text: '看大图' })),
      ));
    }
  }

  function renderAll() {
    renderProjects();
    renderToolbar();
    renderGrid();
    renderDetail();
  }

  /* ================================================================ */
  /* 业务动作                                                          */
  /* ================================================================ */

  function selectedIds() {
    const set = state.selectedItems;
    if (set && set.size) return [...set];
    return [];
  }

  async function withBusy(ids, fn) {
    ids.forEach((id) => state.busy.add(id));
    renderGrid();
    try {
      await fn();
    } finally {
      ids.forEach((id) => state.busy.delete(id));
      if (!state.destroyed) {
        renderGrid();
        renderToolbar();
      }
    }
  }

  /* ---------- 新建项目 ---------- */

  /* ---------- 项目颜色版本多选 ---------- */

  /**
   * 颜色版本多选控件。
   *
   * 语义（按 lead 要求）：
   * - 选中顺序有意义：**首个选中的是「单鞋主色」**，后续依次为辅助色；
   * - 提交给后端是 `colorVersions: string[]`（**颜色名称**数组，不是 id），顺序即优先级。
   *
   * 数据来源：`GET /api/skus/:id` → `sku.colorVersions: [{id,name,swatch,sort}]`。
   * 换绑产品时若已选颜色不在新 SKU 里，自动剔除，避免脏值。
   *
   * @param {{ value?: string[], skuId?: string }} opts
   * @returns {{ el: HTMLElement, getValue: () => string[], setSku: (skuId:string)=>void, setValue:(v:string[])=>void }}
   */
  function createColorVersionPicker({ value = [], skuId = '' } = {}) {
    /** @type {string[]} 已选颜色名称，下标 0 = 单鞋主色 */
    let selected = (Array.isArray(value) ? value : []).filter(Boolean).slice();
    /** @type {Array<{id:string,name:string,swatch?:string}>} 当前 SKU 可选颜色 */
    let options = [];
    let currentSkuId = skuId || '';
    let loading = false;

    const chipsEl = el('div', { class: 'wb-cv-chips' });
    const summaryEl = el('div', { class: 'wb-cv-selected' });
    const hintEl = el('div', { class: 'wb-cv-hint' });

    const root = el('div', { class: 'wb-cv' },
      el('div', { class: 'wb-cv-head' },
        el('span', { class: 'wb-cv-title', text: '颜色版本' }),
        hintEl),
      chipsEl,
      summaryEl,
    );

    function paint() {
      chipsEl.replaceChildren();
      summaryEl.replaceChildren();

      if (!currentSkuId) {
        chipsEl.append(el('span', { class: 'wb-cv-empty', text: '先绑定产品，才能选择颜色版本' }));
        hintEl.textContent = '';
        return;
      }
      if (loading) {
        chipsEl.append(el('span', { class: 'wb-cv-empty', text: '读取颜色版本…' }));
        return;
      }
      if (!options.length) {
        chipsEl.append(el('span', { class: 'wb-cv-empty', text: '该产品还没维护颜色版本（可在 SKU 管理里添加）' }));
        hintEl.textContent = '';
        return;
      }

      hintEl.replaceChildren();
      hintEl.append(
        document.createTextNode('按点选顺序生效，'),
        el('b', { text: '第一个是单鞋主色' }),
      );

      for (const opt of options) {
        const order = selected.indexOf(opt.name);
        const on = order >= 0;
        const chip = el('button', {
          type: 'button',
          class: `wb-cv-chip${on ? ' is-on' : ''}${on && order === 0 ? ' is-primary' : ''}`,
          title: on ? `第 ${order + 1} 位${order === 0 ? '（单鞋主色）' : ''}，再点取消` : '点击按顺序加入',
          onClick: () => {
            const i = selected.indexOf(opt.name);
            if (i >= 0) selected.splice(i, 1);
            else selected.push(opt.name);
            paint();
          },
        },
          on ? el('span', { class: 'wb-cv-order', text: String(order + 1) }) : null,
          opt.swatch ? el('span', { class: 'wb-cv-sw', style: { background: opt.swatch } }) : null,
          el('span', { text: opt.name }),
          on && order === 0 ? el('span', { class: 'wb-cv-tag', text: '主色' }) : null,
        );
        chipsEl.append(chip);
      }

      // 已选顺序摘要（让「顺序」这件事一眼可见）
      if (!selected.length) {
        summaryEl.append(el('span', { class: 'wb-cv-empty', text: '未选颜色：将按「仅单鞋」处理' }));
      } else {
        summaryEl.append(el('span', { text: '生效顺序：' }));
        selected.forEach((name, i) => {
          summaryEl.append(el('span', { class: 'wb-cv-sq', text: i === 0 ? `${name}（主色）` : `${i + 1}. ${name}` }));
        });
      }
    }

    async function loadOptions() {
      if (!currentSkuId) {
        options = [];
        selected = [];
        paint();
        return;
      }
      loading = true;
      paint();
      try {
        const r = await api.get(`/api/skus/${currentSkuId}`);
        options = Array.isArray(r.sku?.colorVersions) ? r.sku.colorVersions : [];
        // 收敛：已选颜色若不在当前 SKU 里，剔除（换绑产品后的脏值）
        const names = new Set(options.map((o) => o.name));
        selected = selected.filter((n) => names.has(n));
      } catch (err) {
        options = [];
        toast(`颜色版本读取失败：${err.message}`, 'danger');
      } finally {
        loading = false;
        paint();
      }
    }

    paint();
    if (currentSkuId) loadOptions();

    return {
      el: root,
      getValue: () => selected.slice(),
      setValue: (v) => { selected = (Array.isArray(v) ? v : []).filter(Boolean).slice(); paint(); },
      setSku: (id) => {
        const next = id || '';
        if (next === currentSkuId) return;
        currentSkuId = next;
        // 换产品：清空已选，按新产品重新加载
        selected = [];
        loadOptions();
      },
    };
  }

  async function openNewProject() {
    const nameInput = el('input', { class: 'input', placeholder: '例如：2026 春季 · 跑鞋替换批次', autofocus: true });

    // 颜色多选控件要先于 skuPicker 声明，供 onChange 引用
    const colorPicker = createColorVersionPicker({ value: [], skuId: '' });

    // 带缩略图 + 搜索的产品选择器，比纯文字下拉直观
    const skuPicker = createSkuPicker({
      value: '',
      label: '',
      onChange: (id) => colorPicker.setSku(id || ''),
    });
    const noteInput = el('textarea', { class: 'input', rows: 2, placeholder: '备注（可选）' });

    // 归类文件夹：默认选中当前所在文件夹
    const folderSelect = el('select', { class: 'input' },
      el('option', { value: '', text: '（不归类）' }),
      home.folders.map((f) => el('option', {
        value: f.id,
        text: f.name,
        selected: home.activeFolder === f.id,
      })),
    );
    const hint = el('div', { class: 'wb-toolbar-sub' });

    const body = el('div', { style: { display: 'flex', flexDirection: 'column', gap: '12px' } },
      field('项目名称', nameInput),
      field('绑定产品', skuPicker.el),
      // 颜色版本紧跟产品，换产品时自动重载并清空
      el('div', {},
        el('div', { style: { fontSize: '12px', color: '#6b7280', marginBottom: '6px' }, text: '颜色版本（可多选）' }),
        colorPicker.el),
      field('归类到文件夹', folderSelect),
      field('备注', noteInput),
      hint,
    );

    const m = modal({ title: '新建项目', content: body, width: 560 });

    const submit = async () => {
      const name = nameInput.value.trim();
      if (!name) {
        hint.textContent = '请填写项目名称';
        hint.style.color = '#dc2626';
        nameInput.focus();
        return;
      }
      try {
        const r = await api.post('/api/projects', {
          name,
          skuId: skuPicker.getValue() || null,
          folderId: folderSelect.value || null,
          note: noteInput.value.trim(),
          // 颜色名称数组，顺序即优先级，首个为单鞋主色
          colorVersions: colorPicker.getValue(),
        });
        m.close();
        toast('项目已创建', 'success');
        await loadProjects();
        const id = r.project.id;
        state.selectedItems = new Set();
        if (ctx.navigate) ctx.navigate(`#/workbench?project=${id}`);
        else location.hash = `#/workbench?project=${id}`;
        showProject();
        await loadProject(id);
      } catch (err) {
        hint.textContent = `创建失败：${err.message}`;
        hint.style.color = '#dc2626';
      }
    };

    m.setFooter(el('div', { style: { display: 'flex', gap: '8px', justifyContent: 'flex-end', width: '100%' } },
      el('button', { class: 'btn', type: 'button', onClick: () => m.close() }, '取消'),
      el('button', { class: 'btn btn-primary', type: 'button', onClick: submit }, '创建')));

    nameInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') submit();
    });
  }

  function field(label, control) {
    return el('label', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
      el('span', { style: { fontSize: '12px', color: '#6b7280' }, text: label }),
      control);
  }

  /* ---------- 选参考图 ---------- */

  async function openPicker() {
    if (!state.project) {
      toast('请先选择项目', 'warn');
      return;
    }
    let sets = [];
    try {
      const r = await api.get('/api/ref-sets');
      sets = r.items || [];
    } catch (err) {
      toast(`参考图库加载失败：${err.message}`, 'danger');
      return;
    }
    if (!sets.length) {
      toast('参考图库还是空的，先去「参考图库」建套上传', 'warn');
      return;
    }

    const picked = new Set();      // ref_image_id
    const pickedInfo = new Map();  // id -> {setId,title}
    let activeSetId = sets[0].id;
    let activeSet = null;

    const setsEl = el('div', { class: 'wb-picker-sets' });
    const imgsEl = el('div', { class: 'wb-picker-imgs' });
    const counter = el('span', { class: 'wb-toolbar-sub' });

    const refreshCounter = () => {
      counter.textContent = `已选 ${picked.size} 张`;
    };

    function renderSets() {
      setsEl.replaceChildren();
      for (const s of sets) {
        setsEl.append(el('div', {
          class: `wb-picker-set${s.id === activeSetId ? ' is-active' : ''}`,
          onClick: () => {
            activeSetId = s.id;
            renderSets();
            loadSet(s.id);
          },
        },
          el('div', { style: { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, text: s.name }),
          el('span', { text: `${s.imageCount ?? ''}` })));
      }
    }

    async function loadSet(setId) {
      imgsEl.replaceChildren(skeleton(2));
      try {
        const r = await api.get(`/api/ref-sets/${setId}`);
        activeSet = r.set;
        renderImages();
      } catch (err) {
        imgsEl.replaceChildren(emptyState({ icon: 'alert', title: '加载失败', desc: err.message }));
      }
    }

    function renderImages() {
      imgsEl.replaceChildren();
      const imgs = activeSet?.images || [];
      if (!imgs.length) {
        imgsEl.append(emptyState({ icon: 'image', title: '这套还没有图片' }));
        return;
      }
      const allOn = imgs.every((im) => picked.has(im.id));
      const head = el('div', { style: { display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '10px' } },
        el('button', {
          class: 'btn btn-sm', type: 'button',
          onClick: () => {
            if (allOn) imgs.forEach((im) => { picked.delete(im.id); pickedInfo.delete(im.id); });
            else imgs.forEach((im) => { picked.add(im.id); pickedInfo.set(im.id, { setId: activeSet.id, title: im.title }); });
            renderImages();
            refreshCounter();
          },
        }, el('span', { text: allOn ? '取消整选这一套' : `整选这一套（${imgs.length}）` })),
        el('span', { class: 'wb-toolbar-sub', text: activeSet.name }));

      const grid = el('div', { class: 'wb-picker-grid' },
        imgs.map((im) => el('div', {
          class: `wb-pick${picked.has(im.id) ? ' is-on' : ''}`,
          title: im.title || '',
          onClick: () => {
            if (picked.has(im.id)) { picked.delete(im.id); pickedInfo.delete(im.id); }
            else { picked.add(im.id); pickedInfo.set(im.id, { setId: activeSet.id, title: im.title }); }
            renderImages();
            refreshCounter();
          },
        },
          el('img', { src: im.url, alt: im.title || '', loading: 'lazy' }),
          el('div', { class: 'wb-pick-check', text: '✓' }),
          el('div', { class: 'wb-pick-cap', text: im.title || '' }))));

      imgsEl.append(head, grid);
    }

    renderSets();
    refreshCounter();
    loadSet(activeSetId);

    const body = el('div', {},
      el('div', { class: 'wb-picker' }, setsEl, imgsEl),
      el('div', { style: { marginTop: '10px', fontSize: '12px', color: '#6b7280' }, text: '可以整选一套，也可以进套里只挑几张。已加入项目的图会自动跳过。' }));

    const m = modal({ title: '添加参考图到项目', content: body, width: 860 });

    m.setFooter(el('div', { style: { display: 'flex', gap: '8px', alignItems: 'center', width: '100%' } },
      counter,
      el('div', { style: { flex: '1' } }),
      el('button', { class: 'btn', type: 'button', onClick: () => m.close() }, '取消'),
      el('button', {
        class: 'btn btn-primary', type: 'button',
        onClick: async () => {
          if (!picked.size) {
            toast('至少选一张', 'warn');
            return;
          }
          try {
            const r = await api.post(`/api/projects/${state.projectId}/items`, { imageIds: [...picked] });
            toast(`已加入 ${r.items.length} 张${picked.size !== r.items.length ? '（重复的已跳过）' : ''}`, 'success');
            m.close();
            await loadProject(state.projectId);
            await loadProjects();
          } catch (err) {
            toast(`加入失败：${err.message}`, 'danger');
          }
        },
      }, el('span', { text: '加入项目' }))));
  }

  /* ---------- 写提示词 ---------- */

  async function writePrompt(ids) {
    if (!ids.length) return;
    await withBusy(ids, async () => {
      try {
        const r = await api.post(`/api/projects/${state.projectId}/prompt`, { itemIds: ids });
        if (!r.queued) toast('这些图已在编写中', 'warn');
        else toast(`已提交 ${r.queued} 张，后台正在写提示词`, 'success');
        ids.forEach((id) => {
          const it = state.items.find((x) => x.id === id);
          if (it) it.promptStatus = 'queued';
        });
      } catch (err) {
        toast(`提交失败：${err.message}`, 'danger');
      }
    });
    scheduleRefresh(600);
  }

  async function batchPrompt() {
    const ids = selectedIds().length ? selectedIds() : state.items.map((i) => i.id);
    if (!ids.length) return;
    if (ids.length > 1) {
      const ok = await confirmDialog({
        title: '批量写提示词',
        message: `将对 ${ids.length} 张图并发调用后台 agent 编写提示词，已完成的会被覆盖。继续？`,
        confirmText: '开始编写',
      });
      if (!ok) return;
    }
    await writePrompt(ids);
  }

  /* ---------- 生成 ---------- */

  async function confirmAndGenerate(item) {
    await withBusy([item.id], async () => {
      try {
        await api.patch(`/api/project-items/${item.id}`, { confirmed: true });
      } catch (err) {
        toast(`确认失败：${err.message}`, 'danger');
        return;
      }
    });
    await generateItems([item.id]);
  }

  async function generateItems(ids) {
    if (!ids.length) return;
    await withBusy(ids, async () => {
      try {
        const r = await api.post(`/api/projects/${state.projectId}/generate`, { itemIds: ids });
        if (!r.queued) toast('没有可生成的图（提示词为空？）', 'warn');
        else toast(`已提交 ${r.queued} 张到生图队列`, 'success');
        ids.forEach((id) => {
          const it = state.items.find((x) => x.id === id);
          if (it) it.stage = 'queued';
        });
      } catch (err) {
        toast(`提交失败：${err.message}`, 'danger');
      }
    });
    scheduleRefresh(600);
  }

  async function batchGenerate() {
    let ids = selectedIds();
    if (!ids.length) {
      ids = state.items.filter((i) => i.prompt.trim() && i.stage !== 'queued' && i.stage !== 'generating' && i.stage !== 'fixing').map((i) => i.id);
    }
    if (!ids.length) {
      toast('没有可生成的图：先写提示词', 'warn');
      return;
    }
    const ok = await confirmDialog({
      title: '批量生成',
      message: `将把 ${ids.length} 张图加入生图队列并发处理。继续？`,
      confirmText: '开始生成',
    });
    if (!ok) return;
    await generateItems(ids);
  }

  /* ---------- 预览评分（点赞 / 倒赞） ---------- */

  /**
   * 评分状态本地缓存：generationId:imageId -> 1 | -1
   *
   * 后端 `POST /api/generations/:id/images/:imageId/rating` body `{rating: 1 | -1 | 0}`，
   * 0 表示取消。列表接口 `GET /api/outputs` 才有聚合评分，单张 generation 上不回传当前用户评分，
   * 所以这里以「本次会话内点过的」为准做高亮，刷新后回落到未选中（不影响后端数据）。
   */
  const ratingCache = new Map();
  const ratingKey = (genId, imgId) => `${genId}:${imgId}`;

  /** 取当前用户对该图的最新评分；接口回传为空时用本地乐观缓存。 */
  function imgRatingOf(gen, imageId) {
    if (!gen || !imageId) return 0;
    const image = (gen.images || []).find((x) => x.id === imageId);
    return Number(image?.rating ?? ratingCache.get(ratingKey(gen.id, imageId)) ?? 0) || 0;
  }

  /**
   * 给某张图打分。rating 传 1 或 -1；再点同一个即取消（传 0）。
   * 乐观更新 UI，失败回滚并 toast。
   */
  async function rateImage(item, gen, image, rating) {
    if (!gen || !image?.id) return;
    const key = ratingKey(gen.id, image.id);
    const prev = ratingCache.get(key) || 0;
    const next = prev === rating ? 0 : rating;

    // 乐观更新
    if (next === 0) ratingCache.delete(key);
    else ratingCache.set(key, next);
    renderGrid();
    if (state.selectedId === item.id) renderDetail();

    try {
      await api.post(`/api/generations/${gen.id}/images/${image.id}/rating`, { rating: next });
      image.rating = next;
      if (next === 1) toast('已点赞', 'success');
      else if (next === -1) toast('已标记为不满意', 'info');
    } catch (err) {
      // 回滚
      if (prev === 0) ratingCache.delete(key);
      else ratingCache.set(key, prev);
      renderGrid();
      if (state.selectedId === item.id) renderDetail();
      toast(`评分失败：${err.message}`, 'danger');
    }
  }

  async function approve(item, gen) {
    if (!gen) return;
    try {
      await api.post(`/api/generations/${gen.id}/select`);
      item.stage = 'approved';
      toast('已定稿', 'success');
      renderGrid();
      renderDetail();
      await loadProjects();
    } catch (err) {
      toast(`定稿失败：${err.message}`, 'danger');
    }
  }

  async function exportZip() {
    if (!state.projectId) return;
    try {
      toast('正在打包…', 'info');
      const blob = await api.getBlob(`/api/export/project/${state.projectId}`);
      const name = `${(state.project?.skuCode || state.project?.name || 'project').replace(/[\\/:*?"<>|]/g, '_')}-${new Date().toISOString().slice(0, 10)}.zip`;
      download(blob, name);
      toast('导出完成', 'success');
    } catch (err) {
      toast(`导出失败：${err.message}`, 'danger');
    }
  }

  /* ================================================================ */
  /* 框选返修（核心交互）                                              */
  /* ================================================================ */

  /**
   * 坐标换算说明
   * -------------
   * .wb-frame 是 shrink-wrap 容器，只包裹 <img> 本身（img 用 max-width/max-height 做 contain，
   * 元素盒子就等于实际绘制区域，不存在 letterbox 留白落在 frame 内部）。
   * 因此：nx = (clientX - rect.left) / rect.width，ny = (clientY - rect.top) / rect.height，
   * 得到的 nx/ny ∈ [0,1] 就是图片坐标，与图片真实像素无关，任何尺寸都成立。
   * 反向绘制时：px = nx * canvasCssWidth，py = ny * canvasCssHeight。
   */
  function openAnnotate(item, gen) {
    if (!gen || !gen.images?.length) {
      toast('还没有可返修的图', 'warn');
      return;
    }
    const imgIndex = 0;
    const imgUrl = gen.images[imgIndex].url;

    let rects = (gen.regions || [])
      .filter((r) => r.issue)
      .map((r, i) => ({ key: `old-${r.id}`, id: r.id, x: r.x, y: r.y, w: r.w, h: r.h, issue: r.issue, reference: r.reference || null, saved: true, no: i + 1 }));
    let nextNo = rects.length + 1;
    let drawing = null;
    let dragMode = null; // {type:'new'|'move'|'resize', key, sx, sy, orig}

    /* 标注模式：rect = 框选；brush = 画笔涂改 */
    let tool = 'rect';
    let brushSize = 18;          // 画笔粗细，按图片宽度的百分比换算
    let currentStroke = null;    // 正在画的笔画
    let strokes = [];            // 已完成的笔画 [{key, points:[{x,y}], issue, saved, no, color}]

    const overlay = el('div', { class: 'wb-annot' });
    const canvas = el('canvas', { class: 'wb-canvas' });
    const img = el('img', { src: imgUrl, alt: '' });
    const frame = el('div', { class: 'wb-frame' }, img, canvas);
    const stage = el('div', { class: 'wb-annot-stage' }, frame);

    const countBadge = el('span', { class: 'badge', text: '' });
    const hintEl = el('div', { class: 'wb-annot-hint', text: '在图上按住拖动即可框选问题区域，松开后填写问题描述' });
    const listEl = el('div', { class: 'wb-annot-list' });

    const submitBtn = el('button', { class: 'btn btn-primary', type: 'button', disabled: true },
      icon('check', 15), el('span', { text: '提交返修' }));
    const regenBtn = el('button', { class: 'btn', type: 'button' },
      icon('refresh', 15), el('span', { text: '整体重新生成' }));

    /* ---- 工具切换 ---- */
    const toolRectBtn = el('button', { class: 'is-on', type: 'button', title: '框选：拖出矩形标记问题区域' },
      icon('columns', 13), el('span', { text: '框选' }));
    const toolBrushBtn = el('button', { type: 'button', title: '画笔：直接涂抹要修改的地方' },
      icon('edit', 13), el('span', { text: '画笔' }));
    const brushSizeWrap = el('div', { class: 'wb-brush-size', style: { display: 'none' } },
      el('span', { text: '粗细' }),
      el('input', {
        type: 'range', min: '6', max: '80', value: String(brushSize),
        onInput: (e) => { brushSize = Number(e.target.value); },
      }));
    const brushColorWrap = el('div', { class: 'wb-brush-size', style: { display: 'none' } },
      el('span', { text: '颜色' }));
    let brushColor = 'rgba(239,68,68,.55)';
    const BRUSH_COLORS = ['rgba(239,68,68,.55)', 'rgba(37,99,235,.55)', 'rgba(250,204,21,.6)'];
    for (const c of BRUSH_COLORS) {
      const dot = el('button', {
        type: 'button',
        title: c,
        style: {
          width: '18px', height: '18px', borderRadius: '50%', border: '2px solid #374151',
          background: c, cursor: 'pointer', padding: '0',
        },
        onClick: () => {
          brushColor = c;
          [...brushColorWrap.querySelectorAll('button')].forEach((b) => {
            b.style.borderColor = b.title === c ? '#fff' : '#374151';
          });
        },
      });
      brushColorWrap.append(dot);
    }

    function setTool(next) {
      tool = next;
      toolRectBtn.classList.toggle('is-on', next === 'rect');
      toolBrushBtn.classList.toggle('is-on', next === 'brush');
      brushSizeWrap.style.display = next === 'brush' ? '' : 'none';
      brushColorWrap.style.display = next === 'brush' ? '' : 'none';
      canvas.style.cursor = next === 'brush' ? 'crosshair' : 'crosshair';
      hintEl.textContent = next === 'brush'
        ? '按住左键在图上涂抹要修改的位置，松开后填写说明'
        : '在图上按住拖动即可框选问题区域，松开后填写问题描述';
    }
    toolRectBtn.addEventListener('click', () => setTool('rect'));
    toolBrushBtn.addEventListener('click', () => setTool('brush'));

    const bar = el('div', { class: 'wb-annot-bar' },
      el('div', { class: 'wb-annot-title', text: `${item.refTitle || '生成图'} · 第 ${gen.round} 轮` }),
      countBadge,
      el('div', { class: 'wb-tool-group' }, toolRectBtn, toolBrushBtn),
      brushSizeWrap,
      brushColorWrap,
      hintEl,
      el('div', { style: { flex: '1' } }),
      el('button', {
        class: 'btn btn-sm', type: 'button',
        onClick: () => {
          // 撤销：优先撤销最后生成的标注（框或笔画）
          const lastRect = [...rects].reverse().find((r) => !r.saved);
          const lastStroke = [...strokes].reverse().find((s) => !s.saved);
          if (lastStroke && (!lastRect || strokes.indexOf(lastStroke) > rects.indexOf(lastRect))) {
            strokes = strokes.filter((s) => s !== lastStroke);
          } else if (lastRect) {
            rects = rects.filter((r) => r !== lastRect);
            nextNo = Math.max(1, nextNo - 1);
          } else if (!lastStroke) {
            return;
          }
          renderAll2();
        },
      }, icon('refresh', 14), el('span', { text: '撤销' })),
      el('button', {
        class: 'btn btn-sm', type: 'button',
        onClick: async () => {
          const n = rects.filter((r) => !r.saved).length + strokes.filter((s) => !s.saved).length;
          if (!n) return;
          const ok = await confirmDialog({ title: '清空标注', message: `将清空 ${n} 个未提交的标注`, confirmText: '清空', danger: true });
          if (!ok) return;
          rects = rects.filter((r) => r.saved);
          strokes = strokes.filter((s) => s.saved);
          nextNo = rects.length + 1;
          renderAll2();
        },
      }, icon('trash', 14), el('span', { text: '清空' })),
      regenBtn,
      submitBtn,
      el('button', {
        class: 'btn btn-sm', type: 'button',
        onClick: () => close(),
      }, icon('close', 14), el('span', { text: '关闭' })),
    );

    const side = el('div', { class: 'wb-annot-side' },
      el('div', { style: { color: '#e5e7eb', fontSize: '13px', fontWeight: '600' }, text: '问题区域' }),
      listEl,
    );

    overlay.append(bar, el('div', { style: { display: 'flex', flex: '1', minHeight: 0 } }, stage, side));
    document.body.appendChild(overlay);

    function close() {
      overlay.remove();
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onResize);
    }

    function onKey(e) {
      if (e.key === 'Escape') close();
    }
    function onResize() {
      fit();
    }
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', onResize);

    /* -------- canvas 尺寸与重绘 -------- */

    function fit() {
      const r = frame.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      if (!r.width || !r.height) return;
      canvas.width = Math.round(r.width * dpr);
      canvas.height = Math.round(r.height * dpr);
      ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);
      redraw();
    }

    const ctx2d = canvas.getContext('2d');

    /** 画一条笔画（点坐标都是 0-1 相对值） */
    function paintStroke(stroke, W, H) {
      const pts = stroke.points;
      if (!pts || pts.length < 2) return;
      ctx2d.save();
      ctx2d.strokeStyle = stroke.saved ? 'rgba(250,204,21,.55)' : stroke.color || 'rgba(239,68,68,.55)';
      ctx2d.lineWidth = Math.max(2, (brushSize / 100) * W);
      ctx2d.lineCap = 'round';
      ctx2d.lineJoin = 'round';
      ctx2d.beginPath();
      ctx2d.moveTo(pts[0].x * W, pts[0].y * H);
      for (let i = 1; i < pts.length; i++) ctx2d.lineTo(pts[i].x * W, pts[i].y * H);
      ctx2d.stroke();

      // 序号角标画在笔画起点
      const label = String(stroke.no);
      ctx2d.font = 'bold 12px -apple-system, "Segoe UI", sans-serif';
      const tw = ctx2d.measureText(label).width + 12;
      const bx = pts[0].x * W;
      const by = pts[0].y * H;
      ctx2d.fillStyle = stroke.saved ? '#facc15' : '#ef4444';
      ctx2d.fillRect(bx, Math.max(0, by - 20), tw, 20);
      ctx2d.fillStyle = stroke.saved ? '#111827' : '#ffffff';
      ctx2d.fillText(label, bx + 6, Math.max(12, by - 6));
      ctx2d.restore();
    }

    function redraw() {
      const r = frame.getBoundingClientRect();
      const W = r.width;
      const H = r.height;
      ctx2d.clearRect(0, 0, W, H);

      for (const rect of rects) {
        const x = rect.x * W;
        const y = rect.y * H;
        const w = rect.w * W;
        const h = rect.h * H;
        ctx2d.save();
        ctx2d.fillStyle = rect.saved ? 'rgba(202,138,4,.18)' : 'rgba(37,99,235,.16)';
        ctx2d.fillRect(x, y, w, h);
        ctx2d.lineWidth = 2;
        ctx2d.strokeStyle = rect.saved ? '#facc15' : '#2563eb';
        if (!rect.saved) ctx2d.setLineDash([6, 4]);
        ctx2d.strokeRect(x + 1, y + 1, w - 2, h - 2);
        ctx2d.setLineDash([]);

        // 序号角标
        const label = String(rect.no);
        ctx2d.font = 'bold 12px -apple-system, "Segoe UI", sans-serif';
        const tw = ctx2d.measureText(label).width + 12;
        ctx2d.fillStyle = rect.saved ? '#facc15' : '#2563eb';
        ctx2d.fillRect(x, y, tw, 20);
        ctx2d.fillStyle = rect.saved ? '#111827' : '#ffffff';
        ctx2d.fillText(label, x + 6, y + 14);
        ctx2d.restore();
      }

      // 笔画
      for (const s of strokes) paintStroke(s, W, H);
      if (currentStroke) paintStroke(currentStroke, W, H);

      if (drawing) {
        ctx2d.save();
        ctx2d.strokeStyle = '#2563eb';
        ctx2d.lineWidth = 2;
        ctx2d.setLineDash([6, 4]);
        ctx2d.strokeRect(drawing.x * W, drawing.y * H, drawing.w * W, drawing.h * H);
        ctx2d.restore();
      }
    }

    /* -------- 指针交互 -------- */

    function posOf(e) {
      const r = frame.getBoundingClientRect();
      return {
        x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)),
        y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)),
      };
    }

    function hitTest(p) {
      for (let i = rects.length - 1; i >= 0; i--) {
        const r = rects[i];
        if (p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h) return r;
      }
      return null;
    }

    canvas.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      canvas.setPointerCapture(e.pointerId);
      const p = posOf(e);

      // 画笔模式：直接开始记录笔画
      if (tool === 'brush') {
        currentStroke = {
          key: `st-${Date.now()}-${Math.random()}`,
          points: [p],
          issue: '',
          saved: false,
          no: nextNo++,
          color: brushColor,
        };
        dragMode = { type: 'brush' };
        redraw();
        return;
      }

      const hit = hitTest(p);
      if (hit && !hit.saved) {
        // 命中已有未保存框 → 拖动移动
        dragMode = { type: 'move', rect: hit, start: p, orig: { x: hit.x, y: hit.y } };
        canvas.style.cursor = 'grabbing';
        return;
      }
      drawing = { x: p.x, y: p.y, w: 0, h: 0 };
      dragMode = { type: 'new', start: p };
      canvas.style.cursor = 'crosshair';
      redraw();
    });

    canvas.addEventListener('pointermove', (e) => {
      if (!dragMode) {
        const p = posOf(e);
        canvas.style.cursor = tool === 'brush' ? 'crosshair' : hitTest(p) ? 'move' : 'crosshair';
        return;
      }
      const p = posOf(e);
      if (dragMode.type === 'brush') {
        if (currentStroke) {
          currentStroke.points.push(p);
          redraw();
        }
        return;
      }
      if (dragMode.type === 'new') {
        drawing = {
          x: Math.min(dragMode.start.x, p.x),
          y: Math.min(dragMode.start.y, p.y),
          w: Math.abs(p.x - dragMode.start.x),
          h: Math.abs(p.y - dragMode.start.y),
        };
        redraw();
      } else if (dragMode.type === 'move') {
        const rect = dragMode.rect;
        const dx = p.x - dragMode.start.x;
        const dy = p.y - dragMode.start.y;
        rect.x = Math.min(1 - rect.w, Math.max(0, dragMode.orig.x + dx));
        rect.y = Math.min(1 - rect.h, Math.max(0, dragMode.orig.y + dy));
        redraw();
      }
    });

    canvas.addEventListener('pointerup', (e) => {
      if (!dragMode) return;
      const mode = dragMode;
      dragMode = null;
      canvas.style.cursor = 'crosshair';

      // 画笔松开：笔画足够长才保留，并要求填写说明
      if (mode.type === 'brush') {
        const stroke = currentStroke;
        currentStroke = null;
        if (!stroke || stroke.points.length < 2) {
          nextNo = Math.max(1, nextNo - 1);
          redraw();
          return;
        }
        strokes.push(stroke);
        redraw();
        renderList();
        setTimeout(() => openIssuePop(stroke, 'stroke'), 10);
        try { canvas.releasePointerCapture(e.pointerId); } catch {}
        return;
      }

      if (mode.type === 'new') {
        const d = drawing;
        drawing = null;
        if (!d || d.w < 0.012 || d.h < 0.012) {
          redraw();
          return;
        }
        const rect = { key: `new-${Date.now()}-${Math.random()}`, x: d.x, y: d.y, w: d.w, h: d.h, issue: '', saved: false, no: nextNo++ };
        rects.push(rect);
        redraw();
        renderList();
        // 松开即要求填写问题描述
        setTimeout(() => openIssuePop(rect), 10);
      } else {
        redraw();
      }
      try {
        canvas.releasePointerCapture(e.pointerId);
      } catch {}
    });

    canvas.addEventListener('pointercancel', () => {
      dragMode = null;
      drawing = null;
      redraw();
    });

    /* -------- 问题输入浮层（框选 / 画笔共用） -------- */

    function openIssuePop(target, kind = 'rect') {
      document.querySelectorAll('.wb-issue-pop').forEach((n) => n.remove());

      const isStroke = kind === 'stroke';
      const ta = el('textarea', { placeholder: isStroke ? '涂抹的地方要怎么改？例如：这块颜色应改成浅灰' : '这一块哪里不对？例如：鞋头形状偏圆，应为尖头流线型' });
      ta.value = target.issue || '';
      const pop = el('div', { class: 'wb-issue-pop' },
        el('h4', { text: `${isStroke ? '涂抹' : '区域'} ${target.no} 的问题描述` }),
        ta,
        el('div', { class: 'wb-issue-pop-actions' },
          el('button', {
            class: 'btn btn-sm', type: 'button',
            onClick: () => {
              discard();
              pop.remove();
              redraw();
              renderList();
            },
          }, el('span', { text: '取消' })),
          el('button', {
            class: 'btn btn-sm btn-primary', type: 'button',
            onClick: () => save(),
          }, el('span', { text: '保存' }))));

      function discard() {
        if (isStroke) strokes = strokes.filter((s) => s !== target);
        else rects = rects.filter((r) => r !== target);
      }

      function save() {
        const v = ta.value.trim();
        if (!v) {
          toast(`必须填写问题描述才能保存这个${isStroke ? '涂抹区' : '框'}`, 'warn');
          ta.focus();
          return;
        }
        target.issue = v;
        pop.remove();
        redraw();
        renderList();
      }

      ta.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) save();
        if (e.key === 'Escape') {
          discard();
          pop.remove();
          redraw();
          renderList();
        }
      });

      document.body.appendChild(pop);

      // 定位到标注附近（优先上方，放不下则下方）
      const fr = frame.getBoundingClientRect();
      let cx;
      let cy;
      let anchorBottom;
      if (isStroke) {
        const p0 = target.points[0] || { x: 0.5, y: 0.5 };
        cx = fr.left + p0.x * fr.width;
        cy = fr.top + p0.y * fr.height;
        anchorBottom = cy + 20;
      } else {
        cx = fr.left + (target.x + target.w / 2) * fr.width;
        cy = fr.top + target.y * fr.height;
        anchorBottom = fr.top + (target.y + target.h) * fr.height + 12;
      }
      const pw = 280;
      const ph = pop.offsetHeight || 180;
      let left = cx - pw / 2;
      left = Math.max(12, Math.min(window.innerWidth - pw - 12, left));
      let top = cy - ph - 12;
      if (top < 12) top = Math.min(window.innerHeight - ph - 12, anchorBottom);
      pop.style.left = `${left}px`;
      pop.style.top = `${Math.max(12, top)}px`;
      ta.focus();
    }

    /* -------- 右侧列表（框选 + 画笔统一列出） -------- */

    function annotItem({ no, issue, saved, onIssue, onDelete, badgeText, subText, color, reference, onReference, onClearReference }) {
      const ta = el('textarea', { placeholder: '问题描述' });
      ta.value = issue || '';
      ta.addEventListener('input', () => onIssue(ta.value));
      ta.addEventListener('blur', () => {
        if (!ta.value.trim()) {
          toast('问题描述不能为空', 'warn');
          ta.focus();
        }
      });
      const refRow = el('div', { class: 'wb-region-ref' });
      if (reference?.url) {
        refRow.append(el('div', { class: 'wb-region-ref-chip', title: reference.title || '返修参考图' },
          el('img', { src: reference.url, alt: '', onError: (e) => { e.target.src = BROKEN_IMG; } }),
          el('span', { text: reference.title || '参考图' }),
          el('button', { type: 'button', title: '清除参考图', onClick: onClearReference }, '×')));
      } else {
        refRow.append(el('span', { class: 'wb-region-noref', text: '未附加参考图' }));
      }
      if (onReference) {
        refRow.append(el('button', { class: 'btn-ref', type: 'button', onClick: onReference }, icon('image', 12), reference?.url ? '更换参考图' : '选参考图'));
      }
      return el('div', { class: 'wb-annot-item' },
        el('div', { class: 'wb-annot-item-head' },
          el('span', { class: 'wb-annot-no', text: String(no) }),
          color ? el('span', { class: 'wb-swatch', style: { background: color } }) : null,
          el('span', { style: { fontSize: '11px', color: '#9ca3af' }, text: saved ? '已提交' : '未提交' }),
          el('button', {
            class: 'btn btn-sm', type: 'button',
            style: { height: '22px', padding: '0 6px', marginLeft: 'auto' },
            disabled: saved,
            onClick: onDelete,
          }, icon('trash', 12))),
        ta,
        el('div', { style: { fontSize: '11px', color: '#6b7280' }, text: subText || badgeText || '' }),
        refRow,
      );
    }

    async function chooseRegionReference(target) {
      try {
        if (!target.id) {
          if (!String(target.issue || '').trim()) { toast('请先填写问题描述，再添加参考图', 'warn'); return; }
          const x = target.x ?? Math.min(...target.points.map((p) => p.x));
          const y = target.y ?? Math.min(...target.points.map((p) => p.y));
          const w = target.w ?? Math.max(0.01, Math.max(...target.points.map((p) => p.x)) - x);
          const h = target.h ?? Math.max(0.01, Math.max(...target.points.map((p) => p.y)) - y);
          const created = await api.post(`/api/generations/${gen.id}/regions`, { regions: [{ imageId: gen.images[imgIndex].id, x, y, w, h, issue: target.issue.trim(), kind: target.points ? 'brush' : 'rect' }] });
          target.id = created.regions?.[0]?.id;
          target.createdHere = true;
          if (!target.id) throw new Error('区域创建失败');
        }
        const regionId = target.id;
        const result = await api.get(`/api/regions/${regionId}/reference-options`);
        let m = null;
         const options = Array.isArray(result?.items) ? result.items : [];
         const boundSkuId = result?.boundSkuId || state.sku?.id || state.project?.skuId || '';
         const skuRows = Array.isArray(result?.skus) ? result.skus : [];
         const skuMap = new Map(skuRows.map((s) => [s.id, s]));
         // 兼容旧接口：至少保留当前 SKU 的一张卡片
         if (!skuRows.length && result?.sku) skuRows.push(result.sku);
         let activeCategory = '全部';
         let activeSku = null;
        let selectedAssetId = '';
         const categories = ['全部', ...new Set(skuRows.map((s) => s.category || '未分类'))];
        const categoryRail = el('div', { class: 'wb-picker2-tree' });
        const skuCards = el('div', { class: 'wb-folder-grid' });
        const assetGrid = el('div', { class: 'wb-refpick-grid' });
        const selectionHint = el('div', { class: 'wb-toolbar-sub', text: options.length ? '选择一张白底图作为返修参考' : '当前 SKU 还没有白底图' });
        const uploadRegionReference = async () => {
          const files = await filePicker({ accept: 'image/*' });
          if (!files?.length) return;
          try {
            const fd = new FormData();
            fd.append('file', files[0]);
            const saved = await api.post(`/api/regions/${regionId}/reference`, fd);
            target.reference = saved.reference || null;
            m.close();
            renderAll2();
          } catch (err) { toast(`上传失败：${err.message}`, 'danger'); }
        };
        const selectionBody = el('div', { class: 'wb-picker2' },
          el('div', { class: 'wb-picker2-side' },
            el('button', { class: 'btn btn-primary wb-picker2-upload', type: 'button', onClick: async () => {
              await uploadRegionReference();
            } }, icon('upload', 14), '上传图片'),
            categoryRail),
          el('div', { class: 'wb-picker2-main' }, skuCards, assetGrid, selectionHint));
         const renderAssetGrid = () => {
          assetGrid.replaceChildren();
           const assets = activeSku ? options.filter((asset) => asset.skuId === activeSku.id) : [];
          if (!assets.length) {
            assetGrid.append(el('div', { class: 'wb-sku-empty', text: '该 SKU 暂无白底图' }));
            return;
          }
          assetGrid.append(...assets.map((asset) => el('button', {
            class: `wb-refpick-item${selectedAssetId === asset.id ? ' is-on' : ''}`, type: 'button',
            title: [asset.title, asset.colorVersion, asset.angle].filter(Boolean).join(' · '),
            onClick: () => {
              selectedAssetId = asset.id;
              selectionHint.textContent = [asset.title, asset.colorVersion, asset.angle].filter(Boolean).join(' · ');
              renderAssetGrid();
            },
          }, el('img', { src: asset.url, alt: asset.title || '', loading: 'lazy' }),
          el('span', { class: 'wb-rf-cap', text: [asset.title, asset.colorVersion, asset.angle].filter(Boolean).join(' · ') }))));
        };
         const renderSkuCards = () => {
           categoryRail.replaceChildren(...categories.map((category) => el('div', {
             class: `wb-tree2-row${activeCategory === category ? ' is-active' : ''}`,
             onClick: () => { activeCategory = category; activeSku = null; renderSkuCards(); },
           }, el('span', { class: 'wb-tree2-name', text: category }), el('span', { class: 'wb-tree2-num', text: String(category === '全部' ? skuRows.length : skuRows.filter((s) => (s.category || '未分类') === category).length) }))));
          assetGrid.replaceChildren();
          skuCards.classList.toggle('is-hidden', !!activeSku);
          assetGrid.classList.toggle('is-hidden', !activeSku);
          if (activeSku) {
            selectionHint.textContent = '选择一张白底图作为返修参考';
            renderAssetGrid();
            return;
          }
          skuCards.replaceChildren();
          selectionHint.textContent = '选择 SKU 查看可用白底图';
           const visibleSkus = skuRows.filter((s) => activeCategory === '全部' || (s.category || '未分类') === activeCategory);
           skuCards.append(...visibleSkus.map((sku) => {
             const cover = options.find((asset) => asset.skuId === sku.id);
             const isBound = sku.id === boundSkuId;
             return el('button', {
               class: `wb-folder-card wb-folder-card--preview${isBound ? ' is-bound' : ''}`, type: 'button',
               title: isBound ? '当前项目已绑定产品' : '',
               onClick: () => { activeSku = skuMap.get(sku.id) || sku; renderSkuCards(); },
             }, el('span', { class: 'wb-folder-preview' }, cover
               ? el('img', { src: cover.url, alt: '', loading: 'lazy' })
               : icon('box', 24)),
             el('span', { class: 'wb-folder-meta' },
               isBound ? el('span', { class: 'badge', text: '当前绑定' }) : null,
               el('span', { class: 'wb-folder-name', text: `${sku.code || ''}${sku.name ? ` · ${sku.name}` : ''}` }),
               el('span', { class: 'wb-folder-cnt', text: `${options.filter((asset) => asset.skuId === sku.id).length} 张白底图` })));
           }));
         };
        renderSkuCards();
        m = modal({
          title: `区域 ${target.no} · 添加参考图`,
          content: options.length ? selectionBody : el('div', { class: 'wb-picker2-empty' },
            el('div', { class: 'wb-toolbar-sub', text: '当前项目没有绑定产品或尚无白底图，可上传任意参考图。' }),
            el('button', { class: 'btn btn-primary', type: 'button', onClick: async () => {
              await uploadRegionReference();
            } }, icon('upload', 14), '上传图片')),
          width: 780,
        });
        m.setFooter(el('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: '8px', width: '100%' } },
          el('button', { class: 'btn', type: 'button', onClick: () => m.close() }, '取消'),
          el('button', { class: 'btn btn-primary', type: 'button', disabled: !options.length, onClick: async () => {
            if (!selectedAssetId) { toast('请选择一张 SKU 图片', 'warn'); return; }
            try {
              const fd = new FormData();
              fd.append('assetId', selectedAssetId);
              const saved = await api.post(`/api/regions/${regionId}/reference`, fd);
              target.reference = saved.reference || null;
              m.close();
              renderAll2();
            } catch (err) { toast(`保存失败：${err.message}`, 'danger'); }
          } }, '使用所选图片')));
      } catch (err) {
        toast(`读取 SKU 图片失败：${err.message}`, 'danger');
      }
    }

    async function clearRegionReference(target) {
      if (!target.id) { target.reference = null; renderAll2(); return; }
      try {
        await api.del(`/api/regions/${target.id}/reference`);
        target.reference = null;
        renderAll2();
      } catch (err) { toast(`清除失败：${err.message}`, 'danger'); }
    }

    function renderList() {
      listEl.replaceChildren();

      if (!rects.length && !strokes.length) {
        listEl.append(el('div', { class: 'wb-annot-empty' },
          '还没有标注任何区域', el('br'),
          '用「框选」拖矩形，或用「画笔」直接涂抹'));
      }

      // 框选区
      for (const rect of rects) {
        listEl.append(annotItem({
          no: rect.no,
          issue: rect.issue,
          saved: rect.saved,
          reference: rect.reference,
          onReference: () => chooseRegionReference(rect),
          onClearReference: () => clearRegionReference(rect),
          onIssue: (v) => { rect.issue = v; },
          onDelete: async () => {
            if (rect.id && rect.createdHere) await api.del(`/api/regions/${rect.id}`).catch(() => {});
            rects = rects.filter((r) => r !== rect);
            redraw();
            renderList();
          },
          subText: `${(rect.w * 100).toFixed(1)}% × ${(rect.h * 100).toFixed(1)}%`,
        }));
      }

      // 画笔涂改区
      for (const s of strokes) {
        const xs = s.points.map((p) => p.x);
        const ys = s.points.map((p) => p.y);
        const bw = (Math.max(...xs) - Math.min(...xs)) * 100;
        const bh = (Math.max(...ys) - Math.min(...ys)) * 100;
        listEl.append(annotItem({
          no: s.no,
          issue: s.issue,
          saved: s.saved,
          reference: s.reference,
          onReference: () => chooseRegionReference(s),
          onClearReference: () => clearRegionReference(s),
          color: s.saved ? 'rgba(250,204,21,.8)' : s.color,
          onIssue: (v) => { s.issue = v; },
          onDelete: async () => {
            if (s.id && s.createdHere) await api.del(`/api/regions/${s.id}`).catch(() => {});
            strokes = strokes.filter((x) => x !== s);
            redraw();
            renderList();
          },
          subText: `画笔涂抹 · 约 ${bw.toFixed(0)}% × ${bh.toFixed(0)}%`,
        }));
      }

      const unsavedRects = rects.filter((r) => !r.saved);
      const unsavedStrokes = strokes.filter((s) => !s.saved);
      const pendingRects = unsavedRects.filter((r) => !r.id);
      const pendingStrokes = unsavedStrokes.filter((s) => !s.id);
      const unsavedCount = unsavedRects.length + unsavedStrokes.length;
      const total = rects.length + strokes.length;
      countBadge.textContent = `${total} 个标注（新 ${unsavedCount}）`;

      const invalid = [...unsavedRects, ...unsavedStrokes].filter((x) => !String(x.issue || '').trim());
      submitBtn.disabled = unsavedCount === 0 || invalid.length > 0;
      submitBtn.querySelector('span').textContent =
        unsavedCount === 0 ? '提交返修' : invalid.length ? '有标注未填问题' : `提交返修（${unsavedCount}）`;
    }

    function renderAll2() {
      redraw();
      renderList();
    }

    /* -------- 提交 -------- */

    submitBtn.addEventListener('click', async () => {
      const unsavedRects = rects.filter((r) => !r.saved);
      const unsavedStrokes = strokes.filter((s) => !s.saved);
      const pendingRects = unsavedRects.filter((r) => !r.id);
      const pendingStrokes = unsavedStrokes.filter((s) => !s.id);

      // 画笔笔画换算成它的包围盒，一并作为区域提交（后端只需要矩形）
      const strokeBoxes = pendingStrokes.map((s) => {
        const xs = s.points.map((p) => p.x);
        const ys = s.points.map((p) => p.y);
        const x = Math.max(0, Math.min(...xs));
        const y = Math.max(0, Math.min(...ys));
        const w = Math.min(1 - x, Math.max(0.01, Math.max(...xs) - x));
        const h = Math.min(1 - y, Math.max(0.01, Math.max(...ys) - y));
        return { imageId: gen.images[imgIndex].id, x, y, w, h, issue: s.issue.trim(), kind: 'brush' };
      });

      const payload = [
        ...pendingRects.map((r) => ({ imageId: gen.images[imgIndex].id, x: r.x, y: r.y, w: r.w, h: r.h, issue: r.issue.trim(), kind: 'rect' })),
        ...strokeBoxes,
      ];
      if (!payload.length && ![...unsavedRects, ...unsavedStrokes].some((r) => r.id)) return;

      const empty = payload.find((p) => !p.issue);
      if (empty) {
        toast('还有标注没填问题描述', 'warn');
        return;
      }
      submitBtn.disabled = true;
      try {
        const r1 = payload.length ? await api.post(`/api/generations/${gen.id}/regions`, { regions: payload }) : { regions: [] };
        // 服务端按 payload 顺序创建区域，先逐条上传所选 SKU 图或用户临时图。
        for (const [i, region] of r1.regions.entries()) {
          const target = i < pendingRects.length ? pendingRects[i] : pendingStrokes[i - pendingRects.length];
          if (!target) continue;
          target.id = region.id;
          if (target.reference?.file) {
            const fd = new FormData();
            fd.append('file', target.reference.file);
            const saved = await api.post(`/api/regions/${region.id}/reference`, fd);
            target.reference = saved.reference || null;
          } else if (target.reference?.assetId) {
            const fd = new FormData();
            fd.append('assetId', target.reference.assetId);
            const saved = await api.post(`/api/regions/${region.id}/reference`, fd);
            target.reference = saved.reference || null;
          }
        }
        const ids = [...unsavedRects, ...unsavedStrokes].map((r) => r.id).filter(Boolean).concat(r1.regions.map((r) => r.id));
        await api.post(`/api/generations/${gen.id}/fix`, { regionIds: ids, baseImageIndex: imgIndex });
        toast(`已提交返修（${payload.length} 处标注），后台处理中`, 'success');
        close();
        scheduleRefresh(800);
      } catch (err) {
        toast(`提交失败：${err.message}`, 'danger');
        submitBtn.disabled = false;
      }
    });

    regenBtn.addEventListener('click', async () => {
      const ok = await confirmDialog({
        title: '整体重新生成',
        message: '不框选，直接让模型按原提示词再出一版。继续？',
        confirmText: '重新生成',
      });
      if (!ok) return;
      try {
        await api.post(`/api/projects/${state.projectId}/generate`, { itemIds: [item.id] });
        toast('已加入生图队列', 'success');
        close();
        scheduleRefresh(600);
      } catch (err) {
        toast(`提交失败：${err.message}`, 'danger');
      }
    });

    renderList();

    if (img.complete) setTimeout(fit, 20);
    else img.addEventListener('load', () => setTimeout(fit, 20));
    // 等布局稳定后再量一次
    setTimeout(fit, 120);
  }

  /* ================================================================ */
  /* 刷新调度                                                          */
  /* ================================================================ */

  const debouncedReload = debounce(() => {
    if (state.destroyed || !state.projectId) return;
    loadProject(state.projectId, { silent: true });
    loadProjects();
  }, 420);

  function scheduleRefresh(delay = 0) {
    if (delay) {
      const t = setTimeout(() => debouncedReload(), delay);
      state.timers.push(t);
    } else {
      debouncedReload();
    }
  }

  const unJob = api.onJob(() => scheduleRefresh());
  const unQueue = api.onQueue(() => {});
  state.unsubs.push(unJob, unQueue);

  const poll = setInterval(() => {
    if (state.destroyed || !state.projectId) return;
    if (document.hidden) return;
    loadProject(state.projectId, { silent: true });
  }, 2500);
  state.timers.push(poll);

  /* ================================================================ */
  /* 启动                                                              */
  /* ================================================================ */

  state.selectedItems = new Set();
  renderAll();

  (async () => {
    await loadProjects();
    // 有 project 参数 → 直接进具体项目；否则先显示项目总览
    const fromHash = (() => {
      const m = /[?&]project=([^&]+)/.exec(location.hash || '');
      return m ? decodeURIComponent(m[1]) : '';
    })();
    const wanted = ctx.params?.project || fromHash || '';
    await loadHome();
    if (wanted) {
      showProject();
      await loadProject(wanted);
    } else {
      showHome();
    }
  })();

  return {
    destroy() {
      state.destroyed = true;
      for (const t of state.timers) {
        clearInterval(t);
        clearTimeout(t);
      }
      for (const un of state.unsubs) {
        try {
          un?.();
        } catch {}
      }
      document.querySelectorAll('.wb-issue-pop').forEach((n) => n.remove());
      document.querySelectorAll('.wb-annot').forEach((n) => n.remove());
    },
  };
}
