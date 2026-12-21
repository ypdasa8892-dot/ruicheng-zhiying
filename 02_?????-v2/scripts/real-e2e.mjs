/**
 * 真 API 端到端：上传真实图片 → 写提示词 → 生成 → 框选返修
 * 会消耗真实额度，仅跑 1 张图 1 次生成 + 1 次返修。
 */
import fs from 'node:fs';
import path from 'node:path';
import { mockStudioImage } from '../server/util.js';

const BASE = 'http://127.0.0.1:5770';
const OUT = path.resolve(import.meta.dirname, '../tmp/realrun');
fs.mkdirSync(OUT, { recursive: true });
let cookie = '';

async function req(method, url, body, isForm) {
  const headers = {};
  if (cookie) headers.cookie = cookie;
  let payload;
  if (isForm) payload = body;
  else if (body !== undefined) {
    headers['content-type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(`${BASE}${url}`, { method, headers, body: payload });
  for (const c of res.headers.getSetCookie?.() || []) {
    const m = /sid=([^;]+)/.exec(c);
    if (m) cookie = `sid=${m[1]}`;
  }
  const type = res.headers.get('content-type') || '';
  if (type.includes('json')) {
    const j = await res.json();
    if (!res.ok) throw new Error(`${method} ${url} ${res.status} ${JSON.stringify(j).slice(0, 300)}`);
    return j;
  }
  if (!res.ok) throw new Error(`${method} ${url} ${res.status}`);
  return res;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

await req('POST', '/api/auth/login', { username: 'admin', password: 'admin123' });

const stamp = Date.now();
console.log('\n=== 1. 建档 + 上传素材 ===');
const sku = await req('POST', '/api/skus', {
  code: `LIVE-${String(stamp).slice(-6)}`,
  name: '轻量缓震跑鞋',
  colors: '米白 / 雾灰',
  category: '跑鞋',
  note: '鞋面细密网布，侧向贴合条带，厚缓震中底',
});
const set = await req('POST', '/api/ref-sets', { name: `实拍参考套 ${stamp}`, category: '棚拍' });
const prj = await req('POST', '/api/projects', { name: `真跑项目 ${stamp}`, skuId: sku.sku.id });

// 产品白底图
const prodForm = new FormData();
const prod = mockStudioImage({ seed: `prod-${stamp}`, width: 512, height: 512 });
prodForm.append('file', new Blob([prod], { type: 'image/png' }), 'product.png');
prodForm.append('angle:product.png', 'side');
await req('POST', `/api/skus/${sku.sku.id}/assets`, prodForm, true);

// 参考图
const refImg = mockStudioImage({ seed: `ref-${stamp}`, width: 512, height: 512 });
const refForm = new FormData();
refForm.append('file', new Blob([refImg], { type: 'image/png' }), 'scene.png');
refForm.append('title:scene.png', '棚拍-侧面');
const refs = await req('POST', `/api/ref-sets/${set.set.id}/images`, refForm, true);
console.log(`  SKU ${sku.sku.code} / 参考图 ${refs.images.length} 张 / 项目已建`);

const items = await req('POST', `/api/projects/${prj.project.id}/items`, { imageIds: [refs.images[0].id] });
const itemId = items.items[0].id;
console.log(`  条目已加入`);

console.log('\n=== 2. 写提示词（真实 LLM） ===');
let t = Date.now();
await req('POST', `/api/projects/${prj.project.id}/prompt`, { itemIds: [itemId] });
let item = null;
for (let i = 0; i < 90; i++) {
  await sleep(1000);
  const p = await req('GET', `/api/projects/${prj.project.id}`);
  item = p.items[0];
  if (item.promptStatus === 'done' || item.promptStatus === 'failed') break;
}
console.log(`  状态：${item.promptStatus}（${Date.now() - t}ms）`);
if (item.promptStatus === 'failed') {
  console.log(`  错误：${item.promptError}`);
  process.exit(1);
}
const visionOk = item.promptNote?.vision;
console.log(`  视觉模式：${visionOk ? '看图写' : '纯文本写（模型看不了图）'}`);
console.log(`  提示词前 200 字：\n  ${item.prompt.slice(0, 200).replace(/\n/g, '\n  ')}`);
fs.writeFileSync(path.join(OUT, 'prompt.txt'), item.prompt);

console.log('\n=== 3. 生成（真实生图，默认通道 = 火山 Seedream） ===');
t = Date.now();
await req('POST', `/api/projects/${prj.project.id}/generate`, { itemIds: [itemId], n: 1 });
for (let i = 0; i < 180; i++) {
  await sleep(1500);
  const p = await req('GET', `/api/projects/${prj.project.id}`);
  item = p.items[0];
  if (item.current?.status === 'done' || item.current?.status === 'failed') break;
}
const gen = item.current;
console.log(`  状态：${gen?.status}（${Date.now() - t}ms）模型：${gen?.model}`);
if (gen?.status !== 'done') {
  console.log(`  错误：${gen?.error}`);
  process.exit(1);
}
for (const [i, im] of gen.images.entries()) {
  const res = await fetch(`${BASE}${im.url}`, { headers: { cookie } });
  const buf = Buffer.from(await res.arrayBuffer());
  const p = path.join(OUT, `gen-${i + 1}.${buf[0] === 0xff ? 'jpg' : 'png'}`);
  fs.writeFileSync(p, buf);
  console.log(`  产出 ${i + 1}：${im.width}x${im.height} ${Math.round(im.bytes / 1024)}KB → ${p}`);
}

console.log('\n=== 4. 框选返修（真实分析 + 真实重绘） ===');
t = Date.now();
const regions = await req('POST', `/api/generations/${gen.id}/regions`, {
  regions: [{ x: 0.4, y: 0.5, w: 0.2, h: 0.15, issue: '鞋头形状偏圆，改成更尖的流线型；侧墙条带颜色应为浅灰' }],
});
const fix = await req('POST', `/api/generations/${gen.id}/fix`, { regionIds: regions.regions.map((r) => r.id) });
let fixGen = null;
for (let i = 0; i < 180; i++) {
  await sleep(1500);
  const g = await req('GET', `/api/generations/${fix.generationId}`);
  fixGen = g.generation;
  if (fixGen.status === 'done' || fixGen.status === 'failed') break;
}
console.log(`  返修状态：${fixGen?.status}（${Date.now() - t}ms）`);
if (fixGen?.status === 'done') {
  for (const [i, im] of fixGen.images.entries()) {
    const res = await fetch(`${BASE}${im.url}`, { headers: { cookie } });
    const buf = Buffer.from(await res.arrayBuffer());
    const p = path.join(OUT, `fix-${i + 1}.${buf[0] === 0xff ? 'jpg' : 'png'}`);
    fs.writeFileSync(p, buf);
    console.log(`  返修图 → ${p}`);
  }
} else {
  console.log(`  错误：${fixGen?.error}`);
}

console.log('\n=== 5. 导出 ZIP ===');
const zipRes = await req('GET', `/api/export/project/${prj.project.id}`);
const zbuf = Buffer.from(await zipRes.arrayBuffer());
fs.writeFileSync(path.join(OUT, 'export.zip'), zbuf);
console.log(`  ${(zbuf.length / 1024).toFixed(0)}KB`);

console.log(`\n产物目录：${OUT}\n`);
