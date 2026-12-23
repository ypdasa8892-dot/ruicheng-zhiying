# 生图工作台 · 界面与交互规范

供前端各页面共用。所有页面模块都必须遵守本文件的类名、状态色与交互约定。

## 1. 布局骨架

```
┌────────────┬──────────────────────────────────────────────┐
│  侧边导航   │  顶栏：页面标题 / 面包屑 / 队列徽标 / 用户菜单  │
│  220px     ├──────────────────────────────────────────────┤
│            │                                              │
│  工作台     │  主内容区 <main id="view">                    │
│  任务列表   │                                              │
│  SKU管理   │                                              │
│  参考图库   │                                              │
│            │                                              │
│  运行状态   │                                              │
│  用户信息   │                                              │
└────────────┴──────────────────────────────────────────────┘
```

- 工作区底色 `#f4f6fa`，面板白 `#fff`，圆角 `8px`，阴影 `0 1px 2px rgba(16,24,40,.06), 0 1px 3px rgba(16,24,40,.04)`。
- 间距只用 4 的倍数：4 / 8 / 12 / 16 / 24 / 32。
- 主视口 1440×900；`<900px` 多列转单列，可点区域 ≥44px。

## 2. 色彩令牌

| 用途 | 变量 | 值 |
| --- | --- | --- |
| 主色（当前步骤、主按钮） | `--primary` | `#2563eb` |
| 主色 hover | `--primary-hover` | `#1d4ed8` |
| 主色浅底 | `--primary-soft` | `#eff6ff` |
| 危险（失败、删除） | `--danger` | `#dc2626` |
| 危险浅底 | `--danger-soft` | `#fef2f2` |
| 成功（已定稿、完成） | `--success` | `#16a34a` |
| 成功浅底 | `--success-soft` | `#f0fdf4` |
| 警示（等待、待确认） | `--warn` | `#d97706` |
| 警示浅底 | `--warn-soft` | `#fffbeb` |
| 正文 | `--text` | `#1f2937` |
| 次要文字 | `--text-2` | `#6b7280` |
| 弱文字 | `--text-3` | `#9ca3af` |
| 描边 | `--border` | `#e5e7eb` |
| 描边强 | `--border-strong` | `#d1d5db` |
| 工作区底 | `--bg` | `#f4f6fa` |
| 面板 | `--panel` | `#ffffff` |

**规则**：蓝色只给「当前步骤」和「主操作」，一屏内主按钮不超过一个；红色只给「失败」「删除」；不要用渐变和发光。

## 3. 状态映射（必须统一）

### 提示词状态 `promptStatus`
| 值 | 文案 | 颜色 |
| --- | --- | --- |
| `idle` | 待编写 | 灰 |
| `queued` | 排队中 | 灰 |
| `running` | 编写中 | 蓝 + 脉冲 |
| `done` | 已就绪 | 绿 |
| `failed` | 编写失败 | 红 |

### 卡片阶段 `stage`
| 值 | 文案 | 颜色 | 主要操作 |
| --- | --- | --- | --- |
| `prompt_pending` | 待写提示词 | 灰 | 写提示词 |
| `prompt_ready` | 待确认 | 琥珀 | 确认并生成 / 重新写 |
| `queued` | 排队中 | 灰 | 取消 |
| `generating` | 生成中 | 蓝 | — |
| `generated` | 已出图 | 绿 | 放大返修 / 定稿 |
| `fixing` | 返修中 | 蓝 | — |
| `approved` | 已定稿 | 绿实心 | 导出 |

### 任务状态 `job.status`
`queued` 灰 · `running` 蓝脉冲 · `done` 绿 · `failed` 红 · `canceled` 灰划线

### 泳道
`llm` = 提示词泳道（写提示词 / 返修分析）· `image` = 生图泳道

## 4. 组件约定

### 按钮
```html
<button class="btn">次要</button>
<button class="btn btn-primary">主操作</button>
<button class="btn btn-danger">删除</button>
<button class="btn btn-ghost">幽灵</button>
<button class="btn btn-sm">小号</button>
```
高度 36px（`btn-sm` 28px），圆角 6px，transition 160ms。

### 输入
```html
<input class="input" />
<select class="input select"></select>
<textarea class="input textarea"></textarea>
```
高度 36px，focus 时 `border-color: var(--primary)` + `box-shadow: 0 0 0 3px var(--primary-soft)`。

### 徽标
```html
<span class="badge">默认</span>
<span class="badge badge-success">已定稿</span>
<span class="badge badge-warn">待确认</span>
<span class="badge badge-danger">失败</span>
<span class="badge badge-info">生成中</span>
```

### 卡片
```html
<div class="card">
  <div class="card-head">标题 <span class="badge">…</span></div>
  <div class="card-body">…</div>
</div>
```

### 骨架与空状态
```html
<div class="skeleton skeleton-block"></div>
<div class="empty">
  <div class="empty-icon">…</div>
  <div class="empty-title">还没有项目</div>
  <div class="empty-desc">点右上角新建一个开始</div>
</div>
```

### Toast
`ui.toast('已保存', 'success')`，类型：`info` / `success` / `warn` / `danger`，右下角堆叠，3.2s 自动消失。

### 表格
```html
<table class="table">
  <thead><tr><th>…</th></tr></thead>
  <tbody><tr><td>…</td></tr></tbody>
</table>
```
行高 44px，hover 底色 `--bg`，`<900px` 转卡片堆叠（`.table-stack`）。

## 5. 页面级样式作用域

页面私有的样式通过注入 `<style data-xxx-style>` 实现，所有选择器以该页根 class 为前缀：

```js
const CSS = `
.wb { display: grid; }
.wb-card { ... }
`;
function ensureStyle() {
  if (document.querySelector('style[data-wb-style]')) return;
  const s = document.createElement('style');
  s.dataset.wbStyle = '1';
  s.textContent = CSS;
  document.head.appendChild(s);
}
```

根 class 约定：
- 工作台 `.wb`
- 任务列表 `.tasks`
- SKU 管理 `.skus`
- 参考图库 `.refs`
- 设置 `.set`
- 登录页 `.auth`

**禁止**在页面样式里覆盖全局标签选择器（如 `button {}`、`* {}`）。

## 6. 动效

- 主 transition 160–320ms，缓动 `cubic-bezier(.2,.8,.2,1)`。
- 卡片 hover 上移 2px + 阴影加深。
- 「运行中」用 1.4s 无限循环的脉冲或 indeterminate 进度条。
- `@media (prefers-reduced-motion: reduce)` 时全部动画降为 `none`，但保留边框/焦点反馈。

## 7. 图片与看图器

- 缩略图统一 `object-fit: cover`，宽高比 1:1 或 3:4（生成图用 3:4）。
- 禁止拉伸；加载失败显示灰底 + 图标占位。
- 大图一律走 `ui.lightbox(urls, index)`：支持滚轮缩放、拖拽、双击、`+/-`、`0` 复位、`Esc` 关闭、`←/→` 切换。

## 8. 交互红线

1. 任何删除都要 `ui.confirmDialog` 二次确认，确认按钮红色。
2. 所有异步操作必须有 loading 态与失败 toast；失败不能静默。
3. 用户输入（项目名、款号、提示词、问题描述）只能用 `textContent` 或 `el()` 写入 DOM，**禁止 innerHTML 拼接**。
4. 长文本（提示词）截断显示时提供展开/编辑入口。
5. 页面 `destroy()` 必须清理 `setInterval` / `setTimeout` / SSE 订阅 / window 事件监听。
