/**
 * 总产出库接口（v2）server/outputs.js
 * ==================================================================
 * 对外只导出一个注册函数：
 *
 *   import { registerOutputs } from './outputs.js';
 *   registerOutputs(api, store);      // api 是 Router 实例，store 是 createStore() 的返回值
 *
 * 注册三个接口：
 *   GET  /api/outputs?page&size&from&to&rating
 *   POST /api/generations/:id/images/:imageId/rating   body { rating: 1 | -1 | 0 }
 *   GET  /api/outputs/download.zip?from&to&rating&images=genId:imageId,...
 *
 * 设计要点
 * --------
 * 1) 分页在 SQL 里做完（CROSS JOIN json_each 把 generations.images 展开成行），
 *    不再用 LIMIT 1000 全表捞 + JS 切片，条数不设上限。
 * 2) 评价用 LEFT JOIN 一次取回每张图「最新一条」评价，避免原来
 *    每张图/每次请求都单独查一次 image_ratings（N+1）。
 * 3) 日期筛选按北京时间（Asia/Shanghai, UTC+8）的自然日边界换算成 UTC 时间戳后
 *    在 SQL 里比较；不受运行机器时区和服务端现有 ISO 存储格式影响。
 * 4) ZIP 分批读取、边读边写（流式），不在内存里堆全部图片；超过安全上限会提前终止。
 * 5) rating 参数兼容 1 / -1 / 0 / none / up / down / unrated 多种写法；
 *    返回的 item.rating 用前端约定的数值 1 | -1 | 0，同时保留 label 字段。
 *
 * 注意：本文件不修改 index.js，也不依赖外部状态；所有 SQL 均为参数化查询。
 */

import fs from 'node:fs';
import zlib from 'node:zlib';

import { jparse } from './db.js';
import { absPath, toPublicUrl } from './storage.js';
import { clamp, crc32, HttpError, readJson } from './util.js';

/* ==================================================================== */
/* 常量                                                                 */
/* ==================================================================== */

/** 单页最多条数（防止 size 被写成天文数字） */
const MAX_SIZE = 200;
/** 默认每页条数 */
const DEFAULT_SIZE = 60;

/** ZIP 单次打包的图片数量上限与总字节上限（防止一次请求吃满内存） */
const ZIP_MAX_FILES = 2000;
const ZIP_MAX_BYTES = 1024 * 1024 * 1024; // 1 GiB

/** 北京时间与 UTC 的固定偏移（中国无夏令时，恒为 UTC+8） */
const TZ_OFFSET_MS = 8 * 60 * 60 * 1000;

/* ==================================================================== */
/* 时间处理                                                             */
/* ==================================================================== */

/**
 * 严格解析 ISO 时间戳为毫秒；失败返回 NaN。
 * 支持 '2026-12-21T06:46:00.000Z' / '2026-12-21T06:46:00Z' /
 *     '2026-12-21 14:46:00'（无时区，按北京时间理解）/ '2026-12-21'。
 */
function parseTs(value) {
  if (value === null || value === undefined) return NaN;
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
  const s = String(value).trim();
  if (!s) return NaN;

  // 纯日期：按北京时间 00:00
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const [y, m, d] = s.split('-').map(Number);
    return Date.UTC(y, m - 1, d) - TZ_OFFSET_MS;
  }

  // 形如 'YYYY-MM-DD HH:mm:ss[.SSS]'（无时区）→ 视为北京时间
  const noTz = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?(?:\.(\d{1,3}))?$/.exec(s);
  if (noTz) {
    const [, y, mo, d, h, mi, se = '0', ms = '0'] = noTz;
    return Date.UTC(+y, +mo - 1, +d, +h, +mi, +se, Number(ms.padEnd(3, '0'))) - TZ_OFFSET_MS;
  }

  const t = Date.parse(s);
  return Number.isFinite(t) ? t : NaN;
}

/** ISO 时间戳 → 北京时间自然日 'YYYY-MM-DD' */
function beijingDay(value) {
  const t = parseTs(value);
  if (!Number.isFinite(t)) return '';
  const d = new Date(t + TZ_OFFSET_MS);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`;
}

/** 校验用户传入的日期参数（'YYYY-MM-DD'），非法返回空串 */
function normalizeDateParam(value) {
  const s = String(value || '').trim();
  if (!s) return '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return '';
  const [y, m, d] = s.split('-').map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31) return '';
  return s;
}

/**
 * 把「北京时间日期区间」换算成 UTC 毫秒区间 [startMs, endMsExclusive)。
 * from 当天 00:00:00.000 (北京时间) 起；to 当天 23:59:59.999 止。
 */
function beijingRange(from, to) {
  let start = -Infinity;
  let end = Infinity;
  if (from) start = parseTs(from); // 纯日期按北京时间零点
  if (to) {
    const t = parseTs(to);
    if (Number.isFinite(t)) end = t + 24 * 60 * 60 * 1000; // 到次日零点（左闭右开）
  }
  return { start, end };
}

/* ==================================================================== */
/* 评分参数                                                             */
/* ==================================================================== */

/**
 * 规范化 rating 查询参数。
 * 返回 'up' | 'down' | 'unrated' | ''（空 = 不筛选）
 */
function normalizeRatingFilter(raw) {
  const s = String(raw ?? '').trim().toLowerCase();
  if (!s) return '';
  if (s === '1' || s === 'up' || s === 'like' || s === 'liked') return 'up';
  if (s === '-1' || s === 'down' || s === 'dislike' || s === 'disliked') return 'down';
  if (s === '0' || s === 'none' || s === 'unrated' || s === 'null') return 'unrated';
  return '';
}

/** 把 SQL 里的 rating 数值转成前端用的 1 | -1 | 0 */
function toNumericRating(v) {
  const n = Number(v);
  if (n === 1) return 1;
  if (n === -1) return -1;
  return 0;
}

/* ==================================================================== */
/* 共享 SQL 片段                                                        */
/* ==================================================================== */

/**
 * 所有「产出图」的公共数据源：把 generations.images 用 json_each 展开成每张图一行，
 * 并用 LEFT JOIN 一次带出该图最新一条评价（按 created_at DESC, id DESC 取第一条）。
 *
 * 说明：generations.finished_at / created_at 是 ISO 字符串（UTC），
 * 这里用 julianday() 转成数值再比较，避免字符串比较在跨天/无毫秒时的边界问题。
 */
const OUTPUTS_CTE = `
WITH ranked_ratings AS (
  SELECT generation_id,
         image_id,
         rating,
         user_id,
         created_at,
         ROW_NUMBER() OVER (
           PARTITION BY generation_id, image_id
           ORDER BY created_at DESC, id DESC
         ) AS rn
    FROM image_ratings
),
latest_rating AS (
  SELECT generation_id, image_id, rating, user_id, created_at
    FROM ranked_ratings
   WHERE rn = 1
),
imgs AS (
  SELECT g.id            AS generation_id,
         g.project_id    AS project_id,
         g.item_id       AS item_id,
         g.kind          AS kind,
         g.model         AS model,
         g.size          AS size,
         COALESCE(g.finished_at, g.created_at) AS created_at,
         json_extract(je.value, '$.id')    AS image_id,
         json_extract(je.value, '$.path')  AS image_path,
         json_extract(je.value, '$.width')  AS width,
         json_extract(je.value, '$.height') AS height,
         je.key          AS image_index
    FROM generations AS g
    JOIN json_each(CASE WHEN json_valid(g.images) THEN g.images ELSE '[]' END) AS je
   WHERE g.status = 'done'
)
`;

/** 时间与评价筛选条件（参数名与顺序必须与 buildWhere 返回的 args 一致） */
function buildWhere({ start, end, ratingLabel }) {
  const clauses = [];
  const args = [];

  // created_at 为 ISO 字符串：用 strftime 取毫秒再与 UTC 区间比较
  if (Number.isFinite(start)) {
    clauses.push(`julianday(i.created_at) * 86400000 >= ?`);
    args.push(Math.floor(start));
  }
  if (Number.isFinite(end)) {
    clauses.push(`julianday(i.created_at) * 86400000 < ?`);
    args.push(Math.floor(end));
  }

  if (ratingLabel === 'up') clauses.push('l.rating = 1');
  else if (ratingLabel === 'down') clauses.push('l.rating = -1');
  else if (ratingLabel === 'unrated') clauses.push('l.rating IS NULL');

  return { clause: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '', args };
}

/* ==================================================================== */
/* 注册                                                                 */
/* ==================================================================== */

/**
 * @param {import('./http/router.js').Router} api
 * @param {{all:Function,get:Function,run:Function}} store
 */
export function registerOutputs(api, store) {
  if (!api || typeof api.get !== 'function') {
    throw new TypeError('registerOutputs: 需要一个 Router 实例（需提供 get/post 方法）');
  }
  if (!store || typeof store.all !== 'function') {
    throw new TypeError('registerOutputs: 需要一个 store（需提供 all/get/run 方法）');
  }

  /* ---------------- 列表 ---------------- */

  api.get('/api/outputs', async (ctx) => {
    const q = ctx.query || {};

    const page = Math.max(1, Math.floor(Number(q.page) || 1));
    const size = clamp(Math.floor(Number(q.size) || DEFAULT_SIZE), 1, MAX_SIZE);
    const from = normalizeDateParam(q.from);
    const to = normalizeDateParam(q.to);
    const ratingLabel = normalizeRatingFilter(q.rating);

    const { start, end } = beijingRange(from, to);
    const { clause, args } = buildWhere({ start, end, ratingLabel });

    // 统计（筛选前 = 全量；供顶部统计条用）
    const statsRow = store.get(
      `${OUTPUTS_CTE}
       SELECT
         COUNT(*) AS total,
         SUM(CASE WHEN l.rating = 1  THEN 1 ELSE 0 END) AS up,
         SUM(CASE WHEN l.rating = -1 THEN 1 ELSE 0 END) AS down,
         SUM(CASE WHEN l.rating IS NULL THEN 1 ELSE 0 END) AS unrated
       FROM imgs AS i
       LEFT JOIN latest_rating AS l
              ON l.generation_id = i.generation_id AND l.image_id = i.image_id`,
    ) || {};
    const up = Number(statsRow.up) || 0;
    const down = Number(statsRow.down) || 0;
    const unrated = Number(statsRow.unrated) || 0;
    const totalAll = Number(statsRow.total) || 0;

    // 当前筛选下的总数（分页用）
    const filteredRow = store.get(
      `${OUTPUTS_CTE}
       SELECT COUNT(*) AS n
       FROM imgs AS i
       LEFT JOIN latest_rating AS l
              ON l.generation_id = i.generation_id AND l.image_id = i.image_id
       ${clause}`,
      ...args,
    );
    const filteredTotal = Number(filteredRow?.n) || 0;

    // 当前页数据
    const rows = store.all(
      `${OUTPUTS_CTE}
       SELECT
         i.generation_id, i.image_id, i.image_path, i.width, i.height,
         i.created_at, i.kind, i.model, i.size, i.project_id,
         l.rating AS rating_value,
         l.created_at AS rated_at,
         p.sku_code AS sku_code,
         p.name AS project_name,
         u.name AS rater_name,
         u.username AS rater_username
       FROM imgs AS i
       LEFT JOIN latest_rating AS l
              ON l.generation_id = i.generation_id AND l.image_id = i.image_id
       LEFT JOIN projects AS p ON p.id = i.project_id
       LEFT JOIN users    AS u ON u.id = l.user_id
       ${clause}
       ORDER BY i.created_at DESC, i.generation_id DESC, i.image_index ASC
       LIMIT ? OFFSET ?`,
      ...args,
      size,
      (page - 1) * size,
    );

    const items = rows.map((r) => {
      const numeric = toNumericRating(r.rating_value);
      return {
        generationId: r.generation_id,
        imageId: r.image_id || '',
        url: toPublicUrl(r.image_path),
        width: Number(r.width) || 0,
        height: Number(r.height) || 0,
        createdAt: r.created_at,
        // 前端契约：1 | -1 | 0
        rating: numeric,
        // 兼容旧写法：'up' | 'down' | 'unrated'
        label: numeric === 1 ? 'up' : numeric === -1 ? 'down' : 'unrated',
        ratedAt: r.rated_at || '',
        ratedBy: r.rater_name || r.rater_username || '',
        projectId: r.project_id || '',
        projectName: r.project_name || '',
        skuCode: r.sku_code || '',
        kind: r.kind || 'generate',
        model: r.model || '',
        size: r.size || '',
      };
    });

    return {
      items,
      total: filteredTotal,
      page,
      size,
      counts: {
        like: up,
        dislike: down,
        unrated,
        total: totalAll,
        up,
        down,
      },
      ratio: up + down > 0 ? up / (up + down) : 0,
      range: { from, to },
    };
  });

  /* ---------------- 评价 ---------------- */

  api.post('/api/generations/:id/images/:imageId/rating', async (ctx) => {
    const body = await readJsonSafe(ctx.req);
    const genId = ctx.params.id;
    const imageId = ctx.params.imageId;

    const gen = store.get('SELECT id, images FROM generations WHERE id = ?', genId);
    if (!gen) throw httpError(404, '生成记录不存在');

    const images = jparse(gen.images, []);
    const exists = Array.isArray(images) && images.some((img) => String(img?.id) === String(imageId));
    if (!exists) throw httpError(404, '生成图片不存在');

    const raw = body?.rating;
    // 允许 1 / -1 / 0，也允许 'up' / 'down' / 'none' 之类的写法
    let rating;
    if (raw === 0 || raw === '0' || raw === 'none' || raw === 'unrated' || raw === null) rating = 0;
    else if (raw === 1 || raw === '1' || raw === 'up' || raw === 'like') rating = 1;
    else if (raw === -1 || raw === '-1' || raw === 'down' || raw === 'dislike') rating = -1;
    else rating = NaN;

    if (![1, -1, 0].includes(rating)) {
      throw httpError(400, '评价只能是点赞(1)、倒赞(-1)或取消(0)');
    }

    const userId = ctx.user?.id || null;
    const ts = new Date().toISOString();

    if (rating === 0) {
      // 取消：删掉该用户对这张图的历史评价
      store.run(
        'DELETE FROM image_ratings WHERE generation_id = ? AND image_id = ? AND user_id = ?',
        genId, imageId, userId,
      );
    } else {
      // 同一用户对同一张图只保留一条：先清旧，再插入最新
      store.run(
        'DELETE FROM image_ratings WHERE generation_id = ? AND image_id = ? AND user_id = ?',
        genId, imageId, userId,
      );
      store.run(
        `INSERT INTO image_ratings(id, generation_id, image_id, user_id, rating, created_at)
         VALUES(?,?,?,?,?,?)`,
        `rating_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
        genId, imageId, userId, rating, ts,
      );
    }

    // 回最新的聚合值，便于前端校准
    const agg = store.get(
      `SELECT rating FROM image_ratings
        WHERE generation_id = ? AND image_id = ?
        ORDER BY created_at DESC, id DESC LIMIT 1`,
      genId, imageId,
    );
    const current = toNumericRating(agg?.rating);

    return { ok: true, rating: current, label: current === 1 ? 'up' : current === -1 ? 'down' : 'unrated' };
  });

  /* ---------------- 打包下载 ---------------- */

  api.get('/api/outputs/download.zip', async (ctx) => {
    const q = ctx.query || {};
    const from = normalizeDateParam(q.from);
    const to = normalizeDateParam(q.to);
    const ratingLabel = normalizeRatingFilter(q.rating);

    // 勾选下载：genId:imageId,genId:imageId
    const selected = new Set();
    if (q.images) {
      for (const pair of String(q.images).split(',')) {
        const s = pair.trim();
        if (!s) continue;
        const idx = s.indexOf(':');
        if (idx <= 0) continue;
        selected.add(`${s.slice(0, idx)}:${s.slice(idx + 1)}`);
      }
    }

    const { start, end } = beijingRange(from, to);
    const { clause, args } = buildWhere({ start, end, ratingLabel });

    // 勾选下载时忽略日期/评分筛选（用户明确点了这些图），只按勾选集合取
    const rows = selected.size
      ? store.all(
          `${OUTPUTS_CTE}
           SELECT i.generation_id, i.image_id, i.image_path, i.created_at,
                  p.sku_code AS sku_code
             FROM imgs AS i
             LEFT JOIN projects AS p ON p.id = i.project_id
            ORDER BY i.created_at DESC, i.generation_id DESC, i.image_index ASC`,
        ).filter((r) => selected.has(`${r.generation_id}:${r.image_id}`))
      : store.all(
          `${OUTPUTS_CTE}
           SELECT i.generation_id, i.image_id, i.image_path, i.created_at,
                  p.sku_code AS sku_code
             FROM imgs AS i
             LEFT JOIN latest_rating AS l
                    ON l.generation_id = i.generation_id AND l.image_id = i.image_id
             LEFT JOIN projects AS p ON p.id = i.project_id
             ${clause}
            ORDER BY i.created_at DESC, i.generation_id DESC, i.image_index ASC`,
          ...args,
        );

    if (!rows.length) throw httpError(400, '没有可下载的图片');

    // 先只做 stat 预检（不读文件内容），确定要打包哪些、总量多少
    const picked = [];
    let bytes = 0;
    let skipped = 0;
    const usedNames = new Set();

    for (const r of rows) {
      if (picked.length >= ZIP_MAX_FILES) {
        skipped = rows.length - picked.length;
        break;
      }
      const abs = absPath(r.image_path);
      if (!abs) { skipped += 1; continue; }
      let stat;
      try {
        stat = fs.statSync(abs);
      } catch {
        skipped += 1;
        continue;
      }
      if (!stat.isFile()) { skipped += 1; continue; }
      if (bytes + stat.size > ZIP_MAX_BYTES) {
        skipped = rows.length - picked.length;
        break;
      }
      bytes += stat.size;

      const ext = (String(r.image_path).match(/\.(png|jpe?g|webp)$/i) || [])[1] || 'png';
      const sku = String(r.sku_code || '').replace(/[\\/:*?"<>|\s]+/g, '_') || 'output';
      const day = beijingDay(r.created_at) || 'unknown';
      const base = `${sku}_${day}_${String(r.generation_id).slice(-6)}_${String(r.image_id).slice(-6)}`;

      // 极小概率同名：追加序号保证 zip 内唯一
      let name = `${base}.${ext}`;
      let n = 2;
      while (usedNames.has(name)) {
        name = `${base}_${n}.${ext}`;
        n += 1;
      }
      usedNames.add(name);

      picked.push({ abs, name });
    }

    if (!picked.length) throw httpError(400, '没有可下载的图片文件');

    const now = new Date(Date.now() + TZ_OFFSET_MS);
    const p = (n) => String(n).padStart(2, '0');
    const stamp = `${now.getUTCFullYear()}${p(now.getUTCMonth() + 1)}${p(now.getUTCDate())}-${p(now.getUTCHours())}${p(now.getUTCMinutes())}`;
    const fileName = `产出图-${stamp}.zip`;

    ctx.res.writeHead(200, {
      'content-type': 'application/zip',
      // 不设 content-length：边压边写，长度由分块传输决定，避免整包驻留内存
      'content-disposition': `attachment; filename="outputs.zip"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
      'cache-control': 'no-store',
      'transfer-encoding': 'chunked',
      'x-outputs-count': String(picked.length),
      'x-outputs-skipped': String(skipped),
    });

    await writeZipStream(ctx.res, picked);
    return undefined;
  });
}

/* ==================================================================== */
/* 流式 ZIP                                                             */
/* ==================================================================== */

/** DOS 时间格式（zip 头用）；用北京时间，避免使用者看到 -8h 的时间 */
function dosDateTime(d = new Date()) {
  const b = new Date(d.getTime() + TZ_OFFSET_MS);
  const year = Math.max(1980, b.getUTCFullYear());
  const time =
    (b.getUTCHours() << 11) | (b.getUTCMinutes() << 5) | Math.floor(b.getUTCSeconds() / 2);
  const date = ((year - 1980) << 9) | ((b.getUTCMonth() + 1) << 5) | b.getUTCDate();
  return { time, date };
}

/**
 * 边读边压边写 zip，避免把全部图片读进内存。
 * 每个文件单独流式 deflate，写完立刻释放缓冲。
 *
 * @param {import('node:http').ServerResponse} res
 * @param {{abs:string,name:string}[]} files
 */
async function writeZipStream(res, files) {
  const central = [];
  let offset = 0;

  for (const file of files) {
    // 单文件读入（图片通常 1~4MB，单个驻留内存可接受；压缩后立即丢弃压缩缓冲）
    let data;
    try {
      data = await fs.promises.readFile(file.abs);
    } catch {
      continue; // 读失败就跳过这张，不影响其余
    }

    const crc = crc32(data);
    let comp;
    try {
      comp = zlib.deflateRawSync(data, { level: 6 });
    } catch {
      comp = data; // 压缩失败则存储模式
    }
    const useStore = comp.length >= data.length;
    const payload = useStore ? data : comp;
    const method = useStore ? 0 : 8;

    const nameBuf = Buffer.from(file.name, 'utf8');
    const { time, date } = dosDateTime();

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);

    if (!res.write(local)) await once(res, 'drain');
    if (!res.write(nameBuf)) await once(res, 'drain');
    if (!res.write(payload)) await once(res, 'drain');

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt16LE(time, 12);
    cd.writeUInt16LE(date, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(payload.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    central.push(cd, nameBuf);

    offset += local.length + nameBuf.length + payload.length;

    // 及时释放
    data = null;
    comp = null;
  }

  const centralBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(central.length / 2, 8);
  end.writeUInt16LE(central.length / 2, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);

  res.write(centralBuf);
  res.end(end);
}

/** 等一次 drain（写缓冲腾空），避免大文件把内存顶爆 */
function once(emitter, event) {
  return new Promise((resolve, reject) => {
    const onDrain = () => {
      cleanup();
      resolve();
    };
    const onError = (err) => {
      cleanup();
      reject(err);
    };
    const onClose = () => {
      cleanup();
      resolve();
    };
    function cleanup() {
      emitter.removeListener(event, onDrain);
      emitter.removeListener('error', onError);
      emitter.removeListener('close', onClose);
    }
    emitter.once(event, onDrain);
    emitter.once('error', onError);
    emitter.once('close', onClose);
  });
}

/* ==================================================================== */
/* 小工具                                                               */
/* ==================================================================== */

/** 读取 JSON 请求体；空 body 或解析失败都返回 {}（评价接口只需一个字段） */
async function readJsonSafe(req) {
  try {
    const body = await readJson(req);
    return body && typeof body === 'object' ? body : {};
  } catch {
    return {};
  }
}

/** 构造 HttpError，交给 index.js 的统一错误处理（它用 instanceof HttpError 取状态码） */
function httpError(status, message) {
  return new HttpError(status, message);
}
