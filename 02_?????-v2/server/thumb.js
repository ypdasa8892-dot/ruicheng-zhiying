/**
 * 本地图片缩略图服务。
 * 调用方应先完成权限与路径校验；本模块只接受绝对路径，不负责路由授权。
 * sharp 缺失、文件不可读或转换失败时返回原图绝对路径，缩略图失败不阻断页面请求。
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

const CACHE_DIR = path.resolve(process.env.THUMB_CACHE_DIR || path.join(process.cwd(), 'data', 'tmp', 'thumbnails'));
const MAX_SIDE = 512;
const QUALITY = 78;
const MAX_CONCURRENCY = Math.max(1, Math.min(8, Number(process.env.THUMB_CONCURRENCY) || 4));

let sharpPromise;
let active = 0;
const waiters = [];
const inFlight = new Map();

async function getSharp() {
  if (!sharpPromise) {
    sharpPromise = import('sharp').then((m) => m.default || m).catch(() => null);
  }
  return sharpPromise;
}

async function acquire() {
  if (active < MAX_CONCURRENCY) {
    active++;
    return;
  }
  await new Promise((resolve) => waiters.push(resolve));
  active++;
}

function release() {
  active = Math.max(0, active - 1);
  waiters.shift()?.();
}

function isAbsoluteFile(p) {
  return typeof p === 'string' && p.length > 0 && path.isAbsolute(p);
}

async function cachePathFor(abs) {
  const stat = await fs.stat(abs);
  if (!stat.isFile()) throw new Error('not a file');
  const real = await fs.realpath(abs);
  const key = crypto.createHash('sha256')
    .update(real)
    .update('\0')
    .update(String(stat.size))
    .update('\0')
    .update(String(stat.mtimeMs))
    .update(`\0${MAX_SIDE}\0${QUALITY}`)
    .digest('hex');
  return path.join(CACHE_DIR, `${key}.webp`);
}

/**
 * 返回绝对路径。失败时回退到原图路径，便于调用方始终能继续展示图片。
 * 同一文件并发请求由有限工作槽排队；sharp 自身解码/编码并行也限制为 1。
 */
export async function thumbnail(abs) {
  if (!isAbsoluteFile(abs)) return abs;
  try {
    const target = await cachePathFor(abs);
    try {
      const cached = await fs.stat(target);
      if (cached.isFile() && cached.size > 0) return target;
    } catch {
      // cache miss
    }

    const pending = inFlight.get(target);
    if (pending) return await pending;

    const sharp = await getSharp();
    if (!sharp) return abs;

    const conversion = (async () => {
      await acquire();
      try {
      // 等待槽位期间可能已有同一目标被其他请求写好，再检查一次。
      try {
        const cached = await fs.stat(target);
        if (cached.isFile() && cached.size > 0) return target;
      } catch {
        // cache miss
      }

      await fs.mkdir(CACHE_DIR, { recursive: true });
      const temp = `${target}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
      try {
        await sharp(abs, { limitInputPixels: 80_000_000, sequentialRead: true })
          .rotate()
          .resize({ width: MAX_SIDE, height: MAX_SIDE, fit: 'inside', withoutEnlargement: true })
          .webp({ quality: QUALITY, effort: 3 })
          .toFile(temp);
        try {
          await fs.rename(temp, target);
        } catch (err) {
          // 并发进程可能已写出目标；保留已存在项并清掉自己的临时文件。
          try {
            const cached = await fs.stat(target);
            if (!cached.isFile() || !cached.size) throw err;
          } catch {
            throw err;
          }
        }
        return target;
      } finally {
        await fs.rm(temp, { force: true }).catch(() => {});
      }
      } finally {
        release();
      }
    })();
    inFlight.set(target, conversion);
    try {
      return await conversion;
    } finally {
      if (inFlight.get(target) === conversion) inFlight.delete(target);
    }
  } catch {
    return abs;
  }
}

export default thumbnail;

// Effective settings are exported for diagnostics and tests; no app route is wired here.
export const thumbnailConfig = Object.freeze({ cacheDir: CACHE_DIR, maxSide: MAX_SIDE, quality: QUALITY, concurrency: MAX_CONCURRENCY });
