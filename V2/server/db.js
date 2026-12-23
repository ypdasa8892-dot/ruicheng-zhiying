import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { nowIso, newId } from './util.js';

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 8000;

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  pass_hash TEXT NOT NULL,
  pass_salt TEXT NOT NULL,
  is_admin INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  last_login_at TEXT
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS channels (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  provider TEXT NOT NULL,
  base_url TEXT NOT NULL DEFAULT '',
  api_key TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  models TEXT NOT NULL DEFAULT '[]',
  options TEXT NOT NULL DEFAULT '{}',
  is_default INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sku_color_versions (
  id TEXT PRIMARY KEY,
  sku_id TEXT NOT NULL REFERENCES skus(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  swatch TEXT NOT NULL DEFAULT '',
  sort INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sku_color_versions_sku ON sku_color_versions(sku_id, sort);
CREATE TABLE IF NOT EXISTS ref_folders (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  parent_id TEXT REFERENCES ref_folders(id) ON DELETE CASCADE,
  sort INTEGER NOT NULL DEFAULT 0,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS skus (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  brand TEXT NOT NULL DEFAULT '',
  series TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '',
  colors TEXT NOT NULL DEFAULT '',
  sku_type TEXT NOT NULL DEFAULT 'shoes',
  note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active',
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_skus_code ON skus(code);

CREATE TABLE IF NOT EXISTS sku_assets (
  id TEXT PRIMARY KEY,
  sku_id TEXT NOT NULL REFERENCES skus(id) ON DELETE CASCADE,
  angle TEXT NOT NULL DEFAULT 'other',
  color_version TEXT NOT NULL DEFAULT '',
  file_path TEXT NOT NULL,
  file_name TEXT NOT NULL DEFAULT '',
  mime TEXT NOT NULL DEFAULT 'image/png',
  bytes INTEGER NOT NULL DEFAULT 0,
  width INTEGER NOT NULL DEFAULT 0,
  height INTEGER NOT NULL DEFAULT 0,
  sort INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sku_assets_sku ON sku_assets(sku_id);

CREATE TABLE IF NOT EXISTS image_ratings (
  id TEXT PRIMARY KEY,
  generation_id TEXT NOT NULL REFERENCES generations(id) ON DELETE CASCADE,
  image_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  rating INTEGER NOT NULL CHECK(rating IN (-1,1)),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_image_ratings_image_time ON image_ratings(generation_id,image_id,created_at DESC);

CREATE TABLE IF NOT EXISTS ref_sets (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT '',
  folder_id TEXT REFERENCES ref_folders(id) ON DELETE SET NULL,
  note TEXT NOT NULL DEFAULT '',
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ref_images (
  id TEXT PRIMARY KEY,
  set_id TEXT NOT NULL REFERENCES ref_sets(id) ON DELETE CASCADE,
  file_path TEXT NOT NULL,
  file_name TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL DEFAULT '',
  scene TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  mime TEXT NOT NULL DEFAULT 'image/png',
  bytes INTEGER NOT NULL DEFAULT 0,
  width INTEGER NOT NULL DEFAULT 0,
  height INTEGER NOT NULL DEFAULT 0,
  sort INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ref_images_set ON ref_images(set_id);

CREATE TABLE IF NOT EXISTS project_folders (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  parent_id TEXT REFERENCES project_folders(id) ON DELETE CASCADE,
  sort INTEGER NOT NULL DEFAULT 0,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  sku_id TEXT REFERENCES skus(id) ON DELETE SET NULL,
  sku_code TEXT NOT NULL DEFAULT '',
  color_versions TEXT NOT NULL DEFAULT '[]',
  note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active',
  folder_id TEXT REFERENCES project_folders(id) ON DELETE SET NULL,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_projects_created ON projects(created_at DESC);

CREATE TABLE IF NOT EXISTS project_items (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  ref_set_id TEXT,
  ref_image_id TEXT,
  ref_path TEXT NOT NULL,
  ref_title TEXT NOT NULL DEFAULT '',
  sort INTEGER NOT NULL DEFAULT 0,
  prompt TEXT NOT NULL DEFAULT '',
  prompt_status TEXT NOT NULL DEFAULT 'idle',
  prompt_model TEXT NOT NULL DEFAULT '',
  prompt_note TEXT NOT NULL DEFAULT '',
  prompt_error TEXT NOT NULL DEFAULT '',
  prompt_confirmed INTEGER NOT NULL DEFAULT 0,
  stage TEXT NOT NULL DEFAULT 'prompt_pending',
  current_generation_id TEXT,
  image_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_items_project ON project_items(project_id, sort);
CREATE INDEX IF NOT EXISTS idx_items_stage ON project_items(stage);

CREATE TABLE IF NOT EXISTS generations (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL REFERENCES project_items(id) ON DELETE CASCADE,
  round INTEGER NOT NULL DEFAULT 0,
  parent_id TEXT,
  kind TEXT NOT NULL DEFAULT 'generate',
  status TEXT NOT NULL DEFAULT 'queued',
  prompt TEXT NOT NULL DEFAULT '',
  channel_id TEXT,
  model TEXT NOT NULL DEFAULT '',
  size TEXT NOT NULL DEFAULT '',
  image_ids TEXT NOT NULL DEFAULT '[]',
  images TEXT NOT NULL DEFAULT '[]',
  seed TEXT NOT NULL DEFAULT '',
  error TEXT NOT NULL DEFAULT '',
  meta TEXT NOT NULL DEFAULT '{}',
  created_by TEXT,
  created_at TEXT NOT NULL,
  finished_at TEXT,
  duration_ms INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_gen_item ON generations(item_id, round);
CREATE INDEX IF NOT EXISTS idx_gen_project ON generations(project_id, created_at DESC);

CREATE TABLE IF NOT EXISTS image_ratings (
  id TEXT PRIMARY KEY,
  generation_id TEXT NOT NULL REFERENCES generations(id) ON DELETE CASCADE,
  image_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  rating INTEGER NOT NULL CHECK(rating IN (-1,1)),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_image_ratings_image_time ON image_ratings(generation_id,image_id,created_at DESC);

CREATE TABLE IF NOT EXISTS regions (
  id TEXT PRIMARY KEY,
  generation_id TEXT NOT NULL REFERENCES generations(id) ON DELETE CASCADE,
  image_id TEXT NOT NULL DEFAULT '',
  x REAL NOT NULL,
  y REAL NOT NULL,
  w REAL NOT NULL,
  h REAL NOT NULL,
  issue TEXT NOT NULL DEFAULT '',
  reference_path TEXT NOT NULL DEFAULT '',
  reference_title TEXT NOT NULL DEFAULT '',
  analysis TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open',
  kind TEXT NOT NULL DEFAULT 'rect',
  created_by TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_regions_gen ON regions(generation_id);

CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  lane TEXT NOT NULL,
  type TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  priority INTEGER NOT NULL DEFAULT 0,
  payload TEXT NOT NULL DEFAULT '{}',
  result TEXT NOT NULL DEFAULT '{}',
  error TEXT NOT NULL DEFAULT '',
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  group_key TEXT NOT NULL DEFAULT '',
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs(status, lane, priority DESC, created_at);

CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  level TEXT NOT NULL DEFAULT 'info',
  scope TEXT NOT NULL DEFAULT '',
  message TEXT NOT NULL,
  data TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_created ON events(created_at DESC);
`;

export function openDb(file) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(SCHEMA);
  // 兼容旧库：缺失的列补齐
  const ensureColumn = (table, col, ddl) => {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all();
    if (!cols.some((c) => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
  };
  ensureColumn('project_items', 'prompt_confirmed', 'prompt_confirmed INTEGER NOT NULL DEFAULT 0');
  ensureColumn('project_items', 'base_image_id', "base_image_id TEXT NOT NULL DEFAULT ''");
  ensureColumn('generations', 'size', "size TEXT NOT NULL DEFAULT ''");
  ensureColumn('channels', 'models', "models TEXT NOT NULL DEFAULT '[]'");
  ensureColumn('projects', 'folder_id', 'folder_id TEXT');
  ensureColumn('projects', 'color_versions', "color_versions TEXT NOT NULL DEFAULT '[]'");
  ensureColumn('regions', 'kind', "kind TEXT NOT NULL DEFAULT 'rect'");
  ensureColumn('regions', 'reference_path', "reference_path TEXT NOT NULL DEFAULT ''");
  ensureColumn('regions', 'reference_title', "reference_title TEXT NOT NULL DEFAULT ''");
  ensureColumn('skus', 'sku_type', "sku_type TEXT NOT NULL DEFAULT 'shoes'");
  ensureColumn('sku_assets', 'color_version', "color_version TEXT NOT NULL DEFAULT ''");
  db.exec('CREATE INDEX IF NOT EXISTS idx_sku_assets_version_angle ON sku_assets(sku_id, color_version, angle)');
  ensureColumn('ref_sets', 'folder_id', 'folder_id TEXT');
  // Upgrade legacy shoe angles into the v2 canonical vocabulary.
  db.exec("UPDATE sku_assets SET angle='view_45' WHERE angle IN ('front','view45','45','45度','three_quarter')");
  db.exec("UPDATE sku_assets SET angle='left' WHERE angle IN ('side_left','left_side')");
  db.exec("UPDATE sku_assets SET angle='right' WHERE angle IN ('side_right','right_side')");
  db.exec("UPDATE sku_assets SET angle='sole' WHERE angle IN ('bottom','outsole')");
  // Preserve legacy color labels as explicit versions; blank assets map to the first version.
  for (const sku of db.prepare('SELECT id, colors FROM skus').all()) {
    const names = String(sku.colors || '').split(/[\/、,，;；]+/).map((s) => s.trim()).filter(Boolean);
    for (let i = 0; i < names.length; i++) {
      const exists = db.prepare('SELECT id FROM sku_color_versions WHERE sku_id=? AND name=?').get(sku.id, names[i]);
      if (!exists) db.prepare('INSERT INTO sku_color_versions(id,sku_id,name,sort,created_at) VALUES(?,?,?,?,?)').run(newId('color'), sku.id, names[i], i, nowIso());
    }
    if (names.length) db.prepare("UPDATE sku_assets SET color_version=? WHERE sku_id=? AND color_version='' ").run(names[0], sku.id);
  }
  return db;
}

export function jparse(str, fallback) {
  if (str === null || str === undefined || str === '') return fallback;
  try {
    return JSON.parse(str);
  } catch {
    return fallback;
  }
}

export const dbc = {};

export function hashPassword(password, salt) {
  const s = salt || crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), s, 64).toString('hex');
  return { hash, salt: s };
}

export function verifyPassword(password, hash, salt) {
  const calc = crypto.scryptSync(String(password), salt, 64).toString('hex');
  const a = Buffer.from(calc, 'hex');
  const b = Buffer.from(hash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function createStore(db) {
  const cache = new Map();
  const stmt = (sql) => {
    let s = cache.get(sql);
    if (!s) {
      s = db.prepare(sql);
      cache.set(sql, s);
    }
    return s;
  };
  return {
    db,
    raw: (sql) => stmt(sql),
    get: (sql, ...args) => stmt(sql).get(...args),
    all: (sql, ...args) => stmt(sql).all(...args),
    run: (sql, ...args) => stmt(sql).run(...args),
    tx(fn) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const out = fn();
        db.exec('COMMIT');
        return out;
      } catch (err) {
        try {
          db.exec('ROLLBACK');
        } catch {}
        throw err;
      }
    },
  };
}

/* ---------------- settings ---------------- */

export const DEFAULT_SETTINGS = {
  queue: {
    llmConcurrency: 4,
    imageConcurrency: 4,
    maxAttempts: 3,
    retryDelayMs: 4000,
  },
  prompt: {
    systemHint: '',
    autoConfirm: false,
  },
  image: {
    size: '1024x1024',
    imagesPerGeneration: 1,
  },
  export: {
    fileNamePattern: '{sku}-{project}-{date}',
  },
};

export function getSettings(store) {
  const rows = store.all('SELECT key, value FROM settings');
  const out = structuredClone(DEFAULT_SETTINGS);
  for (const row of rows) {
    const v = jparse(row.value, null);
    if (v && typeof v === 'object' && out[row.key] && typeof out[row.key] === 'object') {
      out[row.key] = { ...out[row.key], ...v };
    } else if (v !== null) {
      out[row.key] = v;
    }
  }
  return out;
}

export function saveSettings(store, patch) {
  const ts = nowIso();
  for (const [key, value] of Object.entries(patch || {})) {
    store.run(
      `INSERT INTO settings(key, value, updated_at) VALUES(?,?,?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      key,
      JSON.stringify(value),
      ts,
    );
  }
}

/* ---------------- events ---------------- */

export function logEvent(store, level, scope, message, data = {}) {
  try {
    store.run(
      'INSERT INTO events(level, scope, message, data, created_at) VALUES(?,?,?,?,?)',
      level,
      scope,
      message,
      JSON.stringify(data),
      nowIso(),
    );
    store.run('DELETE FROM events WHERE id <= (SELECT MAX(id) - 5000 FROM events)');
  } catch {
    /* ignore */
  }
}

export function ensureAdmin(store, username = 'admin', password = 'admin123') {
  const found = store.get('SELECT id FROM users WHERE username = ?', username);
  if (found) return { created: false, username, password: null };
  const { hash, salt } = hashPassword(password);
  store.run(
    'INSERT INTO users(id, username, name, pass_hash, pass_salt, is_admin, created_at) VALUES(?,?,?,?,?,?,?)',
    newId('u'),
    username,
    '管理员',
    hash,
    salt,
    1,
    nowIso(),
  );
  return { created: true, username, password };
}

export function ensureDefaultChannels(store) {
  // 从环境变量读 Key，便于 Docker 部署时不把 Key 写进库
  const env = (k, d = '') => (process.env[k] || d).trim();
  const keys = {
    // 新世界（OpenAI 兼容网关）：当前令牌只开通了 gpt-image-2.5-sunburst
    newworld: env('NEWWORLD_API_KEY'),
    newworldBase: env('NEWWORLD_BASE_URL', 'https://api.novaeworld.top'),
    newworldModel: env('NEWWORLD_IMAGE_MODEL', 'gpt-image-2.5-sunburst'),
    // 火山方舟：已验证 doubao-seedream-5-5 可生图 + 图生图 + 多图
    ark: env('ARK_API_KEY'),
    arkBase: env('ARK_BASE_URL', 'https://ark.cn-beijing.volces.com'),
    arkModel: env('ARK_IMAGE_MODEL', 'doubao-seedream-5-5-261028'),
    // 视觉理解（写提示词/返修分析）：必须支持图像输入
    // 实测：deepseek-flash 支持读图，deepseek-v4-pro 不支持（会答"无法确定"）
    vision: env('VISION_API_KEY'),
    visionBase: env('VISION_BASE_URL', 'https://api.deepseek.com'),
    visionModel: env('VISION_MODEL', 'deepseek-flash'),
  };

  const ts = nowIso();

  /**
   * 按名称 upsert：已存在则用 .env 的值刷新 Key / 地址 / 模型，
   * 这样部署时改 .env 重启就生效，不用删库重建。
   * 界面上手动改过的 Key 不会被空值覆盖（只在 .env 有值时才写）。
   */
  const upsert = (row) => {
    const exist = store.get('SELECT * FROM channels WHERE name = ?', row.name);
    if (!exist) {
      store.run(
        `INSERT INTO channels(id,name,kind,provider,base_url,api_key,model,models,options,is_default,enabled,created_at,updated_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        newId('ch'), row.name, row.kind, row.provider, row.baseUrl, row.apiKey, row.model,
        JSON.stringify(row.models || []), JSON.stringify(row.options || {}),
        row.isDefault ? 1 : 0, row.enabled === false ? 0 : 1, ts, ts,
      );
      return;
    }
    // provider / Key 都以 .env 为准：
    // 防止自动化测试或误操作把真实通道改成 mock 后永久留在库里、导致线上一直走占位图。
    const nextKey = row.apiKey ? row.apiKey : exist.api_key;
    store.run(
      `UPDATE channels SET provider=?, base_url=?, api_key=?, model=?, models=?, options=?, enabled=?, updated_at=?
       WHERE id=?`,
      row.provider,
      row.baseUrl || exist.base_url,
      nextKey,
      row.model || exist.model,
      JSON.stringify(row.models && row.models.length ? row.models : jparse(exist.models, [])),
      JSON.stringify({ ...jparse(exist.options, {}), ...(row.options || {}) }),
      row.enabled ? 1 : exist.enabled,
      ts,
      exist.id,
    );
  };

  // ---- 生图通道：火山 Seedream 5.5 设为默认（实测最贴合"保留原构图只换鞋"）----
  upsert({
    name: '火山方舟 Seedream 5.5',
    kind: 'image',
    provider: 'ark',
    baseUrl: keys.arkBase,
    apiKey: keys.ark,
    model: keys.arkModel,
    models: ['doubao-seedream-5-5-261028', 'doubao-seedream-5-0-flash-260915', 'doubao-seedream-4-0-20260415'],
    options: { size: '2K', timeoutMs: 300000, maxRefImages: 2, useProductRefs: true },
    isDefault: 1,
    enabled: !!keys.ark,
  });

  upsert({
    name: '新世界 gpt-image-2.5',
    kind: 'image',
    provider: 'openai-image',
    baseUrl: keys.newworldBase,
    apiKey: keys.newworld,
    model: keys.newworldModel,
    models: [keys.newworldModel],
    options: { size: '1024x1024', timeoutMs: 300000, maxRefImages: 2 },
    isDefault: 0,
    enabled: !!keys.newworld,
  });

  upsert({
    name: 'Mock 生图（本地占位）',
    kind: 'image',
    provider: 'mock',
    baseUrl: '',
    apiKey: 'mock',
    model: 'mock-studio',
    models: ['mock-studio'],
    options: { size: '1024x1024' },
    isDefault: 0,
    enabled: true,
  });

  // ---- 提示词 / 返修分析通道 ----
  upsert({
    name: 'DeepSeek Flash 视觉（提示词 Agent）',
    kind: 'llm',
    provider: 'openai-chat',
    baseUrl: keys.visionBase,
    apiKey: keys.vision,
    model: keys.visionModel,
    models: ['deepseek-flash', 'deepseek-v4-pro'],
    options: { temperature: 0.7, timeoutMs: 180000, maxImages: 4 },
    isDefault: 1,
    enabled: !!keys.vision,
  });

  upsert({
    name: 'Mock 提示词（本地兜底）',
    kind: 'llm',
    provider: 'mock',
    baseUrl: '',
    apiKey: 'mock',
    model: 'mock-prompt',
    models: ['mock-prompt'],
    options: { temperature: 0.7 },
    isDefault: 0,
    enabled: true,
  });

  // 保证每种通道恰有一个默认
  for (const kind of ['image', 'llm']) {
    const def = store.get('SELECT id FROM channels WHERE kind = ? AND is_default = 1 AND enabled = 1', kind);
    if (!def) {
      const first = store.get('SELECT id FROM channels WHERE kind = ? AND enabled = 1 ORDER BY created_at LIMIT 1', kind);
      if (first) store.run('UPDATE channels SET is_default = 1 WHERE id = ?', first.id);
    }
  }
}
