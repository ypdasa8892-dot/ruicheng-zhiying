# 总产出库接口接入说明（v2）

## 1. 新增文件
- `server/outputs.js` —— 导出 `registerOutputs(api, store)`
- `public/js/pages/outputs.js` —— 已按真实契约做兼容加固（`normalizeRating` 同时接受数值与字符串）

## 2. 接入方式（index.js 只改两处）

**① 顶部加 import**
```js
import { registerOutputs } from './outputs.js';
```

**② 在 Router 定义之后、启动之前，删掉原来那三个接口后加一行**
```js
registerOutputs(api, store);   // 注册 GET /api/outputs、POST .../rating、GET /api/outputs/download.zip
```

要删除的原实现（行号会随改动漂移，按内容定位）：
- `api.get('/api/outputs', ...)` —— 含 `LIMIT 1000` + N+1 查询
- `api.post('/api/generations/:id/images/:imageId/rating', ...)`
- `api.get('/api/outputs/download.zip', ...)` —— 全量读入内存再 `createZip`

> `registerOutputs` 内部只用 `store.all/get/run` 与 `ctx.query/params/user/req/res`，
> 不依赖 index.js 里的其它局部变量，也不改动任何全局状态。

## 3. 依赖（均已存在于 v2）
`./db.js` → `jparse`
`./storage.js` → `absPath`、`toPublicUrl`
`./util.js` → `clamp`、`crc32`、`HttpError`、`readJson`
Node 内置 → `fs`、`zlib`

## 4. 相比原实现的改进

| 项 | 原实现 | 现在 |
| --- | --- | --- |
| 分页 | `LIMIT 1000` 全表捞再 JS 切片，>1000 张后永远看不到 | SQL 级 `CROSS JOIN json_each` + `LIMIT/OFFSET`，**无上限** |
| 评价查询 | 每张图单独 `SELECT`（N+1），38 张图 = 38+ 次查询 | `ROW_NUMBER() OVER (PARTITION BY ...)` 一次取回每图最新评价 |
| 日期时区 | `date < from` 字符串比较，UTC 截断（北京时间差 8 小时、跨天错） | 按 **Asia/Shanghai (UTC+8)** 自然日边界换算成 UTC 毫秒，SQL 里用 `strftime('%s')` 比较 |
| ZIP 内存 | 全部图片 `readFileSync` 后 `createZip` 一次性缓冲 | **流式**：stat 预检 → 逐个读/压/写 → `drain` 背压，超 2000 张或 1GiB 提前停止 |
| ZIP 文件名 | `image.id.png` | `SKU-4_2026-12-18_xprA27_Y3AUXw.png`（SKU + 北京日期 + 短 id，重名自动加序号） |
| 错误码 | 普通 `Error` → `instanceof HttpError` 判定失败，全部变 **500** | 统一用 `HttpError`，400/404 正确返回 |

## 5. 前端契约核对结果

前端 `normalizeItem` / `normalizeCounts` 实际读取：

```js
rating      : 数值 1 | -1 | 0     ← 后端已返回数值（原实现返回 'up'/'down' 会被 Number() 变 NaN → 全部显示未评价，已修）
counts      : { like, dislike, unrated, total }  ← 已提供（同时冗余 up/down 兼容）
ratio       : 0~1 小数            ← 已提供
total       : 筛选后总数           ← 已提供
items[].{generationId,imageId,url,width,height,createdAt,skuCode,projectName,model,kind,ratedBy,ratedAt}  ← 全部提供
```

> 额外加固：前端 `normalizeRating` 现已同时接受 `1/-1/0` 与 `'up'/'down'/'unrated'`，
> 未来后端若回退成字符串也不会静默显示成全「未评价」。

## 6. 验证结果（真实 v2 库，38 张产出）

**SQL**
- `json_each` 展开 38/38、`strftime` 毫秒换算正确、完整 CTE 统计/分页/筛选全部执行通过

**接口**
- 分页：page1/page2 各 5 条，**零重叠**；`size=99999` 被限制为 200
- 评价：点赞 → `counts.like=1`；改倒赞 → `dislike=1, like=0`；取消 → `unrated=38`
- 幂等：连续 3 次点赞后 `image_ratings` 仅 **1 行**
- 筛选：`rating=1` 命中 1 张；改倒赞后 `rating=1` 为 0 张
- 错误：非法 rating → **400**；不存在图片 → **404**（不再是 500）
- 非法日期参数被安全忽略（回落全量）

**时区（4 个边界用例全 PASS）**
- `2026-12-18T02:20:08.5Z` → 北京 `2026-12-18`
- `2026-12-17T16:30:00Z` → 北京 `2026-12-18`（跨零点）
- `2026-12-17T15:59:59.999Z` → 北京 `2026-12-17`
- 区间边界 = `2026-12-17T16:00Z ~ 2026-12-18T16:00Z` ✅

**ZIP（流式）**
- 38 张 / 61,025,493 字节；系统 `tar` 可列出 **38 个条目**并完整解压
- 解压后 **38 个文件全部是合法 PNG**
- 勾选单张 → 1.76MB / count=1；勾选不存在 → 400

**真实浏览器联调（headless Edge + 真实后端）**
- 38 张正常渲染，24/页，第 2 页 14 张，图片 `naturalWidth=1024` 真实加载
- 点赞后 `isOn=true`、统计变「点赞 1 / 好评率 100%」、角标显示「赞」
- 「点赞」筛选精确命中 1 张；hash 同步 `#/outputs?page=2`
- **console 错误 0**

## 7. 注意
- 评价表 `image_ratings` 是「多次评价历史」，接口按 `created_at DESC, id DESC` 取最新一条为当前值；写入时先删该用户旧评再插入，保证每人每图一条。
- ZIP 走 `transfer-encoding: chunked`（**不设 content-length**），前端 `api.getBlob()` 可正常使用。
- 测试期间产生的评价数据已清空，`image_ratings` 当前 0 行。
