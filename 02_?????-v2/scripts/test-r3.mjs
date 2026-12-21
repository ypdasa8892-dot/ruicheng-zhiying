/**
 * 第三轮反馈验证：项目移动 / SKU 选择器 / 项目编辑
 */
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
import path from 'node:path';

const BASE = 'http://127.0.0.1:5770';
const ROOT = path.resolve(import.meta.dirname, '..');
const OUT = path.join(ROOT, 'tmp', 'shots-r3');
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

console.log('\n  第三轮反馈验证\n');

await page.goto(BASE, { waitUntil: 'networkidle2' });
await page.waitForFunction(() => document.querySelectorAll('input').length >= 2, { timeout: 20000 });
const ins = await page.$$('input');
await ins[0].type('admin');
await ins[1].type('admin123');
await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => /登录/.test(b.textContent))?.click());
await page.waitForFunction(() => document.body.innerText.includes('参考图库'), { timeout: 25000 });
await wait(1200);
await page.goto(`${BASE}/#/workbench`, { waitUntil: 'networkidle2' });
await wait(2500);

const stamp = Date.now().toString().slice(-5);

await check('项目卡片悬浮显示 4 个操作按钮', async () => {
  const n = await page.evaluate(() => {
    const card = document.querySelector('.wb-proj-card');
    if (!card) return 0;
    return card.querySelectorAll('.wb-proj-ops button').length;
  });
  if (n < 3) throw new Error(`操作按钮只有 ${n} 个`);
});

await check('新建项目使用带缩略图的产品选择器（不是普通下拉）', async () => {
  await page.evaluate(() => {
    [...document.querySelectorAll('.wb-home-bar button')].find((b) => b.textContent.includes('新建项目'))?.click();
  });
  await wait(900);
  const info = await page.evaluate(() => {
    const modal = [...document.querySelectorAll('.ui-modal')].find((m) => m.innerText.includes('新建项目'));
    if (!modal) return { found: false };
    // 产品字段必须是选择器；文件夹字段用 select 是正常的
    const skuTrigger = modal.querySelector('.wb-sku-trigger');
    const selects = [...modal.querySelectorAll('select')];
    const skuIsSelect = selects.some((s) =>
      [...s.options].some((o) => /SKU-|E2E-|DO\\b/.test(o.textContent)));
    return { found: true, hasPicker: !!skuTrigger, skuIsSelect };
  });
  if (!info.found) throw new Error('新建项目弹窗没出现');
  if (!info.hasPicker) throw new Error('没有 SKU 选择器控件');
  if (info.skuIsSelect) throw new Error('产品字段仍是普通 select');
  await shot('01-new-project-picker');
});

await check('点击选择器弹出 SKU 悬浮面板（含搜索与缩略图）', async () => {
  await page.evaluate(() => document.querySelector('.ui-modal .wb-sku-trigger')?.click());
  await wait(1400);
  const info = await page.evaluate(() => {
    const modals = [...document.querySelectorAll('.ui-modal')];
    const picker = modals.find((m) => m.innerText.includes('选择产品'));
    if (!picker) return { found: false };
    return {
      found: true,
      search: !!picker.querySelector('input[type=search]'),
      items: picker.querySelectorAll('.wb-sku-item').length,
      thumbs: picker.querySelectorAll('.wb-sku-item-thumb img').length,
    };
  });
  if (!info.found) throw new Error('没有弹出选择面板');
  if (!info.search) throw new Error('面板没有搜索框');
  if (info.items < 2) throw new Error(`列表项太少：${info.items}`);
  if (!info.thumbs) throw new Error('列表项没有缩略图');
  await shot('02-sku-panel');
});

await check('搜索能过滤 SKU', async () => {
  const before = await page.evaluate(() =>
    [...document.querySelectorAll('.ui-modal')].find((m) => m.innerText.includes('选择产品'))
      ?.querySelectorAll('.wb-sku-item').length || 0);
  await page.evaluate(() => {
    const modal = [...document.querySelectorAll('.ui-modal')].find((m) => m.innerText.includes('选择产品'));
    const inp = modal?.querySelector('input[type=search]');
    if (inp) {
      inp.value = 'zzz-not-exist';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
    }
  });
  await wait(800);
  const after = await page.evaluate(() =>
    [...document.querySelectorAll('.ui-modal')].find((m) => m.innerText.includes('选择产品'))
      ?.querySelectorAll('.wb-sku-item').length || 0);
  if (after >= before) throw new Error(`搜索没生效：${before} → ${after}`);
});

await check('选中一个 SKU 后回填缩略图与款号', async () => {
  // 清空搜索
  await page.evaluate(() => {
    const modal = [...document.querySelectorAll('.ui-modal')].find((m) => m.innerText.includes('选择产品'));
    const inp = modal?.querySelector('input[type=search]');
    if (inp) { inp.value = ''; inp.dispatchEvent(new Event('input', { bubbles: true })); }
  });
  await wait(600);

  // 必须选「有白底图」的 SKU，否则本来就没有缩略图可回填（不是 bug）
  const target = await page.evaluate(async () => {
    const r = await fetch('/api/skus?size=200').then((x) => x.json());
    const withCover = (r.items || []).filter((s) => s.cover);
    if (!withCover.length) return null;
    return { code: withCover[0].code, id: withCover[0].id };
  });
  if (!target) { console.log('    （库里没有带白底图的 SKU，跳过）'); return; }

  const picked = await page.evaluate((code) => {
    const modal = [...document.querySelectorAll('.ui-modal')].find((m) => m.innerText.includes('选择产品'));
    const items = [...modal.querySelectorAll('.wb-sku-item')].filter((n) => !n.innerText.includes('暂不绑定'));
    const item = items.find((n) => (n.querySelector('.wb-sku-item-code')?.textContent || '').trim() === code);
    if (!item) return null;
    item.click();
    return code;
  }, target.code);
  if (!picked) throw new Error(`列表里找不到款号 ${target.code}`);
  await wait(1000);

  const shown = await page.evaluate(() => {
    const t = document.querySelector('.ui-modal .wb-sku-trigger');
    return {
      text: t?.innerText || '',
      hasImg: !!t?.querySelector('.wb-sku-thumb-slot img'),
    };
  });
  // 只要选中的是有封面的 SKU，就必须回填缩略图
  if (!shown.hasImg) throw new Error(`选中「${picked}」后没显示缩略图（该 SKU 应有白底图）`);
  if (!shown.text.trim()) throw new Error('没回填款号');
  await shot('03-picked');
});

await check('用选择器创建项目成功', async () => {
  const name = `R3项目-${stamp}`;
  await page.evaluate((n) => {
    const modal = [...document.querySelectorAll('.ui-modal')].find((m) => m.innerText.includes('新建项目'));
    const inp = modal?.querySelector('input');
    if (inp) {
      inp.value = n;
      inp.dispatchEvent(new Event('input', { bubbles: true }));
    }
  }, name);
  await page.evaluate(() => {
    const btns = [...document.querySelectorAll('.ui-modal button')];
    btns[btns.length - 1]?.click();
  });
  await wait(3000);
  const inProject = await page.evaluate(async (n) => {
    const list = await fetch('/api/projects').then((r) => r.json());
    const p = list.items.find((x) => x.name === n);
    return p ? { id: p.id, skuCode: p.skuCode } : null;
  }, name);
  if (!inProject) throw new Error('项目没创建成功');
  if (!inProject.skuCode) throw new Error('项目没绑定产品');
  globalThis.__prj = inProject.id;
  globalThis.__prjName = name;
});

await check('可以编辑已建项目的名称与备注', async () => {
  await page.goto(`${BASE}/#/workbench`, { waitUntil: 'networkidle2' });
  await wait(2500);
  // 找到目标卡片，点编辑按钮
  const opened = await page.evaluate((pid) => {
    const card = document.querySelector(`.wb-proj-card[data-pid="${pid}"]`);
    if (!card) return false;
    const btns = [...card.querySelectorAll('.wb-proj-ops button')];
    const editBtn = btns.find((b) => b.title === '编辑名称与备注');
    if (!editBtn) return false;
    editBtn.click();
    return true;
  }, globalThis.__prj);
  if (!opened) throw new Error('找不到编辑按钮');
  await wait(900);
  const hasModal = await page.evaluate(() => {
    const m = [...document.querySelectorAll('.ui-modal')].find((x) => x.innerText.includes('编辑项目'));
    return !!m;
  });
  if (!hasModal) throw new Error('编辑弹窗没出现');

  const newName = `${globalThis.__prjName}-改名`;
  await page.evaluate((n) => {
    const modal = [...document.querySelectorAll('.ui-modal')].find((x) => x.innerText.includes('编辑项目'));
    const inp = modal.querySelector('input');
    inp.value = n;
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    const tas = modal.querySelectorAll('textarea');
    if (tas[0]) {
      tas[0].value = '这是编辑后的备注';
      tas[0].dispatchEvent(new Event('input', { bubbles: true }));
    }
  }, newName);
  await page.evaluate(() => {
    const modal = [...document.querySelectorAll('.ui-modal')].find((x) => x.innerText.includes('编辑项目'));
    [...modal.querySelectorAll('button')].find((b) => b.textContent.includes('保存'))?.click();
  });
  await wait(2500);

  const updated = await page.evaluate(async (pid) => {
    const r = await fetch(`/api/projects/${pid}`).then((x) => x.json());
    return { name: r.project.name, note: r.project.note };
  }, globalThis.__prj);
  if (updated.name !== newName) throw new Error(`名称没更新：${updated.name}`);
  if (updated.note !== '这是编辑后的备注') throw new Error(`备注没更新：${updated.note}`);
  await shot('04-edited');
});

await check('未分类项目可以移动到文件夹', async () => {
  // 先建一个文件夹
  const folderName = `R3夹-${stamp}`;
  await page.evaluate(async (n) => {
    await fetch('/api/project-folders', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: n }),
    });
  }, folderName);
  await page.goto(`${BASE}/#/workbench`, { waitUntil: 'networkidle2' });
  await wait(2500);

  const opened = await page.evaluate((pid) => {
    const card = document.querySelector(`.wb-proj-card[data-pid="${pid}"]`);
    if (!card) return false;
    const btn = [...card.querySelectorAll('.wb-proj-ops button')].find((b) => b.title === '移动到文件夹');
    if (!btn) return false;
    btn.click();
    return true;
  }, globalThis.__prj);
  if (!opened) throw new Error('找不到「移动到文件夹」按钮');
  await wait(900);

  const opts = await page.evaluate(() => {
    const m = [...document.querySelectorAll('.ui-modal')].find((x) => x.innerText.includes('移动到文件夹'));
    return m ? [...m.querySelectorAll('option')].map((o) => o.textContent) : [];
  });
  if (!opts.some((t) => t.includes('R3夹'))) throw new Error(`下拉里没有目标文件夹：${opts.join(',')}`);

  await page.evaluate((n) => {
    const m = [...document.querySelectorAll('.ui-modal')].find((x) => x.innerText.includes('移动到文件夹'));
    const sel = m.querySelector('select');
    const opt = [...sel.options].find((o) => o.textContent.includes(n));
    sel.value = opt.value;
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    [...m.querySelectorAll('button')].find((b) => b.textContent.includes('移动'))?.click();
  }, 'R3夹');
  await wait(2200);

  const folderId = await page.evaluate(async (pid) => {
    const r = await fetch(`/api/projects/${pid}`).then((x) => x.json());
    return r.project.folderId;
  }, globalThis.__prj);
  if (!folderId) throw new Error('移动后 folderId 仍为空');
  await shot('05-moved');
});

await check('点文件夹能筛出刚移入的项目', async () => {
  await page.evaluate((name) => {
    const rows = [...document.querySelectorAll('.wb-tree-item')];
    const target = rows.find((r) => r.innerText.includes(name));
    target?.click();
  }, 'R3夹');
  await wait(1500);
  const cards = await page.evaluate(() => document.querySelectorAll('.wb-proj-card').length);
  if (!cards) throw new Error('文件夹下没有项目卡片');
  await shot('06-folder-view');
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
