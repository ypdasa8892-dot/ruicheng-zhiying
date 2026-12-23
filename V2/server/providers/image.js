/** 生图通道适配器：统一输出 { images: [{buffer, mime}], meta } */

import { sleep, sniffMime, HttpError } from '../util.js';
import { mockStudioImage } from '../util.js';

function assertKey(ch) {
  if (!ch.apiKey) throw new HttpError(400, `通道「${ch.name}」未配置 API Key，请到设置页填写`);
}

async function fetchWithTimeout(url, opts, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...opts, signal: ctrl.signal });
  } catch (err) {
    if (err?.name === 'AbortError') throw new HttpError(504, `生图请求超时（${Math.round(timeoutMs / 1000)}s）`);
    throw new HttpError(502, `生图请求失败：${err?.message || err}`);
  } finally {
    clearTimeout(timer);
  }
}

async function errorOf(res) {
  const text = await res.text().catch(() => '');
  let msg = text;
  try {
    const j = JSON.parse(text);
    msg = j?.error?.message || j?.message || j?.msg || text;
  } catch {}
  return new HttpError(res.status, `生图接口返回 ${res.status}：${String(msg).slice(0, 400)}`);
}

/* ---------------------------- OpenAI 兼容 ---------------------------- */

async function openaiImage(ch, { prompt, images = [], size, seed, n = 1 }) {
  assertKey(ch);
  const base = ch.baseUrl || 'https://api.openai.com';
  const model = ch.model || 'gpt-image-1';
  const body = {
    model,
    prompt,
    n: Math.max(1, Math.min(4, Number(n) || 1)),
    size: size || ch.options?.size || '1024x1024',
  };
  if (ch.options?.quality && ch.options.quality !== 'auto') body.quality = ch.options.quality;
  if (ch.options?.background && ch.options.background !== 'auto') body.background = ch.options.background;
  if (seed) body.seed = Number(seed) || undefined;

  let res;
  if (images.length) {
    const form = new FormData();
    form.set('model', body.model);
    form.set('prompt', body.prompt);
    form.set('n', String(body.n));
    form.set('size', body.size);
    if (body.quality) form.set('quality', body.quality);
    if (body.background) form.set('background', body.background);
    if (body.seed) form.set('seed', String(body.seed));
    images.forEach((img, i) => {
      const blob = new Blob([img.buffer], { type: img.mime || 'image/png' });
      form.append(images.length === 1 ? 'image' : 'image[]', blob, img.name || `image_${i + 1}${extFor(img.mime)}`);
    });
    res = await fetchWithTimeout(
      `${base}/v1/images/edits`,
      { method: 'POST', headers: { authorization: `Bearer ${ch.apiKey}` }, body: form },
      Number(ch.options?.timeoutMs) || 240000,
    );
  } else {
    res = await fetchWithTimeout(
      `${base}/v1/images/generations`,
      {
        method: 'POST',
        headers: { authorization: `Bearer ${ch.apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      },
      Number(ch.options?.timeoutMs) || 240000,
    );
  }
  if (!res.ok) throw await errorOf(res);
  const json = await res.json();
  const items = Array.isArray(json?.data) ? json.data : [];
  const out = [];
  for (const item of items) {
    if (item?.b64_json) {
      const buffer = Buffer.from(item.b64_json, 'base64');
      out.push({ buffer, mime: sniffMime(buffer) });
    } else if (item?.url) {
      const r2 = await fetchWithTimeout(item.url, {}, 120000);
      if (!r2.ok) throw new HttpError(502, `下载生成图失败 ${r2.status}`);
      const buffer = Buffer.from(await r2.arrayBuffer());
      out.push({ buffer, mime: r2.headers.get('content-type') || sniffMime(buffer) });
    }
  }
  if (!out.length) throw new HttpError(502, `生图接口未返回任何图片：${JSON.stringify(json).slice(0, 300)}`);
  return { images: out, meta: { provider: 'openai-image', model: body.model, size: body.size, revisedPrompt: items[0]?.revised_prompt || '' } };
}

function extFor(mime = '') {
  if (mime.includes('jpeg') || mime.includes('jpg')) return '.jpg';
  if (mime.includes('webp')) return '.webp';
  return '.png';
}

/* ---------------------------- 火山方舟 ARK ---------------------------- */

/**
 * 注意：不同 Seedream 版本接受的参数不同。
 * seedream-5-5 不接受 sequential_image_generation，传了会 400，
 * 所以这里只在需要多张时才带该参数，且失败会自动去掉重试一次。
 */
async function arkImage(ch, { prompt, images = [], size, seed, n = 1 }) {
  assertKey(ch);
  const base = ch.baseUrl || 'https://ark.cn-beijing.volces.com';
  const model = ch.model || 'doubao-seedream-5-5-261028';

  const buildBody = (withSequential) => {
    const body = {
      model,
      prompt,
      response_format: 'b64_json',
      size: size || ch.options?.size || '2K',
      watermark: false,
    };
    if (images.length === 1) body.image = `data:${images[0].mime || 'image/png'};base64,${images[0].buffer.toString('base64')}`;
    else if (images.length > 1) body.image = images.map((i) => `data:${i.mime || 'image/png'};base64,${i.buffer.toString('base64')}`);
    if (seed) body.seed = Number(seed) || undefined;
    if (withSequential && n > 1) {
      body.sequential_image_generation = 'auto';
      body.sequential_image_generation_options = { max_images: n };
    }
    return body;
  };

  const call = async (body) =>
    fetchWithTimeout(
      `${base}/api/v3/images/generations`,
      {
        method: 'POST',
        headers: { authorization: `Bearer ${ch.apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      },
      Number(ch.options?.timeoutMs) || 300000,
    );

  let body = buildBody(n > 1);
  let res = await call(body);
  if (!res.ok && n > 1) {
    // 该模型不支持一次多张：退回一次一张
    const text = await res.text().catch(() => '');
    if (/sequential_image_generation|not supported/i.test(text)) {
      body = buildBody(false);
      res = await call(body);
    } else {
      throw new HttpError(res.status, `生图接口返回 ${res.status}：${String(text).slice(0, 300)}`);
    }
  }
  if (!res.ok) throw await errorOf(res);
  const json = await res.json();
  const items = json?.data || [];
  const out = [];
  for (const item of items) {
    if (item?.b64_json) {
      const buffer = Buffer.from(item.b64_json, 'base64');
      out.push({ buffer, mime: sniffMime(buffer) });
    } else if (item?.url) {
      const r2 = await fetchWithTimeout(item.url, {}, 120000);
      if (!r2.ok) throw new HttpError(502, `下载生成图失败 ${r2.status}`);
      const buffer = Buffer.from(await r2.arrayBuffer());
      out.push({ buffer, mime: r2.headers.get('content-type') || sniffMime(buffer) });
    }
  }
  if (!out.length) throw new HttpError(502, `ARK 未返回图片：${JSON.stringify(json).slice(0, 300)}`);
  return { images: out, meta: { provider: 'ark', model: body.model, size: body.size } };
}

/* ---------------------------- Gemini 图像 ---------------------------- */

async function geminiImage(ch, { prompt, images = [], size }) {
  assertKey(ch);
  const base = ch.baseUrl || 'https://generativelanguage.googleapis.com';
  const model = ch.model || 'gemini-2.5-flash-image';
  const parts = [{ text: prompt }];
  for (const img of images) {
    parts.push({ inline_data: { mime_type: img.mime || 'image/png', data: img.buffer.toString('base64') } });
  }
  const res = await fetchWithTimeout(
    `${base}/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(ch.apiKey)}`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ contents: [{ role: 'user', parts }], generationConfig: { responseModalities: ['IMAGE'] } }),
    },
    Number(ch.options?.timeoutMs) || 240000,
  );
  if (!res.ok) throw await errorOf(res);
  const json = await res.json();
  const out = [];
  for (const cand of json?.candidates || []) {
    for (const part of cand?.content?.parts || []) {
      const data = part?.inline_data?.data || part?.inlineData?.data;
      if (data) {
        const buffer = Buffer.from(data, 'base64');
        out.push({ buffer, mime: part?.inline_data?.mime_type || part?.inlineData?.mimeType || sniffMime(buffer) });
      }
    }
  }
  if (!out.length) throw new HttpError(502, `Gemini 未返回图片：${JSON.stringify(json).slice(0, 300)}`);
  return { images: out, meta: { provider: 'gemini', model } };
}

/* ---------------------------- Mock ---------------------------- */

async function mockImage(ch, { prompt, images = [], size, seed, n = 1, label = '' }) {
  await sleep(600 + Math.random() * 900);
  const [w, h] = parseSize(size);
  const out = [];
  for (let i = 0; i < Math.max(1, n); i++) {
    const buffer = mockStudioImage({ seed: `${prompt}|${seed}|${i}|${label}`, width: w, height: h, round: images.length });
    out.push({ buffer, mime: 'image/png' });
  }
  return { images: out, meta: { provider: 'mock', model: 'mock-studio', size: `${w}x${h}` } };
}

export function parseSize(size) {
  const m = /^(\d+)\s*[x×]\s*(\d+)$/.exec(String(size || ''));
  if (m) return [Math.min(2048, Number(m[1]) || 1024), Math.min(2048, Number(m[2]) || 1024)];
  if (String(size).toUpperCase() === '2K') return [1536, 1536];
  if (String(size).toUpperCase() === '4K') return [2048, 2048];
  return [1024, 1024];
}

const IMAGE_HANDLERS = {
  'openai-image': openaiImage,
  ark: arkImage,
  gemini: geminiImage,
  mock: mockImage,
};

export async function generateImages(ch, opts) {
  const fn = IMAGE_HANDLERS[ch.provider];
  if (!fn) throw new HttpError(400, `不支持的图片通道类型：${ch.provider}`);
  return fn(ch, opts);
}
