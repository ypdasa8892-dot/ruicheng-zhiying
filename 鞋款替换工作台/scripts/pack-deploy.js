/**
 * 打包部署包：只保留运行必需文件，排除测试数据、临时文件与依赖。
 *
 * 用法：node scripts/pack-deploy.js
 * 产物：dist/ruicheng-studio-<时间戳>.zip
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createZip, nowIso, ensureDir } from '../server/util.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const DIST = path.join(ROOT, 'dist');

/** 要打进包里的顶层条目 */
const INCLUDE = [
  'server',
  'public',
  'scripts',
  'docs',
  'data',
  '图标',
  'package.json',
  'README.md',
  '部署说明.md',
  '本地启动说明.md',
  '启动.bat',
  '停止.bat',
  '重置密码.bat',
  'Dockerfile',
  'docker-compose.yml',
  '.env',
  '.env.example',
  '.dockerignore',
  '.gitignore',
];

/** 任何层级都排除的东西 */
const EXCLUDE_DIRS = new Set(['node_modules', 'tmp', 'dist', '.git', '.vscode', '.idea']);
const EXCLUDE_FILES = new Set(['.DS_Store', 'Thumbs.db', 'package-lock.json', 'smoke-export.zip']);

/**
 * 要排除的测试类脚本：它们是开发自测用的，部署包里不需要，
 * 而且其中几个会临时改动通道配置，留在服务器上有误用风险。
 */
const EXCLUDE_SCRIPTS = new Set([
  'browser-test.mjs',
  'test-new-features.mjs',
  'test-ui-new.mjs',
  'test-r3.mjs',
  'test-r4.mjs',
  'test-r5.mjs',
  'test-logo.mjs',
  'test-multi-device.mjs',
  'visual-check.mjs',
  'render-logo.mjs',
  'verify-logo.mjs',
  'verify-pack.mjs',
  'concurrency-test.js',
  'real-e2e.mjs',
  'smoke.js',
  'clean-test-data.js',
]);

/**
 * 数据文件的处理策略：
 *   - data/studio.db  → 打进包（含 admin、通道 Key、设置）
 *   - data/uploads/** → 不打进包（只保留空目录结构）
 *
 * 原因：本地的图片是开发者自己的素材，不应随部署包分发。
 * 部署后上传的图片由服务器自行积累。
 */
const EXCLUDE_UPLOADS = true;

const entries = [];
const skipped = [];

function walk(rel) {
  const abs = path.join(ROOT, rel);
  const stat = fs.statSync(abs);

  if (stat.isDirectory()) {
    const base = path.basename(abs);
    if (EXCLUDE_DIRS.has(base)) {
      skipped.push(`${rel}/（整个目录）`);
      return;
    }
    for (const name of fs.readdirSync(abs)) {
      walk(path.join(rel, name));
    }
    return;
  }

  const name = path.basename(abs);
  if (EXCLUDE_FILES.has(name)) {
    skipped.push(rel);
    return;
  }
  // 数据库的临时文件不带（-shm/-wal 会在服务启动时自动重建）
  if (/\.db-(shm|wal)$/.test(name)) {
    skipped.push(rel);
    return;
  }
  // 开发用脚本
  if (path.dirname(rel) === 'scripts' && EXCLUDE_SCRIPTS.has(name)) {
    skipped.push(rel);
    return;
  }
  // 上传的图片不进包（只保留目录结构，见下方 REQUIRED_DIRS）
  if (EXCLUDE_UPLOADS && rel.split(path.sep).join('/').startsWith('data/uploads/')) {
    skipped.push(rel);
    return;
  }
  // uploads 下如果有空目录不需要
  entries.push({ rel, abs, stat });
}

console.log('\n  收集文件…\n');
for (const item of INCLUDE) {
  if (!fs.existsSync(path.join(ROOT, item))) {
    console.log(`  ⚠ 不存在，跳过：${item}`);
    continue;
  }
  walk(item);
}

// 统计
let totalBytes = 0;
for (const e of entries) totalBytes += e.stat.size;

console.log(`  共 ${entries.length} 个文件，原始 ${(totalBytes / 1024 / 1024).toFixed(2)} MB`);
console.log(`  已排除 ${skipped.length} 项（node_modules / tmp / 测试脚本 / 上传图片 / 数据库临时文件）`);

/**
 * 打包时生成一份"干净版"数据库：清空业务数据，只留 admin/通道/设置。
 *
 * 为什么不能直接打 data/studio.db：
 *   本地的库里可能有开发者自己的参考图套系等记录，但对应的图片文件
 *   被排除了（data/uploads 不进包）。这样部署出去会得到"有记录没文件"
 *   的坏数据，比空库更让人困惑。
 *
 * 所以：复制一份数据库到临时位置 → 清空业务表 → 用这份替换包里的 studio.db。
 */
async function buildCleanDb() {
  const srcDb = path.join(ROOT, 'data', 'studio.db');
  if (!fs.existsSync(srcDb)) return null;

  const tmpDb = path.join(ROOT, 'tmp', 'pack-clean.db');
  fs.mkdirSync(path.dirname(tmpDb), { recursive: true });
  fs.rmSync(tmpDb, { force: true });
  // 连同 -wal/-shm 一起考虑：用 SQLite 的备份语义更稳妥，这里直接文件拷贝
  // （打包时服务应已停止，WAL 已合并，文件是完整的）
  fs.copyFileSync(srcDb, tmpDb);

  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(tmpDb);
  const TABLES = [
    'regions', 'generations', 'project_items', 'projects', 'project_folders',
    'ref_images', 'ref_sets', 'sku_assets', 'skus', 'jobs', 'events', 'sessions',
  ];
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const t of TABLES) {
      try { db.prepare(`DELETE FROM ${t}`).run(); } catch {}
    }
    // 只保留 admin
    db.prepare("DELETE FROM users WHERE username != 'admin'").run();
    db.exec('COMMIT');
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch {}
    throw e;
  }
  db.exec('VACUUM');
  db.close();

  const size = fs.statSync(tmpDb).size;
  console.log(`  ✓ 生成干净数据库（${(size / 1024).toFixed(0)} KB，仅保留 admin/通道/设置）`);
  return tmpDb;
}

const cleanDbPath = await buildCleanDb();
if (cleanDbPath) {
  // 用干净库替换包内的 data/studio.db
  const idx = entries.findIndex((e) => e.rel === path.join('data', 'studio.db'));
  if (idx >= 0) {
    entries[idx] = { ...entries[idx], abs: cleanDbPath, stat: fs.statSync(cleanDbPath) };
  } else {
    entries.push({
      rel: path.join('data', 'studio.db'),
      abs: cleanDbPath,
      stat: fs.statSync(cleanDbPath),
    });
  }
}

/**
 * zip 里无法保存空目录，而服务启动时依赖 data/uploads/* 这组目录。
 * 虽然 ensurePaths() 会自动创建，但补一个 .gitkeep 更稳妥，
 * 也能让部署者一眼看出这些目录的用途。
 */
const REQUIRED_DIRS = [
  'data/uploads/originals',
  'data/uploads/results',
  'data/uploads/sku',
  'data/uploads/refs',
  'data/uploads/tmp',
  'data/exports',
];
for (const d of REQUIRED_DIRS) {
  entries.push({
    rel: path.join(d, '.gitkeep'),
    abs: null,
    stat: { size: 0 },
    inline: Buffer.from('', 'utf8'),
  });
}

// 关键文件必须存在
const must = ['package.json', 'Dockerfile', 'docker-compose.yml', 'README.md', '.env', 'server/index.js', 'public/index.html'];
const have = new Set(entries.map((e) => e.rel.split(path.sep).join('/')));
const missing = must.filter((m) => !have.has(m));
if (missing.length) {
  console.error(`\n  ✗ 缺少必需文件：${missing.join(', ')}`);
  process.exit(1);
}
console.log('  ✓ 必需文件齐全');

// 打包
await ensureDir(DIST);
const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
const outName = `ruicheng-studio-${stamp}.zip`;
const outPath = path.join(DIST, outName);

console.log('\n  正在压缩…');
const zipEntries = entries.map((e) => ({
  name: e.rel.split(path.sep).join('/'),
  data: e.inline || fs.readFileSync(e.abs),
}));
// 附一个打包说明
zipEntries.push({
  name: 'PACKAGE-INFO.txt',
  data: Buffer.from(
    [
      '睿成智盈 · 生图工作台  部署包',
      '',
      `打包时间：${nowIso()}`,
      `文件数：${entries.length}`,
      '',
      '【已保留】',
      '  · admin 管理员账号（密码见 .env 的 ADMIN_PASS）',
      '  · 全部 API 通道与 Key（火山 Seedream / 新世界 / DeepSeek Flash）',
      '  · 系统设置（并发数等）',
      '',
      '【已清空】',
      '  · 全部业务数据：SKU、参考图库、项目、生成记录、任务、日志',
      '  · 全部上传图片（data/uploads 只保留空目录结构）',
      '  · 除 admin 外的所有账号',
      '',
      '【部署】',
      '  Docker：    docker compose up -d --build',
      '  本地双击：  启动.bat',
      '  访问：      http://<服务器IP>:5770',
      '  用 admin 登录后，请立即修改密码并给团队成员开账号',
      '',
      '【注意】',
      '  · .env 里含真实 API Key，请勿公开分发此压缩包',
      '  · data/ 目录是唯一需要备份的目录',
      '',
    ].join('\n'),
    'utf8',
  ),
});

const zip = createZip(zipEntries);
await fsp.writeFile(outPath, zip);

console.log(`\n  ✓ 打包完成`);
console.log(`    文件：dist/${outName}`);
console.log(`    大小：${(zip.length / 1024 / 1024).toFixed(2)} MB`);

// 目录清单摘要
const byTop = {};
for (const e of entries) {
  const top = e.rel.split(path.sep)[0];
  byTop[top] = (byTop[top] || 0) + 1;
}
console.log('\n  内容分布：');
for (const [k, v] of Object.entries(byTop).sort()) {
  console.log(`    ${k.padEnd(22)} ${v} 个文件`);
}
console.log(`    PACKAGE-INFO.txt       1 个文件`);
console.log('');
