/**
 * 端到端冒烟测试：登录 → 建 SKU → 传图 → 建参考套 → 建项目 → 选图 → 提示词 → 生图 → 框选返修 → 导出
 * 用法：node scripts/smoke.js [baseUrl]
 */

import fs from 'node:fs';
import path from 'node:path';
import { mockStudioImage } from '../server/util.js';

const BASE = process.argv[2] || 'http://127.0.0.1:5770';
let cookie = '';

async function req(method, url, body, isForm) {
  const headers = {};
  if (cookie) headers.cookie = cookie;
  let payload;
  if (isForm) {
    payload = body;
  } else if (body !== undefined) {
    headers['content-type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(`${BASE}${url}`, { method, headers, body: payload });
  const setCookie = res.headers.getSetCookie?.() || [];
  for (const c of setCookie) {
    const m = /sid=([^;]+)/.exec(c);
    if (m) cookie = `sid=${m[1]}`;
  }
  const type = res.headers.get('content-type') || '';
  if (type.includes('application/json')) {
    const json = await res.json();
    if (!res.ok) throw new Error(`${method} ${url} → ${res.status} ${JSON.stringify(json)}`);
    return json;
  }
  if (!res.ok) throw new Error(`${method} ${url} → ${res.status}`);
  return res;
}

function png(label) {
  return mockStudioImage({ seed: label, width: 512, height: 512 });
}

const results = [];
function step(name, fn) {
  return async () => {
    const t = Date.now();
    try {
      await fn();
      results.push({ name, ok: true, ms: Date.now() - t });
      console.log(`  ✓ ${name} (${Date.now() - t}ms)`);
    } catch (err) {
      results.push({ name, ok: false, ms: Date.now() - t, error: String(err.message) });
      console.log(`  ✗ ${name} → ${err.message}`);
    }
  };
}

const state = {};

const steps = [
  step('登录', async () => {
    const r = await req('POST', '/api/auth/login', { username: 'admin', password: 'admin123' });
    if (!r.user) throw new Error('没有返回用户');
  }),
  step('读取设置', async () => {
    const r = await req('GET', '/api/settings');
    if (!r.channels?.length) throw new Error('没有默认通道');
    state.llm = r.channels.find((c) => c.kind === 'llm');
    state.image = r.channels.find((c) => c.kind === 'image');
  }),
  step('创建 SKU', async () => {
    const code = `SMOKE-${Date.now()}`;
    const r = await req('POST', '/api/skus', { code, name: '冒烟测试跑鞋', colors: '米白/雾灰', category: '跑鞋' });
    state.skuId = r.sku.id;
  }),
  step('上传 SKU 多角度白底图', async () => {
    const form = new FormData();
    for (const a of ['front', 'side', 'back']) {
      form.append('file', new Blob([png(`sku-${a}`)], { type: 'image/png' }), `${a}.png`);
      form.append(`angle:${a}.png`, a);
    }
    const r = await req('POST', `/api/skus/${state.skuId}/assets`, form, true);
    if (r.assets.length !== 3) throw new Error(`期望 3 张，实际 ${r.assets.length}`);
  }),
  step('创建参考图套系 + 上传整套', async () => {
    const s = await req('POST', '/api/ref-sets', { name: `冒烟套系-${Date.now()}`, category: '街拍' });
    state.setId = s.set.id;
    const form = new FormData();
    for (const n of ['01-正面', '02-侧面', '03-背面', '04-细节']) {
      form.append('file', new Blob([png(`ref-${n}`)], { type: 'image/png' }), `${n}.png`);
      form.append(`title:${n}.png`, n);
    }
    const r = await req('POST', `/api/ref-sets/${state.setId}/images`, form, true);
    if (r.images.length !== 4) throw new Error(`期望 4 张，实际 ${r.images.length}`);
    state.refImages = r.images;
  }),
  step('创建项目', async () => {
    const r = await req('POST', '/api/projects', { name: `冒烟项目-${Date.now()}`, skuId: state.skuId });
    state.projectId = r.project.id;
  }),
  step('按整套加入项目', async () => {
    const r = await req('POST', `/api/projects/${state.projectId}/items`, { setIds: [state.setId] });
    if (r.items.length !== 4) throw new Error(`期望 4 条，实际 ${r.items.length}`);
    state.items = r.items;
  }),
  step('临时切到 mock 通道（测完自动还原）', async () => {
    // 只改 provider，不动 apiKey —— 否则真实的 Key 会被 mock 覆盖，
    // 测试结束后即使还原 provider，Key 也已经被污染（曾真实踩过这个坑）。
    state.backup = [];
    for (const id of [state.llm.id, state.image.id]) {
      const cur = (await req('GET', '/api/settings')).channels.find((c) => c.id === id);
      state.backup.push({ id, provider: cur.provider });
      await req('PATCH', `/api/channels/${id}`, { provider: 'mock' });
    }
  }),
  step('批量编写提示词（4 并发）', async () => {
    const t = Date.now();
    const r = await req('POST', `/api/projects/${state.projectId}/prompt`, { itemIds: state.items.map((i) => i.id) });
    if (r.queued !== 4) throw new Error(`期望入队 4，实际 ${r.queued}`);
    for (let i = 0; i < 120; i++) {
      await new Promise((r2) => setTimeout(r2, 250));
      const p = await req('GET', `/api/projects/${state.projectId}`);
      state.items = p.items;
      const running = p.items.filter((it) => ['queued', 'running'].includes(it.promptStatus));
      if (!running.length && p.items.every((it) => it.promptStatus === 'done')) {
        const ms = Date.now() - t;
        if (ms < 400) throw new Error('并发疑似串行');
        console.log(`    → 4 条提示词 ${ms}ms 完成，均为 mock 通道`);
        return;
      }
    }
    throw new Error('提示词超时未完成');
  }),
  step('确认提示词', async () => {
    for (const it of state.items) {
      await req('PATCH', `/api/project-items/${it.id}`, { confirmed: true });
    }
  }),
  step('批量生图（4 并发）', async () => {
    const t = Date.now();
    const r = await req('POST', `/api/projects/${state.projectId}/generate`, {
      itemIds: state.items.map((i) => i.id),
      n: 1,
    });
    if (r.queued !== 4) throw new Error(`期望入队 4，实际 ${r.queued}`);
    for (let i = 0; i < 240; i++) {
      await new Promise((r2) => setTimeout(r2, 300));
      const p = await req('GET', `/api/projects/${state.projectId}`);
      state.items = p.items;
      const pending = p.items.filter((it) => ['queued', 'generating'].includes(it.stage));
      if (!pending.length) {
        const ok = state.items.filter((it) => it.current?.status === 'done');
        const ms = Date.now() - t;
        if (ok.length !== 4) throw new Error(`只有 ${ok.length}/4 成功`);
        console.log(`    → 4 张图 ${ms}ms 完成`);
        return;
      }
    }
    throw new Error('生图超时未完成');
  }),
  step('框选返修', async () => {
    const item = state.items[0];
    const genId = item.current.id;
    const regions = await req('POST', `/api/generations/${genId}/regions`, {
      regions: [
        { x: 0.3, y: 0.55, w: 0.2, h: 0.12, issue: '鞋头形状偏圆，需要更尖的流线型' },
        { x: 0.55, y: 0.6, w: 0.15, h: 0.1, issue: '侧面条带颜色发黄，应为浅灰' },
      ],
    });
    if (regions.regions.length !== 2) throw new Error('框选创建失败');
    const fix = await req('POST', `/api/generations/${genId}/fix`, {});
    if (!fix.generationId) throw new Error('返修任务未创建');
    for (let i = 0; i < 240; i++) {
      await new Promise((r2) => setTimeout(r2, 300));
      const g = await req('GET', `/api/generations/${fix.generationId}`);
      if (g.generation.status === 'done') {
        if (!g.generation.images.length) throw new Error('返修没有产出图片');
        return;
      }
      if (g.generation.status === 'failed') throw new Error(`返修失败：${g.generation.error}`);
    }
    throw new Error('返修超时');
  }),
  step('导出打包 ZIP', async () => {
    const res = await req('GET', `/api/export/project/${state.projectId}`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length < 200) throw new Error('ZIP 太小');
    if (buf[0] !== 0x50 || buf[1] !== 0x4b) throw new Error('不是合法 ZIP');
    fs.mkdirSync('tmp', { recursive: true });
    fs.writeFileSync(path.join('tmp', 'smoke-export.zip'), buf);
    console.log(`    → ZIP ${(buf.length / 1024).toFixed(1)} KB`);
  }),
  step('任务列表接口', async () => {
    const r = await req('GET', '/api/jobs');
    if (!Array.isArray(r.items)) throw new Error('返回格式不对');
  }),
  step('队列状态接口', async () => {
    const r = await req('GET', '/api/queue/status');
    if (!r.counts?.image) throw new Error('缺少 image 泳道');
  }),
];

console.log(`\n  冒烟测试 → ${BASE}\n`);

// 无论成功失败都要还原真实通道，避免把生产配置留在 mock 状态
async function restoreChannels() {
  for (const b of state.backup || []) {
    try {
      await req('PATCH', `/api/channels/${b.id}`, { provider: b.provider });
    } catch (err) {
      console.log(`   ⚠ 通道还原失败 ${b.id}: ${err.message}`);
    }
  }
  if (state.backup?.length) console.log('   已还原通道 provider');
}

try {
  for (const s of steps) await s();
} finally {
  await restoreChannels();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n  结果：${results.length - failed.length}/${results.length} 通过`);
if (failed.length) {
  for (const f of failed) console.log(`   ✗ ${f.name}: ${f.error}`);
  process.exit(1);
}
