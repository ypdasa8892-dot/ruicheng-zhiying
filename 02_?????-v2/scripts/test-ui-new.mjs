/**
 * 新功能浏览器验证：项目总览 / 文件夹 / 画笔 / 原图轮次
 */
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
import path from 'node:path';

const BASE = 'http://127.0.0.1:5770';
const ROOT = path.resolve(import.meta.dirname, '..');
const OUT = path.join(ROOT, 'tmp', 'shots-new');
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

console.log('\n  新功能浏览器验证\n');

// 登录
await page.goto(BASE, { waitUntil: 'networkidle2' });
await page.waitForFunction(() => document.querySelectorAll('input').length >= 2, { timeout: 20000 });
const ins = await page.$$('input');
await ins[0].type('admin');
await ins[1].type('admin123');
await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => /登录/.test(b.textContent))?.click());
await page.waitForFunction(() => document.body.innerText.includes('参考图库'), { timeout: 25000 });
await wait(1500);

await check('工作台默认进入项目总览（不是直接进项目）', async () => {
  await page.goto(`${BASE}/#/workbench`, { waitUntil: 'networkidle2' });
  await wait(2500);
  const hasHome = await page.evaluate(() => {
    const h = document.querySelector('.wb-home');
    return h && getComputedStyle(h).display !== 'none';
  });
  const hasWb = await page.evaluate(() => {
    const w = document.querySelector('.wb');
    return w && getComputedStyle(w).display !== 'none';
  });
  if (!hasHome) throw new Error('没有显示项目总览');
  if (hasWb) throw new Error('不该同时显示项目工作区');
  await shot('01-home');
});

await check('总览显示文件夹树与项目卡片', async () => {
  const info = await page.evaluate(() => ({
    tree: document.querySelectorAll('.wb-tree-item').length,
    cards: document.querySelectorAll('.wb-proj-card').length,
  }));
  if (info.tree < 2) throw new Error(`文件夹树节点太少：${info.tree}`);
  if (!info.cards) throw new Error('没有项目卡片');
});

await check('新建文件夹', async () => {
  await page.evaluate(() => {
    [...document.querySelectorAll('.wb-home-bar button')].find((b) => b.textContent.includes('新建文件夹'))?.click();
  });
  await wait(800);
  const inp = await page.$('.ui-modal input');
  if (!inp) throw new Error('弹窗没出现');
  await inp.type(`浏览器测试夹-${Date.now().toString().slice(-5)}`);
  await page.evaluate(() => {
    [...document.querySelectorAll('.ui-modal button')].find((b) => b.textContent.trim() === '创建')?.click();
  });
  await wait(1800);
  const n = await page.evaluate(() => document.querySelectorAll('.wb-tree-item').length);
  if (n < 3) throw new Error(`创建后节点数 ${n}`);
});

await check('点击项目卡片进入工作区', async () => {
  await page.evaluate(() => document.querySelector('.wb-proj-card')?.click());
  await wait(3000);
  const inProject = await page.evaluate(() => {
    const w = document.querySelector('.wb');
    return w && getComputedStyle(w).display !== 'none' && document.querySelectorAll('.wb-card').length >= 0;
  });
  if (!inProject) throw new Error('没进入项目工作区');
  const hash = await page.evaluate(() => location.hash);
  if (!/project=/.test(hash)) throw new Error(`hash 没有项目参数：${hash}`);
  await shot('02-project');
});

await check('工作区有「返回项目总览」', async () => {
  const ok = await page.evaluate(() =>
    [...document.querySelectorAll('.wb-project')].some((n) => n.textContent.includes('返回项目总览')));
  if (!ok) throw new Error('没有返回入口');
});

await check('返回总览', async () => {
  await page.evaluate(() => {
    [...document.querySelectorAll('.wb-project')].find((n) => n.textContent.includes('返回项目总览'))?.click();
  });
  await wait(2000);
  const hasHome = await page.evaluate(() => {
    const h = document.querySelector('.wb-home');
    return h && getComputedStyle(h).display !== 'none';
  });
  if (!hasHome) throw new Error('没回到总览');
});

await check('详情栏历史轮次含「原图」', async () => {
  // 找一个有图的项
  const prj = await page.evaluate(async () => {
    const list = await fetch('/api/projects').then((r) => r.json());
    return list.items.find((p) => p.doneCount > 0)?.id || null;
  });
  if (!prj) { console.log('    （没有已出图项目，跳过）'); return; }
  await page.goto(`${BASE}/#/workbench?project=${prj}`, { waitUntil: 'networkidle2' });
  await wait(3000);
  await page.evaluate(() => {
    const cb = document.querySelector('.wb-card');
    if (cb) cb.click();
  });
  await wait(1200);
  const text = await page.evaluate(() => document.querySelector('.wb-detail')?.innerText || '');
  if (!text.includes('原图')) throw new Error(`详情栏没有「原图」：${text.slice(0, 200)}`);
  await shot('03-detail-original');
});

await check('点击「原图」显示参考图', async () => {
  const clicked = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('.wb-round')];
    const target = rows.find((r) => r.innerText.trim().startsWith('原图'));
    if (!target) return false;
    target.click();
    return true;
  });
  if (!clicked) throw new Error('找不到原图行');
  await wait(900);
  const round = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('.wb-detail-row')];
    const r = rows.find((x) => x.textContent.includes('轮次'));
    return r?.innerText || '';
  });
  if (!round.includes('原图')) throw new Error(`轮次行没变成原图：${round}`);
  await shot('04-original-selected');
});

await check('框选返修层有「框选 / 画笔」工具', async () => {
  await page.evaluate(() => {
    [...document.querySelectorAll('.wb-card button')].find((b) => b.textContent.includes('放大返修'))?.click();
  });
  await wait(2200);
  const tools = await page.evaluate(() =>
    [...document.querySelectorAll('.wb-tool-group button')].map((b) => b.textContent.trim()));
  if (!tools.includes('框选')) throw new Error(`工具组没有框选：${tools}`);
  if (!tools.includes('画笔')) throw new Error(`工具组没有画笔：${tools}`);
  await shot('05-tools');
});

await check('切到画笔后出现粗细与颜色控件', async () => {
  await page.evaluate(() => {
    [...document.querySelectorAll('.wb-tool-group button')].find((b) => b.textContent.includes('画笔'))?.click();
  });
  await wait(700);
  const info = await page.evaluate(() => ({
    range: !!document.querySelector('.wb-brush-size input[type=range]'),
    colors: document.querySelectorAll('.wb-brush-size button').length,
  }));
  if (!info.range) throw new Error('没有粗细滑块');
  if (!info.colors) throw new Error('没有颜色选择');
  await shot('06-brush-mode');
});

await check('画笔涂抹可产生标注项', async () => {
  const box = await page.evaluate(() => {
    const c = document.querySelector('.wb-canvas');
    if (!c) return null;
    const r = c.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  });
  if (!box) throw new Error('没有 canvas');
  await page.mouse.move(box.x + box.w * 0.3, box.y + box.h * 0.45);
  await page.mouse.down();
  for (let i = 1; i <= 8; i++) {
    await page.mouse.move(box.x + box.w * (0.3 + i * 0.04), box.y + box.h * (0.45 + i * 0.02), { steps: 3 });
  }
  await page.mouse.up();
  await wait(1000);

  const pop = await page.evaluate(() => !!document.querySelector('.wb-issue-pop textarea'));
  if (!pop) throw new Error('画笔松开后没弹出说明框');
  const ta = await page.$('.wb-issue-pop textarea');
  await ta.type('这块颜色应改成浅灰');
  await wait(300);
  await page.evaluate(() => {
    [...document.querySelectorAll('.wb-issue-pop button')].find((b) => b.textContent.includes('保存'))?.click();
  });
  await wait(900);
  const listText = await page.evaluate(() => document.querySelector('.wb-annot-list')?.innerText || '');
  if (!listText.includes('画笔涂抹')) throw new Error(`列表里没有画笔项：${listText.slice(0, 200)}`);
  await shot('07-brush-annotation');
});

await check('画笔与框选可混合提交', async () => {
  // 再画一个框选
  await page.evaluate(() => {
    [...document.querySelectorAll('.wb-tool-group button')].find((b) => b.textContent.includes('框选'))?.click();
  });
  await wait(500);
  const box = await page.evaluate(() => {
    const c = document.querySelector('.wb-canvas');
    const r = c.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  });
  await page.mouse.move(box.x + box.w * 0.55, box.y + box.h * 0.5);
  await page.mouse.down();
  await page.mouse.move(box.x + box.w * 0.72, box.y + box.h * 0.62, { steps: 10 });
  await page.mouse.up();
  await wait(900);
  const ta = await page.$('.wb-issue-pop textarea');
  if (ta) {
    await ta.type('鞋头偏圆');
    await page.evaluate(() => {
      [...document.querySelectorAll('.wb-issue-pop button')].find((b) => b.textContent.includes('保存'))?.click();
    });
    await wait(700);
  }
  const btnText = await page.evaluate(() => {
    const b = [...document.querySelectorAll('.wb-annot-bar button')].find((x) => x.textContent.includes('提交返修'));
    return b ? b.textContent.trim() : '';
  });
  if (!/提交返修（2）/.test(btnText)) throw new Error(`提交按钮数量不对：${btnText}`);
  await shot('08-mixed');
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
