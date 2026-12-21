/**
 * 第四轮反馈验证：六视角上传 / 动效 / 多端登录
 */
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
import path from 'node:path';

const BASE = 'http://127.0.0.1:5770';
const ROOT = path.resolve(import.meta.dirname, '..');
const OUT = path.join(ROOT, 'tmp', 'shots-r4');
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
const page = await browser.newPage();
page.on('pageerror', (e) => errors.push(String(e.message)));
page.on('console', (m) => { if (m.type() === 'error' && !/401|favicon/.test(m.text())) errors.push(m.text()); });

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function check(name, fn) {
  try { await fn(); results.push({ name, ok: true }); console.log(`  ✓ ${name}`); }
  catch (e) { results.push({ name, ok: false, error: e.message }); console.log(`  ✗ ${name} → ${e.message}`); }
}
const shot = (n) => page.screenshot({ path: path.join(OUT, `${n}.png`) });

console.log('\n  第四轮反馈验证\n');

await page.goto(BASE, { waitUntil: 'networkidle2' });
await page.waitForFunction(() => document.querySelectorAll('input').length >= 2, { timeout: 20000 });
const ins = await page.$$('input');
await ins[0].type('admin');
await ins[1].type('admin123');
await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => /登录/.test(b.textContent))?.click());
await page.waitForFunction(() => document.body.innerText.includes('参考图库'), { timeout: 25000 });
await wait(1200);

/* ---------- 造一个 SKU ---------- */
const stamp = Date.now().toString().slice(-5);
const skuId = await page.evaluate(async (code) => {
  const r = await fetch('/api/skus', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code, name: '六视角测试鞋' }),
  }).then((x) => x.json());
  return r.sku.id;
}, `SIX-${stamp}`);

await check('SKU 详情页显示七个视角格', async () => {
  await page.goto(`${BASE}/#/skus/${skuId}`, { waitUntil: 'networkidle2' });
  await wait(2200);
  const info = await page.evaluate(() => ({
    slots: document.querySelectorAll('.skus-slot').length,
    labels: [...document.querySelectorAll('.skus-slot-label')].map((n) => n.textContent),
    sketches: document.querySelectorAll('.skus-slot svg').length,
  }));
  if (info.slots !== 7) throw new Error(`视角格数量应为 7，实际 ${info.slots}`);
  const want = ['正面', '侧面（左）', '侧面（右）', '背面', '俯视', '鞋底', '细节'];
  for (const w of want) {
    if (!info.labels.includes(w)) throw new Error(`缺少视角「${w}」，实际：${info.labels.join(',')}`);
  }
  if (info.sketches < 7) throw new Error(`手绘图标不足：${info.sketches}`);
  await shot('01-six-slots');
});

await check('细节格标记为可多张', async () => {
  const ok = await page.evaluate(() => {
    const slots = [...document.querySelectorAll('.skus-slot')];
    const detail = slots.find((s) => s.innerText.includes('细节'));
    return detail?.classList.contains('is-multi') && detail.innerText.includes('可多张');
  });
  if (!ok) throw new Error('细节格没有多张标记');
});

await check('点视角格可上传并显示缩略图', async () => {
  // 用 CDP 直接拦截文件选择器
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  );
  const tmpFile = path.join(ROOT, 'tmp', `slot-test-${stamp}.png`);
  fs.writeFileSync(tmpFile, png);

  const [chooser] = await Promise.all([
    page.waitForFileChooser({ timeout: 8000 }),
    page.evaluate(() => {
      const slot = document.querySelector('.skus-slot');
      slot?.click();
    }),
  ]);
  await chooser.accept([tmpFile]);
  await wait(3000);

  const info = await page.evaluate(() => {
    const slot = document.querySelector('.skus-slot');
    return {
      done: slot?.classList.contains('is-done'),
      hasImg: !!slot?.querySelector('.skus-slot-img'),
      badge: slot?.querySelector('.skus-slot-badge')?.textContent || '',
    };
  });
  if (!info.done) throw new Error('上传后格子没有标记已完成');
  if (!info.hasImg) throw new Error('上传后没有显示缩略图');
  await shot('02-slot-filled');
});

await check('后端接受了 side_left / side_right 角度', async () => {
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  );
  const r = await page.evaluate(async ({ id }) => {
    const blob = await fetch('/files/../../api/health').catch(() => null);
    const form = new FormData();
    const bin = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));
    form.append('file', new Blob([bin], { type: 'image/png' }), 'left.png');
    form.append('angle:left.png', 'side_left');
    form.append('file', new Blob([bin], { type: 'image/png' }), 'right.png');
    form.append('angle:right.png', 'side_right');
    const res = await fetch(`/api/skus/${id}/assets`, { method: 'POST', body: form });
    return { status: res.status, body: await res.json() };
  }, { id: skuId });
  if (r.status !== 200) throw new Error(`上传失败 ${r.status}`);
  const angles = r.body.assets.map((a) => a.angle);
  if (!angles.includes('side_left') || !angles.includes('side_right')) {
    throw new Error(`角度没保存：${angles}`);
  }
});

await check('动效样式已注入', async () => {
  const info = await page.evaluate(() => {
    const s = document.querySelector('style[data-motion]');
    if (!s) return { found: false };
    const css = s.textContent;
    return {
      found: true,
      len: css.length,
      hasReduced: css.includes('prefers-reduced-motion'),
      hasFadeUp: css.includes('mFadeUp'),
      hasShimmer: css.includes('mShimmer'),
      hasPress: css.includes('scale(.985)'),
    };
  });
  if (!info.found) throw new Error('没有注入动效样式');
  if (!info.hasReduced) throw new Error('缺少减少动态的降级规则');
  if (!info.hasFadeUp) throw new Error('缺少进场动画');
  if (!info.hasShimmer) throw new Error('缺少骨架屏微光');
  if (!info.hasPress) throw new Error('缺少按压反馈');
  console.log(`    （样式 ${info.len} 字符）`);
});

await check('卡片有进场动画且延迟错开', async () => {
  await page.goto(`${BASE}/#/workbench`, { waitUntil: 'networkidle2' });
  await wait(2500);
  const info = await page.evaluate(() => {
    const cards = [...document.querySelectorAll('.wb-proj-card')].slice(0, 3);
    return cards.map((c) => {
      const cs = getComputedStyle(c);
      return { name: cs.animationName, delay: cs.animationDelay };
    });
  });
  if (!info.length) throw new Error('没有项目卡片');
  if (!info.some((c) => /mFadeUp/.test(c.name))) throw new Error(`卡片没有动画：${JSON.stringify(info)}`);
  const delays = new Set(info.map((c) => c.delay));
  if (info.length > 1 && delays.size < 2) throw new Error(`延迟没有错开：${[...delays]}`);
});

await check('系统开启"减少动态"时动画关闭', async () => {
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  await page.reload({ waitUntil: 'networkidle2' });
  await wait(2200);
  const info = await page.evaluate(() => {
    const card = document.querySelector('.wb-proj-card');
    if (!card) return null;
    const cs = getComputedStyle(card);
    // 浏览器可能把 .01ms 归一化成 "1e-05s"，统一换算成毫秒比较
    const toMs = (v) => {
      if (!v) return 0;
      if (v.endsWith('ms')) return parseFloat(v);
      if (v.endsWith('s')) return parseFloat(v) * 1000;
      return parseFloat(v) || 0;
    };
    return {
      animMs: toMs(cs.animationDuration),
      transMs: toMs(cs.transitionDuration),
    };
  });
  if (!info) throw new Error('没有卡片');
  if (info.animMs > 1) throw new Error(`减少动态时动画仍有 ${info.animMs}ms`);
  if (info.transMs > 1) throw new Error(`减少动态时过渡仍有 ${info.transMs}ms`);
  console.log(`    （动画 ${info.animMs}ms / 过渡 ${info.transMs}ms，已降级）`);
  await page.emulateMediaFeatures([]);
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
