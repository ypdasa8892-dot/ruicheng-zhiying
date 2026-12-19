/**
 * 清理本次回归测试产生的数据，但保留用户自己创建的内容（如"测试"套系）
 *
 * 按 ID / 命名规则精确识别测试数据，不做全表清空。
 */
import fs from 'node:fs';
import path from 'node:path';
import { openDb, createStore } from '../server/db.js';
import { paths, ensurePaths } from '../server/config.js';

const dry = process.argv.includes('--dry');

ensurePaths();
const db = openDb(paths.db);
const store = createStore(db);

// 测试数据的识别规则
const TEST_SKU_CODES = ['SMOKE-%', 'BRUSH-%', 'RECT-%', 'SIX-%', 'DOM-%', 'E2E-%', 'CC-%', 'LIVE-%'];
const TEST_REF_SETS = ['冒烟套系%', '画笔套-%', '套系 %', 'E2E 套系%', 'DOM 套系%', '并发套-%'];
const TEST_PROJECTS = ['冒烟项目%', '画笔项目-%', '框选项目-%', 'E2E 项目%', 'DOM 项目%', '并发项目%', 'R3项目-%', '部署验证项目', '多端测试%', '归类项目-%', '未归类-%', '真跑项目%', '真实项目%', '部署验证%'];
const TEST_FOLDERS = ['R3夹-%', '浏览器测试夹-%', '客户A-%', '部署验证文件夹'];

function whereIn(col, patterns) {
  return patterns.map((p) => `${col} LIKE '${p.replace(/'/g, "''")}'`).join(' OR ');
}

console.log(`\n  ${dry ? '预演' : '清理测试数据'}（保留用户自己的内容）\n`);

// ---- 找出要删的 ----
const skus = store.all(`SELECT id, code, name FROM skus WHERE ${whereIn('code', TEST_SKU_CODES)}`);
const sets = store.all(`SELECT id, name FROM ref_sets WHERE ${whereIn('name', TEST_REF_SETS)}`);
const projects = store.all(`SELECT id, name FROM projects WHERE ${whereIn('name', TEST_PROJECTS)}`);
const folders = store.all(`SELECT id, name FROM project_folders WHERE ${whereIn('name', TEST_FOLDERS)}`);

console.log(`  待删除：`);
console.log(`    SKU      ${skus.length} 个  ${skus.map((s) => s.code).join(', ') || '（无）'}`);
console.log(`    参考套系 ${sets.length} 个  ${sets.map((s) => s.name).join(', ') || '（无）'}`);
console.log(`    项目     ${projects.length} 个  ${projects.map((p) => p.name).join(', ') || '（无）'}`);
console.log(`    文件夹   ${folders.length} 个  ${folders.map((f) => f.name).join(', ') || '（无）'}`);

// 保留清单（排除掉待删的）
const delSetIds = new Set(sets.map((s) => s.id));
const delSkuIds = new Set(skus.map((s) => s.id));
const delPrjIds = new Set(projects.map((p) => p.id));

const keepSets = store.all('SELECT id, name FROM ref_sets').filter((s) => !delSetIds.has(s.id));
const keepSkus = store.all('SELECT id, code FROM skus').filter((s) => !delSkuIds.has(s.id));
const keepProjects = store.all('SELECT id, name FROM projects').filter((p) => !delPrjIds.has(p.id));
console.log(`\n  保留：`);
console.log(`    参考套系 ${keepSets.map((s) => s.name).join(', ') || '（无）'}`);
console.log(`    SKU      ${keepSkus.map((s) => s.code).join(', ') || '（无）'}`);
console.log(`    项目     ${keepProjects.map((p) => p.name).join(', ') || '（无）'}`);

if (dry) {
  console.log('\n  预演结束，未修改。\n');
  process.exit(0);
}

// ---- 收集要删的图片文件 ----
const filesToDelete = new Set();
for (const s of skus) {
  for (const a of store.all('SELECT file_path FROM sku_assets WHERE sku_id = ?', s.id)) filesToDelete.add(a.file_path);
}
for (const s of sets) {
  for (const i of store.all('SELECT file_path FROM ref_images WHERE set_id = ?', s.id)) filesToDelete.add(i.file_path);
}
for (const p of projects) {
  for (const g of store.all('SELECT images FROM generations WHERE project_id = ?', p.id)) {
    try { for (const img of JSON.parse(g.images || '[]')) if (img.path) filesToDelete.add(img.path); } catch {}
  }
}

// ---- 事务内删除 ----
db.exec('BEGIN IMMEDIATE');
try {
  for (const s of skus) {
    store.run('DELETE FROM sku_assets WHERE sku_id = ?', s.id);
    store.run('DELETE FROM skus WHERE id = ?', s.id);
  }
  for (const s of sets) {
    store.run('DELETE FROM ref_images WHERE set_id = ?', s.id);
    store.run('DELETE FROM ref_sets WHERE id = ?', s.id);
  }
  for (const p of projects) {
    for (const g of store.all('SELECT id FROM generations WHERE project_id = ?', p.id)) {
      store.run('DELETE FROM regions WHERE generation_id = ?', g.id);
    }
    store.run('DELETE FROM generations WHERE project_id = ?', p.id);
    store.run('DELETE FROM project_items WHERE project_id = ?', p.id);
    store.run('DELETE FROM projects WHERE id = ?', p.id);
  }
  for (const f of folders) {
    store.run('UPDATE projects SET folder_id = NULL WHERE folder_id = ?', f.id);
    store.run('DELETE FROM project_folders WHERE id = ?', f.id);
  }
  // 清空任务与日志（这些全是测试产生的）
  store.run('DELETE FROM jobs');
  store.run('DELETE FROM events');
  store.run('DELETE FROM sessions');
  db.exec('COMMIT');
  console.log('\n  ✓ 数据库清理完成');
} catch (err) {
  try { db.exec('ROLLBACK'); } catch {}
  console.error('  ✗ 失败，已回滚：', err.message);
  process.exit(1);
}

// ---- 删除物理文件 ----
let removed = 0;
for (const rel of filesToDelete) {
  try {
    const abs = path.join(paths.uploads, rel);
    if (fs.existsSync(abs)) { fs.unlinkSync(abs); removed++; }
  } catch {}
}
console.log(`  ✓ 已删除 ${removed} 个图片文件`);

try { db.exec('VACUUM'); } catch {}

// ---- 结果 ----
console.log('\n  清理后：');
for (const t of ['users', 'channels', 'skus', 'ref_sets', 'ref_images', 'projects', 'project_items', 'generations', 'jobs']) {
  console.log(`    ${t.padEnd(16)} ${store.get(`SELECT COUNT(*) AS n FROM ${t}`)?.n ?? 0}`);
}
console.log(`    数据库大小       ${(fs.statSync(paths.db).size / 1024).toFixed(1)} KB\n`);
