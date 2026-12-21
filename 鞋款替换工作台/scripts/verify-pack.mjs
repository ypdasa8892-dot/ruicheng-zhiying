/**
 * 部署包验证：解压到全新目录 → 起服务 → 跑核心流程
 * 模拟技术人员拿到包后的真实使用场景
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { execSync } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '..');
const TESTDIR = path.join(ROOT, 'tmp', 'deploy-test');
const PORT = 5788;
const BASE = `http://127.0.0.1:${PORT}`;

// 找到最新的包
const dist = path.join(ROOT, 'dist');
const pkgs = fs.readdirSync(dist).filter((f) => f.endsWith('.zip')).sort();
if (!pkgs.length) {
  console.error('dist/ 里没有部署包');
  process.exit(1);
}
const pkg = path.join(dist, pkgs[pkgs.length - 1]);
console.log(`\n  验证部署包：${pkgs[pkgs.length - 1]}\n`);

// 清理并解压
fs.rmSync(TESTDIR, { recursive: true, force: true });
fs.mkdirSync(TESTDIR, { recursive: true });
execSync(`powershell -NoProfile -Command "Expand-Archive -Path '${pkg}' -DestinationPath '${TESTDIR}' -Force"`, {
  stdio: 'pipe',
});
console.log('  ✓ 解压完成');

// 检查关键文件
const must = ['package.json', 'Dockerfile', 'docker-compose.yml', '.env', 'server/index.js', 'public/index.html', 'README.md'];
for (const f of must) {
  if (!fs.existsSync(path.join(TESTDIR, f))) throw new Error(`缺少 ${f}`);
}
console.log('  ✓ 关键文件齐全');

// 数据库应为空库
const dbPath = path.join(TESTDIR, 'data', 'studio.db');
if (!fs.existsSync(dbPath)) throw new Error('data/studio.db 不存在');
console.log(`  ✓ 数据库存在（${(fs.statSync(dbPath).size / 1024).toFixed(0)} KB）`);

// 端口不能冲突
const child = spawn(process.execPath, ['server/index.js'], {
  cwd: TESTDIR,
  env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverOut = '';
child.stdout.on('data', (d) => { serverOut += d.toString(); });
child.stderr.on('data', (d) => { serverOut += d.toString(); });

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let started = false;
for (let i = 0; i < 40; i++) {
  await wait(500);
  try {
    const r = await fetch(`${BASE}/api/health`);
    if (r.ok) { started = true; break; }
  } catch {}
}
if (!started) {
  console.log('  服务输出：\n', serverOut.slice(0, 2000));
  child.kill();
  throw new Error('服务未能启动');
}
console.log(`  ✓ 服务启动成功（端口 ${PORT}）`);

let cookie = '';
async function api(method, url, body) {
  const h = {};
  if (cookie) h.cookie = cookie;
  if (body !== undefined) h['content-type'] = 'application/json';
  const r = await fetch(`${BASE}${url}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  for (const c of r.headers.getSetCookie?.() || []) {
    const m = /sid=([^;]+)/.exec(c);
    if (m) cookie = `sid=${m[1]}`;
  }
  return { status: r.status, body: await r.json().catch(() => null) };
}

// 1. admin 能登录
const login = await api('POST', '/api/auth/login', { username: 'admin', password: 'admin123' });
if (login.status !== 200) {
  // 密码可能被改过，试 .env 里的 ADMIN_PASS
  const envTxt = fs.readFileSync(path.join(TESTDIR, '.env'), 'utf8');
  const m = /ADMIN_PASS=(.+)/.exec(envTxt);
  const pwd = m ? m[1].trim() : 'admin123';
  const retry = await api('POST', '/api/auth/login', { username: 'admin', password: pwd });
  if (retry.status !== 200) throw new Error(`admin 登录失败：${JSON.stringify(retry.body)}`);
  console.log(`  ✓ admin 登录成功（用 .env 里的密码）`);
} else {
  console.log('  ✓ admin 登录成功');
}

// 2. 只有 admin
const users = await api('GET', '/api/users');
if (users.body.users.length !== 1) throw new Error(`账号数应为 1，实际 ${users.body.users.length}`);
if (users.body.users[0].username !== 'admin') throw new Error('唯一的账号不是 admin');
console.log('  ✓ 只有 admin 一个账号');

// 3. 通道与 Key 都在
const st = await api('GET', '/api/settings');
const chans = st.body.channels || [];
if (chans.length < 3) throw new Error(`通道数不足：${chans.length}`);
const withKey = chans.filter((c) => c.hasKey);
console.log(`  ✓ 通道 ${chans.length} 个，其中 ${withKey.length} 个已配置 Key`);
for (const c of chans) {
  console.log(`      [${c.kind}] ${c.name}  key=${c.hasKey ? '有' : '无'}`);
}

// 4. 业务数据为空
const prj = await api('GET', '/api/projects');
const skus = await api('GET', '/api/skus');
const refs = await api('GET', '/api/ref-sets');
const folders = await api('GET', '/api/project-folders');
console.log(`  ✓ 业务数据已清空（项目 ${prj.body.items.length} / SKU ${skus.body.items.length} / 套系 ${refs.body.items.length} / 文件夹 ${folders.body.items.length}）`);
if (prj.body.items.length || skus.body.items.length || refs.body.items.length || folders.body.items.length) {
  throw new Error('业务数据没有清空');
}

// 5. 能正常建档（核心功能可用）
const stamp = Date.now();
const newSku = await api('POST', '/api/skus', { code: `DEPLOY-${stamp}`, name: '部署验证鞋' });
if (newSku.status !== 200) throw new Error(`新建 SKU 失败：${JSON.stringify(newSku.body)}`);
console.log('  ✓ 核心功能可用（可新建 SKU）');

const newPrj = await api('POST', '/api/projects', { name: '部署验证项目', skuId: newSku.body.sku.id });
if (newPrj.status !== 200) throw new Error('新建项目失败');
const newFolder = await api('POST', '/api/project-folders', { name: '部署验证文件夹' });
if (newFolder.status !== 200) throw new Error('新建文件夹失败');
console.log('  ✓ 项目与文件夹功能正常');

// 6. 前端页面可访问
const page = await fetch(`${BASE}/`);
const html = await page.text();
if (!html.includes('睿成智盈')) throw new Error('首页品牌名不对');
console.log('  ✓ 前端页面正常（品牌名已更新）');

const logo = await fetch(`${BASE}/img/logo-256.png`);
if (!logo.ok) throw new Error('LOGO 缺失');
console.log('  ✓ LOGO 资源存在');

// 7. 静态资源完整性（防止 content-length 不匹配）
const css = await fetch(`${BASE}/css/app.css`);
const cssBuf = Buffer.from(await css.arrayBuffer());
const declared = Number(css.headers.get('content-length'));
if (cssBuf.length !== declared) throw new Error(`CSS 长度不符：声明 ${declared} 实际 ${cssBuf.length}`);
console.log('  ✓ 静态资源体积一致');

child.kill();
await wait(800);

// 清理测试目录
fs.rmSync(TESTDIR, { recursive: true, force: true });

console.log('\n  全部通过 —— 部署包可用\n');
