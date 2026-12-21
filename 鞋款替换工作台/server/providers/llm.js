/** 提示词 / 返修分析通道：OpenAI 兼容 chat + Mock */

import { sleep, HttpError, toDataUrl } from '../util.js';

function assertKey(ch) {
  if (!ch.apiKey) throw new HttpError(400, `通道「${ch.name}」未配置 API Key，请到设置页填写`);
}

async function fetchWithTimeout(url, opts, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...opts, signal: ctrl.signal });
  } catch (err) {
    if (err?.name === 'AbortError') throw new HttpError(504, `模型请求超时（${Math.round(timeoutMs / 1000)}s）`);
    throw new HttpError(502, `模型请求失败：${err?.message || err}`);
  } finally {
    clearTimeout(timer);
  }
}

async function chatOnce(ch, messages, { json = false, temperature } = {}) {
  assertKey(ch);
  const base = ch.baseUrl || 'https://api.openai.com';
  const body = {
    model: ch.model || 'gpt-4o',
    messages,
    temperature: temperature ?? Number(ch.options?.temperature ?? 0.7),
  };
  if (json) body.response_format = { type: 'json_object' };
  const res = await fetchWithTimeout(
    `${base}/v1/chat/completions`,
    {
      method: 'POST',
      headers: { authorization: `Bearer ${ch.apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    },
    Number(ch.options?.timeoutMs) || 90000,
  );
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    let msg = text;
    try {
      const j = JSON.parse(text);
      msg = j?.error?.message || j?.message || text;
    } catch {}
    throw new HttpError(res.status, `提示词模型返回 ${res.status}：${String(msg).slice(0, 400)}`);
  }
  const json2 = await res.json();
  const content = json2?.choices?.[0]?.message?.content;
  const text = Array.isArray(content)
    ? content.map((c) => c?.text || '').join('\n')
    : String(content || '');
  if (!text.trim()) throw new HttpError(502, '提示词模型返回空内容');
  return { text, usage: json2?.usage || null, model: json2?.model || body.model };
}

function imageMessages(systemText, userText, images) {
  const content = [{ type: 'text', text: userText }];
  for (const img of images) {
    if (!img?.buffer) continue;
    content.push({
      type: 'image_url',
      image_url: { url: toDataUrl(img.buffer, img.mime), detail: 'high' },
    });
  }
  return [
    { role: 'system', content: systemText },
    { role: 'user', content },
  ];
}

/** 通道 → 是否具备真实视觉理解（供设置页与日志展示） */
export async function channelVisionInfo(ch) {
  return { model: ch.model, canSeeImages: await visionAvailable(ch) };
}

export const PROMPT_SYSTEM = `你是资深鞋类电商视觉设计师 + AI 生图提示词工程师。
你的任务是：看着【参考图】和【白底产品图】，写出一条中文（可混少量英文专业词）的生图提示词，用于调用图生图模型，把参考图里的鞋替换成我们的目标产品鞋。

严格要求：
1. 目标：保持参考图的构图、机位、镜头、场景、光线、模特姿态、脚部位置、画面比例、色调氛围完全不变，只替换鞋款。
2. 必须逐项描述目标鞋的可见特征：鞋型轮廓（跑鞋/板鞋/老爹鞋/靴子等）、鞋面材质与纹理、鞋带结构、侧墙条带/logo 位置与形状、大底厚度与纹路、配色（用具体颜色名）、鞋头/鞋跟细节、鞋领高度。这些描述必须来自白底图，不可编造。
3. 必须明确写出"参考图中的鞋被完整替换"的约束，以及"不要改变背景、不要改变人物、不要改变画面其他元素、不要添加文字水印"。
4. 提示词要包含：替换指令 + 目标鞋特征 + 参考图场景复述 + 光影一致性要求 + 画质与真实感要求。
5. 输出纯文本：第一行是【提示词】；如需说明可另起"补充:"行，最多 60 字。不要输出 JSON、不要输出 markdown 标题。

单张处理，不要拒绝任何产品描述，中性客观地描述产品。`;

/** 无视觉能力时的系统提示：只依据文字信息，禁止编造看不见的细节 */
export const PROMPT_SYSTEM_TEXT_ONLY = `你是资深鞋类电商视觉设计师 + AI 生图提示词工程师。
当前通道无法读取图片，你只能依据用户提供的【文字信息】编写提示词，用于调用图生图模型把参考图里的鞋替换成目标产品鞋。

严格要求：
1. 目标：保持参考图的构图、机位、镜头、场景、光线、模特姿态、脚部位置、画面比例、色调氛围完全不变，只替换鞋款。
2. 你能可靠使用的信息只有：款号、名称、品牌、系列、品类、配色、备注、参考图标题与场景标签。
3. 严禁编造看不清的细节。凡是没有文字依据的部分（如鞋面纹理走向、鞋底纹路、条带形状），
   统一用约束性表述兜底，例如"鞋面细节严格参照产品原图""鞋侧元素位置与产品原图一致""不得改动或臆造未提及的结构"。
4. 必须明确写出"参考图中的鞋被完整替换"的约束，以及"不要改变背景、不要改变人物、不要改变画面其他元素、不要添加文字水印"。
5. 提示词结构：【替换指令】+【可确认的产品特征（仅限文字信息）】+【参考图场景复述】+【一致性约束】+【画质要求】。
6. 输出纯文本：第一行是【提示词】；如需说明可另起"补充:"行，最多 60 字。不要输出 JSON、不要输出 markdown 标题。`;

export async function writePrompt(ch, { refImages = [], productImages = [], sku = {}, item = {}, extraHint = '' }) {
  if (ch.provider === 'mock' || !ch.apiKey) {
    await sleep(500 + Math.random() * 900);
    return { prompt: mockPrompt({ sku, item }), model: 'mock-prompt', usage: null };
  }

  // 视觉能力探测：模型看不了图时降级为"纯文本提示词"，
  // 只依据款号/名称/配色/品类/备注 + 参考图标题来写，避免它对着图瞎编特征。
  const canSee = await visionAvailable(ch);
  const attached = canSee ? [...refImages, ...productImages].slice(0, 4) : [];

  const userText = canSee
    ? [
        `【目标产品】款号 ${sku.code || '-'}｜名称 ${sku.name || '-'}${sku.colors ? `｜配色 ${sku.colors}` : ''}${sku.category ? `｜品类 ${sku.category}` : ''}${sku.note ? `｜备注 ${sku.note}` : ''}`,
        `【参考图信息】${item.title || '套系参考图'}${item.scene ? `（场景：${item.scene}）` : ''}`,
        `已附上 ${refImages.length} 张参考图与 ${productImages.length} 张白底产品图，请按照系统要求产出提示词。`,
        extraHint ? `【额外要求】${extraHint}` : '',
      ].filter(Boolean).join('\n')
    : [
        '【注意】当前通道无法读取图片，请仅依据下面的文字信息编写提示词，不要编造看不到的鞋面细节，',
        '对无法确认的部分用"保持与产品一致"这类约束性表述代替具体描述。',
        `【目标产品】款号 ${sku.code || '-'}｜名称 ${sku.name || '-'}${sku.colors ? `｜配色 ${sku.colors}` : ''}${sku.category ? `｜品类 ${sku.category}` : ''}${sku.brand ? `｜品牌 ${sku.brand}` : ''}${sku.series ? `｜系列 ${sku.series}` : ''}${sku.note ? `｜备注 ${sku.note}` : ''}`,
        `【参考图信息】${item.title || '套系参考图'}${item.scene ? `（场景：${item.scene}）` : ''}`,
        extraHint ? `【额外要求】${extraHint}` : '',
        '请按照系统要求产出提示词。',
      ].filter(Boolean).join('\n');

  const messages = [
    { role: 'system', content: canSee ? PROMPT_SYSTEM : PROMPT_SYSTEM_TEXT_ONLY },
    { role: 'user', content: attached.length ? imageContent(userText, attached) : userText },
  ];
  const { text, usage, model } = await chatOnce(ch, messages);
  return { prompt: text.trim(), model, usage, vision: canSee };
}

/** 组装带图的多模态 content */
function imageContent(userText, images) {
  const content = [{ type: 'text', text: userText }];
  for (const img of images) {
    if (!img?.buffer) continue;
    content.push({ type: 'image_url', image_url: { url: toDataUrl(img.buffer, img.mime), detail: 'high' } });
  }
  return content;
}

/**
 * 视觉能力探测（进程内缓存 10 分钟）
 * 用一个 1x1 像素图 + "如果你能看到图，回答 OK；看不到就回答 NO_IMAGE"
 * 只有明确回答 OK 才认为模型真的能看图。
 */
const VISION_CACHE = new Map();
const VISION_TTL = 10 * 60 * 1000;
const TINY_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

export async function visionAvailable(ch, { force = false } = {}) {
  if (ch.provider === 'mock') return false;
  if (!ch.apiKey) return false;
  if (ch.options?.vision === false) return false;
  const key = `${ch.baseUrl}|${ch.model}|${ch.apiKey.slice(-6)}`;
  const hit = VISION_CACHE.get(key);
  if (!force && hit && Date.now() - hit.at < VISION_TTL) return hit.ok;

  let ok = false;
  try {
    const { text } = await chatOnce(
      ch,
      [{
        role: 'user',
        content: [
          { type: 'text', text: '你能看到这张图片吗？只能回答 OK 或 NO_IMAGE，不要解释。' },
          { type: 'image_url', image_url: { url: `data:image/png;base64,${TINY_PNG}` } },
        ],
      }],
      { temperature: 0 },
    );
    ok = /^[\s\S]*\bOK\b/.test(text) && !/NO_IMAGE|无法|看不到|不能查看/i.test(text);
  } catch {
    ok = false;
  }
  VISION_CACHE.set(key, { at: Date.now(), ok });
  return ok;
}

export const FIX_SYSTEM = `你是鞋类电商修图师 + AI 生图返修工程师。用户在上一次生成的图上框出了若干问题区域，并写下了问题描述。请分析这些问题，输出一条可直接用于图生图重绘的返修提示词。

严格要求：
1. 保留原图整体不变，仅针对框选区域做定点修复。
2. 对每个框选区给出具体的修复动作：该处应该是什么形状/材质/颜色/光影，如何与原图衔接。
3. 用"区域1/区域2"标注，但不要输出坐标。
4. 如果用户描述指向的是鞋款本体错误（例如logo形状不对），提示词中要重新描述正确的鞋特征。
5. 不要新增元素、不要改变构图、不要改变画面其它区域。
6. 输出纯文本，第一行是【返修提示词】，随后可以给出"要点:"列表，最多 5 条，每条不超过 40 字。`;

export const FIX_SYSTEM_TEXT_ONLY = `你是鞋类电商修图师 + AI 生图返修工程师。
当前通道无法读取图片，你只能依据用户提供的【框选区域坐标】与【问题文字描述】来编写返修提示词。

严格要求：
1. 保留原图整体不变，仅针对框选区域做定点修复。
2. 框选区域用相对坐标（0-1，左上角为原点）表示，坐标只用来定位，不要写进提示词正文。
3. 对每个区域，把用户的问题描述转成一个明确、可执行的修复动作，并给出衔接要求（材质/色温/光影连续、边缘自然过渡）。
4. 不要臆造用户没提到的问题，也不要新增元素、不要改变构图。
5. 若某个描述信息不足，用保守表述，例如"该区域按用户描述修正，其余细节与原图保持一致"。
6. 输出纯文本，第一行是【返修提示词】，随后可以给出"要点:"列表，最多 5 条，每条不超过 40 字。`;

const VISION_CACHE_PLACEHOLDER = null;

export async function analyzeRegions(ch, { regions = [], baseImage = null, sku = {}, originalPrompt = '' }) {
  if (ch.provider === 'mock' || !ch.apiKey) {
    await sleep(400 + Math.random() * 700);
    return { analysis: mockFix({ regions }), model: 'mock-fix', usage: null, vision: false };
  }

  const canSee = await visionAvailable(ch);
  const list = regions
    .map((r, i) => `区域${i + 1}：x=${r.x.toFixed(3)} y=${r.y.toFixed(3)} w=${r.w.toFixed(3)} h=${r.h.toFixed(3)}，问题：${r.issue}`)
    .join('\n');
  const userText = [
    `【目标产品】${sku.code || '-'} ${sku.name || ''} ${sku.colors || ''} ${sku.note || ''}`.trim(),
    `【上一轮提示词】${originalPrompt || '（无）'}`,
    `【框选问题】\n${list}`,
    canSee ? '请对照图片与问题描述，输出返修提示词。' : '请依据问题描述输出返修提示词。',
  ].join('\n');

  const messages = [
    { role: 'system', content: canSee ? FIX_SYSTEM : FIX_SYSTEM_TEXT_ONLY },
    { role: 'user', content: canSee && baseImage ? imageContent(userText, [baseImage]) : userText },
  ];
  const { text, usage, model } = await chatOnce(ch, messages, { temperature: 0.5 });
  return { analysis: text.trim(), model, usage, vision: canSee };
}

export async function chatJson(ch, messages, opts = {}) {
  if (ch.provider === 'mock' || !ch.apiKey) {
    await sleep(300);
    return { text: '{}', model: 'mock', usage: null };
  }
  return chatOnce(ch, messages, { ...opts, json: true });
}

/* ---------------------------- mock 文本 ---------------------------- */

function mockPrompt({ sku = {}, item = {} }) {
  const code = sku.code || 'SHOE-01';
  const name = sku.name || '轻量跑鞋';
  const colors = sku.colors || '米白 / 雾灰';
  return [
    `【提示词】将${item.title || '参考图'}中的原鞋完整替换为目标这款 ${code} ${name}：${colors}配色，${sku.category || '跑鞋'}廓形，低帮，鞋面采用细密网布与合成革拼接，鞋侧中部有一条斜向贴合条带、鞋舌上缘为织物包边、鞋带为扁平棉质交叉系法，鞋头处有压胶包覆，中底为厚约 3cm 的缓震泡棉、侧面有横向人字纹凹槽，大底边缘为橡胶包边、齿纹清晰，鞋跟外侧有小面积反光片。`,
    `保持参考图的机位、构图、镜头焦段、光影方向、模特姿态与脚部落地角度完全一致；背景、地面反射、人物服装与道具一律不改变；替换后的鞋要与画面光照和色温统一，边缘自然过渡，接缝与投影真实。`,
    `高清实拍质感，商业级电商广告画质，细节锐利，不添加任何文字、水印或额外装饰。`,
    `补充: 参考图 ${item.title || '套系图'}，仅替换鞋款。`,
  ].join('\n');
}

function mockFix({ regions = [] }) {
  const lines = regions.map(
    (r, i) => `区域${i + 1}（${r.issue}）：按描述重绘该处细节，保持与周围的材质、色温、光影连续，边缘做 2-4px 自然过渡。`,
  );
  return [
    `【返修提示词】保持原图构图、机位、背景与光影完全不变，仅对以下框选区域进行定点修复：${lines.join(' ')}重绘后的鞋款须与白底产品特征一致，不得新增文字、水印或额外元素。`,
    `要点: 完整性优先，不改变未框选区域; 修复处材质与配色对齐目标鞋; 投影与反射同步修正.`,
  ].join('\n');
}

const LLM_HANDLERS = {
  'openai-chat': chatOnce,
  mock: chatOnce,
};

export async function callChat(ch, messages, opts = {}) {
  const fn = LLM_HANDLERS[ch.provider] || chatOnce;
  return fn(ch, messages, opts);
}
