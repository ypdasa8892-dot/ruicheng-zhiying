/**
 * 多端登录并发测试：模拟多台电脑用同一账号同时操作
 */
const BASE = 'http://127.0.0.1:5770';

async function login() {
  const r = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'admin123' }),
  });
  if (!r.ok) throw new Error(`登录失败 ${r.status}`);
  const cookies = r.headers.getSetCookie?.() || [];
  const m = /sid=([^;]+)/.exec(cookies.join(';'));
  return { cookie: `sid=${m[1]}`, raw: m[1] };
}

async function call(cookie, m, u, b) {
  const h = { cookie };
  if (b !== undefined) h['content-type'] = 'application/json';
  const r = await fetch(BASE + u, { method: m, headers: h, body: b === undefined ? undefined : JSON.stringify(b) });
  const t = r.headers.get('content-type') || '';
  const j = t.includes('json') ? await r.json() : await r.text();
  return { status: r.status, body: j };
}

console.log('\n  多端登录测试\n');

// 1. 两个独立会话
const a = await login();
const b = await login();
const c = await login();

console.log(`  浏览器 A 会话：${a.raw.slice(0, 12)}…`);
console.log(`  浏览器 B 会话：${b.raw.slice(0, 12)}…`);
console.log(`  浏览器 C 会话：${c.raw.slice(0, 12)}…`);

const distinct = new Set([a.raw, b.raw, c.raw]).size;
console.log(`  ${distinct === 3 ? '✓' : '✗'} 三个会话 token 互不相同 (${distinct}/3)`);

// 2. 三个会话同时有效
const meA = await call(a.cookie, 'GET', '/api/auth/me');
const meB = await call(b.cookie, 'GET', '/api/auth/me');
const meC = await call(c.cookie, 'GET', '/api/auth/me');
const allValid = [meA, meB, meC].every((r) => r.status === 200 && r.body.user);
console.log(`  ${allValid ? '✓' : '✗'} 三个会话可同时保持登录`);

// 3. 并发读写同一项目
const stamp = Date.now();
const prj = await call(a.cookie, 'POST', '/api/projects', { name: `多端测试-${stamp}` });
const pid = prj.body.project.id;

const writes = await Promise.all([
  call(a.cookie, 'PATCH', `/api/projects/${pid}`, { note: 'A 写入' }),
  call(b.cookie, 'PATCH', `/api/projects/${pid}`, { name: `多端测试-${stamp}-B改` }),
  call(c.cookie, 'GET', `/api/projects/${pid}`),
  call(c.cookie, 'PATCH', `/api/projects/${pid}`, { note: 'C 写入' }),
]);
const allOk = writes.every((r) => r.status === 200);
console.log(`  ${allOk ? '✓' : '✗'} 三端并发读写同一项目不报错（${writes.map((r) => r.status).join(',')}）`);

// 4. 并发创建资源（模拟多人同时上传）
const creates = await Promise.all(
  Array.from({ length: 8 }, (_, i) => call([a, b, c][i % 3].cookie, 'POST', '/api/ref-sets', { name: `并发套-${stamp}-${i}` })),
);
const created = creates.filter((r) => r.status === 200).length;
console.log(`  ${created === 8 ? '✓' : '✗'} 8 个并发创建请求全部成功（${created}/8）`);

// 5. 退出一个会话不影响其他
await call(a.cookie, 'POST', '/api/auth/logout');
const afterLogoutA = await call(a.cookie, 'GET', '/api/auth/me');
const afterLogoutB = await call(b.cookie, 'GET', '/api/auth/me');
console.log(`  ${afterLogoutA.status === 401 ? '✓' : '✗'} A 退出后自身失效`);
console.log(`  ${afterLogoutB.status === 200 ? '✓' : '✗'} A 退出不影响 B 仍在线`);

// 6. 同一账号的操作是否互相可见（共享数据）
const listB = await call(b.cookie, 'GET', '/api/projects');
const seesProject = listB.body.items?.some((p) => p.id === pid);
console.log(`  ${seesProject ? '✓' : '✗'} 一端建的项目，另一端立即可见（数据共享）`);

// 清理
await call(b.cookie, 'DELETE', `/api/projects/${pid}`);

console.log('\n  结论：同一账号可在多台电脑同时登录，各自独立会话、数据共享。\n');
