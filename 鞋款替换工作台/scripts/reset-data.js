/**
 * 清理测试数据，保留：admin 主账号、通道（含 Key）、系统设置
 *
 * 用法：
 *   node scripts/reset-data.js          # 清空业务数据，保留 admin
 *   node scripts/reset-data.js --dry    # 只报告，不修改
 */
import { openDb, createStore } from '../server/db.js';
import { paths, ensurePaths } from '../server/config.js';
import fs from 'node:fs';
import path from 'node:path';
import { nowIso } from '../server/util.js';

const dry = process.argv.includes('--dry');

ensurePaths();
const db = openDb(paths.db);
const store = createStore(db);

/** 业务数据表（按外键顺序） */
const DATA_TABLES = [
  'regions',
  'generations',
  'project_items',
  'projects',
  'project_folders',
  'ref_images',
  'ref_sets',
  'sku_assets',
  'skus',
  'jobs',
  'events',
];

console.log(`\n  ${dry ? '预演（不修改）' : '开始清理'} · ${paths.db}\n`);

console.log('  清理前：');
for (const t of DATA_TABLES) {
  const n = store.get(`SELECT COUNT(*) AS n FROM ${t}`)?.n || 0;
  console.log(`    ${t.padEnd(18)} ${n}`);
}

if (dry) {
  console.log('\n  预演结束，未做任何修改。\n');
  process.exit(0);
}

// ---------- 1. 清空业务表 ----------
db.exec('BEGIN IMMEDIATE');
try {
  for (const t of DATA_TABLES) {
    store.run(`DELETE FROM ${t}`);
  }
  // 会话也清掉，避免残留登录态指向已删除的环境
  store.run('DELETE FROM sessions');
  // 只保留 admin：删掉其他所有账号
  const removed = store.run("DELETE FROM users WHERE username != 'admin'").changes;
  db.exec('COMMIT');
  console.log(`\n  已删除 ${removed} 个非 admin 账号`);
} catch (err) {
  try { db.exec('ROLLBACK'); } catch {}
  console.error('  清理失败，已回滚：', err.message);
  process.exit(1);
}

// ---------- 2. 清空上传目录（保留目录结构） ----------
function clearDir(dir, keepDir = true) {
  if (!fs.existsSync(dir)) return 0;
  let n = 0;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      n += clearDir(p, false);
      try { fs.rmdirSync(p); } catch {}
    } else {
      try { fs.unlinkSync(p); n++; } catch {}
    }
  }
  if (!keepDir) { try { fs.rmdirSync(dir); } catch {} }
  return n;
}

let files = 0;
for (const dir of [paths.originals, paths.results, paths.sku, paths.refs, paths.tmp, paths.exports]) {
  files += clearDir(dir);
}
console.log(`  已删除 ${files} 个上传文件`);

// ---------- 3. VACUUM 压缩数据库 ----------
try {
  db.exec('VACUUM');
  console.log('  已压缩数据库（VACUUM）');
} catch {}

// ---------- 4. 校验保留内容 ----------
console.log('\n  清理后保留：');
const users = store.all('SELECT username, name, is_admin FROM users');
for (const u of users) {
  console.log(`    账号  ${u.username}${u.is_admin ? '（管理员）' : ''}`);
}
const chs = store.all('SELECT name, kind, api_key, is_default FROM channels ORDER BY kind');
for (const c of chs) {
  const k = c.api_key ? `${c.api_key.slice(0, 8)}…` : '(空)';
  console.log(`    通道  [${c.kind}] ${c.name}  key=${k}${c.is_default ? ' [默认]' : ''}`);
}
const st = store.all('SELECT key FROM settings');
for (const s of st) console.log(`    设置  ${s.key}`);

for (const t of DATA_TABLES) {
  const n = store.get(`SELECT COUNT(*) AS n FROM ${t}`)?.n || 0;
  if (n > 0) console.log(`    ⚠ ${t} 仍有 ${n} 条`);
}

const dbSize = fs.statSync(paths.db).size;
console.log(`\n  数据库大小：${(dbSize / 1024).toFixed(1)} KB`);
console.log(`  完成时间：${nowIso()}\n`);
