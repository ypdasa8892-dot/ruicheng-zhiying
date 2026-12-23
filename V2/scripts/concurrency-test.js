/**
 * 并发压力验证：验证两条泳道真的并行，且并发度可热更新
 * 用法：node scripts/concurrency-test.js
 */
import { mockStudioImage } from '../server/util.js';

const BASE = process.argv[2] || 'http://127.0.0.1:5770';
let cookie = '';

async function req(method, url, body) {
  const headers = {};
  if (cookie) headers.cookie = cookie;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${BASE}${url}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  for (const c of res.headers.getSetCookie?.() || []) {
    const m = /sid=([^;]+)/.exec(c);
    if (m) cookie = `sid=${m[1]}`;
  }
  const type = res.headers.get('content-type') || '';
  const json = type.includes('json') ? await res.json() : null;
  if (!res.ok) throw new Error(`${method} ${url} ${res.status} ${JSON.stringify(json)}`);
  return json;
}

async function upload(path, buffers) {
  const form = new FormData();
  buffers.forEach((b, i) => form.append('file', new Blob([b], { type: 'image/png' }), `f${i}.png`));
  const res = await fetch(`${BASE}${path}`, { method: 'POST', headers: { cookie }, body: form });
  const json = await res.json();
  if (!res.ok) throw new Error(JSON.stringify(json));
  return json;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

await req('POST', '/api/auth/login', { username: 'admin', password: 'admin123' });

// 统一走 mock 跑并发（不烧额度），但用完必须还原真实 provider
const s = await req('GET', '/api/settings');
const channelBackup = s.channels
  .filter((c) => c.provider !== 'mock')
  .map((c) => ({ id: c.id, provider: c.provider, baseUrl: c.baseUrl, model: c.model }));

async function restoreChannels() {
  for (const b of channelBackup) {
    try {
      await req('PATCH', `/api/channels/${b.id}`, {
        provider: b.provider,
        baseUrl: b.baseUrl,
        model: b.model,
      });
    } catch (err) {
      console.log(`  ⚠ 通道还原失败 ${b.id}: ${err.message}`);
    }
  }
  if (channelBackup.length) console.log(`\n  已还原 ${channelBackup.length} 个通道的真实 provider`);
}
process.on('exit', () => {});

for (const c of s.channels) await req('PATCH', `/api/channels/${c.id}`, { provider: 'mock' });

const N = 12;

async function runCase(label, { llm, image }) {
  await req('PATCH', '/api/settings', { settings: { queue: { llmConcurrency: llm, imageConcurrency: image, maxAttempts: 3, retryDelayMs: 500 } } });

  const sku = await req('POST', '/api/skus', { code: `CC-${Date.now()}-${label}`, name: '并发测试' });
  const asset = await upload(`/api/skus/${sku.sku.id}/assets`, [mockStudioImage({ seed: 'p', width: 384, height: 384 })]);
  const set = await req('POST', '/api/ref-sets', { name: `并发套-${Date.now()}` });
  const imgs = await upload(
    `/api/ref-sets/${set.set.id}/images`,
    Array.from({ length: N }, (_, i) => mockStudioImage({ seed: `c${i}`, width: 384, height: 384 })),
  );
  const prj = await req('POST', '/api/projects', { name: `并发项目-${label}`, skuId: sku.sku.id });
  const items = await req('POST', `/api/projects/${prj.project.id}/items`, { setIds: [set.set.id] });

  const t0 = Date.now();
  await req('POST', `/api/projects/${prj.project.id}/prompt`, { itemIds: items.items.map((i) => i.id) });

  let peak = { llm: 0, image: 0 };
  let promptDone = 0;
  let genDone = 0;
  let tPrompt = 0;
  let tGen = 0;
  let started = false;

  for (let i = 0; i < 600; i++) {
    await sleep(120);
    const q = await req('GET', '/api/queue/status');
    peak.llm = Math.max(peak.llm, q.counts.llm.running);
    peak.image = Math.max(peak.image, q.counts.image.running);

    const p = await req('GET', `/api/projects/${prj.project.id}`);
    const pd = p.items.filter((it) => it.promptStatus === 'done').length;
    if (pd === N && !tPrompt) tPrompt = Date.now() - t0;
    promptDone = pd;

    if (pd === N && !started) {
      started = true;
      await req('POST', `/api/projects/${prj.project.id}/generate`, { itemIds: p.items.map((i) => i.id) });
    }
    const gd = p.items.filter((it) => it.current?.status === 'done').length;
    if (gd === N && !tGen) {
      tGen = Date.now() - t0;
      genDone = gd;
      break;
    }
  }
  console.log(
    `  ${label.padEnd(22)} 提示词并发上限 ${String(llm).padStart(2)} → 实测峰值 ${String(peak.llm).padStart(2)}` +
      `  |  生图并发上限 ${String(image).padStart(2)} → 实测峰值 ${String(peak.image).padStart(2)}` +
      `  |  ${N} 条提示词 ${tPrompt}ms，${N} 张图 ${tGen}ms`,
  );
  return { peak, tPrompt, tGen, promptDone, genDone };
}

console.log(`\n  并发验证（每条任务 mock 延迟 0.6–1.5s，共 ${N} 条）\n`);
const a = await runCase('并发=1（串行基线）', { llm: 1, image: 1 });
const b = await runCase('并发=8（高并发）', { llm: 8, image: 8 });

await restoreChannels();

const speedup = (a.tGen / b.tGen).toFixed(2);
console.log(`\n  生图提速：${speedup}x（串行 ${a.tGen}ms → 并发 ${b.tGen}ms）`);
if (a.peak.llm !== 1) console.log(`  ⚠ 串行档实测峰值 ${a.peak.llm}，应为 1`);
if (b.peak.llm < 5) console.log(`  ⚠ 并发档峰值仅 ${b.peak.llm}，疑似没有真正并行`);
if (Number(speedup) < 2) console.log(`  ⚠ 提速不足 2 倍`);
if (b.promptDone === N && b.genDone === N && Number(speedup) >= 2) console.log('\n  ✓ 并发验证通过\n');
