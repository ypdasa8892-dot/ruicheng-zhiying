/**
 * LOGO 接入验证：确认用的是原图、加载成功、无灰底、多尺寸清晰
 */
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
import path from 'node:path';

const BASE = 'http://127.0.0.1:5770';
const ROOT = path.resolve(import.meta.dirname, '..');
const OUT = path.join(ROOT, 'tmp', 'shots-logo');
fs.mkdirSync(OUT, { recursive: true });

const exe = ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'].find((p) => fs.existsSync(p));

const results = [];
const errors = [];
const browser = await puppeteer.launch({
  executablePath: exe, headless: 'new', args: ['--no-sandbox'],
  defaultViewport: { width: 1440, height: 900 },
});
const page = await browser.newPage();
page.on('pageerror', (e) => errors.push(String(e.message)));
page.on('console', (m) => { if (m.type() === 'error' && !/401|favicon/.test(m.text())) errors.push(m.text()); });

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function check(name, fn) {
  try { await fn(); results.push({ name, ok: true }); console.log(`  ✓ ${name}`); }
  catch (e) { results.push({ name, ok: false, error: e.message }); console.log(`  ✗ ${name} → ${e.message}`); }
}

console.log('\n  LOGO 接入验证\n');

await page.goto(BASE, { waitUntil: 'networkidle2' });
await page.waitForFunction(() => document.querySelectorAll('input').length >= 2, { timeout: 20000 });
const ins = await page.$$('input');
await ins[0].type('admin');
await ins[1].type('admin123');
await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => /登录/.test(b.textContent))?.click());
await page.waitForFunction(() => document.body.innerText.includes('参考图库'), { timeout: 25000 });
await wait(1800);

await check('品牌区使用 PNG 原图（不再是手绘 SVG）', async () => {
  const info = await page.evaluate(() => {
    const img = document.querySelector('.brand-mark img');
    if (!img) return null;
    return {
      src: img.getAttribute('src'),
      srcset: img.getAttribute('srcset') || '',
      loaded: img.complete && img.naturalWidth > 0,
      natural: `${img.naturalWidth}x${img.naturalHeight}`,
      rendered: `${Math.round(img.getBoundingClientRect().width)}x${Math.round(img.getBoundingClientRect().height)}`,
    };
  });
  if (!info) throw new Error('品牌区没有 img');
  if (info.src.includes('.svg')) throw new Error(`仍在用 SVG：${info.src}`);
  if (!info.src.includes('logo-256.png')) throw new Error(`src 不对：${info.src}`);
  if (!info.srcset.includes('2x')) throw new Error('缺少 2x 高清图');
  if (!info.loaded) throw new Error('图片没加载成功');
  console.log(`    （原图 ${info.natural} → 渲染 ${info.rendered}）`);
});

await check('favicon 指向 ICO', async () => {
  const href = await page.evaluate(() => {
    const l = document.querySelector('link[rel="icon"]');
    return l?.getAttribute('href') || '';
  });
  if (!href.includes('favicon.ico')) throw new Error(`favicon 不对：${href}`);
});

await check('LOGO 在白色侧边栏上没有灰色底块', async () => {
  // 截图品牌区，检查四角像素是否为白色（若有灰块说明去背失败）
  const el = await page.$('.brand-mark');
  const buf = await el.screenshot({ encoding: 'base64' });
  fs.writeFileSync(path.join(OUT, 'brand-mark.png'), Buffer.from(buf, 'base64'));

  const stats = await page.evaluate(async () => {
    const img = document.querySelector('.brand-mark img');
    // 把图片画到 canvas 上读取角像素
    const c = document.createElement('canvas');
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    const ctx = c.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const pick = (x, y) => {
      const d = ctx.getImageData(x, y, 1, 1).data;
      return { r: d[0], g: d[1], b: d[2], a: d[3] };
    };
    const w = c.width;
    const h = c.height;
    return {
      tl: pick(2, 2),
      tr: pick(w - 3, 2),
      bl: pick(2, h - 3),
      br: pick(w - 3, h - 3),
    };
  });
  // 四角必须是透明的（alpha 接近 0），才说明灰底已去除
  for (const [k, p] of Object.entries(stats)) {
    if (p.a > 24) throw new Error(`${k} 角不透明 (alpha=${p.a})，背景没去干净`);
  }
  console.log(`    （四角 alpha：${Object.entries(stats).map(([k, v]) => `${k}=${v.a}`).join(' ')}）`);
});

await check('LOGO 内部白色部分完整保留', async () => {
  // 用 1024 原图检测（渲染用的小图绝对像素数少，不代表抠图有问题）
  const ok = await page.evaluate(async () => {
    const img = new Image();
    img.src = '/img/logo-1024.png';
    await img.decode();
    const c = document.createElement('canvas');
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    const ctx = c.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const data = ctx.getImageData(0, 0, c.width, c.height).data;
    let opaqueWhite = 0;
    let opaqueTotal = 0;
    for (let i = 0; i < data.length; i += 4) {
      const [r, g, b, a] = [data[i], data[i + 1], data[i + 2], data[i + 3]];
      if (a > 200) {
        opaqueTotal++;
        // 接近白色且不透明 → 说明 LOGO 的白色丝带没被误抠
        if (r > 230 && g > 235 && b > 240) opaqueWhite++;
      }
    }
    return { opaqueWhite, opaqueTotal, ratio: opaqueWhite / Math.max(1, opaqueTotal) };
  });
  if (ok.opaqueWhite < 10000) throw new Error(`不透明白色像素太少：${ok.opaqueWhite}，白色部分可能被误删`);
  console.log(`    （1024 图：不透明白像素 ${ok.opaqueWhite}，占不透明区域 ${(ok.ratio * 100).toFixed(1)}%）`);
});

await check('2x 屏会选高清图', async () => {
  const p2 = await browser.newPage();
  await p2.setViewport({ width: 1440, height: 900, deviceScaleFactor: 2 });
  await p2.setUserAgent(page._client ? undefined : undefined).catch?.(() => {});
  // 直接复用会话：先设 cookie 再打开
  const cookies = await page.cookies();
  await p2.setCookie(...cookies);
  await p2.goto(`${BASE}/#/workbench`, { waitUntil: 'networkidle2' });
  await p2.waitForFunction(() => document.querySelector('.brand-mark img'), { timeout: 20000 });
  await new Promise((r) => setTimeout(r, 800));
  const info = await p2.evaluate(() => {
    const img = document.querySelector('.brand-mark img');
    return { current: img.currentSrc, natural: `${img.naturalWidth}x${img.naturalHeight}` };
  });
  await p2.close();
  if (!info.current.includes('logo-256')) throw new Error(`2x 屏应选 256 图，实际 ${info.current}`);
  console.log(`    （2x 屏加载 ${info.natural}）`);
});

await check('深色模式/折叠态下不破版', async () => {
  await page.evaluate(() => {
    document.querySelector('.side-toggle')?.click();
  });
  await wait(800);
  const info = await page.evaluate(() => {
    const img = document.querySelector('.brand-mark img');
    const r = img?.getBoundingClientRect();
    return { w: Math.round(r?.width || 0), h: Math.round(r?.height || 0), visible: !!img && r.width > 0 };
  });
  if (!info.visible) throw new Error('折叠后 LOGO 不可见');
  if (Math.abs(info.w - info.h) > 2) throw new Error(`折叠后变形：${info.w}x${info.h}`);
  await page.screenshot({ path: path.join(OUT, 'collapsed.png') });
  // 复原
  await page.evaluate(() => document.querySelector('.side-toggle')?.click());
  await wait(600);
});

await check('无 JS 运行时错误', async () => {
  if (errors.length) throw new Error(errors.slice(0, 4).join(' | '));
});

await page.screenshot({ path: path.join(OUT, 'full.png') });
await browser.close();

const failed = results.filter((r) => !r.ok);
console.log(`\n  结果：${results.length - failed.length}/${results.length} 通过`);
console.log(`  截图：${OUT}`);
if (failed.length) {
  for (const f of failed) console.log(`   ✗ ${f.name}: ${f.error}`);
  process.exit(1);
}
