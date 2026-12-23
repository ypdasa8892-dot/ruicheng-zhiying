/**
 * 新功能验证：文件夹管理 / 项目删除 / 画笔标注
 */
const BASE = 'http://127.0.0.1:5770';
let cookie = '';
async function req(m, u, b) {
  const h = {};
  if (cookie) h.cookie = cookie;
  if (b !== undefined) h['content-type'] = 'application/json';
  const r = await fetch(BASE + u, { method: m, headers: h, body: b === undefined ? undefined : JSON.stringify(b) });
  for (const c of r.headers.getSetCookie?.() || []) {
    const mm = /sid=([^;]+)/.exec(c);
    if (mm) cookie = 'sid=' + mm[1];
  }
  const t = r.headers.get('content-type') || '';
  if (t.includes('json')) {
    const j = await r.json();
    if (!r.ok) throw new Error(`${m} ${u} ${r.status} ${JSON.stringify(j).slice(0, 200)}`);
    return j;
  }
  if (!r.ok) throw new Error(`${m} ${u} ${r.status}`);
  return r;
}

const results = [];
async function check(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`  ✓ ${name}`);
  } catch (e) {
    results.push({ name, ok: false, error: e.message });
    console.log(`  ✗ ${name} → ${e.message}`);
  }
}

await req('POST', '/api/auth/login', { username: 'admin', password: 'admin123' });
const stamp = Date.now();
const st = {};

console.log('\n  新功能验证\n');

await check('创建文件夹', async () => {
  const a = await req('POST', '/api/project-folders', { name: `客户A-${stamp}` });
  st.f1 = a.folder.id;
  if (!a.folder.id) throw new Error('无 id');
});

await check('创建子文件夹', async () => {
  const b = await req('POST', '/api/project-folders', { name: `2026春季-${stamp}`, parentId: st.f1 });
  st.f2 = b.folder.id;
  if (b.folder.parentId !== st.f1) throw new Error('父级不对');
});

await check('文件夹列表带父子关系与计数', async () => {
  const r = await req('GET', '/api/project-folders');
  const f1 = r.items.find((x) => x.id === st.f1);
  if (!f1) throw new Error('找不到父文件夹');
  if (f1.childCount !== 1) throw new Error(`childCount 应为 1，实际 ${f1.childCount}`);
});

await check('项目可指定文件夹', async () => {
  const p = await req('POST', '/api/projects', { name: `归类项目-${stamp}`, folderId: st.f2 });
  st.p1 = p.project.id;
  if (p.project.folderId !== st.f2) throw new Error(`folderId 不对：${p.project.folderId}`);
});

await check('按文件夹筛选项目', async () => {
  const r = await req('GET', `/api/projects?folder=${st.f2}`);
  if (!r.items.some((p) => p.id === st.p1)) throw new Error('筛选结果里没有该项目');
  const all = await req('GET', '/api/projects');
  const other = await req('GET', `/api/projects?folder=${st.f1}`);
  if (other.items.some((p) => p.id === st.p1)) throw new Error('父文件夹不该直接列出子文件夹的项目');
});

await check('未归类筛选', async () => {
  const p = await req('POST', '/api/projects', { name: `未归类-${stamp}` });
  st.p2 = p.project.id;
  const r = await req('GET', '/api/projects?folder=root');
  if (!r.items.some((x) => x.id === st.p2)) throw new Error('未归类里没有新项目');
  if (r.items.some((x) => x.id === st.p1)) throw new Error('未归类里混进了已归类项目');
});

await check('移动项目到另一个文件夹', async () => {
  await req('PATCH', `/api/projects/${st.p2}`, { folderId: st.f1 });
  const r = await req('GET', `/api/projects?folder=${st.f1}`);
  if (!r.items.some((x) => x.id === st.p2)) throw new Error('移动后不在目标文件夹');
});

await check('重命名文件夹', async () => {
  await req('PATCH', `/api/project-folders/${st.f2}`, { name: `改名-${stamp}` });
  const r = await req('GET', '/api/project-folders');
  const f = r.items.find((x) => x.id === st.f2);
  if (!f.name.startsWith('改名')) throw new Error('改名未生效');
});

await check('防止文件夹移进自己的子树', async () => {
  try {
    await req('PATCH', `/api/project-folders/${st.f1}`, { parentId: st.f2 });
    throw new Error('应当被拒绝但成功了');
  } catch (e) {
    if (/应当被拒绝/.test(e.message)) throw e;
    // 预期内：接口返回了错误
  }
});

await check('删除文件夹时项目移到未归类', async () => {
  await req('DELETE', `/api/project-folders/${st.f2}?mode=move`);
  const r = await req('GET', `/api/projects/${st.p1}`);
  if (r.project.folderId) throw new Error('项目应变为未归类');
});

await check('删除项目', async () => {
  await req('DELETE', `/api/projects/${st.p2}`);
  try {
    await req('GET', `/api/projects/${st.p2}`);
    throw new Error('项目应已被删除');
  } catch (e) {
    if (!/404|不存在/.test(e.message)) throw e;
  }
});

await check('画笔标注（kind=brush）可提交并能被读回', async () => {
  // 造一个项目与一次生成记录
  const sku = await req('POST', '/api/skus', { code: `BRUSH-${stamp}`, name: '画笔测试' });
  const set = await req('POST', '/api/ref-sets', { name: `画笔套-${stamp}` });
  const prj = await req('POST', '/api/projects', { name: `画笔项目-${stamp}`, skuId: sku.sku.id });

  // 直接构造 generation 记录（跳过真实生图）
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync('data/studio.db');
  const itemId = `item_test_${stamp}`;
  const genId = `gen_test_${stamp}`;
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO project_items(id,project_id,ref_path,ref_title,sort,prompt,prompt_status,stage,created_at,updated_at)
     VALUES(?,?,?,?,?,?,'done','generated',?,?)`,
  ).run(itemId, prj.project.id, 'sku/x.png', '画笔参考图', 1, '测试提示词', now, now);
  db.prepare(
    `INSERT INTO generations(id,project_id,item_id,round,kind,status,prompt,images,created_at)
     VALUES(?,?,?,1,'generate','done',?,'[]',?)`,
  ).run(genId, prj.project.id, itemId, '测试提示词', now);

  const r = await req('POST', `/api/generations/${genId}/regions`, {
    regions: [{ imageId: 'img1', x: 0.2, y: 0.3, w: 0.25, h: 0.2, issue: '涂抹处颜色应改成浅灰', kind: 'brush' }],
  });
  if (!r.regions.length) throw new Error('没有创建区域');
  if (r.regions[0].kind !== 'brush') throw new Error(`kind 应为 brush，实际 ${r.regions[0].kind}`);

  const g = await req('GET', `/api/generations/${genId}`);
  const reg = g.generation.regions.find((x) => x.issue.includes('涂抹处'));
  if (!reg) throw new Error('读回时找不到该区域');
  if (reg.kind !== 'brush') throw new Error('读回 kind 不对');

  // 清理
  await req('DELETE', `/api/projects/${prj.project.id}`);
});

await check('普通框选 kind 默认 rect', async () => {
  const g = await req('GET', '/api/projects').catch(() => null);
  // 用已有项目验证默认值：新框选不带 kind
  const sku = await req('POST', '/api/skus', { code: `RECT-${stamp}`, name: '框选测试' });
  const prj = await req('POST', '/api/projects', { name: `框选项目-${stamp}`, skuId: sku.sku.id });
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync('data/studio.db');
  const itemId = `item_r_${stamp}`;
  const genId = `gen_r_${stamp}`;
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO project_items(id,project_id,ref_path,ref_title,sort,prompt,prompt_status,stage,created_at,updated_at)
     VALUES(?,?,?,?,?,?,'done','generated',?,?)`,
  ).run(itemId, prj.project.id, 'sku/x.png', '框选参考图', 1, 'p', now, now);
  db.prepare(
    `INSERT INTO generations(id,project_id,item_id,round,kind,status,prompt,images,created_at)
     VALUES(?,?,?,1,'generate','done',?,'[]',?)`,
  ).run(genId, prj.project.id, itemId, 'p', now);
  const r = await req('POST', `/api/generations/${genId}/regions`, {
    regions: [{ x: 0.1, y: 0.1, w: 0.2, h: 0.2, issue: '普通框选' }],
  });
  if (r.regions[0].kind !== 'rect') throw new Error(`默认 kind 应为 rect，实际 ${r.regions[0].kind}`);
  await req('DELETE', `/api/projects/${prj.project.id}`);
});

const failed = results.filter((r) => !r.ok);
console.log(`\n  结果：${results.length - failed.length}/${results.length} 通过`);
if (failed.length) {
  for (const f of failed) console.log(`   ✗ ${f.name}: ${f.error}`);
  process.exit(1);
}
