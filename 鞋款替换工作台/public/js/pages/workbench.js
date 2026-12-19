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
.wb-sku-list { max-height: 52vh; overflow: auto; display: flex; flex-direction: column; gap: 2px;
               border: 1px solid #e5e7eb; border-radius: 8px; padding: 6px; }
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

    const skuField = el('div');
    const skuSel = createSkuPicker({
      value: p.skuId || '',
      label: p.skuCode || '',
      onChange: () => {},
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
        err),
      width: 560,
    });

    const submit = async () => {
      const name = nameInput.value.trim();
      if (!name) { err.textContent = '项目名称不能为空'; nameInput.focus(); return; }
      try {
        const patch = { name, note: noteInput.value.trim() };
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
      const m = modal({ title: '选择产品', content: null, width: 760 });

      function renderList() {
        const q = search.value.trim().toLowerCase();
        const filtered = skus.filter((s) => !q
          || (s.code || '').toLowerCase().includes(q)
          || (s.name || '').toLowerCase().includes(q)
          || (s.brand || '').toLowerCase().includes(q)
          || (s.category || '').toLowerCase().includes(q));
        listEl.replaceChildren();

        // 不绑定
        listEl.append(el('div', {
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

        if (!filtered.length) {
          listEl.append(el('div', { class: 'wb-sku-empty', text: q ? '没有匹配的产品' : '还没有建档任何 SKU' }));
          return;
        }

        for (const s of filtered) {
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
      }

      let t = null;
      search.addEventListener('input', () => {
        clearTimeout(t);
        t = setTimeout(renderList, 200);
      });

      const wrap = el('div', { class: 'wb-sku-picker' },
        el('div', { class: 'wb-sku-picker-head' },
          el('div', { class: 'wb-home-search', style: { flex: '1' } }, icon('search', 16), search)),
        listEl,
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

  function renderCard(item) {
    const stage = STAGE_META[item.stage] || STAGE_META.prompt_pending;
    const gen = currentGenOf(item);
    const imgs = gen?.images || [];
    const round = gen?.round ?? item.roundCount ?? 0;
    const busy = state.busy.has(item.id);
    const selected = state.selectedItems?.has(item.id);

    const media = el('div', { class: 'wb-card-media' },
      imgs.length
        ? el('img', {
            src: imgs[0].url,
            alt: item.refTitle || '',
            loading: 'lazy',
            onClick: () => lightbox(imgs.map((i) => ({ url: i.url, title: `第 ${round} 轮` })), 0),
          })
        : el('div', { class: 'wb-media-empty' },
            el('div', { style: { textAlign: 'center' } },
              el('div', { style: { marginBottom: '6px' } }, icon('image', 26)),
              el('div', { style: { fontSize: '11px' }, text: '尚未生成' }))),
      el('span', { class: 'wb-card-badge' }, badge(stage.text, stage.tone)),
      round > 0 ? el('span', { class: 'wb-card-round', text: `第 ${round} 轮` }) : null,
      imgs.length > 1
        ? el('div', { class: 'wb-card-thumbstrip' },
            imgs.slice(0, 5).map((im, idx) => el('img', {
              src: im.url,
              alt: '',
              onClick: (e) => {
                e.stopPropagation();
                lightbox(imgs.map((i) => ({ url: i.url })), idx);
              },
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

    // 选中「原图」时，大图显示参考图本身，便于与成片对照
    if (viewingOriginal && item.refUrl) {
      detailEl.append(el('img', {
        class: 'wb-detail-img',
        src: item.refUrl,
        alt: '原图',
        onClick: () => lightbox([{ url: item.refUrl, title: `原图 · ${item.refTitle || ''}` }], 0),
      }));
    } else if (imgs.length) {
      detailEl.append(el('img', {
        class: 'wb-detail-img',
        src: imgs[0].url,
        alt: '',
        onClick: () => lightbox(imgs.map((i) => ({ url: i.url, title: `第 ${round} 轮` })), 0),
      }));
    } else {
      detailEl.append(el('div', {
        class: 'wb-detail-img',
        style: { aspectRatio: '3/4', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#9ca3af' },
      }, icon('image', 30)));
    }

    detailEl.append(
      el('div', { class: 'wb-detail-row' }, el('span', { text: '参考图' }),
        el('b', { text: item.refTitle || '未命名', title: item.refTitle || '' })),
      el('div', { class: 'wb-detail-row' }, el('span', { text: '状态' }),
        el('b', { text: (STAGE_META[item.stage] || {}).text || item.stage })),
      el('div', { class: 'wb-detail-row' }, el('span', { text: '轮次' }),
        el('b', { text: viewingOriginal ? '原图' : round ? `第 ${round} 轮` : '—' })),
      el('div', { class: 'wb-detail-row' }, el('span', { text: '模型' }),
        el('b', { text: viewingOriginal ? '—' : gen?.model || '—' })),
      el('div', { class: 'wb-detail-row' }, el('span', { text: '耗时' }),
        el('b', { text: viewingOriginal ? '—' : gen?.durationMs ? fmt.duration(gen.durationMs) : '—' })),
    );

    // 历史轮次（含「原图」一项，方便对照参考图）
    const history = item.history || (gen ? [gen] : []);
    if (history.length) {
      detailEl.append(el('div', { class: 'wb-col-title', style: { marginTop: '4px' }, text: '历史轮次' }));
      const tl = el('div', { class: 'wb-timeline' });

      // 原图：始终排在最前，用真实参考图对照成片有没有跑偏
      const viewingOriginal = state.viewRound[item.id] === '__original__';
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
          onClick: () => lightbox(imgs.map((i) => ({ url: i.url })), 0),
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

  async function openNewProject() {
    const nameInput = el('input', { class: 'input', placeholder: '例如：2026 春季 · 跑鞋替换批次', autofocus: true });

    // 带缩略图 + 搜索的产品选择器，比纯文字下拉直观
    const skuPicker = createSkuPicker({ value: '', label: '' });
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
      field('归类到文件夹', folderSelect),
      field('备注', noteInput),
      hint,
    );

    const m = modal({ title: '新建项目', content: body, width: 520 });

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
      .map((r, i) => ({ key: `old-${r.id}`, x: r.x, y: r.y, w: r.w, h: r.h, issue: r.issue, saved: true, no: i + 1 }));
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

    function annotItem({ no, issue, saved, onIssue, onDelete, badgeText, subText, color }) {
      const ta = el('textarea', { placeholder: '问题描述' });
      ta.value = issue || '';
      ta.addEventListener('input', () => onIssue(ta.value));
      ta.addEventListener('blur', () => {
        if (!ta.value.trim()) {
          toast('问题描述不能为空', 'warn');
          ta.focus();
        }
      });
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
      );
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
          onIssue: (v) => { rect.issue = v; },
          onDelete: () => {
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
          color: s.saved ? 'rgba(250,204,21,.8)' : s.color,
          onIssue: (v) => { s.issue = v; },
          onDelete: () => {
            strokes = strokes.filter((x) => x !== s);
            redraw();
            renderList();
          },
          subText: `画笔涂抹 · 约 ${bw.toFixed(0)}% × ${bh.toFixed(0)}%`,
        }));
      }

      const unsavedRects = rects.filter((r) => !r.saved);
      const unsavedStrokes = strokes.filter((s) => !s.saved);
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

      // 画笔笔画换算成它的包围盒，一并作为区域提交（后端只需要矩形）
      const strokeBoxes = unsavedStrokes.map((s) => {
        const xs = s.points.map((p) => p.x);
        const ys = s.points.map((p) => p.y);
        const x = Math.max(0, Math.min(...xs));
        const y = Math.max(0, Math.min(...ys));
        const w = Math.min(1 - x, Math.max(0.01, Math.max(...xs) - x));
        const h = Math.min(1 - y, Math.max(0.01, Math.max(...ys) - y));
        return { imageId: gen.images[imgIndex].id, x, y, w, h, issue: s.issue.trim(), kind: 'brush' };
      });

      const payload = [
        ...unsavedRects.map((r) => ({ imageId: gen.images[imgIndex].id, x: r.x, y: r.y, w: r.w, h: r.h, issue: r.issue.trim(), kind: 'rect' })),
        ...strokeBoxes,
      ];
      if (!payload.length) return;

      const empty = payload.find((p) => !p.issue);
      if (empty) {
        toast('还有标注没填问题描述', 'warn');
        return;
      }
      submitBtn.disabled = true;
      try {
        const r1 = await api.post(`/api/generations/${gen.id}/regions`, { regions: payload });
        const ids = r1.regions.map((r) => r.id);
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
