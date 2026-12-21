/** 提示词 / 返修分析通道：OpenAI 兼容 chat + Mock */

import { sleep, HttpError, toDataUrl, encodePng } from '../util.js';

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
  const capability = await visionCapability(ch);
  return { model: ch.model, ...capability };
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

export async function writePrompt(ch, { refImages = [], productImages = [], sku = {}, item = {}, extraHint = '', markers = {} }) {
  if (ch.provider === 'mock' || !ch.apiKey) {
    await sleep(500 + Math.random() * 900);
    return { prompt: mockPrompt({ sku, item }), model: 'mock-prompt', usage: null };
  }

  // 视觉能力探测：模型看不了图时降级为"纯文本提示词"，
  // 只依据款号/名称/配色/品类/备注 + 参考图标题来写，避免它对着图瞎编特征。
  const canSee = await visionAvailable(ch);
  const attached = canSee ? [...refImages, ...productImages] : [];

  const userText = canSee
    ? [
        `【目标产品】款号 ${sku.code || '-'}｜名称 ${sku.name || '-'}${sku.colors ? `｜配色 ${sku.colors}` : ''}${sku.category ? `｜品类 ${sku.category}` : ''}${sku.note ? `｜备注 ${sku.note}` : ''}`,
        `【参考图信息】${item.title || '套系参考图'}${item.scene ? `（场景：${item.scene}）` : ''}`,
        `场景判断标记：${markers.uncertain?'未确认':markers.markers?.join('') || '无特殊标记'}。前 ${refImages.length} 张是场景图，后续产品图顺序：${productImages.map(i=>[i.colorVersion,i.angle].join('/')).join('、')}。严格依据目标颜色版本与产品图，不要被场景中原产品颜色误导。`,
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
    { role: 'system', content: markers.nonShoe ? `为电商${sku.sku_type}编写图像替换指令。只替换目标商品，锁定场景、人物姿势、光影、构图。严格按产品图还原颜色与结构，不臆造细节。仅输出中文提示词。` : canSee ? PROMPT_SYSTEM : PROMPT_SYSTEM_TEXT_ONLY },
    { role: 'user', content: attached.length ? imageContent(userText, attached) : userText },
  ];
  const { text, usage, model } = await chatOnce(ch, messages);
  return { prompt: text.trim(), model, usage, vision: canSee };
}

export async function classifySceneMarkers(ch, refImages = [], item = {}) {
  if (ch.provider === 'mock' || !ch.apiKey || !refImages.length || !(await visionAvailable(ch))) {
    return { multiShoe:false, soleVisible:false, markers:[], source:'unavailable', uncertain:true };
  }
  const userText = `判断参考图是否出现多只鞋、是否能看见鞋底底面（需要看见底面纹路或鞋底，不把鞋侧墙算鞋底）。只输出 JSON：{"multiShoe":true或false,"soleVisible":true或false}。场景：${item.title || ''}`;
  const { text, model } = await chatOnce(ch, imageMessages('你是鞋类图像审核员，只根据图像判断并严格输出 JSON。', userText, refImages), { temperature:0 });
  const match = text.match(/\{[\s\S]*\}/);
  let parsed={};
  try { parsed=JSON.parse(match?.[0] || '{}'); } catch {}
  if (typeof parsed?.multiShoe!=='boolean'||typeof parsed?.soleVisible!=='boolean') return {uncertain:true,markers:[],source:model};
  const multiShoe=parsed.multiShoe===true;
  const soleVisible=parsed.soleVisible===true;
  return { multiShoe, soleVisible, markers:[multiShoe?'【多鞋】':'',soleVisible?'【鞋底】':''].filter(Boolean), source:model || ch.model, uncertain:false };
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
 * 视觉能力探测（进程内缓存 10 分钟）。
 *
 * 重要：不能用 1×1 像素图，也不能只问"能否看到图片"。
 * DeepSeek Flash 会把 1×1 图归类成 unsupported/无法识别，导致误判。
 * 这里改用清晰的 128×128 高对比测试图，要求模型同时答出背景色、图形形状、图形颜色。
 * 只有三个答案全部正确才标记 canSeeImages=true，避免把文本模型的猜测当视觉能力。
 */
const VISION_CACHE = new Map();
const VISION_TTL = 10 * 60 * 1000;
// 128×128 PNG：纯白背景、中央 48×48 红色方块，使用项目内 PNG 编码器生成合法文件。
// 用 128×128 而非 1×1：有足够像素供视觉模型识别，也能触发与真实素材相同的图像路径。
const VISION_PROBE_RGBA = Buffer.alloc(128 * 128 * 4);
for (let y = 0; y < 128; y++) {
  for (let x = 0; x < 128; x++) {
    const i = (y * 128 + x) * 4;
    const red = x >= 40 && x < 88 && y >= 40 && y < 88;
    VISION_PROBE_RGBA[i] = red ? 220 : 255;
    VISION_PROBE_RGBA[i + 1] = red ? 30 : 255;
    VISION_PROBE_RGBA[i + 2] = red ? 30 : 255;
    VISION_PROBE_RGBA[i + 3] = 255;
  }
}
const VISION_PROBE_PNG = encodePng(128, 128, VISION_PROBE_RGBA).toString('base64');

export async function visionAvailable(ch, { force = false } = {}) {
  if (ch.provider === 'mock') return false;
  if (!ch.apiKey) return false;
  if (ch.options?.vision === false) return false;
  const key = `${ch.baseUrl}|${ch.model}|${ch.apiKey.slice(-6)}`;
  const hit = VISION_CACHE.get(key);
  if (!force && hit && Date.now() - hit.at < VISION_TTL) return hit.ok;

  let ok = false;
  let probeText = '';
  try {
    const { text } = await chatOnce(
      ch,
      [{
        role: 'user',
        content: [
          { type: 'text', text: '请观察附图并只按 JSON 回答：{"background":"背景色","shape":"中央图形形状","object_color":"中央图形颜色"}。不要回答看不看得见，不要猜。' },
          { type: 'image_url', image_url: { url: `data:image/png;base64,${VISION_PROBE_PNG}`, detail: 'high' } },
        ],
      }],
      { temperature: 0 },
    );
    probeText = String(text || '').trim();
    const normalized = probeText.toLowerCase().replace(/[\s\u3000`*_"'{}:：，,。.!！?？]/g, '');
    const saysUnsupported = /unsupportedimage|noimage|无法查看|无法识别|无法确定|看不到|不能查看|无法读取|没有收到图片|unsupportedimageformat/.test(normalized);
    // 需要同时检测出背景、正方形和红色；不能只凭"看得到"判定。
    const backgroundValue = probeText.match(/"background"\s*:\s*"([^"]+)"/i)?.[1] || '';
    const colorValue = probeText.match(/"object_color"\s*:\s*"([^"]+)"/i)?.[1] || '';
    const hasBackground = /白色|white/i.test(backgroundValue) || /白色背景|背景白色|背景为白|backgroundwhite|白底/.test(normalized);
    const hasSquare = /正方形|方形|square/.test(normalized);
    const hasRed = /红色|red/i.test(colorValue) || /红色|红方块|红色方块|objectcolorred|red/.test(normalized);
    ok = !saysUnsupported && hasBackground && hasSquare && hasRed;
  } catch {
    ok = false;
  }
  VISION_CACHE.set(key, { at: Date.now(), ok, probeText });
  return ok;
}

/** 获取最近一次视觉探测详情，供设置页展示与排错 */
export function visionProbeDetail(ch) {
  const key = ch ? `${ch.baseUrl}|${ch.model}|${(ch.apiKey || '').slice(-6)}` : '';
  const hit = VISION_CACHE.get(key);
  if (!hit) return { status: 'unknown', detail: '尚未探测' };
  return {
    status: hit.ok ? 'supported' : 'unsupported',
    detail: hit.probeText || '探测请求失败或返回空内容',
  };
}

/** 缓存 / 强制执行视觉能力探测；用于设置页和任务列表标注。 */
export async function visionCapability(ch, options = {}) {
  const canSeeImages = await visionAvailable(ch, options);
  const probe = visionProbeDetail(ch);
  return {
    canSeeImages,
    label: canSeeImages ? '视觉识别 ✓' : '视觉识别未通过 ✗',
    detail: probe.detail,
    status: probe.status,
  };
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

export async function analyzeRegions(ch, { regions = [], baseImage = null, regionImages = [], sku = {}, originalPrompt = '' }) {
  if (ch.provider === 'mock' || !ch.apiKey) {
    await sleep(400 + Math.random() * 700);
    return { analysis: mockFix({ regions }), model: 'mock-fix', usage: null, vision: false };
  }

  const canSee = await visionAvailable(ch);
  let refNo=1;
  const list = regions
    .map((r, i) => `区域${i + 1}：x=${r.x.toFixed(3)} y=${r.y.toFixed(3)} w=${r.w.toFixed(3)} h=${r.h.toFixed(3)}，问题：${r.issue}${canSee && r.reference_path?`，对应附图${++refNo}`:''}`)
    .join('\n');
  const userText = [
    `【目标产品】${sku.code || '-'} ${sku.name || ''} ${sku.colors || ''} ${sku.note || ''}`.trim(),
    `【上一轮提示词】${originalPrompt || '（无）'}`,
    `【框选问题】\n${list}`,
     canSee ? `附加参考图依次对应各区域，请将其用于该区域的替换目标。请对照图片与问题描述，输出返修提示词。` : '请依据问题描述输出返修提示词。',
  ].join('\n');

  const messages = [
    { role: 'system', content: canSee ? FIX_SYSTEM : FIX_SYSTEM_TEXT_ONLY },
    { role: 'user', content: canSee ? imageContent(userText, [baseImage, ...regionImages].filter(Boolean)) : userText },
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
