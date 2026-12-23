/**
 * 后台任务处理器：所有外部模型调用都在队列泳道里跑，保证并发受控。
 */

import path from 'node:path';
import fs from 'node:fs';
import { nowIso, newId, HttpError, toDataUrl } from '../util.js';
import { getChannel } from '../providers/channels.js';
import { writePrompt, analyzeRegions, classifySceneMarkers } from '../providers/llm.js';
import { generateImages } from '../providers/image.js';
import { saveImage, absPath, imageSize, toPublicUrl } from '../storage.js';
import { logEvent, getSettings, jparse } from '../db.js';
import { paths } from '../config.js';

function readImg(rel, name) {
  const abs = absPath(rel);
  if (!abs || !fs.existsSync(abs)) return null;
  const buffer = fs.readFileSync(abs);
  const ext = path.extname(abs).toLowerCase();
  const mime = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : ext === '.webp' ? 'image/webp' : 'image/png';
  return { buffer, mime, name: name || path.basename(abs) };
}

function productImagesForSku(store, skuId, options = {}) {
  const selected = (options.colorVersions || []).map(String).filter(Boolean);
  const all = store.all('SELECT * FROM sku_assets WHERE sku_id=? ORDER BY color_version,sort,created_at', skuId);
  const versions = selected.length ? selected : [...new Set(all.map((r) => r.color_version).filter(Boolean))];
  const chosen = [];
  const add = (row) => { if (row && !chosen.some((x) => x.id === row.id)) chosen.push(row); };
  const by = (version, angle) => all.find((r) => r.color_version === version && r.angle === angle);
  const active = options.multiShoe || options.uncertain ? versions : versions.slice(0, 1);
  if (!active.length) active.push('');
  const eligible = all.filter(r => active.includes(r.color_version));
  if (options.uncertain || options.nonShoe) {
    for (const version of active) for (const r of eligible) if (r.color_version === version) add(r);
  } else if (options.multiShoe) {
    for (const version of versions) add(by(version, 'view_45'));
    for (const version of versions) {
      add(by(version, 'left'));
      add(by(version, 'right'));
    }
  } else {
    const version = versions[0] || '';
    add(by(version, 'view_45'));
    add(by(version, 'left'));
    add(by(version, 'right'));
  }
  if (options.soleVisible) for (const version of active) add(by(version, 'sole'));
  if (!chosen.length) for (const row of eligible.filter(r=>r.angle!=='sole').slice(0,3)) add(row);
  if (all.length && !chosen.length) throw new HttpError(400,'所选颜色版本没有可用产品图，请检查 SKU 建档');
  const rows = chosen;
  const out = [];
  for (const r of rows) {
    const img = readImg(r.file_path, r.file_name);
    if (img) out.push({ ...img, angle:r.angle, colorVersion:r.color_version, role:'product_reference', url:toPublicUrl(r.file_path) });
  }
  return out;
}

export function registerHandlers(queue, deps) {
  const { store } = deps;

  /** 分析完成后把生图任务投进 image 泳道（同一 generation 只投一次） */
  function enqueueFixImage(regions, generationId) {
    const existing = store.get(
      "SELECT id FROM jobs WHERE type='image.generate' AND status IN ('queued','running') AND payload LIKE ?",
      `%${generationId}%`,
    );
    if (existing) return;
    queue.enqueue({
      lane: 'image',
      type: 'image.generate',
      priority: 6,
      payload: { generationId, regionIds: regions.map((r) => r.id), section: 'fix' },
      groupKey: `fix:${generationId}`,
    });
  }

  /* ---------------- 提示词编写 ---------------- */
  queue.register('prompt.write', 'llm', async (payload) => {
    const { itemId } = payload;
    const item = store.get('SELECT * FROM project_items WHERE id = ?', itemId);
    if (!item) throw new HttpError(404, '任务条目不存在', { retryable: false });
    const project = store.get('SELECT * FROM projects WHERE id = ?', item.project_id);
    const sku = project?.sku_id ? store.get('SELECT * FROM skus WHERE id = ?', project.sku_id) : null;

    store.run(
      "UPDATE project_items SET prompt_status='running', prompt_error='', updated_at=? WHERE id=?",
      nowIso(),
      itemId,
    );
    const channel = getChannel(store, payload.channelId, 'llm');
    if (!channel) throw new HttpError(400, '未配置提示词通道', { retryable: false });

    const refImages = [];
    const ref = readImg(item.ref_path, item.ref_title);
    if (ref) refImages.push(ref);
    const nonShoe = !!sku && sku.sku_type !== 'shoes';
    const markers = nonShoe ? {markers:[],source:'category',nonShoe:true} : await classifySceneMarkers(channel, refImages, item);
    const projectColors = store.get('SELECT color_versions FROM projects WHERE id=?', payload.projectId || item.project_id);
    const selectedVersions = payload.colorVersions?.length ? payload.colorVersions : (payload.colorVersion ? [payload.colorVersion] : jparse(projectColors?.color_versions, []).length ? jparse(projectColors.color_versions, []) : store.all('SELECT name FROM sku_color_versions WHERE sku_id=? ORDER BY sort,name', sku?.id || '').map((v) => v.name));
    const productImages = sku ? productImagesForSku(store, sku.id, { colorVersions: selectedVersions, ...markers }) : [];

    const { prompt, model, usage, vision } = await writePrompt(channel, {
      refImages,
      productImages,
      sku: { ...sku, colors:[...new Set(productImages.map(i=>i.colorVersion).filter(Boolean))].join('、') || sku?.colors },
      item,
      extraHint: payload.extraHint || '',
      markers,
    });

    if (vision === false) {
      logEvent(store, 'warn', 'prompt', `通道「${channel.name}」无法读取图片，已按纯文本模式生成提示词`, { itemId });
    }

    store.run(
      `UPDATE project_items SET prompt=?, prompt_status='done', prompt_model=?, prompt_note=?, prompt_error='',
        stage = CASE WHEN stage='prompt_pending' THEN 'prompt_ready' ELSE stage END, updated_at=?
       WHERE id=?`,
      prompt,
      model || channel.model,
      JSON.stringify({ ...(usage || {}), vision: !!vision, uncertain:!!markers.uncertain, multiShoe: markers.multiShoe, soleVisible: markers.soleVisible, specialMarkers: markers.markers, markerModel: markers.source, colorVersions:selectedVersions, productImages: productImages.map((image) => image.name) }),
      nowIso(),
      itemId,
    );
    logEvent(store, 'info', 'prompt', `提示词已生成：${item.ref_title || itemId}`, { itemId, model, vision });
    return { itemId, model };
  });

  /* ---------------- 生图 ---------------- */
  queue.register('image.generate', 'image', async (payload) => {
    const { generationId } = payload;
    const gen = store.get('SELECT * FROM generations WHERE id = ?', generationId);
    if (!gen) throw new HttpError(404, '生成任务不存在', { retryable: false });
    if (gen.status === 'canceled') return { skipped: true };
    const item = store.get('SELECT * FROM project_items WHERE id = ?', gen.item_id);
    const project = store.get('SELECT * FROM projects WHERE id = ?', gen.project_id);
    const sku = project?.sku_id ? store.get('SELECT * FROM skus WHERE id = ?', project.sku_id) : null;

    store.run("UPDATE generations SET status='running' WHERE id=?", generationId);
    const channel = getChannel(store, gen.channel_id, 'image');
    if (!channel) throw new HttpError(400, '未配置图片通道', { retryable: false });

    const genMeta = JSON.parse(gen.meta || '{}');
    if (gen.kind === 'fix' && !String(gen.prompt || '').trim()) {
      throw new HttpError(425, '返修提示词尚未生成完成，稍后重试');
    }

    // 参考输入图：返修时用父图 + 原参考图；首发时用参考图
    const inputImages = [];
    const parent = gen.parent_id ? store.get('SELECT * FROM generations WHERE id = ?', gen.parent_id) : null;
    if (parent) {
      const parentImgs = JSON.parse(parent.images || '[]');
      const baseIndex = Number(genMeta.baseImageIndex) || 0;
      const target = parentImgs[baseIndex] || parentImgs[0];
      if (target?.path) {
        const img = readImg(target.path, 'base.png');
        if (img) inputImages.push({ ...img, role:'parent_generation', url:toPublicUrl(target.path) });
      }
    }
    if (parent) {
      if (!inputImages.length) throw new HttpError(400,'返修底图丢失');
      for (const r of genMeta.regions || []) {
        if (!r.reference_path) continue;
        const img = readImg(r.reference_path,r.reference_title);
        if (!img) throw new HttpError(400,'区域参考图丢失');
        inputImages.push({...img,role:'region_reference',regionId:r.id,url:toPublicUrl(r.reference_path)});
      }
    }
    if (!inputImages.length && item?.ref_path) {
      const img = readImg(item.ref_path, 'ref.png');
      if (img) inputImages.push({ ...img, role:'scene_reference', url:toPublicUrl(item.ref_path) });
    }
    // 首发时把产品白底图作为风格/特征参考追加（若通道支持多图）
    if (!parent && sku && channel.options?.useProductRefs !== false) {
      const promptMeta = jparse(item?.prompt_note, {});
      const multiShoe = !!(genMeta.multiShoe || promptMeta.multiShoe);
      const soleVisible = !!(genMeta.soleVisible || promptMeta.soleVisible);
      const colors = [genMeta.colorVersions,jparse(project.color_versions,[]),promptMeta.colorVersions].find(v=>v?.length);
      const prods = productImagesForSku(store, sku.id, { colorVersions: colors, multiShoe, soleVisible, uncertain:promptMeta.uncertain ?? !promptMeta.markerModel, nonShoe:sku.sku_type !== 'shoes' });
       inputImages.push(...prods);
      genMeta.specialMarkers = [multiShoe ? '【多鞋】' : '', soleVisible ? '【鞋底】' : ''].filter(Boolean);
    }
    const actualInputs = inputImages.map((image) => ({ name:image.name, mime:image.mime, bytes:image.buffer.length, angle:image.angle || '', colorVersion:image.colorVersion || '', role:image.role || (parent ? 'parent_generation' : 'scene_reference'), url:image.url || '' }));

    store.run('UPDATE generations SET meta=? WHERE id=?',JSON.stringify({...genMeta,actualInputs}),generationId);
    const started = Date.now();
    const settings = getSettings(store);
    const n = Math.max(1, Math.min(4, Number(genMeta.n) || settings.image.imagesPerGeneration || 1));
    const size = gen.size || settings.image.size || '1024x1024';

    const { images, meta } = await generateImages(channel, {
      prompt: gen.prompt,
      images: inputImages,
      size,
      seed: gen.seed,
      n,
      label: `${gen.kind}-${gen.round}`,
    });

    const saved = [];
    for (let i = 0; i < images.length; i++) {
      const img = images[i];
      const stored = await saveImage('results', img.buffer, {
        name: `${project?.sku_code || 'sku'}-${gen.kind}-r${gen.round}-${i + 1}`,
      });
      const rel = path.relative(paths.uploads, stored.filePath);
      const sizeInfo = imageSize(img.buffer);
      saved.push({
        id: newId('img'),
        path: rel.split(path.sep).join('/'),
        mime: stored.mime,
        width: sizeInfo.width,
        height: sizeInfo.height,
        bytes: stored.bytes,
        index: i,
      });
    }

    store.run(
      `UPDATE generations SET status='done', images=?, model=?, size=?, meta=?, error='',
        finished_at=?, duration_ms=? WHERE id=?`,
      JSON.stringify(saved),
      meta?.model || channel.model,
      `${size}`,
      JSON.stringify({ ...genMeta, ...meta, usageNote: meta?.revisedPrompt || '', actualInputs }),
      nowIso(),
      Date.now() - started,
      generationId,
    );
    store.run(
      `UPDATE project_items SET current_generation_id=?, stage='generated', image_count=?, updated_at=? WHERE id=?`,
      generationId,
      saved.length,
      nowIso(),
      gen.item_id,
    );
    // 返修生图完成后，把本轮涉及的框选区标记为已处理
    if (gen.kind === 'fix' && Array.isArray(genMeta.regionIds)) {
      for (const rid of genMeta.regionIds) {
        store.run("UPDATE regions SET status='resolved' WHERE id=? AND status IN ('open','analyzed','analyzing')", rid);
      }
    }
    logEvent(store, 'info', 'image', `生成完成：${item?.ref_title || gen.item_id} 第${gen.round}轮`, {
      generationId,
      ms: Date.now() - started,
    });
    return { generationId, count: saved.length, ms: Date.now() - started };
  });

  /* ---------------- 框选返修（分析 + 生图） ---------------- */
  queue.register('fix.analyze', 'llm', async (payload) => {
    const { generationId, regionIds = [] } = payload;
    const gen = store.get('SELECT * FROM generations WHERE id = ?', generationId);
    if (!gen) throw new HttpError(404, '生成任务不存在', { retryable: false });
    const regions = jparse(gen.meta,{}).regions || (regionIds.length
      ? store.all(
          `SELECT * FROM regions WHERE id IN (${regionIds.map(() => '?').join(',')})`,
          ...regionIds,
        )
      : store.all("SELECT * FROM regions WHERE generation_id = ? AND status = 'open' ORDER BY created_at", generationId));
    if (!regions.length) throw new HttpError(400, '没有待分析的框选区', { retryable: false });
    const project = store.get('SELECT * FROM projects WHERE id = ?', gen.project_id);
    const sku = project?.sku_id ? store.get('SELECT * FROM skus WHERE id = ?', project.sku_id) : null;
    const channel = getChannel(store, payload.channelId, 'llm');
    if (!channel) throw new HttpError(400, '未配置提示词通道', { retryable: false });

    // 返修分析时要看的"底图"是父一轮的生成结果（本轮还没有图）
    const parentGen = gen.parent_id
      ? store.get('SELECT * FROM generations WHERE id = ?', gen.parent_id)
      : gen;
    const imgs = JSON.parse(parentGen?.images || '[]');
    const meta = JSON.parse(gen.meta || '{}');
    const baseIndex = Number(meta.baseImageIndex) || 0;
    const baseImg = imgs[baseIndex] || imgs[0];
    const base = baseImg?.path ? readImg(baseImg.path, 'base.png') : null;

    const { analysis, model, vision } = await analyzeRegions(channel, {
      regions,
      baseImage: base,
      regionImages: regions.map((r) => r.reference_path ? readImg(r.reference_path, r.reference_title || 'region-reference.png') : null).filter(Boolean),
      sku: sku || {},
      originalPrompt: parentGen?.prompt || gen.prompt,
    });

    if (vision === false) {
      logEvent(store, 'warn', 'fix', `通道「${channel.name}」无法读取图片，返修提示词仅依据问题描述生成`, { generationId });
    }

    for (const r of regions) {
      store.run("UPDATE regions SET analysis=?, status='analyzed' WHERE id=?", analysis, r.id);
    }
    // 分析结果即返修提示词：写回 generation，再把生图任务投进 image 泳道
    let refNo=1;
    const mapping=regions.map((r,i)=>`区域${i+1}（归一化左上角及宽高 ${r.x},${r.y},${r.w},${r.h}）：${r.issue}${r.reference_path?`，仅此区域参考图${++refNo}`:''}`);
    store.run("UPDATE generations SET prompt=? WHERE id=?", [analysis,'图1是返修底图，未标注区域不变。',...mapping].join('\n'), generationId);
    enqueueFixImage(regions, generationId);
    logEvent(store, 'info', 'fix', `返修分析完成：${regions.length} 个区域`, { generationId, model });
    return { generationId, analysis, model, regionIds: regions.map((r) => r.id) };
  });
}

export { readImg, productImagesForSku };
