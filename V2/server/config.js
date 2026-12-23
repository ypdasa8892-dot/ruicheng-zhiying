import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, '..');

/**
 * 加载 .env（本地直跑时用；Docker 由 compose 注入环境变量，文件不存在也无所谓）
 * 只在变量尚未设置时写入，命令行显式设置的环境变量优先级更高。
 */
function loadDotEnv() {
  const file = path.join(ROOT, '.env');
  if (!fs.existsSync(file)) return 0;
  let loaded = 0;
  try {
    // Node >= 20.12 内置，且不会覆盖已存在的环境变量
    if (typeof process.loadEnvFile === 'function') {
      const before = new Map(Object.entries(process.env));
      process.loadEnvFile(file);
      for (const [k, v] of Object.entries(process.env)) {
        if (before.get(k) !== v) loaded++;
      }
      return loaded;
    }
  } catch {
    /* 回落到手写解析 */
  }
  for (const raw of fs.readFileSync(file, 'utf8').split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const i = line.indexOf('=');
    if (i < 0) continue;
    const k = line.slice(0, i).trim();
    let v = line.slice(i + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    if (k && process.env[k] === undefined) {
      process.env[k] = v;
      loaded++;
    }
  }
  return loaded;
}

export const dotEnvLoaded = loadDotEnv();

function env(name, fallback = '') {
  const v = process.env[name];
  return v === undefined || v === '' ? fallback : v;
}

export const config = {
  port: Number(env('PORT', 5770)),
  host: env('HOST', '0.0.0.0'),
  dataDir: path.resolve(ROOT, env('DATA_DIR', 'data')),
  publicDir: path.resolve(ROOT, 'public'),
  autoSeed: env('AUTO_SEED', '1') !== '0',
  adminUser: env('ADMIN_USER', 'admin'),
  adminPass: env('ADMIN_PASS', 'admin123'),
  sessionDays: Number(env('SESSION_DAYS', 30)),
  maxUploadMb: Number(env('MAX_UPLOAD_MB', 40)),
  trustProxy: env('TRUST_PROXY', '1') === '1',
};

export const paths = {
  db: path.join(config.dataDir, 'studio.db'),
  uploads: path.join(config.dataDir, 'uploads'),
  originals: path.join(config.dataDir, 'uploads', 'originals'),
  results: path.join(config.dataDir, 'uploads', 'results'),
  sku: path.join(config.dataDir, 'uploads', 'sku'),
  refs: path.join(config.dataDir, 'uploads', 'refs'),
  tmp: path.join(config.dataDir, 'tmp'),
  exports: path.join(config.dataDir, 'exports'),
};

export function ensurePaths() {
  for (const p of Object.values(paths)) {
    if (p === paths.db) {
      fs.mkdirSync(path.dirname(p), { recursive: true });
      continue;
    }
    fs.mkdirSync(p, { recursive: true });
  }
}
