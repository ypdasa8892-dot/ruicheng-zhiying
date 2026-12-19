/**
 * 权限验证：管理员独有页面 + 普通成员受限
 */
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
import path from 'node:path';

const BASE = 'http://127.0.0.1:5770';
const ROOT = path.resolve(import.meta.dirname, '..');
const OUT = path.join(ROOT, 'tmp', 'shots-r5');
fs.mkdirSync(OUT, { recursive: true });

const exe = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
].find((p) => fs.existsSync(p));

const results = [];
const errors = [];
const browser = await puppeteer.launch({
  executablePath: exe, headless: 'new', args: ['--no-sandbox'],
  defaultViewport: { width: 1440, height: 900 },
});

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function check(name, fn) {
  try { await fn(); results.push({ name, ok: true }); console.log(`  ✓ ${name}`); }
  catch (e) { results.push({ name, ok: false, error: e.message }); console.log(`  ✗ ${name} → ${e.message}`); }
}

// 两个独立浏览器上下文，保证 cookie 互不干扰（否则第二个 page 会继承 admin 登录态）
const adminCtx = await browser.createBrowserContext();
const memberCtx = await browser.createBrowserContext();

async function newPage(context) {
  const p = await context.newPage();
  p.on('pageerror', (e) => errors.push(String(e.message)));
  // 401/403/400 都是权限与边界测试的预期响应，不算页面缺陷
  p.on('console', (m) => { if (m.type() === 'error' && !/401|403|400|favicon/.test(m.text())) errors.push(m.text()); });
  return p;
}

async function login(p, user, pass) {
  await p.goto(BASE, { waitUntil: 'networkidle2' });
  await p.waitForFunction(() => document.querySelectorAll('input').length >= 2, { timeout: 20000 });
  const ins = await p.$$('input');
  await ins[0].type(user);
  await ins[1].type(pass);
  await p.evaluate(() => [...document.querySelectorAll('button')].find((b) => /登录/.test(b.textContent))?.click());
  await p.waitForFunction(() => document.body.innerText.includes('参考图库'), { timeout: 25000 });
  await wait(1500);
}

console.log('\n  权限验证\n');

/* ---------- 1. 品牌替换 ---------- */
const adminPage = await newPage(adminCtx);
await login(adminPage, 'admin', 'admin123');

await check('左上角显示新 LOGO 与「睿成智盈」', async () => {
  const info = await adminPage.evaluate(() => {
    const brand = document.querySelector('.brand');
    const img = brand?.querySelector('img');
    return {
      hasImg: !!img,
      src: img?.getAttribute('src') || '',
      title: brand?.querySelector('.brand-title')?.textContent || '',
      loaded: img ? img.complete && img.naturalWidth > 0 : false,
    };
  });
  if (!info.hasImg) throw new Error('品牌区没有 img');
  // 现在直接用设计原图（去背后的 PNG），不再手绘 SVG
  if (!/logo-(128|256)\.png/.test(info.src)) throw new Error(`LOGO 路径不对：${info.src}`);
  if (info.title !== '睿成智盈') throw new Error(`品牌名不对：${info.title}`);
  if (!info.loaded) throw new Error('LOGO 图片没有成功加载');
});

await check('页面标题为「睿成智盈」', async () => {
  const t = await adminPage.title();
  if (!t.includes('睿成智盈')) throw new Error(`标题：${t}`);
});

await check('管理员能看到「账号管理」和「通道设置」', async () => {
  const nav = await adminPage.evaluate(() =>
    [...document.querySelectorAll('.nav-item')]
      .filter((n) => getComputedStyle(n).display !== 'none')
      .map((n) => n.textContent.trim()));
  if (!nav.includes('账号管理')) throw new Error(`缺账号管理：${nav.join(',')}`);
  if (!nav.includes('通道设置')) throw new Error(`缺通道设置：${nav.join(',')}`);
  await adminPage.screenshot({ path: path.join(OUT, '01-admin-nav.png') });
});

await check('账号管理页可打开并列出账号', async () => {
  await adminPage.goto(`${BASE}/#/accounts`, { waitUntil: 'networkidle2' });
  await wait(2200);
  const info = await adminPage.evaluate(() => ({
    rows: document.querySelectorAll('.acc-row').length,
    hasAdd: [...document.querySelectorAll('.acc-bar button')].some((b) => b.textContent.includes('新增账号')),
  }));
  if (!info.rows) throw new Error('没有账号行');
  if (!info.hasAdd) throw new Error('没有新增按钮');
  await adminPage.screenshot({ path: path.join(OUT, '02-accounts.png') });
});

/* ---------- 2. 管理员新增一个普通成员 ---------- */
const memberName = `member${Date.now().toString().slice(-5)}`;
await check('管理员可新增普通成员账号', async () => {
  const ok = await adminPage.evaluate(async (uname) => {
    const r = await fetch('/api/users', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: uname, name: '普通成员', password: 'member123' }),
    });
    return { status: r.status, body: await r.json() };
  }, memberName);
  if (ok.status !== 200) throw new Error(JSON.stringify(ok.body).slice(0, 200));
  globalThis.__member = memberName;
});

/* ---------- 3. 普通成员登录后的权限 ---------- */
const memberPage = await newPage(memberCtx);
await login(memberPage, memberName, 'member123');

await check('普通成员看不到「账号管理」和「通道设置」', async () => {
  const nav = await memberPage.evaluate(() =>
    [...document.querySelectorAll('.nav-item')]
      .filter((n) => getComputedStyle(n).display !== 'none')
      .map((n) => n.textContent.trim()));
  if (nav.includes('账号管理')) throw new Error(`普通成员竟能看到账号管理：${nav.join(',')}`);
  if (nav.includes('通道设置')) throw new Error(`普通成员竟能看到通道设置：${nav.join(',')}`);
  // 常规四项应在
  for (const k of ['工作台', '任务列表', 'SKU 管理', '参考图库']) {
    if (!nav.includes(k)) throw new Error(`缺常规导航 ${k}`);
  }
  await memberPage.screenshot({ path: path.join(OUT, '03-member-nav.png') });
});

await check('普通成员直接输 URL 也进不去（前端拦截）', async () => {
  await memberPage.goto(`${BASE}/#/accounts`, { waitUntil: 'networkidle2' });
  await wait(2500);
  const hash = await memberPage.evaluate(() => location.hash);
  const hasAcc = await memberPage.evaluate(() => !!document.querySelector('.acc-row'));
  if (hasAcc) throw new Error('普通成员竟看到了账号列表');
  if (!hash.includes('workbench')) throw new Error(`没有被挡回工作台，hash=${hash}`);
});

await check('普通成员调用 /api/users 被 403 拒绝', async () => {
  const r = await memberPage.evaluate(async () => {
    const res = await fetch('/api/users');
    return { status: res.status, body: await res.json() };
  });
  if (r.status !== 403) throw new Error(`期望 403，实际 ${r.status}`);
});

await check('普通成员不能新增/删除账号', async () => {
  const r = await memberPage.evaluate(async () => {
    const create = await fetch('/api/users', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'hacker123', password: 'hack123456' }),
    });
    return create.status;
  });
  if (r !== 403) throw new Error(`新增应被拒，实际 ${r}`);
});

await check('普通成员不能修改通道设置', async () => {
  const r = await memberPage.evaluate(async () => {
    const s = await fetch('/api/settings').then((x) => x.json());
    const ch = s.channels?.[0];
    if (!ch) return { skip: true };
    const res = await fetch(`/api/channels/${ch.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ provider: 'mock' }),
    });
    return { status: res.status };
  });
  if (r.skip) return;
  if (r.status !== 403) throw new Error(`修改通道应被拒，实际 ${r.status}`);
});

await check('普通成员读设置时不泄露 Key 与 BaseURL', async () => {
  const r = await memberPage.evaluate(async () => {
    const s = await fetch('/api/settings').then((x) => x.json());
    const ch = s.channels?.[0] || {};
    return {
      hasProviders: s.providers !== null && s.providers !== undefined,
      hasBaseUrl: 'baseUrl' in ch,
      hasKeyPreview: 'keyPreview' in ch,
      hasApiKey: 'apiKey' in ch,
    };
  });
  if (r.hasBaseUrl) throw new Error('普通成员读到了 BaseURL');
  if (r.hasKeyPreview) throw new Error('普通成员读到了 Key 预览');
  if (r.hasApiKey) throw new Error('普通成员读到了 apiKey');
});

await check('普通成员可正常使用核心功能（工作台可进）', async () => {
  await memberPage.goto(`${BASE}/#/workbench`, { waitUntil: 'networkidle2' });
  await wait(2200);
  const ok = await memberPage.evaluate(() => {
    const h = document.querySelector('.wb-home');
    return h && getComputedStyle(h).display !== 'none';
  });
  if (!ok) throw new Error('普通成员进不了工作台');
});

/* ---------- 4. 收尾：删除测试成员 ---------- */
await check('管理员删除测试成员后其会话失效', async () => {
  const mid = await adminPage.evaluate(async (uname) => {
    const r = await fetch('/api/users').then((x) => x.json());
    const u = r.users.find((x) => x.username === uname);
    if (!u) return null;
    const del = await fetch(`/api/users/${u.id}`, { method: 'DELETE' });
    return del.status;
  }, globalThis.__member);
  if (mid !== 200) throw new Error(`删除失败 ${mid}`);
  const me = await memberPage.evaluate(async () => {
    const r = await fetch('/api/auth/me');
    return r.status;
  });
  if (me !== 401) throw new Error(`删除后成员仍在线：${me}`);
});

await check('不能删除自己', async () => {
  const r = await adminPage.evaluate(async () => {
    const me = await fetch('/api/auth/me').then((x) => x.json());
    const res = await fetch(`/api/users/${me.user.id}`, { method: 'DELETE' });
    return { status: res.status, body: await res.json() };
  });
  if (r.status === 200) throw new Error('竟然允许删除自己');
});

await check('无 JS 运行时错误', async () => {
  if (errors.length) throw new Error(errors.slice(0, 4).join(' | '));
});

await browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n  结果：${results.length - failed.length}/${results.length} 通过`);
console.log(`  截图：${OUT}`);
if (failed.length) {
  for (const f of failed) console.log(`   ✗ ${f.name}: ${f.error}`);
  process.exit(1);
}
