import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { paths } from './config.js';
import { ensureDir, safeName, sniffImageExt, MIME } from './util.js';

export function bucketDir(bucket) {
  switch (bucket) {
    case 'sku':
      return paths.sku;
    case 'refs':
      return paths.refs;
    case 'results':
      return paths.results;
    case 'tmp':
      return paths.tmp;
    default:
      return paths.originals;
  }
}

/** 保存上传/生成的图片，返回相对路径（相对 data 目录）*/
export async function saveImage(bucket, buffer, { name = '', ext = '' } = {}) {
  const dir = bucketDir(bucket);
  await ensureDir(dir);
  const e = ext || sniffImageExt(buffer);
  const hash = crypto.createHash('sha1').update(buffer).digest('hex').slice(0, 16);
  const base = safeName(name || hash, 'file').replace(/\.[a-zA-Z0-9]+$/, '');
  const fileName = `${base.slice(0, 60)}-${hash}${e}`;
  const filePath = path.join(dir, fileName);
  await fsp.writeFile(filePath, buffer);
  return { filePath, fileName, mime: MIME[e] || 'image/png', bytes: buffer.length };
}

export function absPath(rel) {
  if (!rel) return '';
  return path.join(paths.uploads, rel);
}

export async function readFileRel(rel) {
  const abs = absPath(rel);
  if (!abs || !fs.existsSync(abs)) return null;
  return fsp.readFile(abs);
}

export function toPublicUrl(rel) {
  if (!rel) return '';
  return `/files/${rel.split(path.sep).join('/')}`;
}

/** 极简图片尺寸读取（PNG/JPEG/WEBP），失败返回 0 */
export function imageSize(buffer) {
  try {
    if (!buffer || buffer.length < 24) return { width: 0, height: 0 };
    // PNG
    if (buffer[0] === 0x89 && buffer.toString('ascii', 1, 4) === 'PNG') {
      return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
    }
    // JPEG
    if (buffer[0] === 0xff && buffer[1] === 0xd8) {
      let i = 2;
      while (i < buffer.length - 8) {
        if (buffer[i] !== 0xff) {
          i++;
          continue;
        }
        const marker = buffer[i + 1];
        const len = buffer.readUInt16BE(i + 2);
        if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
          return { height: buffer.readUInt16BE(i + 5), width: buffer.readUInt16BE(i + 7) };
        }
        i += 2 + len;
      }
      return { width: 0, height: 0 };
    }
    // WEBP
    if (buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') {
      const fmt = buffer.toString('ascii', 12, 16);
      if (fmt === 'VP8X') return { width: 1 + buffer.readUIntLE(24, 3), height: 1 + buffer.readUIntLE(27, 3) };
      if (fmt === 'VP8 ') return { width: buffer.readUInt16LE(26) & 0x3fff, height: buffer.readUInt16LE(28) & 0x3fff };
      if (fmt === 'VP8L') {
        const b = buffer.readUInt32LE(21);
        return { width: (b & 0x3fff) + 1, height: ((b >> 14) & 0x3fff) + 1 };
      }
    }
    return { width: 0, height: 0 };
  } catch {
    return { width: 0, height: 0 };
  }
}

/** 解析 multipart/form-data，返回 [{name, filename, contentType, data}] */
export function parseMultipart(buffer, contentType) {
  const m = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType || '');
  if (!m) return [];
  const boundary = `--${(m[1] || m[2]).trim()}`;
  const boundaryBuf = Buffer.from(boundary);
  const parts = [];
  let idx = buffer.indexOf(boundaryBuf);
  while (idx >= 0) {
    let next = buffer.indexOf(boundaryBuf, idx + boundaryBuf.length);
    if (next < 0) break;
    const chunkStart = idx + boundaryBuf.length + 2; // skip \r\n
    const chunkEnd = next - 2; // drop trailing \r\n
    if (chunkEnd > chunkStart) {
      const chunk = buffer.subarray(chunkStart, chunkEnd);
      const headerEnd = chunk.indexOf('\r\n\r\n');
      if (headerEnd > 0) {
        const headerText = chunk.subarray(0, headerEnd).toString('utf8');
        const data = chunk.subarray(headerEnd + 4);
        const nameMatch = /name="([^"]*)"/i.exec(headerText);
        const fileMatch = /filename="([^"]*)"/i.exec(headerText);
        const typeMatch = /content-type:\s*([^\r\n]+)/i.exec(headerText);
        parts.push({
          name: nameMatch ? nameMatch[1] : '',
          filename: fileMatch ? fileMatch[1] : '',
          contentType: typeMatch ? typeMatch[1].trim() : '',
          data,
        });
      }
    }
    idx = next;
  }
  return parts;
}
