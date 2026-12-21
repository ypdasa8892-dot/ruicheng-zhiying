/**
 * 真实浏览器端到端测试（puppeteer-core + 本机 Edge/Chrome）
 * ------------------------------------------------------------------
 * 覆盖：登录 → 四页渲染 → 建 SKU 传图 → 建参考套传图 → 建项目选图
 *       → 批量写提示词 → 批量生成 → 框选返修 → 导出 ZIP
 *
 * 用法：node scripts/browser-test.mjs [baseUrl]
 */

import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.argv[2] || 'http://127.0.0.1:5770';
const ROOT = path.resolve(import.meta.dirname, '..');
const SHOT_DIR = path.join(ROOT, 'tmp', 'shots');
fs.mkdirSync(SHOT_DIR, { recursive: true });

const CANDIDATES = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
];
const exe = CANDIDATES.find((p) => fs.existsSync(p));
if (!exe) {
  console.error('没找到 Edge/Chrome');
  process.exit(1);
}

/** 这些是预期内的噪音，不算缺陷 */
const IGNORE = [
  /401 \(Unauthorized\)/,
  /favicon/i,
  /Download the React/i,
];

const errors = [];
const results = [];

const browser = await puppeteer.launch({
  executablePath: exe,
  headless: 'new',
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--window-size=1440,900'],
  defaultViewport: { width: 1440, height: 900 },
});

const page = await browser.newPage();
const recordError = (msg) => {
  if (IGNORE.some((re) => re.test(msg))) return;
  errors.push(msg);
};
page.on('console', (msg) => {
  if (msg.type() === 'error') recordError(`console: ${msg.text()}`);
});
page.on('pageerror', (err) => recordError(`pageerror: ${err.message}`));
page.on('requestfailed', (req) => {
  const u = req.url();
  if ((u.includes('/api/') || u.endsWith('.js') || u.endsWith('.css')) && !IGNORE.some((re) => re.test(u))) {
    recordError(`requestfailed: ${u} ${req.failure()?.errorText || ''}`);
  }
});

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function check(name, fn) {
  const t = Date.now();
  const before = errors.length;
  try {
    await fn();
    const news = errors.slice(before);
    if (news.length) throw new Error(news.join(' | '));
    results.push({ name, ok: true, ms: Date.now() - t });
    console.log(`  ✓ ${name} (${Date.now() - t}ms)`);
  } catch (err) {
    results.push({ name, ok: false, ms: Date.now() - t, error: err.message });
    console.log(`  ✗ ${name} → ${err.message}`);
    try {
      await page.screenshot({ path: path.join(SHOT_DIR, `FAIL-${results.length}.png`) });
    } catch {}
  }
}

const shot = async (name) => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  await page.screenshot({ path: path.join(SHOT_DIR, `${name}.png`) });
};

async function bodyText() {
  return page.evaluate(() => document.body.innerText);
}

async function waitText(text, timeout = 20000) {
  await page.waitForFunction((t) => document.body.innerText.includes(t), { timeout, polling: 200 }, text);
}

/** 在可见元素里按文本找按钮/链接并点击（走 DOM click，避免遮挡问题） */
async function clickByText(texts, { scope = 'body', tag = ['button', 'a', 'div', 'span', 'label'], nth = 0 } = {}) {
  const list = Array.isArray(texts) ? texts : [texts];
  const ok = await page.evaluate(
    ({ texts, scope, tag, nth }) => {
      const root = document.querySelector(scope) || document.body;
      const sel = tag.join(',');
      const nodes = [...root.querySelectorAll(sel)].filter((n) => {
        const r = n.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && !n.disabled;
      });
      const matches = nodes.filter((n) => {
        const t = (n.innerText || n.textContent || '').trim();
        return texts.some((x) => t.includes(x)) && t.length < 40;
      });
      const target = matches[nth];
      if (!target) return false;
      target.click();
      return true;
    },
    { texts: list, scope, tag, nth },
  );
  return ok;
}

/** 上传文件：拦截 file chooser */
async function uploadFiles(triggerSel, files) {
  const [chooser] = await Promise.all([
    page.waitForFileChooser({ timeout: 8000 }),
    page.evaluate((sel) => {
      const n = typeof sel === 'string' ? document.querySelector(sel) : null;
      if (n) n.click();
    }, triggerSel),
  ]);
  await chooser.accept(files);
}

/** 造一张测试图（用现有截图复制，保证是合法 PNG） */
function makeTestImage(name, source) {
  const p = path.join(SHOT_DIR, name);
  fs.copyFileSync(source, p);
  return p;
}

/* ==================================================================== */

console.log(`\n  真实浏览器测试 → ${BASE}\n  浏览器：${path.basename(exe)}\n`);

await check('打开首页显示登录页', async () => {
  await page.goto(BASE, { waitUntil: 'networkidle2', timeout: 40000 });
  await waitText('睿成智盈', 20000);
  await wait(800);
  const n = await page.evaluate(() => document.querySelectorAll('input').length);
  if (n < 2) throw new Error(`登录表单输入框只有 ${n} 个`);
  await shot('01-login');
});

await check('登录成功进入工作台', async () => {
  const inputs = await page.$$('input');
  await inputs[0].click({ clickCount: 3 });
  await inputs[0].type('admin');
  await inputs[1].click({ clickCount: 3 });
  await inputs[1].type('admin123');
  const ok = await clickByText(['登录', '进入'], { tag: ['button'] });
  if (!ok) throw new Error('没找到登录按钮');
  await waitText('工作台', 25000);
  await wait(1500);
  const nav = await bodyText();
  for (const k of ['工作台', '任务列表', 'SKU', '参考图库']) {
    if (!nav.includes(k)) throw new Error(`导航缺 ${k}`);
  }
  await shot('02-workbench');
});

/* -------- SKU -------- */

const skuCode = `E2E-${Date.now().toString().slice(-6)}`;

await check('SKU 管理：新建建档', async () => {
  await page.goto(`${BASE}/#/skus`, { waitUntil: 'networkidle2' });
  await waitText('SKU', 15000);
  await wait(1000);
  if (!(await clickByText(['新建 SKU'], { tag: ['button'] }))) throw new Error('没找到「新建 SKU」');
  await wait(800);
  const nInputs = await page.evaluate(() => document.querySelectorAll('.ui-modal input, [class*=modal] input').length);
  if (!nInputs) throw new Error('新建弹窗没出现');
  const inputs = await page.$$('.ui-modal input, [class*=modal] input');
  await inputs[0].type(skuCode);
  if (inputs[1]) await inputs[1].type('端到端测试跑鞋');
  if (inputs[5]) await inputs[5].type('米白/雾灰');
  if (!(await clickByText(['创建并建档', '创建'], { scope: '.ui-modal', tag: ['button'] }))) {
    throw new Error('没找到创建按钮');
  }
  await wait(2200);
  const text = await bodyText();
  if (!text.includes(skuCode)) throw new Error(`详情页没显示款号：${text.slice(0, 300)}`);
  await shot('03-sku-detail');
});

await check('SKU：六视角格上传白底图', async () => {
  const src = path.join(SHOT_DIR, '02-workbench.png');
  const files = [1, 2, 3].map((i) => makeTestImage(`up-${i}.png`, src));

  // 上传区已改为六视角格子：点第一个格子（正面）上传
  const [chooser] = await Promise.all([
    page.waitForFileChooser({ timeout: 10000 }),
    page.evaluate(() => document.querySelector('.skus-slot')?.click()),
  ]);
  await chooser.accept([files[0]]);
  await wait(3500);

  const after = await bodyText();
  if (!/白底图 · 1 张|1 张白底图/.test(after)) {
    throw new Error(`上传后数量不对：${(after.match(/白底图[^\n]*/) || [''])[0]}`);
  }
  const done = await page.evaluate(() =>
    document.querySelector('.skus-slot')?.classList.contains('is-done'));
  if (!done) throw new Error('格子没标记为已上传');
  await shot('04-sku-assets');
});

/* -------- 参考图库 -------- */

const setName = `E2E 套系 ${Date.now().toString().slice(-5)}`;

await check('参考图库：新建套系并上传 4 张', async () => {
  await page.goto(`${BASE}/#/refs`, { waitUntil: 'networkidle2' });
  await waitText('参考图库', 15000);
  await wait(1000);
  if (!(await clickByText(['新建套系'], { tag: ['button'] }))) throw new Error('没找到「新建套系」');
  await wait(800);
  const inputs = await page.$$('.ui-modal input, [class*=modal] input');
  if (!inputs.length) throw new Error('新建套系弹窗没出现');
  await inputs[0].type(setName);
  if (inputs[1]) await inputs[1].type('街拍');
  if (!(await clickByText(['创建'], { scope: '.ui-modal', tag: ['button'] }))) throw new Error('没找到创建按钮');
  await wait(2500);
  let text = await bodyText();
  if (!text.includes(setName)) throw new Error(`没进入套系详情：${text.slice(0, 300)}`);

  const src = path.join(SHOT_DIR, '02-workbench.png');
  const files = [1, 2, 3, 4].map((i) => makeTestImage(`ref-${i}.png`, src));
  await uploadFiles('.ui-dropzone', files);
  await wait(1200);
  if (!(await clickByText(['上传 4 张'], { tag: ['button'] }))) {
    throw new Error(`点不到上传按钮：${(await bodyText()).slice(0, 400)}`);
  }
  await wait(4000);
  text = await bodyText();
  if (!/参考图 · 4 张/.test(text)) throw new Error(`上传后数量不对：${text.slice(0, 300)}`);
  await shot('05-ref-set');
});

/* -------- 工作台 -------- */

const projectName = `E2E 项目 ${Date.now().toString().slice(-5)}`;

await check('工作台：新建项目并绑定产品', async () => {
  await page.goto(`${BASE}/#/workbench`, { waitUntil: 'networkidle2' });
  await wait(2000);
  // 左栏「新建」
  if (!(await clickByText(['新建'], { scope: '.wb-projects, .wb-col', tag: ['button'] }))) {
    if (!(await clickByText(['新建项目'], { tag: ['button'] }))) throw new Error('没找到新建项目入口');
  }
  await wait(900);
  const inputs = await page.$$('.ui-modal input, [class*=modal] input');
  if (!inputs.length) throw new Error('新建项目弹窗没出现');
  await inputs[0].type(projectName);
  const sel = await page.$('.ui-modal select, [class*=modal] select');
  if (sel) {
    const opts = await page.evaluate((s) => [...s.options].map((o) => o.value), sel);
    if (opts.length > 1) await sel.select(opts[opts.length - 1]);
  }
  if (!(await clickByText(['创建'], { scope: '.ui-modal', tag: ['button'] }))) throw new Error('没找到创建按钮');
  await wait(2600);
  const text = await bodyText();
  if (!text.includes(projectName)) throw new Error(`项目没创建成功：${text.slice(0, 300)}`);
  await shot('06-project');
});

await check('工作台：整选一套参考图加入项目', async () => {
  if (!(await clickByText(['添加参考图'], { tag: ['button'] }))) throw new Error('没找到「添加参考图」');
  await wait(1800);
  const modalText = await page.evaluate(() => {
    const m = document.querySelector('.ui-modal');
    return m ? m.innerText : '';
  });
  if (!modalText.includes('参考图')) throw new Error(`选图器没打开：${modalText.slice(0, 200)}`);
  if (!(await clickByText(['整选这一套'], { scope: '.ui-modal', tag: ['button'] }))) {
    throw new Error(`没找到「整选这一套」：${modalText.slice(0, 300)}`);
  }
  await wait(600);
  if (!(await clickByText(['加入项目'], { scope: '.ui-modal', tag: ['button'] }))) throw new Error('没找到加入按钮');
  await wait(3000);
  const cards = await page.evaluate(() => document.querySelectorAll('.wb-card').length);
  if (cards < 4) throw new Error(`图卡数量不足：${cards}`);
  await shot('07-items');
});

// 测试期间用 mock，结束时还原真实通道（否则会把生产配置永久改成 mock）
let channelBackup = [];

async function switchToMock() {
  channelBackup = await page.evaluate(async () => {
    const r = await fetch('/api/settings').then((x) => x.json());
    const backup = r.channels
      .filter((c) => c.provider !== 'mock')
      .map((c) => ({ id: c.id, provider: c.provider, baseUrl: c.baseUrl, model: c.model }));
    for (const c of r.channels) {
      await fetch(`/api/channels/${c.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ provider: 'mock' }),
      });
    }
    return backup;
  });
}

async function restoreChannels() {
  if (!channelBackup.length) return;
  await page.evaluate(async (backup) => {
    for (const b of backup) {
      await fetch(`/api/channels/${b.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ provider: b.provider, baseUrl: b.baseUrl, model: b.model }),
      });
    }
  }, channelBackup);
  console.log(`    → 已还原 ${channelBackup.length} 个通道的真实 provider`);
}

await check('批量写提示词', async () => {
  await switchToMock();

  await page.evaluate(() => {
    const cb = document.querySelector('.wb-toolbar input[type=checkbox]');
    if (cb && !cb.checked) cb.click();
  });
  await wait(500);
  if (!(await clickByText(['批量写提示词'], { tag: ['button'] }))) throw new Error('没找到「批量写提示词」');
  await wait(900);
  await clickByText(['开始编写', '确定'], { scope: '.ui-modal', tag: ['button'] });
  await wait(1000);
  // 等所有卡片提示词就绪
  let ready = 0;
  for (let i = 0; i < 40; i++) {
    await wait(1000);
    ready = await page.evaluate(() => document.querySelectorAll('.wb-card').length
      - [...document.querySelectorAll('.wb-card')].filter((c) => c.innerText.includes('尚未编写提示词')).length);
    const txt = await bodyText();
    if (txt.includes('已就绪') && !txt.includes('编写中')) break;
  }
  const text = await bodyText();
  if (!text.includes('已就绪') && !text.includes('确认并生成')) {
    throw new Error(`提示词没写出来（ready=${ready}）：${text.slice(0, 400)}`);
  }
  await shot('08-prompts');
});

await check('批量生成出图', async () => {
  await page.evaluate(() => {
    const cb = document.querySelector('.wb-toolbar input[type=checkbox]');
    if (cb && !cb.checked) cb.click();
  });
  await wait(400);
  if (!(await clickByText(['批量生成'], { tag: ['button'] }))) throw new Error('没找到「批量生成」');
  await wait(900);
  await clickByText(['开始生成', '确定'], { scope: '.ui-modal', tag: ['button'] });

  let n = 0;
  for (let i = 0; i < 90; i++) {
    await wait(1000);
    n = await page.evaluate(() => document.querySelectorAll('.wb-card-media img').length);
    if (n >= 4) break;
  }
  if (n < 4) throw new Error(`只出了 ${n} 张图`);
  await wait(1200);
  await shot('09-generated');
});

await check('框选返修：打开并框选', async () => {
  if (!(await clickByText(['放大返修'], { tag: ['button'] }))) throw new Error('没找到「放大返修」');
  await wait(2000);
  const has = await page.evaluate(() => !!document.querySelector('.wb-annot'));
  if (!has) throw new Error('返修弹窗没打开');
  await shot('10-annot');

  const box = await page.evaluate(() => {
    const c = document.querySelector('.wb-canvas');
    if (!c) return null;
    const r = c.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  });
  if (!box) throw new Error('没有 canvas');
  if (box.w < 50 || box.h < 50) throw new Error(`canvas 尺寸异常 ${box.w}x${box.h}`);

  await page.mouse.move(box.x + box.w * 0.33, box.y + box.h * 0.45);
  await page.mouse.down();
  await page.mouse.move(box.x + box.w * 0.62, box.y + box.h * 0.63, { steps: 14 });
  await page.mouse.up();
  await wait(900);

  const pop = await page.evaluate(() => {
    const p = document.querySelector('.wb-issue-pop');
    return p ? { hasTa: !!p.querySelector('textarea') } : null;
  });
  if (!pop) throw new Error('框选后没弹出问题输入');
  await shot('11-issue-pop');

  const ta = await page.$('.wb-issue-pop textarea');
  await ta.type('鞋头形状偏圆，需要改成流线型尖头');
  await wait(300);
  if (!(await clickByText(['保存'], { scope: '.wb-issue-pop', tag: ['button'] }))) throw new Error('没找到保存按钮');
  await wait(800);
  const list = await page.evaluate(() => {
    const box = document.querySelector('.wb-annot-list');
    if (!box) return '';
    // textarea 的内容不会出现在 innerText 里，要单独取 value
    const vals = [...box.querySelectorAll('textarea')].map((t) => t.value);
    return `${box.innerText}\n${vals.join('\n')}`;
  });
  if (!list.includes('鞋头形状偏圆')) throw new Error(`框选区没进列表：${list.slice(0, 200)}`);
  await shot('12-annot-filled');
});

await check('提交返修并产出新一轮', async () => {
  if (!(await clickByText(['提交返修'], { scope: '.wb-annot-bar', tag: ['button'] }))) {
    throw new Error('没找到提交按钮（可能仍有框未填问题）');
  }
  await wait(2000);
  const stillOpen = await page.evaluate(() => !!document.querySelector('.wb-annot'));
  if (stillOpen) throw new Error('提交后弹窗没关闭');

  let round = 0;
  for (let i = 0; i < 60; i++) {
    await wait(1000);
    round = await page.evaluate(async () => {
      const m = /project=([^&]+)/.exec(location.hash);
      if (!m) return 0;
      const r = await fetch(`/api/projects/${m[1]}`).then((x) => x.json());
      return Math.max(0, ...(r.items || []).map((i) => i.roundCount || 0));
    });
    if (round >= 2) break;
  }
  if (round < 2) throw new Error(`返修后轮次仍是 ${round}`);
  await shot('13-after-fix');
});

await check('导出 ZIP 可下载', async () => {
  const dlDir = path.join(ROOT, 'tmp', 'downloads');
  fs.rmSync(dlDir, { recursive: true, force: true });
  fs.mkdirSync(dlDir, { recursive: true });
  const client = await page.createCDPSession();
  await client.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dlDir });

  if (!(await clickByText(['导出 ZIP'], { tag: ['button'] }))) throw new Error('没找到导出按钮');
  let found = null;
  for (let i = 0; i < 40; i++) {
    await wait(500);
    const files = fs.readdirSync(dlDir).filter((f) => f.endsWith('.zip'));
    if (files.length) {
      found = files[0];
      break;
    }
  }
  if (!found) throw new Error('没有下载到 ZIP');
  const size = fs.statSync(path.join(dlDir, found)).size;
  if (size < 1000) throw new Error(`ZIP 太小 ${size}`);
  const buf = fs.readFileSync(path.join(dlDir, found));
  if (buf[0] !== 0x50 || buf[1] !== 0x4b) throw new Error('不是合法 ZIP');
  console.log(`    → ${found} (${(size / 1024).toFixed(0)} KB)`);
});

await check('任务列表页有数据', async () => {
  await page.goto(`${BASE}/#/tasks`, { waitUntil: 'networkidle2' });
  await wait(2500);
  const text = await bodyText();
  if (!text.includes('提示词') && !text.includes('生图')) throw new Error(`任务页空：${text.slice(0, 200)}`);
  await shot('14-tasks');
});

await check('设置页显示并发与通道', async () => {
  await page.goto(`${BASE}/#/settings`, { waitUntil: 'networkidle2' });
  await wait(2500);
  const text = await bodyText();
  for (const k of ['并发', '通道']) if (!text.includes(k)) throw new Error(`设置页缺 ${k}`);
  const inputs = await page.evaluate(() => document.querySelectorAll('input[type=number], input[type=range]').length);
  if (!inputs) throw new Error('并发设置没有输入控件');
  await shot('15-settings');
});

await check('全程无 JS 运行时错误', async () => {
  if (errors.length) throw new Error(errors.slice(0, 6).join(' | '));
});

/* ==================================================================== */

// 还原真实通道后再关浏览器
try {
  await restoreChannels();
} catch (err) {
  console.log(`   ⚠ 通道还原失败：${err.message}`);
}

await browser.close();

const failed = results.filter((r) => !r.ok);
console.log(`\n  结果：${results.length - failed.length}/${results.length} 通过`);
console.log(`  截图目录：${SHOT_DIR}`);
if (failed.length) {
  console.log('');
  for (const f of failed) console.log(`   ✗ ${f.name}:\n     ${f.error}`);
  process.exit(1);
}
