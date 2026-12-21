import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';

export const nowIso = () => new Date().toISOString();

export function newId(prefix = '') {
  const raw = crypto.randomBytes(9).toString('base64url');
  return prefix ? `${prefix}_${raw}` : raw;
}

export class HttpError extends Error {
  constructor(status, message, detail) {
    super(message);
    this.status = status;
    this.detail = detail;
  }
}

export const bad = (msg, detail) => new HttpError(400, msg, detail);
export const notFound = (msg = '未找到') => new HttpError(404, msg);
export const unauthorized = (msg = '请先登录') => new HttpError(401, msg);

export function sendJson(res, status, payload) {
  const body = Buffer.from(JSON.stringify(payload ?? null), 'utf8');
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': body.length,
    'cache-control': 'no-store',
  });
  res.end(body);
}

export function sendText(res, status, text, type = 'text/plain; charset=utf-8') {
  const body = Buffer.from(text, 'utf8');
  res.writeHead(status, { 'content-type': type, 'content-length': body.length });
  res.end(body);
}

export async function readRaw(req, limit = 80 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, '文件过大（上限 80MB）');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export async function readJson(req, limit = 4 * 1024 * 1024) {
  const buf = await readRaw(req, limit);
  if (!buf.length) return {};
  try {
    return JSON.parse(buf.toString('utf8'));
  } catch {
    throw bad('请求体不是合法 JSON');
  }
}

export function parseCookies(header = '') {
  const out = {};
  for (const part of String(header).split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (!k) continue;
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}

export function setCookie(res, name, value, { maxAge = 2592000, path: p = '/', httpOnly = true } = {}) {
  const parts = [`${name}=${encodeURIComponent(value)}`, `Path=${p}`, `Max-Age=${maxAge}`, 'SameSite=Lax'];
  if (httpOnly) parts.push('HttpOnly');
  const prev = res.getHeader('set-cookie');
  const cookie = parts.join('; ');
  if (prev) res.setHeader('set-cookie', Array.isArray(prev) ? [...prev, cookie] : [prev, cookie]);
  else res.setHeader('set-cookie', cookie);
}

export const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
};

export function mimeOf(file) {
  return MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
}

export function extFromType(contentType = '', fallback = '.png') {
  const t = String(contentType).toLowerCase();
  if (t.includes('jpeg') || t.includes('jpg')) return '.jpg';
  if (t.includes('webp')) return '.webp';
  if (t.includes('png')) return '.png';
  if (t.includes('gif')) return '.gif';
  if (t.includes('svg')) return '.svg';
  return fallback;
}

export function sniffImageExt(buf) {
  if (!buf || buf.length < 12) return '.png';
  if (buf[0] === 0xff && buf[1] === 0xd8) return '.jpg';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return '.png';
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return '.webp';
  if (buf.toString('ascii', 0, 3) === 'GIF') return '.gif';
  return '.png';
}

export function sniffMime(buf) {
  const ext = sniffImageExt(buf);
  return MIME[ext] || 'application/octet-stream';
}

export function safeName(name, fallback = 'file') {
  const base = String(name || '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim();
  return base || fallback;
}

export function clamp(n, min, max) {
  const v = Number(n);
  if (!Number.isFinite(v)) return min;
  return Math.min(max, Math.max(min, v));
}

/* ------------------------------------------------------------------ */
/* PNG 编码（mock 通道用，避免引入图形依赖）                            */
/* ------------------------------------------------------------------ */

const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

export function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}

export function encodePng(width, height, rgba) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw, { level: 6 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function hashHue(seed) {
  const h = crypto.createHash('sha1').update(String(seed)).digest();
  return h[0] * 360 / 256;
}

function hsv(h, s, v) {
  const c = v * s;
  const hp = (h % 360) / 60;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  let r = 0, g = 0, b = 0;
  if (hp < 1) [r, g, b] = [c, x, 0];
  else if (hp < 2) [r, g, b] = [x, c, 0];
  else if (hp < 3) [r, g, b] = [0, c, x];
  else if (hp < 4) [r, g, b] = [0, x, c];
  else if (hp < 5) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  const m = v - c;
  return [(r + m) * 255, (g + m) * 255, (b + m) * 255];
}

/** 生成一张"影棚感"占位图，用于 mock 通道的真跑流程验证 */
export function mockStudioImage({ seed = 'x', width = 1024, height = 1024, round = 0 } = {}) {
  const w = width, h = height;
  const buf = Buffer.alloc(w * h * 4);
  const baseHue = hashHue(seed);
  const accentHue = (baseHue + 150) % 360;
  const [br, bg, bb] = hsv(baseHue, 0.12, 0.97);
  const [dr, dg, db2] = hsv(baseHue, 0.2, 0.82);
  for (let y = 0; y < h; y++) {
    const t = y / h;
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const vig = 1 - 0.25 * Math.pow(Math.hypot((x / w - 0.5) * 1.6, (t - 0.5) * 1.6), 2);
      buf[i] = Math.round((br + (dr - br) * t) * vig);
      buf[i + 1] = Math.round((bg + (dg - bg) * t) * vig);
      buf[i + 2] = Math.round((bb + (db2 - bb) * t) * vig);
      buf[i + 3] = 255;
    }
  }
  // 中央"鞋型"色块 + 投影
  const cx = w * 0.5, cy = h * 0.55;
  const rx = w * 0.34, ry = h * 0.19;
  const [sr, sg, sb] = hsv(accentHue, 0.55, 0.55);
  for (let y = Math.max(0, Math.floor(cy - ry * 2)); y < Math.min(h, Math.ceil(cy + ry * 2)); y++) {
    for (let x = Math.max(0, Math.floor(cx - rx * 1.3)); x < Math.min(w, Math.ceil(cx + rx * 1.3)); x++) {
      const dx = (x - cx) / rx;
      const dy = (y - cy) / ry;
      const d = Math.pow(Math.abs(dx), 3) + Math.pow(Math.abs(dy), 2.2);
      const i = (y * w + x) * 4;
      if (d < 1) {
        const shade = 0.75 + 0.35 * (1 - Math.abs(dy));
        buf[i] = Math.min(255, buf[i] * 0.25 + sr * shade * 0.9);
        buf[i + 1] = Math.min(255, buf[i + 1] * 0.25 + sg * shade * 0.9);
        buf[i + 2] = Math.min(255, buf[i + 2] * 0.25 + sb * shade * 0.9);
      } else if (dy > 0.9 && dy < 1.9 && Math.abs(dx) < 1.05) {
        const k = 0.62;
        buf[i] = buf[i] * k;
        buf[i + 1] = buf[i + 1] * k;
        buf[i + 2] = buf[i + 2] * k;
      }
    }
  }
  // 角标：轮次条纹
  if (round > 0) {
    for (let k = 0; k < Math.min(round, 6); k++) {
      const y0 = h - 24 - k * 18;
      for (let y = y0; y < y0 + 10; y++) {
        for (let x = 16; x < 16 + 60; x++) {
          const i = (y * w + x) * 4;
          buf[i] = 37; buf[i + 1] = 99; buf[i + 2] = 235;
        }
      }
    }
  }
  return encodePng(w, h, buf);
}

/* ------------------------------------------------------------------ */
/* 极简 ZIP（导出打包用）                                               */
/* ------------------------------------------------------------------ */

function dosDateTime(d = new Date()) {
  const time = ((d.getHours() & 0x1f) << 11) | ((d.getMinutes() & 0x3f) << 5) | ((d.getSeconds() / 2) & 0x1f);
  const date = (((d.getFullYear() - 1980) & 0x7f) << 9) | (((d.getMonth() + 1) & 0x0f) << 5) | (d.getDate() & 0x1f);
  return { time, date };
}

export function createZip(entries) {
  const chunks = [];
  const central = [];
  let offset = 0;
  const { time, date } = dosDateTime(new Date());
  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data);
    const crc = crc32(data);
    const comp = zlib.deflateRawSync(data, { level: 6 });
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(comp.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    chunks.push(local, nameBuf, comp);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(8, 10);
    cd.writeUInt16LE(time, 12);
    cd.writeUInt16LE(date, 14);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(comp.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt16LE(0, 34);
    cd.writeUInt16LE(0, 36);
    cd.writeUInt32LE(0, 38);
    cd.writeUInt32LE(offset, 42);
    central.push(cd, nameBuf);

    offset += local.length + nameBuf.length + comp.length;
  }
  const centralBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...chunks, centralBuf, end]);
}

export async function ensureDir(dir) {
  await fsp.mkdir(dir, { recursive: true });
}

export function exists(p) {
  try {
    fs.accessSync(p);
    return true;
  } catch {
    return false;
  }
}

export async function readIfExists(p) {
  try {
    return await fsp.readFile(p);
  } catch {
    return null;
  }
}

export function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

export function toDataUrl(buf, mime) {
  return `data:${mime || sniffMime(buf)};base64,${buf.toString('base64')}`;
}

export function truncate(str, n = 160) {
  const s = String(str ?? '');
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}
