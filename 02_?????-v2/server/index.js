import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import url from 'node:url';

import { config, paths, ensurePaths } from './config.js';
import {
  sendJson, sendText, readJson, readRaw, setCookie, parseCookies, HttpError, notFound, bad,
  nowIso, newId, MIME, mimeOf, safeName, clamp, createZip, mockStudioImage,
} from './util.js';
import { openDb, createStore, getSettings, saveSettings, ensureAdmin, ensureDefaultChannels, logEvent, jparse, hashPassword } from './db.js';
import { createAuth, COOKIE } from './auth.js';
import { saveImage, absPath, imageSize, toPublicUrl } from './storage.js';
import { parseMultipart } from './storage.js';
import { Queue } from './queue/queue.js';
import { registerHandlers } from './queue/handlers.js';
import { getChannel, publicChannel, PROVIDERS } from './providers/channels.js';
import { callChat } from './providers/llm.js';
import { Router } from './http/router.js';
import { registerOutputs } from './outputs.js';

/* ==================================================================== */
/* 启动                                                                 */
/* ==================================================================== */

ensurePaths();
const db = openDb(paths.db);
const store = createStore(db);
const settings = getSettings(store);
const auth = createAuth(store, config);
const queue = new Queue(store, settings);
registerHandlers(queue, { store });

if (config.autoSeed) {
  const admin = ensureAdmin(store, config.adminUser, config.adminPass);
  if (admin.created) {
    logEvent(store, 'info', 'system', `初始化管理员账号 ${admin.username}`, {});
    console.log(`\n  已创建管理员账号：${admin.username} / ${admin.password}  （请登录后立即修改）\n`);
  }
  ensureDefaultChannels(store);
}
const recovered = queue.recover();
if (recovered) console.log(`  恢复 ${recovered} 个中断任务`);

/* ==================================================================== */
/* SSE 实时推送                                                          */
/* ==================================================================== */

const sseClients = new Set();

function broadcast(event, data) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(payload);
    } catch {
      sseClients.delete(res);
    }
  }
}

queue.addEventListener('done', (e) => broadcast('job', { state: 'done', ...e.detail }));
queue.addEventListener('failed', (e) => broadcast('job', { state: 'failed', ...e.detail }));
queue.addEventListener('retry-scheduled', (e) => broadcast('job', { state: 'retry', ...e.detail }));
queue.addEventListener('change', () => broadcast('queue', queue.pendingCounts()));

let lastPump = 0;
function pumpSoon() {
  const t = Date.now();
  if (t - lastPump < 40) return;
  lastPump = t;
  queue.pump();
}

/* ==================================================================== */
/* 数据映射                                                              */
/* ==================================================================== */

const mapUser = (u) => (u ? { id: u.id, username: u.username, name: u.name, isAdmin: !!u.is_admin } : null);

function mapSku(row, withAssets = false) {
  if (!row) return null;
  const out = {
    id: row.id,
    code: row.code,
    name: row.name,
    brand: row.brand,
    series: row.series,
    category: row.category,
    colors: row.colors,
    type: row.sku_type || 'shoes',
    note: row.note,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    assetCount: row.asset_count ?? undefined,
    creator: row.created_by ? mapUser(store.get('SELECT id,username,name,is_admin FROM users WHERE id=?', row.created_by)) : null,
  };
  if (withAssets) {
    out.colorVersions = store.all('SELECT * FROM sku_color_versions WHERE sku_id=? ORDER BY sort,id', row.id).map((v) => ({ id:v.id, name:v.name, swatch:v.swatch, sort:v.sort }));
    out.assets = store
      .all('SELECT * FROM sku_assets WHERE sku_id = ? ORDER BY color_version, sort ASC, created_at ASC', row.id)
      .map(mapAsset);
  }
  return out;
}

function mapAsset(r) {
  return {
    id: r.id,
    skuId: r.sku_id,
    angle: r.angle,
    colorVersion: r.color_version || '',
    url: toPublicUrl(r.file_path),
    fileName: r.file_name,
    mime: r.mime,
    bytes: r.bytes,
    width: r.width,
    height: r.height,
    sort: r.sort,
    createdAt: r.created_at,
  };
}

function mapRefSet(row, withImages = false) {
  if (!row) return null;
  const out = {
    id: row.id,
    name: row.name,
    category: row.category,
    note: row.note,
    folderId: row.folder_id || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    imageCount: row.image_count ?? undefined,
    cover: row.cover_path ? toPublicUrl(row.cover_path) : '',
  };
  if (withImages) out.images = store.all('SELECT * FROM ref_images WHERE set_id = ? ORDER BY sort, created_at', row.id).map(mapRefImage);
  return out;
}

function mapRefImage(r) {
  return {
    id: r.id,
    setId: r.set_id,
    url: toPublicUrl(r.file_path),
    fileName: r.file_name,
    title: r.title,
    scene: r.scene,
    note: r.note,
    width: r.width,
    height: r.height,
    bytes: r.bytes,
    sort: r.sort,
    createdAt: r.created_at,
  };
}

function mapRegion(r) {
  return {
    id: r.id,
    generationId: r.generation_id,
    imageId: r.image_id,
    x: r.x, y: r.y, w: r.w, h: r.h,
    issue: r.issue,
    reference: r.reference_path ? { url: toPublicUrl(r.reference_path), title: r.reference_title || '' } : null,
    analysis: r.analysis,
    status: r.status,
    meta: jparse(r.meta, {}),
    kind: r.kind || 'rect',
    createdAt: r.created_at,
  };
}

function mapGeneration(r) {
  if (!r) return null;
  const images = jparse(r.images, []);
  return {
    id: r.id,
    projectId: r.project_id,
    itemId: r.item_id,
    round: r.round,
    parentId: r.parent_id,
    kind: r.kind,
    status: r.status,
    prompt: r.prompt,
    channelId: r.channel_id,
    model: r.model,
    size: r.size,
    seed: r.seed,
    error: r.error,
    meta: jparse(r.meta, {}),
    createdAt: r.created_at,
    finishedAt: r.finished_at,
    durationMs: r.duration_ms,
    images: images.map((i) => ({ ...i, url: toPublicUrl(i.path), rating:store.get('SELECT rating FROM image_ratings WHERE generation_id=? AND image_id=? ORDER BY created_at DESC,rowid DESC LIMIT 1',r.id,i.id)?.rating || 0 })),
    regions: store.all('SELECT * FROM regions WHERE generation_id = ? ORDER BY created_at', r.id).map(mapRegion),
  };
}

function mapItem(r, opts = {}) {
  if (!r) return null;
  const out = {
    id: r.id,
    projectId: r.project_id,
    refSetId: r.ref_set_id,
    refImageId: r.ref_image_id,
    refUrl: toPublicUrl(r.ref_path),
    refTitle: r.ref_title,
    sort: r.sort,
    prompt: r.prompt,
    promptStatus: r.prompt_status,
    promptModel: r.prompt_model,
    promptNote: jparse(r.prompt_note, {}),
    promptError: r.prompt_error,
    promptConfirmed: !!r.prompt_confirmed,
    stage: r.stage,
    currentGenerationId: r.current_generation_id,
    imageCount: r.image_count,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    roundCount: store.get('SELECT COUNT(*) AS n FROM generations WHERE item_id=?', r.id)?.n || 0,
  };
  if (r.current_generation_id) {
    const g = store.get('SELECT * FROM generations WHERE id = ?', r.current_generation_id);
    if (g) out.current = mapGeneration(g);
  }
  if (opts.history) {
    out.history = store
      .all('SELECT * FROM generations WHERE item_id = ? ORDER BY created_at ASC', r.id)
      .map(mapGeneration);
  }
  return out;
}

function mapJob(r) {
  return {
    id: r.id,
    lane: r.lane,
    type: r.type,
    status: r.status,
    priority: r.priority,
    payload: jparse(r.payload, {}),
    result: jparse(r.result, {}),
    error: r.error,
    attempts: r.attempts,
    maxAttempts: r.max_attempts,
    groupKey: r.group_key,
    createdBy: r.created_by,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    startedAt: r.started_at,
    finishedAt: r.finished_at,
  };
}

/* ==================================================================== */
/* 路由                                                                 */
/* ==================================================================== */

const api = new Router();
registerOutputs(api, store);

/* ---------------- 认证 ---------------- */

api.post('/api/auth/login', async (ctx) => {
  const body = await readJson(ctx.req);
  const { user, token } = auth.login(body.username, body.password);
  setCookie(ctx.res, COOKIE, token, { maxAge: config.sessionDays * 86400 });
  logEvent(store, 'info', 'auth', `${user.name} 登录`, {});
  return { user };
});

api.post('/api/auth/register', async (ctx) => {
  const body = await readJson(ctx.req);
  const { user, token } = auth.register(body);
  setCookie(ctx.res, COOKIE, token, { maxAge: config.sessionDays * 86400 });
  return { user };
});

api.post('/api/auth/logout', async (ctx) => {
  auth.logout(ctx.req);
  setCookie(ctx.res, COOKIE, '', { maxAge: 0 });
  return { ok: true };
});

api.get('/api/auth/me', async (ctx) => ({ user: mapUser(ctx.user), settings: getSettings(store) }));

api.get('/api/health', async () => ({ ok: true, at: nowIso(), version: 2 }));

api.post('/api/auth/password', async (ctx) => {
  const body = await readJson(ctx.req);
  auth.changePassword(ctx.user.id, body.oldPassword, body.newPassword);
  return { ok: true };
});

/* ---------------- 账号管理（仅管理员） ---------------- */

/** 管理员守卫：非管理员一律 403 */
function requireAdmin(ctx) {
  if (!ctx.user?.is_admin) throw new HttpError(403, '仅管理员可访问');
  return ctx.user;
}

api.get('/api/users', async (ctx) => {
  requireAdmin(ctx);
  return {
    users: store.all('SELECT id,username,name,is_admin,created_at,last_login_at FROM users ORDER BY created_at').map((u) => ({
      id: u.id, username: u.username, name: u.name, isAdmin: !!u.is_admin, createdAt: u.created_at, lastLoginAt: u.last_login_at,
    })),
  };
});

/** 管理员新增账号 */
api.post('/api/users', async (ctx) => {
  requireAdmin(ctx);
  const body = await readJson(ctx.req);
  const username = String(body.username || '').trim();
  if (!/^[a-zA-Z0-9_.-]{3,32}$/.test(username)) throw bad('账号需为 3-32 位字母、数字、下划线或点');
  if (String(body.password || '').length < 6) throw bad('初始密码至少 6 位');
  if (store.get('SELECT id FROM users WHERE username = ?', username)) throw bad('该账号已存在');
  const { hash, salt } = hashPassword(body.password);
  const id = newId('u');
  store.run(
    'INSERT INTO users(id,username,name,pass_hash,pass_salt,is_admin,created_at) VALUES(?,?,?,?,?,?,?)',
    id, username, String(body.name || username).slice(0, 40), hash, salt,
    body.isAdmin ? 1 : 0, nowIso(),
  );
  logEvent(store, 'info', 'auth', `管理员 ${ctx.user.name} 创建账号 ${username}`, {});
  return {
    user: mapUser(store.get('SELECT * FROM users WHERE id = ?', id)),
  };
});

/** 管理员修改他人账号（姓名 / 重置密码 / 管理员权限） */
api.patch('/api/users/:id', async (ctx) => {
  requireAdmin(ctx);
  const target = store.get('SELECT * FROM users WHERE id = ?', ctx.params.id);
  if (!target) throw notFound('账号不存在');
  const body = await readJson(ctx.req);
  const sets = [];
  const args = [];

  if (body.name !== undefined) {
    sets.push('name = ?');
    args.push(String(body.name).slice(0, 40));
  }
  if (body.password !== undefined && body.password !== '') {
    if (String(body.password).length < 6) throw bad('密码至少 6 位');
    const { hash, salt } = hashPassword(body.password);
    sets.push('pass_hash = ?');
    args.push(hash);
    sets.push('pass_salt = ?');
    args.push(salt);
    // 改密码后强制该账号重新登录
    store.run('DELETE FROM sessions WHERE user_id = ?', target.id);
  }
  if (body.isAdmin !== undefined) {
    // 不允许把最后一个管理员降级，否则没人能再进后台
    if (!body.isAdmin && target.is_admin) {
      const admins = store.get('SELECT COUNT(*) AS n FROM users WHERE is_admin = 1')?.n || 0;
      if (admins <= 1) throw bad('至少需要保留一个管理员');
    }
    sets.push('is_admin = ?');
    args.push(body.isAdmin ? 1 : 0);
  }

  if (sets.length) {
    args.push(target.id);
    store.run(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`, ...args);
  }
  logEvent(store, 'info', 'auth', `管理员 ${ctx.user.name} 修改账号 ${target.username}`, {});
  return { user: mapUser(store.get('SELECT * FROM users WHERE id = ?', target.id)) };
});

/** 管理员删除账号 */
api.del('/api/users/:id', async (ctx) => {
  requireAdmin(ctx);
  const target = store.get('SELECT * FROM users WHERE id = ?', ctx.params.id);
  if (!target) throw notFound('账号不存在');
  if (target.id === ctx.user.id) throw bad('不能删除当前登录的账号');
  if (target.is_admin) {
    const admins = store.get('SELECT COUNT(*) AS n FROM users WHERE is_admin = 1')?.n || 0;
    if (admins <= 1) throw bad('至少需要保留一个管理员');
  }
  store.run('DELETE FROM users WHERE id = ?', target.id);
  logEvent(store, 'info', 'auth', `管理员 ${ctx.user.name} 删除账号 ${target.username}`, {});
  return { ok: true };
});

/* ---------------- 总览 ---------------- */

api.get('/api/dashboard', async () => {
  const q = queue.pendingCounts();
  return {
    counts: {
      skus: store.get('SELECT COUNT(*) AS n FROM skus')?.n || 0,
      refSets: store.get('SELECT COUNT(*) AS n FROM ref_sets')?.n || 0,
      refImages: store.get('SELECT COUNT(*) AS n FROM ref_images')?.n || 0,
      projects: store.get('SELECT COUNT(*) AS n FROM projects')?.n || 0,
      items: store.get('SELECT COUNT(*) AS n FROM project_items')?.n || 0,
      generated: store.get("SELECT COUNT(*) AS n FROM generations WHERE status='done'")?.n || 0,
      failed: store.get("SELECT COUNT(*) AS n FROM generations WHERE status='failed'")?.n || 0,
      running: q,
    },
    recentProjects: store
      .all('SELECT * FROM projects ORDER BY updated_at DESC LIMIT 6')
      .map((p) => projectSummary(p)),
    recentItems: store
      .all("SELECT * FROM project_items WHERE stage IN ('generated','fixing') ORDER BY updated_at DESC LIMIT 8")
      .map((r) => mapItem(r)),
    liveJobs: store
      .all("SELECT * FROM jobs WHERE status IN ('queued','running') ORDER BY priority DESC, created_at ASC LIMIT 20")
      .map(mapJob),
    events: store.all('SELECT * FROM events ORDER BY id DESC LIMIT 30').map((e) => ({
      id: e.id, level: e.level, scope: e.scope, message: e.message, data: jparse(e.data, {}), createdAt: e.created_at,
    })),
  };
});

function projectSummary(p) {
  if (!p) return null;
  const items = store.get('SELECT COUNT(*) AS n FROM project_items WHERE project_id=?', p.id)?.n || 0;
  const done = store.get("SELECT COUNT(*) AS n FROM project_items WHERE project_id=? AND stage='generated'", p.id)?.n || 0;
  const pending = store.get(
    "SELECT COUNT(*) AS n FROM project_items WHERE project_id=? AND stage IN ('prompt_pending','prompt_running','prompt_ready','queued','generating','fixing')",
    p.id,
  )?.n || 0;
  const cover = store.get(
    "SELECT ref_path FROM project_items WHERE project_id=? ORDER BY sort LIMIT 1",
    p.id,
  );
  return {
    id: p.id,
    name: p.name,
    skuId: p.sku_id,
    skuCode: p.sku_code,
    colorVersions: jparse(p.color_versions, []),
    note: p.note,
    status: p.status,
    folderId: p.folder_id || null,
    createdAt: p.created_at,
    updatedAt: p.updated_at,
    itemCount: items,
    doneCount: done,
    pendingCount: pending,
    cover: cover?.ref_path ? toPublicUrl(cover.ref_path) : '',
  };
}

/* ---------------- 项目文件夹 ---------------- */

function mapFolder(f) {
  if (!f) return null;
  const projectCount = store.get('SELECT COUNT(*) AS n FROM projects WHERE folder_id = ?', f.id)?.n || 0;
  const childCount = store.get('SELECT COUNT(*) AS n FROM project_folders WHERE parent_id = ?', f.id)?.n || 0;
  return {
    id: f.id,
    name: f.name,
    parentId: f.parent_id || null,
    sort: f.sort,
    projectCount,
    childCount,
    createdAt: f.created_at,
    updatedAt: f.updated_at,
  };
}

api.get('/api/project-folders', async () => {
  const rows = store.all('SELECT * FROM project_folders ORDER BY sort ASC, name ASC');
  return { items: rows.map(mapFolder) };
});

api.post('/api/project-folders', async (ctx) => {
  const body = await readJson(ctx.req);
  const name = String(body.name || '').trim();
  if (!name) throw bad('文件夹名称必填');
  const parentId = body.parentId || null;
  if (parentId && !store.get('SELECT id FROM project_folders WHERE id = ?', parentId)) {
    throw bad('父文件夹不存在');
  }
  const id = newId('fld');
  store.run(
    'INSERT INTO project_folders(id,name,parent_id,sort,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?)',
    id, name, parentId, Number(body.sort) || 0, ctx.user.id, nowIso(), nowIso(),
  );
  return { folder: mapFolder(store.get('SELECT * FROM project_folders WHERE id = ?', id)) };
});

api.patch('/api/project-folders/:id', async (ctx) => {
  const body = await readJson(ctx.req);
  const row = store.get('SELECT * FROM project_folders WHERE id = ?', ctx.params.id);
  if (!row) throw notFound('文件夹不存在');
  const sets = [];
  const args = [];
  if (body.name !== undefined) {
    const name = String(body.name).trim();
    if (!name) throw bad('名称不能为空');
    sets.push('name = ?');
    args.push(name);
  }
  if (body.parentId !== undefined) {
    const pid = body.parentId || null;
    if (pid === row.id) throw bad('不能把文件夹移到自己里面');
    // 防环：父链上不能出现自己
    let cur = pid;
    let guard = 0;
    while (cur && guard++ < 50) {
      if (cur === row.id) throw bad('不能把文件夹移进自己的子文件夹');
      cur = store.get('SELECT parent_id FROM project_folders WHERE id = ?', cur)?.parent_id || null;
    }
    sets.push('parent_id = ?');
    args.push(pid);
  }
  if (body.sort !== undefined) {
    sets.push('sort = ?');
    args.push(Number(body.sort) || 0);
  }
  if (sets.length) {
    sets.push('updated_at = ?');
    args.push(nowIso(), row.id);
    store.run(`UPDATE project_folders SET ${sets.join(', ')} WHERE id = ?`, ...args);
  }
  return { folder: mapFolder(store.get('SELECT * FROM project_folders WHERE id = ?', row.id)) };
});

api.del('/api/project-folders/:id', async (ctx) => {
  const row = store.get('SELECT * FROM project_folders WHERE id = ?', ctx.params.id);
  if (!row) throw notFound('文件夹不存在');
  const mode = ctx.query.mode || 'move'; // move=项目移出到根；delete=连项目一起删
  const projects = store.all('SELECT * FROM projects WHERE folder_id = ?', row.id);
  if (mode === 'delete') {
    for (const p of projects) {
      for (const g of store.all('SELECT * FROM generations WHERE project_id = ?', p.id)) {
        for (const img of jparse(g.images, [])) removeFile(img.path);
      }
    }
    store.run('DELETE FROM projects WHERE folder_id = ?', row.id);
  } else {
    store.run('UPDATE projects SET folder_id = NULL WHERE folder_id = ?', row.id);
  }
  // 子文件夹上提一层
  store.run('UPDATE project_folders SET parent_id = ? WHERE parent_id = ?', row.parent_id || null, row.id);
  store.run('DELETE FROM project_folders WHERE id = ?', row.id);
  return { ok: true, removedProjects: mode === 'delete' ? projects.length : 0 };
});

/* ---------------- SKU ---------------- */

api.get('/api/skus', async (ctx) => {
  const q = ctx.query.q || '';
  const type = ctx.query.type || '';
  const page = Math.max(1, Number(ctx.query.page) || 1);
  const size = clamp(ctx.query.size || 60, 1, 200);
  const like = `%${q}%`;
  const rows = store.all(
    `SELECT s.*, (SELECT COUNT(*) FROM sku_assets a WHERE a.sku_id = s.id) AS asset_count
     FROM skus s
      WHERE (? = '' OR s.code LIKE ? OR s.name LIKE ? OR s.brand LIKE ? OR s.series LIKE ?) AND (? = '' OR s.sku_type = ?)
     ORDER BY s.updated_at DESC LIMIT ? OFFSET ?`,
    q, like, like, like, like, type, type, size, (page - 1) * size,
  );
  const total = store.get(
    `SELECT COUNT(*) AS n FROM skus WHERE (? = '' OR code LIKE ? OR name LIKE ? OR brand LIKE ? OR series LIKE ?) AND (? = '' OR sku_type = ?)`,
    q, like, like, like, like, type, type,
  )?.n || 0;
  const items = rows.map((r) => {
    const cover = store.get('SELECT * FROM sku_assets WHERE sku_id=? ORDER BY sort, created_at LIMIT 1', r.id);
    return { ...mapSku(r), cover: cover ? toPublicUrl(cover.file_path) : '' };
  });
  return { items, total, page, size };
});

api.post('/api/skus', async (ctx) => {
  const body = await readJson(ctx.req);
  const code = String(body.code || '').trim();
  if (!code) throw bad('款号必填');
  if (store.get('SELECT id FROM skus WHERE code = ?', code)) throw bad('该款号已存在');
  if (body.type !== undefined && !['shoes','clothing','pants','accessories'].includes(String(body.type))) throw bad('不支持的 SKU 类型');
  const id = newId('sku');
  store.run(
     `INSERT INTO skus(id,code,name,brand,series,category,colors,sku_type,note,status,created_by,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
     id, code, body.name || '', body.brand || '', body.series || '', body.category || '',
     body.colors || '', body.type || 'shoes', body.note || '', 'active', ctx.user.id, nowIso(), nowIso(),
   );
   for (const [i, v] of (body.colorVersions || []).entries()) {
     const name = String(v.name || '').trim();
     if (name) store.run('INSERT INTO sku_color_versions(id,sku_id,name,swatch,sort,created_at) VALUES(?,?,?,?,?,?)', newId('color'), id, name, v.swatch || '', i, nowIso());
   }
  return { sku: mapSku(store.get('SELECT * FROM skus WHERE id = ?', id), true) };
});

api.get('/api/skus/:id', async (ctx) => {
  const row = store.get('SELECT * FROM skus WHERE id = ?', ctx.params.id);
  if (!row) throw notFound('SKU 不存在');
  return { sku: mapSku(row, true) };
});

api.patch('/api/skus/:id', async (ctx) => {
  const body = await readJson(ctx.req);
  const row = store.get('SELECT * FROM skus WHERE id = ?', ctx.params.id);
  if (!row) throw notFound('SKU 不存在');
  if (body.type !== undefined && !['shoes','clothing','pants','accessories'].includes(String(body.type))) throw bad('不支持的 SKU 类型');
   const fields = ['code', 'name', 'brand', 'series', 'category', 'colors', 'note', 'status'];
  const sets = [];
  const args = [];
   for (const f of fields) {
    if (body[f] !== undefined) {
      sets.push(`${f} = ?`);
      args.push(String(body[f]));
   }
   }
   if (body.type !== undefined) { sets.push('sku_type=?'); args.push(String(body.type)); }
   if (Array.isArray(body.colorVersions)) {
     store.run('DELETE FROM sku_color_versions WHERE sku_id=?', row.id);
     for (const [i, v] of body.colorVersions.entries()) {
       const name = String(v.name || '').trim();
       if (name) store.run('INSERT INTO sku_color_versions(id,sku_id,name,swatch,sort,created_at) VALUES(?,?,?,?,?,?)', newId('color'), row.id, name, v.swatch || '', i, nowIso());
     }
   }
  if (!sets.length) return { sku: mapSku(row, true) };
  sets.push('updated_at = ?');
  args.push(nowIso(), ctx.params.id);
  store.run(`UPDATE skus SET ${sets.join(', ')} WHERE id = ?`, ...args);
  return { sku: mapSku(store.get('SELECT * FROM skus WHERE id = ?', ctx.params.id), true) };
});

api.del('/api/skus/:id', async (ctx) => {
  const row = store.get('SELECT * FROM skus WHERE id = ?', ctx.params.id);
  if (!row) throw notFound('SKU 不存在');
  for (const a of store.all('SELECT * FROM sku_assets WHERE sku_id = ?', row.id)) removeFile(a.file_path);
  store.run('DELETE FROM skus WHERE id = ?', row.id);
  return { ok: true };
});

api.post('/api/skus/:id/assets', async (ctx) => {
  const row = store.get('SELECT * FROM skus WHERE id = ?', ctx.params.id);
  if (!row) throw notFound('SKU 不存在');
  const parts = await readMultipart(ctx);
  const files = parts.filter((p) => p.filename);
  if (!files.length) throw bad('没有收到文件');
  const created = [];
  const startSort = store.get('SELECT COALESCE(MAX(sort),0) AS m FROM sku_assets WHERE sku_id=?', row.id)?.m || 0;
  let i = 0;
  for (const f of files) {
     const angle = angleFromField(parts, f) || 'other';
     const colorVersion = parts.find((p) => p.name === `color:${f.filename}`)?.data.toString('utf8') || parts.find((p) => p.name === 'colorVersion')?.data.toString('utf8') || '';
    const stored = await saveImage('sku', f.data, { name: `${row.code}-${angle}` });
    const rel = path.relative(paths.uploads, stored.filePath).split(path.sep).join('/');
    const sizeInfo = imageSize(f.data);
    const id = newId('asset');
    store.run(
       `INSERT INTO sku_assets(id,sku_id,angle,color_version,file_path,file_name,mime,bytes,width,height,sort,created_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
       id, row.id, angle, colorVersion, rel, f.filename, stored.mime, stored.bytes, sizeInfo.width, sizeInfo.height, startSort + i + 1, nowIso(),
    );
    created.push(mapAsset(store.get('SELECT * FROM sku_assets WHERE id = ?', id)));
    i++;
  }
  store.run('UPDATE skus SET updated_at = ? WHERE id = ?', nowIso(), row.id);
  return { assets: created };
});

api.patch('/api/sku-assets/:id', async (ctx) => {
  const body = await readJson(ctx.req);
  const row = store.get('SELECT * FROM sku_assets WHERE id = ?', ctx.params.id);
  if (!row) throw notFound('图片不存在');
  if (body.angle !== undefined) store.run('UPDATE sku_assets SET angle = ? WHERE id = ?', String(body.angle), row.id);
  if (body.colorVersion !== undefined) store.run('UPDATE sku_assets SET color_version=? WHERE id=?', String(body.colorVersion), row.id);
  if (body.sort !== undefined) store.run('UPDATE sku_assets SET sort = ? WHERE id = ?', Number(body.sort) || 0, row.id);
  return { asset: mapAsset(store.get('SELECT * FROM sku_assets WHERE id = ?', row.id)) };
});

api.del('/api/sku-assets/:id', async (ctx) => {
  const row = store.get('SELECT * FROM sku_assets WHERE id = ?', ctx.params.id);
  if (!row) throw notFound('图片不存在');
  removeFile(row.file_path);
  store.run('DELETE FROM sku_assets WHERE id = ?', row.id);
  return { ok: true };
});

function angleFromField(parts, filePart) {
  const f = parts.find((p) => p.name === `angle:${filePart.filename}` || p.name === 'angle' && parts.filter((x) => x.filename).length === 1);
  return f ? f.data.toString('utf8') : '';
}

/* ---------------- 参考图库 ---------------- */

api.get('/api/ref-sets', async (ctx) => {
  const q = ctx.query.q || '';
  const like = `%${q}%`;
  const rows = store.all(
    `SELECT rs.*,
       (SELECT COUNT(*) FROM ref_images ri WHERE ri.set_id = rs.id) AS image_count,
        (SELECT file_path FROM ref_images ri WHERE ri.set_id = rs.id ORDER BY sort, created_at LIMIT 1) AS cover_path
     FROM ref_sets rs
     WHERE ? = '' OR rs.name LIKE ? OR rs.category LIKE ?
     ORDER BY rs.updated_at DESC LIMIT 200`,
    q, like, like,
  );
   return { items: rows.map((r) => mapRefSet(r)), folders: store.all('SELECT id,name,parent_id FROM ref_folders ORDER BY sort,name') };
});

api.post('/api/ref-folders', async (ctx) => {
  const body = await readJson(ctx.req);
  const name = String(body.name || '').trim();
  if (!name) throw bad('文件夹名称必填');
  const id = newId('rfd');
  store.run('INSERT INTO ref_folders(id,name,parent_id,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?)', id, name, body.parentId || null, ctx.user.id, nowIso(), nowIso());
  return { folder: { id, name, parentId: body.parentId || '' } };
});

api.patch('/api/ref-folders/:id', async (ctx) => {
  const body = await readJson(ctx.req);
  const row = store.get('SELECT * FROM ref_folders WHERE id=?', ctx.params.id);
  if (!row) throw notFound('文件夹不存在');
  const name = String(body.name ?? row.name).trim();
  if (!name) throw bad('文件夹名称必填');
  store.run('UPDATE ref_folders SET name=?,updated_at=? WHERE id=?', name, nowIso(), row.id);
  return { folder:{ id:row.id,name,parentId:row.parent_id || '' } };
});

api.del('/api/ref-folders/:id', async (ctx) => {
  const row = store.get('SELECT * FROM ref_folders WHERE id=?', ctx.params.id);
  if (!row) throw notFound('文件夹不存在');
  // Preserve sets and subfolders: unlink sets and promote children to this folder's parent.
  store.run('UPDATE ref_sets SET folder_id=NULL WHERE folder_id=?', row.id);
  store.run('UPDATE ref_folders SET parent_id=?,updated_at=? WHERE parent_id=?', row.parent_id || null, nowIso(), row.id);
  store.run('DELETE FROM ref_folders WHERE id=?', row.id);
  return { ok:true };
});

api.post('/api/ref-sets', async (ctx) => {
  const body = await readJson(ctx.req);
  const name = String(body.name || '').trim();
  if (!name) throw bad('套系名称必填');
  const id = newId('set');
  store.run(
     'INSERT INTO ref_sets(id,name,category,folder_id,note,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)',
     id, name, body.category || '', body.folderId || null, body.note || '', ctx.user.id, nowIso(), nowIso(),
  );
  return { set: mapRefSet(store.get('SELECT * FROM ref_sets WHERE id = ?', id), true) };
});

api.get('/api/ref-sets/:id', async (ctx) => {
  const row = store.get('SELECT * FROM ref_sets WHERE id = ?', ctx.params.id);
  if (!row) throw notFound('套系不存在');
  return { set: mapRefSet(row, true) };
});

api.patch('/api/ref-sets/:id', async (ctx) => {
  const body = await readJson(ctx.req);
  const row = store.get('SELECT * FROM ref_sets WHERE id = ?', ctx.params.id);
  if (!row) throw notFound('套系不存在');
  const sets = [];
  const args = [];
   for (const f of ['name', 'category', 'note']) {
    if (body[f] !== undefined) {
      sets.push(`${f} = ?`);
      args.push(String(body[f]));
   }
  }
   if (body.folderId !== undefined) { sets.push('folder_id=?'); args.push(body.folderId || null); }
  if (sets.length) {
    sets.push('updated_at = ?');
    args.push(nowIso(), row.id);
    store.run(`UPDATE ref_sets SET ${sets.join(', ')} WHERE id = ?`, ...args);
  }
  return { set: mapRefSet(store.get('SELECT * FROM ref_sets WHERE id = ?', row.id), true) };
});

api.del('/api/ref-sets/:id', async (ctx) => {
  const row = store.get('SELECT * FROM ref_sets WHERE id = ?', ctx.params.id);
  if (!row) throw notFound('套系不存在');
  for (const img of store.all('SELECT * FROM ref_images WHERE set_id = ?', row.id)) removeFile(img.file_path);
  store.run('DELETE FROM ref_sets WHERE id = ?', row.id);
  return { ok: true };
});

api.post('/api/ref-sets/:id/images', async (ctx) => {
  const row = store.get('SELECT * FROM ref_sets WHERE id = ?', ctx.params.id);
  if (!row) throw notFound('套系不存在');
  const parts = await readMultipart(ctx);
  const files = parts.filter((p) => p.filename);
  if (!files.length) throw bad('没有收到文件');
  const startSort = store.get('SELECT COALESCE(MAX(sort),0) AS m FROM ref_images WHERE set_id=?', row.id)?.m || 0;
  const created = [];
  let i = 0;
  for (const f of files) {
    const titleField = parts.find((p) => p.name === `title:${f.filename}`);
    const title = titleField ? titleField.data.toString('utf8') : f.filename.replace(/\.[^.]+$/, '');
    const stored = await saveImage('refs', f.data, { name: title || row.name });
    const rel = path.relative(paths.uploads, stored.filePath).split(path.sep).join('/');
    const sizeInfo = imageSize(f.data);
    const id = newId('refimg');
    store.run(
      `INSERT INTO ref_images(id,set_id,file_path,file_name,title,scene,note,mime,bytes,width,height,sort,created_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      id, row.id, rel, f.filename, title, '', '', stored.mime, stored.bytes, sizeInfo.width, sizeInfo.height, startSort + i + 1, nowIso(),
    );
    created.push(mapRefImage(store.get('SELECT * FROM ref_images WHERE id = ?', id)));
    i++;
  }
  store.run('UPDATE ref_sets SET updated_at = ? WHERE id = ?', nowIso(), row.id);
  return { images: created };
});

api.patch('/api/ref-images/:id', async (ctx) => {
  const body = await readJson(ctx.req);
  const row = store.get('SELECT * FROM ref_images WHERE id = ?', ctx.params.id);
  if (!row) throw notFound('图片不存在');
  const sets = [];
  const args = [];
  for (const f of ['title', 'scene', 'note']) {
    if (body[f] !== undefined) {
      sets.push(`${f} = ?`);
      args.push(String(body[f]));
    }
  }
  if (body.sort !== undefined) {
    sets.push('sort = ?');
    args.push(Number(body.sort) || 0);
  }
  if (sets.length) {
    args.push(row.id);
    store.run(`UPDATE ref_images SET ${sets.join(', ')} WHERE id = ?`, ...args);
  }
  return { image: mapRefImage(store.get('SELECT * FROM ref_images WHERE id = ?', row.id)) };
});

api.del('/api/ref-images/:id', async (ctx) => {
  const row = store.get('SELECT * FROM ref_images WHERE id = ?', ctx.params.id);
  if (!row) throw notFound('图片不存在');
  removeFile(row.file_path);
  store.run('DELETE FROM ref_images WHERE id = ?', row.id);
  return { ok: true };
});

/* ---------------- 项目 / 工作台 ---------------- */

api.get('/api/projects', async (ctx) => {
  const q = ctx.query.q || '';
  const like = `%${q}%`;
  // folder=根目录筛选：'' 或未传表示全部；'root' 表示未归类；其他为具体文件夹 id
  const folder = ctx.query.folder || '';
  let sql = `SELECT * FROM projects WHERE (? = '' OR name LIKE ? OR sku_code LIKE ?)`;
  const args = [q, like, like];
  if (folder === 'root') {
    sql += ' AND (folder_id IS NULL OR folder_id = \'\')';
  } else if (folder) {
    sql += ' AND folder_id = ?';
    args.push(folder);
  }
  sql += ' ORDER BY updated_at DESC LIMIT 500';
  const rows = store.all(sql, ...args);
  return { items: rows.map((r) => projectSummary(r)) };
});

api.post('/api/projects', async (ctx) => {
  const body = await readJson(ctx.req);
  const name = String(body.name || '').trim();
  if (!name) throw bad('项目名称必填');
  const sku = body.skuId ? store.get('SELECT * FROM skus WHERE id = ?', body.skuId) : null;
  if (body.skuId && !sku) throw bad('所选产品不存在');
  const id = newId('prj');
  const folderId = body.folderId && store.get('SELECT id FROM project_folders WHERE id = ?', body.folderId) ? body.folderId : null;
  const colorVersions = Array.isArray(body.colorVersions) ? body.colorVersions.map(String).filter(Boolean) : [];
  store.run(
    `INSERT INTO projects(id,name,sku_id,sku_code,color_versions,note,status,folder_id,created_by,created_at,updated_at)
     VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
    id, name, sku ? sku.id : null, sku ? sku.code : '', JSON.stringify(colorVersions), body.note || '', 'active', folderId, ctx.user.id, nowIso(), nowIso(),
  );
  return { project: projectSummary(store.get('SELECT * FROM projects WHERE id = ?', id)) };
});

api.get('/api/projects/:id', async (ctx) => {
  const row = store.get('SELECT * FROM projects WHERE id = ?', ctx.params.id);
  if (!row) throw notFound('项目不存在');
  const items = store.all('SELECT * FROM project_items WHERE project_id = ? ORDER BY sort ASC, created_at ASC', row.id);
  const sku = row.sku_id ? store.get('SELECT * FROM skus WHERE id = ?', row.sku_id) : null;
  return {
    project: projectSummary(row),
    sku: sku ? mapSku(sku, true) : null,
      items: items.map((i) => mapItem(i, { history: true })),
    channels: {
      llm: publicChannel(getChannel(store, null, 'llm')),
      image: publicChannel(getChannel(store, null, 'image')),
    },
  };
});

api.patch('/api/projects/:id', async (ctx) => {
  const body = await readJson(ctx.req);
  const row = store.get('SELECT * FROM projects WHERE id = ?', ctx.params.id);
  if (!row) throw notFound('项目不存在');
  const sets = [];
  const args = [];
  if (body.name !== undefined) { sets.push('name = ?'); args.push(String(body.name)); }
  if (body.note !== undefined) { sets.push('note = ?'); args.push(String(body.note)); }
  if (body.colorVersions !== undefined) { sets.push('color_versions = ?'); args.push(JSON.stringify(Array.isArray(body.colorVersions) ? body.colorVersions.map(String).filter(Boolean) : [])); }
  if (body.status !== undefined) { sets.push('status = ?'); args.push(String(body.status)); }
  if (body.skuId !== undefined) {
    const sku = body.skuId ? store.get('SELECT * FROM skus WHERE id = ?', body.skuId) : null;
    if (body.skuId && !sku) throw bad('所选产品不存在');
    if (body.skuId !== row.sku_id && body.colorVersions === undefined) sets.push("color_versions='[]'");
    sets.push('sku_id = ?'); args.push(sku ? sku.id : null);
    sets.push('sku_code = ?'); args.push(sku ? sku.code : '');
  }
  if (body.folderId !== undefined) {
    const fid = body.folderId && store.get('SELECT id FROM project_folders WHERE id = ?', body.folderId) ? body.folderId : null;
    sets.push('folder_id = ?');
    args.push(fid);
  }
  if (sets.length) {
    sets.push('updated_at = ?');
    args.push(nowIso(), row.id);
    store.run(`UPDATE projects SET ${sets.join(', ')} WHERE id = ?`, ...args);
  }
  return { project: projectSummary(store.get('SELECT * FROM projects WHERE id = ?', row.id)) };
});

api.del('/api/projects/:id', async (ctx) => {
  const row = store.get('SELECT * FROM projects WHERE id = ?', ctx.params.id);
  if (!row) throw notFound('项目不存在');
  queue.cancelWhere("payload LIKE ?", [`%"projectId":"${row.id}"%`]);
  for (const g of store.all('SELECT * FROM generations WHERE project_id = ?', row.id)) {
    for (const img of jparse(g.images, [])) removeFile(img.path);
  }
  store.run('DELETE FROM projects WHERE id = ?', row.id);
  return { ok: true };
});

/** 添加参考图到项目条目（支持整套 / 单张） */
api.post('/api/projects/:id/items', async (ctx) => {
  const body = await readJson(ctx.req);
  const project = store.get('SELECT * FROM projects WHERE id = ?', ctx.params.id);
  if (!project) throw notFound('项目不存在');
  const targets = [];
  if (body.setIds?.length) {
    for (const setId of body.setIds) {
      const imgs = store.all('SELECT * FROM ref_images WHERE set_id = ? ORDER BY sort, created_at', setId);
      for (const img of imgs) targets.push(img);
    }
  }
  if (body.imageIds?.length) {
    for (const imgId of body.imageIds) {
      const img = store.get('SELECT * FROM ref_images WHERE id = ?', imgId);
      if (img && !targets.some((t) => t.id === img.id)) targets.push(img);
    }
  }
  const startSort = store.get('SELECT COALESCE(MAX(sort),0) AS m FROM project_items WHERE project_id=?', project.id)?.m || 0;
  const created = [];
  const ts = nowIso();
  let i = 0;
  for (const img of targets) {
    // 去重：同一参考图在同一项目中只保留一条
    const dup = store.get('SELECT id FROM project_items WHERE project_id=? AND ref_image_id=?', project.id, img.id);
    if (dup) continue;
    const id = newId('item');
    store.run(
      `INSERT INTO project_items(id,project_id,ref_set_id,ref_image_id,ref_path,ref_title,sort,prompt,prompt_status,
        prompt_model,prompt_note,prompt_error,prompt_confirmed,stage,current_generation_id,image_count,created_at,updated_at)
       VALUES(?,?,?,?,?,?,?,'','idle','','{}','',0,'prompt_pending',NULL,0,?,?)`,
      id, project.id, img.set_id, img.id, img.file_path, img.title || img.file_name, startSort + i + 1, ts, ts,
    );
    created.push(mapItem(store.get('SELECT * FROM project_items WHERE id = ?', id)));
    i++;
  }
  store.run('UPDATE projects SET updated_at = ? WHERE id = ?', ts, project.id);
  return { items: created, project: projectSummary(store.get('SELECT * FROM projects WHERE id = ?', project.id)) };
});

api.del('/api/project-items/:id', async (ctx) => {
  const row = store.get('SELECT * FROM project_items WHERE id = ?', ctx.params.id);
  if (!row) throw notFound('条目不存在');
  queue.cancelWhere('payload LIKE ?', [`%"itemId":"${row.id}"%`]);
  for (const g of store.all('SELECT * FROM generations WHERE item_id = ?', row.id)) {
    for (const img of jparse(g.images, [])) removeFile(img.path);
  }
  store.run('DELETE FROM project_items WHERE id = ?', row.id);
  store.run('UPDATE projects SET updated_at = ? WHERE id = ?', nowIso(), row.project_id);
  return { ok: true };
});

/** 批量/单张编写提示词 */
api.post('/api/projects/:id/prompt', async (ctx) => {
  const body = await readJson(ctx.req);
  const project = store.get('SELECT * FROM projects WHERE id = ?', ctx.params.id);
  if (!project) throw notFound('项目不存在');
  const itemIds = body.itemIds?.length
    ? body.itemIds
    : store.all('SELECT id FROM project_items WHERE project_id = ?', project.id).map((r) => r.id);
  if (!itemIds.length) throw bad('没有可处理的条目');
  const channel = getChannel(store, body.channelId, 'llm');
  if (!channel) throw bad('未配置提示词通道');
  const jobIds = [];
  for (const itemId of itemIds) {
    const item = store.get('SELECT * FROM project_items WHERE id = ?', itemId);
    if (!item || item.project_id !== project.id) continue;
    if (item.prompt_status === 'running') continue;
    store.run("UPDATE project_items SET prompt_status='queued', prompt_error='', updated_at=? WHERE id=?", nowIso(), itemId);
    jobIds.push(
      queue.enqueue({
        lane: 'llm',
        type: 'prompt.write',
        payload: { itemId, projectId: project.id, channelId: body.channelId || null, extraHint: body.extraHint || '', colorVersion: body.colorVersion || '', multiShoe: !!body.multiShoe, soleVisible: !!body.soleVisible },
        createdBy: ctx.user.id,
        groupKey: `prompt:${project.id}`,
      }),
    );
  }
  pumpSoon();
  return { queued: jobIds.length, jobIds };
});

api.patch('/api/project-items/:id', async (ctx) => {
  const body = await readJson(ctx.req);
  const row = store.get('SELECT * FROM project_items WHERE id = ?', ctx.params.id);
  if (!row) throw notFound('条目不存在');
  const sets = [];
  const args = [];
  if (body.prompt !== undefined) {
    sets.push('prompt = ?');
    args.push(String(body.prompt));
    if (row.prompt_status !== 'done') {
      sets.push("prompt_status = 'done'");
    }
    if (body.confirmed === undefined) {
      sets.push('prompt_confirmed = 1');
    }
  }
  if (body.confirmed !== undefined) {
    sets.push('prompt_confirmed = ?');
    args.push(body.confirmed ? 1 : 0);
  }
  if (sets.length) {
    sets.push('updated_at = ?');
    args.push(nowIso(), row.id);
    store.run(`UPDATE project_items SET ${sets.join(', ')} WHERE id = ?`, ...args);
  }
  const updated = store.get('SELECT * FROM project_items WHERE id = ?', row.id);
  const stage = updated.prompt_confirmed && updated.stage === 'prompt_ready' ? 'prompt_ready' : updated.stage;
  if (stage !== updated.stage) store.run('UPDATE project_items SET stage = ? WHERE id = ?', stage, row.id);
  return { item: mapItem(store.get('SELECT * FROM project_items WHERE id = ?', row.id)) };
});

/** 触发生图：单条 / 批量 */
api.post('/api/projects/:id/generate', async (ctx) => {
  const body = await readJson(ctx.req);
  const project = store.get('SELECT * FROM projects WHERE id = ?', ctx.params.id);
  if (!project) throw notFound('项目不存在');
  const itemIds = body.itemIds?.length ? body.itemIds : [];
  if (!itemIds.length) throw bad('请选择要生成的图片');
  const channel = getChannel(store, body.channelId, 'image');
  if (!channel) throw bad('未配置生图通道');
  const settingsNow = getSettings(store);
  const created = [];
  for (const itemId of itemIds) {
    const item = store.get('SELECT * FROM project_items WHERE id = ?', itemId);
    if (!item || item.project_id !== project.id) continue;
    if (!item.prompt.trim()) continue;
    const round = (store.get('SELECT COALESCE(MAX(round),0) AS m FROM generations WHERE item_id=?', item.id)?.m || 0) + 1;
    const genId = newId('gen');
    const ts = nowIso();
    store.run(
      `INSERT INTO generations(id,project_id,item_id,round,parent_id,kind,status,prompt,channel_id,model,size,
        image_ids,images,seed,error,meta,created_by,created_at,duration_ms)
       VALUES(?,?,?,?,?,'generate','queued',?,?,?,?,'','[]','','',?,?,?,0)`,
      genId, project.id, item.id, round, null, item.prompt, channel.id, channel.model,
       body.size || settingsNow.image.size || '1024x1024',
      JSON.stringify({ n: Number(body.n) || settingsNow.image.imagesPerGeneration || 1, colorVersions: Array.isArray(body.colorVersions) && body.colorVersions.length ? body.colorVersions : jparse(project.color_versions, []), multiShoe: !!body.multiShoe, soleVisible: !!body.soleVisible }),
      ctx.user.id, ts,
    );
    store.run("UPDATE project_items SET stage='queued', current_generation_id=?, updated_at=? WHERE id=?", genId, ts, item.id);
    queue.enqueue({
      lane: 'image',
      type: 'image.generate',
      payload: { generationId: genId, projectId: project.id, itemId: item.id },
      createdBy: ctx.user.id,
      groupKey: `image:${project.id}:${item.id}`,
    });
    created.push(genId);
  }
  pumpSoon();
  return { queued: created.length, generationIds: created };
});

/* ---------------- 生成结果 / 框选返修 ---------------- */

api.get('/api/generations/:id', async (ctx) => {
  const row = store.get('SELECT * FROM generations WHERE id = ?', ctx.params.id);
  if (!row) throw notFound('生成记录不存在');
  return { generation: mapGeneration(row) };
});

api.post('/api/generations/:id/regions', async (ctx) => {
  const body = await readJson(ctx.req);
  const gen = store.get('SELECT * FROM generations WHERE id = ?', ctx.params.id);
  if (!gen) throw notFound('生成记录不存在');
  const list = Array.isArray(body.regions) ? body.regions : [];
  if (!list.length) throw bad('请至少框选一个区域');
  if (list.some(r=>!String(r.issue || '').trim())) throw bad('每个标注区都需要填写问题描述');
  const out = [];
  for (const r of list) {
    const issue = String(r.issue || '').trim();
    if (!issue) throw bad('每个标注区都需要填写问题描述');
    const id = newId('reg');
    const kind = r.kind === 'brush' ? 'brush' : 'rect';
    store.run(
      `INSERT INTO regions(id,generation_id,image_id,x,y,w,h,issue,analysis,reference_path,reference_title,status,kind,created_by,created_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,'open',?,?,?)`,
      id, gen.id, r.imageId || '', clamp(r.x, 0, 1), clamp(r.y, 0, 1), clamp(r.w, 0.002, 1), clamp(r.h, 0.002, 1),
      issue, '', '', '', kind, ctx.user.id, nowIso(),
    );
    out.push(mapRegion(store.get('SELECT * FROM regions WHERE id = ?', id)));
  }
   // 仅保存标注，不代表用户已经提交返修；状态在 /fix 明确提交时再切换为 fixing。
  return { regions: out };
});

api.post('/api/regions/:id/reference', async (ctx) => {
  const region = store.get('SELECT * FROM regions WHERE id=?', ctx.params.id);
  if (!region) throw notFound('返修区域不存在');
  const parts = await readMultipart(ctx);
  const file = parts.find((part) => part.filename);
  if (file) {
    const stored = await saveImage('region-refs', file.data, { name:file.filename });
    const rel = path.relative(paths.uploads, stored.filePath).split(path.sep).join('/');
    store.run('UPDATE regions SET reference_path=?,reference_title=? WHERE id=?', rel, file.filename, region.id);
    return { reference:{url:toPublicUrl(rel),title:file.filename} };
  }
  const bodyPart = parts.find((part) => part.name === 'assetId');
  const assetId = bodyPart?.data.toString('utf8') || '';
  const asset = store.get('SELECT * FROM sku_assets WHERE id=?', assetId);
  if (!asset) throw bad('请选 SKU 图片或上传参考图');
   // 返修参考图允许从全部 SKU 选择；当前项目绑定 SKU 只用于前端置顶展示。
  store.run('UPDATE regions SET reference_path=?,reference_title=? WHERE id=?', asset.file_path, asset.file_name, region.id);
  return { reference:{url:toPublicUrl(asset.file_path),title:asset.file_name} };
});

api.del('/api/regions/:id/reference', async (ctx) => {
  if (!store.get('SELECT id FROM regions WHERE id=?',ctx.params.id)) throw notFound('返修区域不存在');
  store.run("UPDATE regions SET reference_path='',reference_title='' WHERE id=?", ctx.params.id);
  return { ok:true };
});

api.get('/api/regions/:id/reference-options', async (ctx) => {
  const region = store.get('SELECT r.generation_id,g.project_id FROM regions r JOIN generations g ON g.id=r.generation_id WHERE r.id=?', ctx.params.id);
  if (!region) throw notFound('返修区域不存在');
  const project = store.get('SELECT sku_id FROM projects WHERE id=?', region.project_id);
  const boundSkuId = project?.sku_id || '';
  const skus = store.all('SELECT id,code,name,category,sku_type FROM skus WHERE status IS NULL OR status <> ? ORDER BY CASE WHEN id=? THEN 0 ELSE 1 END, updated_at DESC', 'archived', boundSkuId);
  const assets = store.all(`
    SELECT a.id,a.sku_id,a.file_name,a.angle,a.color_version,a.file_path,
           s.code AS sku_code,s.name AS sku_name,s.category AS sku_category
    FROM sku_assets a JOIN skus s ON s.id=a.sku_id
    WHERE s.status IS NULL OR s.status <> ?
    ORDER BY CASE WHEN a.sku_id=? THEN 0 ELSE 1 END, a.color_version,a.angle,a.sort,a.created_at
  `, 'archived', boundSkuId);
  return {
    boundSkuId,
    skus: skus.map((s) => ({ id:s.id, code:s.code, name:s.name, category:s.category, type:s.sku_type })),
    items: assets.map((asset) => ({ id:asset.id,skuId:asset.sku_id,skuCode:asset.sku_code,skuName:asset.sku_name,skuCategory:asset.sku_category,title:asset.file_name,angle:asset.angle,colorVersion:asset.color_version,url:toPublicUrl(asset.file_path) })),
  };
});

/** 提交返修：分析 + 重新生成 */
api.post('/api/generations/:id/fix', async (ctx) => {
  const body = await readJson(ctx.req);
  const gen = store.get('SELECT * FROM generations WHERE id = ?', ctx.params.id);
  if (!gen) throw notFound('生成记录不存在');
  const item = store.get('SELECT * FROM project_items WHERE id = ?', gen.item_id);
  if (!item) throw notFound('条目不存在');
  const regionIds = body.regionIds?.length
    ? body.regionIds
    : store.all("SELECT id FROM regions WHERE generation_id = ? AND status = 'open'", gen.id).map((r) => r.id);
  if (!regionIds.length) throw bad('没有待处理的框选区');
  const regions = regionIds.map(id=>store.get('SELECT id,x,y,w,h,issue,reference_path,reference_title,image_id FROM regions WHERE id=? AND generation_id=?',id,gen.id));
  if (regions.some(r=>!r)) throw bad('标注区域不属于当前生成记录');
  if (regions.some(r=>!String(r.issue || '').trim())) throw bad('返修区域缺少问题描述');
  const llmChannel = getChannel(store, body.llmChannelId, 'llm');
  const imageChannel = getChannel(store, body.imageChannelId, 'image');
  if (!llmChannel || !imageChannel) throw bad('通道未配置');

  const round = (store.get('SELECT COALESCE(MAX(round),0) AS m FROM generations WHERE item_id=?', item.id)?.m || 0) + 1;
  const genId = newId('gen');
  const settingsNow = getSettings(store);
  const ts = nowIso();
  store.run(
    `INSERT INTO generations(id,project_id,item_id,round,parent_id,kind,status,prompt,channel_id,model,size,
      image_ids,images,seed,error,meta,created_by,created_at,duration_ms)
     VALUES(?,?,?,?,?,'fix','queued','',?,?,?,'','[]','','',?,?,?,0)`,
    genId, gen.project_id, item.id, round, gen.id, imageChannel.id, imageChannel.model,
    body.size || settingsNow.image.size || '1024x1024',
    JSON.stringify({ n: 1, regionIds, regions, baseImageIndex: Number(body.baseImageIndex) || 0 }),
    ctx.user.id, ts,
  );
  for (const rid of regionIds) {
    // 框选区保留在父 generation 上，便于历史回溯；状态改为"分析中"
    store.run('UPDATE regions SET status = ? WHERE id = ?', 'analyzing', rid);
  }
  store.run("UPDATE project_items SET stage='fixing', updated_at=? WHERE id=?", ts, item.id);

  const jobId = queue.enqueue({
    lane: 'llm',
    type: 'fix.analyze',
    priority: 5,
    payload: { generationId: genId, parentGenerationId: gen.id, regionIds, channelId: body.llmChannelId || null },
    createdBy: ctx.user.id,
    groupKey: `fix:${genId}`,
  });
  pumpSoon();
  return { generationId: genId, jobId };
});
api.post('/api/generations/:id/retry', async (ctx) => {
  const gen = store.get('SELECT * FROM generations WHERE id = ?', ctx.params.id);
  if (!gen) throw notFound('生成记录不存在');
  store.run("UPDATE generations SET status='queued', error='' WHERE id=?", gen.id);
  const jobId = queue.enqueue({
    lane: 'image',
    type: 'image.generate',
    priority: 3,
    payload: { generationId: gen.id },
    createdBy: ctx.user.id,
  });
  pumpSoon();
  return { jobId };
});

api.post('/api/generations/:id/select', async (ctx) => {
  const gen = store.get('SELECT * FROM generations WHERE id = ?', ctx.params.id);
  if (!gen) throw notFound('生成记录不存在');
  store.run(
    "UPDATE project_items SET current_generation_id=?, stage='approved', updated_at=? WHERE id=?",
    gen.id, nowIso(), gen.item_id,
  );
  return { item: mapItem(store.get('SELECT * FROM project_items WHERE id = ?', gen.item_id)) };
});

api.del('/api/regions/:id', async (ctx) => {
  store.run('DELETE FROM regions WHERE id = ?', ctx.params.id);
  return { ok: true };
});

/* ---------------- 任务队列 ---------------- */

api.get('/api/jobs', async (ctx) => {
  const status = ctx.query.status || '';
  const lane = ctx.query.lane || '';
  const rows = store.all(
    `SELECT * FROM jobs
     WHERE (? = '' OR status = ?) AND (? = '' OR lane = ?)
     ORDER BY CASE status WHEN 'running' THEN 0 WHEN 'queued' THEN 1 ELSE 2 END,
              priority DESC, created_at DESC LIMIT 200`,
    status, status, lane, lane,
  );
  return { items: rows.map(mapJob), counts: queue.pendingCounts() };
});

api.post('/api/jobs/:id/cancel', async (ctx) => {
  const ok = queue.cancel(ctx.params.id);
  return { ok };
});

api.post('/api/jobs/cancel-all', async (ctx) => {
  const body = await readJson(ctx.req);
  const status = body.status || 'queued';
  const ids = store.all(
    `SELECT id FROM jobs WHERE status = ? ${body.lane ? 'AND lane = ?' : ''}`,
    ...(body.lane ? [status, body.lane] : [status]),
  );
  let n = 0;
  for (const r of ids) if (queue.cancel(r.id)) n++;
  return { canceled: n };
});

api.get('/api/queue/status', async () => {
  const counts = queue.pendingCounts();
  return {
    counts,
    limits: { llm: queue.concurrencyFor('llm'), image: queue.concurrencyFor('image') },
    stats: queue.stats,
  };
});

/* ---------------- 设置 / 通道（仅管理员可改） ---------------- */

/**
 * 普通成员也能读到 settings（顶部栏要用它判断通道是否就绪），
 * 但不返回 BaseURL、API Key 预览等敏感信息，也不返回 providers。
 * 完整数据只给管理员。
 */
api.get('/api/settings', async (ctx) => {
  const all = store.all('SELECT * FROM channels ORDER BY kind, created_at').map((r) => publicChannel(parseRow(r)));
  if (ctx.user?.is_admin) {
    return { settings: getSettings(store), channels: all, providers: PROVIDERS, isAdmin: true };
  }
  return {
    settings: getSettings(store),
    channels: all.map((c) => ({
      id: c.id,
      name: c.name,
      kind: c.kind,
      model: c.model,
      enabled: c.enabled,
      isDefault: c.isDefault,
      hasKey: c.hasKey,
    })),
    providers: null,
    isAdmin: false,
  };
});

function parseRow(row) {
  const ch = {
    id: row.id, name: row.name, kind: row.kind, provider: row.provider,
    baseUrl: row.base_url, apiKey: row.api_key, model: row.model,
    models: jparse(row.models, []), options: jparse(row.options, {}),
    enabled: !!row.enabled, isDefault: !!row.is_default,
  };
  return ch;
}

api.patch('/api/settings', async (ctx) => {
  requireAdmin(ctx);
  const body = await readJson(ctx.req);
  saveSettings(store, body.settings || body);
  Object.assign(settings, getSettings(store));
  queue.settings = getSettings(store);
  queue.pump();
  return { settings: getSettings(store) };
});

api.post('/api/channels', async (ctx) => {
  requireAdmin(ctx);
  const body = await readJson(ctx.req);
  if (!body.name || !body.kind) throw bad('通道名称与类型必填');
  const id = newId('ch');
  const ts = nowIso();
  store.run(
    `INSERT INTO channels(id,name,kind,provider,base_url,api_key,model,models,options,is_default,enabled,created_at,updated_at)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    id, body.name, body.kind, body.provider || (body.kind === 'llm' ? 'openai-chat' : 'openai-image'),
    body.baseUrl || '', body.apiKey || '', body.model || '',
    JSON.stringify(body.models || []), JSON.stringify(body.options || {}),
    body.isDefault ? 1 : 0, 1, ts, ts,
  );
  if (body.isDefault) {
    store.run('UPDATE channels SET is_default = 0 WHERE kind = ? AND id != ?', body.kind, id);
  }
  return { channel: publicChannel(parseRow(store.get('SELECT * FROM channels WHERE id = ?', id))) };
});

api.patch('/api/channels/:id', async (ctx) => {
  requireAdmin(ctx);
  const body = await readJson(ctx.req);
  const row = store.get('SELECT * FROM channels WHERE id = ?', ctx.params.id);
  if (!row) throw notFound('通道不存在');
  const sets = [];
  const args = [];
  const map = { name: 'name', provider: 'provider', baseUrl: 'base_url', model: 'model' };
  for (const [k, col] of Object.entries(map)) {
    if (body[k] !== undefined) { sets.push(`${col} = ?`); args.push(String(body[k])); }
  }
  if (body.apiKey !== undefined && body.apiKey !== '') { sets.push('api_key = ?'); args.push(String(body.apiKey)); }
  if (body.models !== undefined) { sets.push('models = ?'); args.push(JSON.stringify(body.models)); }
  if (body.options !== undefined) { sets.push('options = ?'); args.push(JSON.stringify(body.options)); }
  if (body.enabled !== undefined) { sets.push('enabled = ?'); args.push(body.enabled ? 1 : 0); }
  if (body.isDefault !== undefined) {
    sets.push('is_default = ?');
    args.push(body.isDefault ? 1 : 0);
    if (body.isDefault) store.run('UPDATE channels SET is_default = 0 WHERE kind = ? AND id != ?', row.kind, row.id);
  }
  sets.push('updated_at = ?');
  args.push(nowIso(), row.id);
  store.run(`UPDATE channels SET ${sets.join(', ')} WHERE id = ?`, ...args);
  return { channel: publicChannel(parseRow(store.get('SELECT * FROM channels WHERE id = ?', row.id))) };
});

api.del('/api/channels/:id', async (ctx) => {
  requireAdmin(ctx);
  store.run('DELETE FROM channels WHERE id = ?', ctx.params.id);
  return { ok: true };
});

api.post('/api/channels/:id/test', async (ctx) => {
  requireAdmin(ctx);
  const row = store.get('SELECT * FROM channels WHERE id = ?', ctx.params.id);
  if (!row) throw notFound('通道不存在');
  const ch = parseRow(row);
  const started = Date.now();
  try {
    if (ch.kind === 'llm') {
      if (ch.provider === 'mock' || !ch.apiKey) {
        return { ok: true, ms: 0, reply: 'Mock 通道无需测试（未配置 Key）', model: 'mock', vision: false };
      }
      const r = await callChat(ch, [{ role: 'user', content: '只回复两个字：可用' }], { temperature: 0 });
      // 同时探测这个通道能不能真的看图——决定了提示词质量
      const { visionCapability } = await import('./providers/llm.js');
      const capability = await visionCapability(ch, { force: true });
      return {
        ok: true,
        ms: Date.now() - started,
        reply: String(r.text).slice(0, 120),
        model: r.model,
        vision: capability.canSeeImages,
        visionLabel: capability.label,
        visionDetail: capability.detail,
        visionProbe: capability.canSeeImages ? '能看图 ✓' : '看图验证未通过 ✗',
        warning: capability.canSeeImages
          ? ''
          : '该通道未通过图片理解验证。写提示词时会降级为纯文本，请检查图片输入格式或模型权限。',
      };
    }
    if (ch.provider === 'mock') {
      return { ok: true, ms: 0, reply: 'Mock 通道无需测试', model: 'mock' };
    }
    const { generateImages } = await import('./providers/image.js');
    const r = await generateImages(ch, { prompt: '测试：一只白色运动鞋置于浅灰影棚背景', images: [], size: '1024x1024', n: 1, label: 'test' });
    return { ok: true, ms: Date.now() - started, reply: `生成 ${r.images.length} 张`, model: r.meta?.model };
  } catch (err) {
    return { ok: false, ms: Date.now() - started, error: String(err?.message || err) };
  }
});

/* ---------------- 导出打包 ---------------- */

api.get('/api/export/project/:id', async (ctx) => {
  const project = store.get('SELECT * FROM projects WHERE id = ?', ctx.params.id);
  if (!project) throw notFound('项目不存在');
  const onlyApproved = ctx.query.approved === '1';
  const items = store.all('SELECT * FROM project_items WHERE project_id = ? ORDER BY sort, created_at', project.id);
  const entries = [];
  const manifest = [];
  let idx = 0;
  for (const item of items) {
    if (onlyApproved && item.stage !== 'approved') continue;
    const gens = store.all('SELECT * FROM generations WHERE item_id = ? ORDER BY round', item.id);
    const current = item.current_generation_id
      ? gens.find((g) => g.id === item.current_generation_id)
      : gens[gens.length - 1];
    if (!current) continue;
    const images = jparse(current.images, []);
    idx++;
    const baseName = `${String(idx).padStart(3, '0')}-${safeName(item.ref_title || 'image').replace(/\.[^.]+$/, '')}`;
    images.forEach((img, i) => {
      const abs = absPath(img.path);
      if (!fs.existsSync(abs)) return;
      const ext = path.extname(abs) || '.png';
      entries.push({ name: `${baseName}${images.length > 1 ? `-${i + 1}` : ''}${ext}`, data: fs.readFileSync(abs) });
    });
    manifest.push({
      index: idx,
      title: item.ref_title,
      stage: item.stage,
      round: current.round,
      model: current.model,
      prompt: current.prompt,
      images: images.map((im) => im.path),
      regions: store.all('SELECT * FROM regions WHERE generation_id IN (SELECT id FROM generations WHERE item_id = ?)', item.id)
        .map((r) => ({ x: r.x, y: r.y, w: r.w, h: r.h, issue: r.issue, status: r.status })),
    });
  }
  entries.unshift({ name: 'manifest.json', data: Buffer.from(JSON.stringify({ project, exportedAt: nowIso(), items: manifest }, null, 2)) });
  if (!entries.length) throw bad('没有可导出的图片');
  const zip = createZip(entries);
  const fileName = `${safeName(project.sku_code || project.name)}-${nowIso().slice(0, 10)}.zip`;
  ctx.res.writeHead(200, {
    'content-type': 'application/zip',
    'content-length': zip.length,
    'content-disposition': `attachment; filename="export.zip"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
  });
  ctx.res.end(zip);
  return undefined;
});

/* ==================================================================== */
/* HTTP 服务                                                            */
/* ==================================================================== */

const PUBLIC_ROUTES = new Set([
  'POST /api/auth/login',
  'POST /api/auth/register',
  'GET /api/health',
  'GET /favicon.ico',
]);

async function readMultipart(ctx) {
  const buf = await readRaw(ctx.req, config.maxUploadMb * 1024 * 1024);
  return parseMultipart(buf, ctx.req.headers['content-type']);
}

function removeFile(rel) {
  try {
    const abs = absPath(rel);
    if (abs && fs.existsSync(abs)) fs.unlinkSync(abs);
  } catch {
    /* ignore */
  }
}

async function serveStatic(ctx, pathname) {
  let rel = pathname;
  if (rel === '/') rel = '/index.html';
  const abs = path.join(config.publicDir, path.normalize(rel).replace(/^([/\\])+/, ''));
  if (!abs.startsWith(config.publicDir)) throw notFound();
  if (!fs.existsSync(abs) || fs.statSync(abs).isDirectory()) {
    // SPA 回退
    const index = path.join(config.publicDir, 'index.html');
    if (fs.existsSync(index)) return sendFile(ctx, index, 'text/html; charset=utf-8');
    throw notFound();
  }
  return sendFile(ctx, abs);
}

/**
 * 发送静态文件。
 *
 * 关键点：先 open 拿到文件句柄，再用**同一个句柄** stat + 流式读取。
 * 之前用 fs.statSync + 独立 createReadStream，如果两次之间文件被替换或删除
 * （例如刚上传的图被删、并发写入同名文件），实际字节数会与 content-length 不符，
 * 浏览器报 net::ERR_CONTENT_LENGTH_MISMATCH 且图片加载失败。
 */
function sendFile(ctx, abs, type) {
  let fd;
  try {
    fd = fs.openSync(abs, 'r');
  } catch {
    ctx.res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    ctx.res.end('Not Found');
    return;
  }

  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) {
      fs.closeSync(fd);
      ctx.res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      ctx.res.end('Not Found');
      return;
    }

    const etag = `W/"${stat.size}-${Math.floor(stat.mtimeMs)}"`;
    if (ctx.req.headers['if-none-match'] === etag) {
      fs.closeSync(fd);
      ctx.res.writeHead(304, { etag });
      ctx.res.end();
      return;
    }

    ctx.res.writeHead(200, {
      'content-type': type || mimeOf(abs),
      'content-length': stat.size,
      etag,
      'cache-control': ctx.user && abs.includes(`${path.sep}uploads${path.sep}`) ? 'private, max-age=31536000, immutable' : 'no-cache',
      'vary': 'Cookie',
    });

    const stream = fs.createReadStream(null, { fd, autoClose: true });
    stream.on('error', () => {
      // 已经发过头了，只能断开连接，避免浏览器收到残包
      try { ctx.res.destroy(); } catch {}
    });
    ctx.req.on('close', () => {
      if (!stream.destroyed) stream.destroy();
    });
    stream.pipe(ctx.res);
  } catch {
    try { fs.closeSync(fd); } catch {}
    if (!ctx.res.headersSent) {
      ctx.res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
      ctx.res.end('Internal Error');
    } else {
      try { ctx.res.destroy(); } catch {}
    }
  }
}

async function serveUpload(ctx, relPath, small=false) {
  if (!auth.userFromReq(ctx.req)) return sendJson(ctx.res, 401, { error: '请先登录' });
  let rel;
  try {
    rel = decodeURIComponent(relPath);
  } catch {
    throw notFound();
  }
  const candidate = absPath(rel);
  if (!candidate) throw notFound();
  const abs = path.resolve(candidate);
  if (!abs.startsWith(path.resolve(paths.uploads) + path.sep)) throw notFound();
  if (!fs.existsSync(abs)) throw notFound();
  if (small) return sendFile(ctx,await (await import('./thumb.js')).thumbnail(abs));
  return sendFile(ctx, abs);
}

const server = http.createServer(async (req, res) => {
  const parsed = url.parse(req.url, true);
  const pathname = parsed.pathname || '/';

  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('referrer-policy', 'same-origin');

  const ctx = {
    req,
    res,
    pathname,
    query: parsed.query,
    user: null,
    params: {},
  };

  try {
    if (pathname.startsWith('/thumb/')) return await serveUpload(ctx, pathname.slice(7),true);
    if (pathname.startsWith('/files/')) {
      return await serveUpload(ctx, pathname.slice('/files/'.length));
    }

    if (pathname === '/api/events/stream') {
      const user = auth.userFromReq(req);
      if (!user) return sendJson(res, 401, { error: '请先登录' });
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
      });
      res.write(`event: hello\ndata: ${JSON.stringify({ counts: queue.pendingCounts() })}\n\n`);
      sseClients.add(res);
      const ping = setInterval(() => {
        try {
          res.write(': ping\n\n');
        } catch {}
      }, 25000);
      req.on('close', () => {
        clearInterval(ping);
        sseClients.delete(res);
      });
      return;
    }

    if (pathname.startsWith('/api/')) {
      const { route, params, pathMatched } = api.match(req.method, pathname);
      if (!route) {
        if (pathMatched) return sendJson(res, 405, { error: '方法不允许' });
        return sendJson(res, 404, { error: '接口不存在' });
      }
      ctx.params = params;
      const key = `${req.method} ${pathname.replace(/\/[^/]+$/, '/:id')}`;
      const needAuth = !PUBLIC_ROUTES.has(`${req.method} ${pathname}`) && !(req.method === 'POST' && pathname === '/api/auth/login');
      if (needAuth) {
        ctx.user = auth.userFromReq(req);
        if (!ctx.user) return sendJson(res, 401, { error: '请先登录' });
      }
      const out = await route.handler(ctx);
      if (out !== undefined && !res.headersSent) sendJson(res, 200, out);
      return;
    }

    return await serveStatic(ctx, pathname);
  } catch (err) {
    const status = err instanceof HttpError ? err.status : 500;
    if (status >= 500) {
      console.error('[api error]', req.method, pathname, err);
      logEvent(store, 'error', 'api', `${req.method} ${pathname} → ${err?.message}`, { stack: String(err?.stack || '').slice(0, 2000) });
    }
    if (!res.headersSent) sendJson(res, status, { error: String(err?.message || '服务器内部错误'), detail: err?.detail || null });
    else res.end();
  }
});

/**
 * 可选的日志落盘：设了 LOG_FILE 就把 console 输出同时写进文件。
 * 本地启动脚本用它留痕（因为后台启动时看不到控制台）。
 */
const logFile = process.env.LOG_FILE;
if (logFile) {
  try {
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    const stream = fs.createWriteStream(logFile, { flags: 'a' });
    const stamp = () => new Date().toISOString().replace('T', ' ').slice(0, 19);
    const wrap = (fn) => (...args) => {
      fn.apply(console, args);
      try {
        stream.write(`[${stamp()}] ${args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')}\n`);
      } catch {}
    };
    console.log = wrap(console.log);
    console.error = wrap(console.error);
  } catch {
    /* 写不了日志不影响服务 */
  }
}

server.listen(config.port, config.host, () => {
  console.log(`\n  睿成智盈 · 生图工作台已启动`);
  console.log(`  本地：   http://127.0.0.1:${config.port}`);
  console.log(`  局域网： http://<你的内网IP>:${config.port}`);
  console.log(`  数据目录：${config.dataDir}`);
  console.log(`  并发：提示词 ${queue.concurrencyFor('llm')} / 生图 ${queue.concurrencyFor('image')}`);
  if (logFile) console.log(`  日志：   ${logFile}`);
  console.log('');
});

process.on('SIGINT', () => {
  console.log('\n  正在停止…');
  queue.stop();
  process.exit(0);
});
process.on('SIGTERM', () => {
  queue.stop();
  process.exit(0);
});

export { server, store, queue };
