/**
 * 视觉复核：把工作台在几种视口下各拍一张，并验证关键交互点
 * 用法：node scripts/visual-check.mjs
 */
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.argv[2] || 'http://127.0.0.1:5770';
const ROOT = path.resolve(import.meta.dirname, '..');
const OUT = path.join(ROOT, 'tmp', 'visual');
fs.mkdirSync(OUT, { recursive: true });

const exe = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
].find((p) => fs.existsSync(p));

const browser = await puppeteer.launch({
  executablePath: exe,
  headless: 'new',
  args: ['--no-sandbox'],
  defaultViewport: { width: 1440, height: 900 },
});
const page = await browser.newPage();

// 登录
await page.goto(BASE, { waitUntil: 'networkidle2' });
await page.waitForFunction(() => document.querySelectorAll('input').length >= 2, { timeout: 20000 });
const inputs = await page.$$('input');
await inputs[0].type('admin');
await inputs[1].type('admin123');
await page.evaluate(() => {
  const b = [...document.querySelectorAll('button')].find((n) => /登录|进入/.test(n.textContent));
  b?.click();
});
await page.waitForFunction(() => document.body.innerText.includes('参考图库'), { timeout: 25000 });
await new Promise((r) => setTimeout(r, 2000));

// 找一个有图的、已出图的项目
const prj = await page.evaluate(async () => {
  const list = await fetch('/api/projects').then((r) => r.json());
  for (const p of list.items) {
    if (p.doneCount > 0) return p.id;
  }
  return list.items[0]?.id || null;
});
if (!prj) {
  console.log('没有项目，跳过');
  await browser.close();
  process.exit(0);
}

const shot = async (name, w, h) => {
  await page.setViewport({ width: w, height: h });
  await new Promise((r) => setTimeout(r, 900));
  await page.screenshot({ path: path.join(OUT, `${name}-${w}x${h}.png`) });
};

await page.goto(`${BASE}/#/workbench?project=${prj}`, { waitUntil: 'networkidle2' });
await new Promise((r) => setTimeout(r, 2600));

const metrics = await page.evaluate(() => {
  const grid = document.querySelector('.wb-grid');
  const cs = grid ? getComputedStyle(grid) : null;
  const cards = document.querySelectorAll('.wb-card').length;
  const firstCard = document.querySelector('.wb-card');
  const cols = cs ? cs.gridTemplateColumns.split(' ').length : 0;
  return {
    cards,
    cols,
    gridWidth: grid ? Math.round(grid.getBoundingClientRect().width) : 0,
    cardWidth: firstCard ? Math.round(firstCard.getBoundingClientRect().width) : 0,
    hasDetail: !!document.querySelector('.wb-col-detail'),
    bodyOverflowX: document.documentElement.scrollWidth > window.innerWidth,
  };
});
console.log('\n  1440×900 布局：', JSON.stringify(metrics));

await shot('workbench', 1440, 900);
await shot('workbench', 1920, 1080);
await shot('workbench', 1280, 800);

// 折叠详情栏
await page.setViewport({ width: 1440, height: 900 });
await new Promise((r) => setTimeout(r, 500));
const collapsed = await page.evaluate(() => {
  const btn = [...document.querySelectorAll('.wb-col-detail button')].find((b) => b.title === '收起详情栏');
  if (!btn) return 'no-btn';
  btn.click();
  return document.querySelector('.wb').classList.contains('is-collapsed') ? 'ok' : 'failed';
});
await new Promise((r) => setTimeout(r, 700));
const afterCollapse = await page.evaluate(() => {
  const grid = document.querySelector('.wb-grid');
  const cs = getComputedStyle(grid);
  return {
    cols: cs.gridTemplateColumns.split(' ').length,
    cardWidth: Math.round(document.querySelector('.wb-card')?.getBoundingClientRect().width || 0),
  };
});
console.log(`  折叠详情栏：${collapsed} → 列数 ${afterCollapse.cols}，卡片宽 ${afterCollapse.cardWidth}px`);
await page.screenshot({ path: path.join(OUT, 'workbench-collapsed-1440x900.png') });

// 等宽窄屏
await shot('workbench', 1024, 768);
await shot('workbench', 820, 700);

// 检查是否有横向溢出
const overflow = await page.evaluate(() => ({
  scrollW: document.documentElement.scrollWidth,
  innerW: window.innerWidth,
}));
console.log('  窄屏横向溢出：', overflow.scrollW > overflow.innerW + 2 ? `有 (${overflow.scrollW} > ${overflow.innerW})` : '无');

await browser.close();
console.log(`\n  截图：${OUT}\n`);
