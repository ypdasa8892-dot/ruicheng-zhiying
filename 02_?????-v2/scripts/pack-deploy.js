/**
 * 生成服务器部署包。
 *
 * 设计原则：包内保留当前 .env（包括 API Key），但不带本机的业务数据库、
 * 上传图片、测试素材、node_modules 或开发缓存。部署时首次启动会创建干净库。
 * 用法：node scripts/pack-deploy.js
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createZip, nowIso, ensureDir } from '../server/util.js';
import { openDb, createStore, ensureAdmin, ensureDefaultChannels } from '../server/db.js';
import { paths, config } from '../server/config.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const tempDir = path.join(ROOT, 'tmp');

const INCLUDE = [
  'server', 'public', 'scripts', 'docs', '图标',
  'package.json', 'package-lock.json', 'README.md', '部署说明.md',
  '本地启动说明.md', '启动.bat', '停止.bat', '重置密码.bat',
  'Dockerfile', 'docker-compose.yml', '.env', '.env.example', '.dockerignore', '.gitignore',
];
const EXCLUDE_DIRS = new Set(['node_modules', 'tmp', 'dist', '.git', '.vscode', '.idea']);
const EXCLUDE_FILES = new Set(['.DS_Store', 'Thumbs.db', 'smoke-export.zip', 'pack-deploy.js']);
const EXCLUDE_SCRIPTS = new Set([
  'browser-test.mjs', 'test-new-features.mjs', 'test-ui-new.mjs', 'test-r3.mjs', 'test-r4.mjs',
  'test-r5.mjs', 'test-logo.mjs', 'test-multi-device.mjs', 'visual-check.mjs', 'render-logo.mjs',
  'verify-logo.mjs', 'concurrency-test.js', 'real-e2e.mjs', 'smoke.js', 'clean-test-data.js',
]);

const entries = [];
const skipped = [];
function walk(rel) {
  const abs = path.join(ROOT, rel);
  const stat = fs.statSync(abs);
  if (stat.isDirectory()) {
    if (EXCLUDE_DIRS.has(path.basename(abs))) { skipped.push(`${rel}/`); return; }
    for (const name of fs.readdirSync(abs)) walk(path.join(rel, name));
    return;
  }
  const name = path.basename(abs);
  const normalized = rel.split(path.sep).join('/');
  if (EXCLUDE_FILES.has(name) || /\.db-(shm|wal)$/.test(name)) { skipped.push(rel); return; }
  if (normalized.startsWith('scripts/') && EXCLUDE_SCRIPTS.has(name)) { skipped.push(rel); return; }
  entries.push({ rel: normalized, abs, stat });
}

function buildCleanDb() {
  fs.mkdirSync(tempDir, { recursive: true });
  const clean = path.join(tempDir, 'pack-clean.db');
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(`${clean}${suffix}`, { force: true });
  const db = openDb(clean);
  const store = createStore(db);
  ensureAdmin(store, config.adminUser, config.adminPass);
  ensureDefaultChannels(store);
  db.exec('DELETE FROM sessions');
  for (const table of ['regions', 'generations', 'project_items', 'projects', 'project_folders', 'ref_images', 'ref_sets', 'sku_assets', 'skus', 'jobs', 'events']) {
    db.exec(`DELETE FROM ${table}`);
  }
  db.exec('VACUUM');
  db.close();
  return clean;
}

for (const item of INCLUDE) {
  if (fs.existsSync(path.join(ROOT, item))) walk(item);
  else console.warn(`跳过不存在项：${item}`);
}
const dbPath = buildCleanDb();
entries.push({ rel: 'data/studio.db', abs: dbPath, stat: fs.statSync(dbPath) });
for (const dir of ['data/uploads/originals', 'data/uploads/results', 'data/uploads/sku', 'data/uploads/refs', 'data/tmp', 'data/exports']) {
  entries.push({ rel: `${dir}/.gitkeep`, inline: Buffer.alloc(0), stat: { size: 0 } });
}

const required = ['package.json', 'package-lock.json', 'Dockerfile', 'docker-compose.yml', '.env', 'server/index.js', 'public/index.html'];
const have = new Set(entries.map((e) => e.rel));
const missing = required.filter((x) => !have.has(x));
if (missing.length) throw new Error(`缺少必需文件：${missing.join(', ')}`);

await ensureDir(DIST);
const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
const outName = `ruicheng-studio-v2-${stamp}.zip`;
const outPath = path.join(DIST, outName);
const info = [
  '睿成智盈 · 生图工作台 v2 服务器部署包', '', `打包时间：${nowIso()}`,
  `文件数：${entries.length + 1}`, '',
  '【包内保留】', '  .env（当前 API Key、地址、模型与管理员初始配置）', '  程序源码、前端资源、Docker 配置、运维脚本',
  '  干净数据库：仅保留 admin、通道配置和系统设置', '',
  '【已排除】', '  本机 SKU、参考图库、项目、生成记录、任务、日志和所有上传图片', '  测试素材、node_modules、开发缓存', '',
  '【部署】', '  docker compose up -d --build', '  浏览器访问 http://<服务器IP>:5770',
  '', '【安全】', '  .env 含真实 Key，仅通过受控渠道传输；部署后 chmod 600 .env 并立即修改 admin 密码。',
].join('\n');
const zipEntries = entries.map((e) => ({ name: e.rel, data: e.inline || fs.readFileSync(e.abs) }));
zipEntries.push({ name: 'PACKAGE-INFO.txt', data: Buffer.from(info, 'utf8') });
await fsp.writeFile(outPath, createZip(zipEntries));
console.log(`打包完成：${outPath}`);
console.log(`文件数：${zipEntries.length}，大小：${(fs.statSync(outPath).size / 1024 / 1024).toFixed(2)} MB`);
console.log(`排除项：${skipped.length}`);
