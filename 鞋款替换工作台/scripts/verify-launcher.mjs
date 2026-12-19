/**
 * 验证部署包内的启动脚本格式：解压后直接双击能否正常跑
 */
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '..');
const TESTDIR = path.join(ROOT, 'tmp', 'launcher-test');

const dist = path.join(ROOT, 'dist');
const pkgName = fs.readdirSync(dist).filter((f) => f.endsWith('.zip')).sort().pop();
const pkg = path.join(dist, pkgName);
console.log(`\n  验证包内启动脚本：${pkgName}\n`);

fs.rmSync(TESTDIR, { recursive: true, force: true });
fs.mkdirSync(TESTDIR, { recursive: true });
execSync(`powershell -NoProfile -Command "Expand-Archive -Path '${pkg}' -DestinationPath '${TESTDIR}' -Force"`, { stdio: 'pipe' });

let ok = true;
function check(name, cond, detail = '') {
  if (cond) console.log(`  ✓ ${name}`);
  else { console.log(`  ✗ ${name} ${detail}`); ok = false; }
}

// 1. 启动脚本存在
for (const f of ['启动.bat', '停止.bat', '重置密码.bat']) {
  check(`存在 ${f}`, fs.existsSync(path.join(TESTDIR, f)));
}

// 2. .bat 必须无 BOM + CRLF
for (const f of ['启动.bat', '停止.bat', '重置密码.bat']) {
  const p = path.join(TESTDIR, f);
  if (!fs.existsSync(p)) continue;
  const b = fs.readFileSync(p);
  const hasBom = b[0] === 0xEF && b[1] === 0xBB && b[2] === 0xBF;
  const s = b.toString('utf8');
  const crlf = (s.match(/\r\n/g) || []).length;
  const bare = (s.match(/(?<!\r)\n/g) || []).length;
  check(`${f} 无 BOM`, !hasBom);
  check(`${f} 使用 CRLF`, crlf > 0 && bare === 0, `CRLF=${crlf} 裸LF=${bare}`);
}

// 3. launch.ps1 必须有 BOM
const ps1 = path.join(TESTDIR, 'scripts', 'launch.ps1');
check('存在 scripts/launch.ps1', fs.existsSync(ps1));
if (fs.existsSync(ps1)) {
  const b = fs.readFileSync(ps1);
  check('launch.ps1 有 BOM（中文路径需要）', b[0] === 0xEF && b[1] === 0xBB && b[2] === 0xBF);
}

// 4. 实际用包内的 启动.bat 启动一次（换端口避免冲突）
process.chdir(TESTDIR);
console.log('\n  用包内 启动.bat 实际启动（端口 5799）…\n');

// 临时改 .env 的端口
const envPath = path.join(TESTDIR, '.env');
let envText = fs.readFileSync(envPath, 'utf8');
if (!/^PORT=/m.test(envText)) envText = 'PORT=5799\n' + envText;
else envText = envText.replace(/^PORT=.*$/m, 'PORT=5799');
fs.writeFileSync(envPath, envText, 'utf8');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let started = false;
try {
  execSync(`cmd /c "启动.bat --noopen"`, { cwd: TESTDIR, stdio: 'pipe', timeout: 90000 });
  for (let i = 0; i < 30; i++) {
    await wait(1000);
    try {
      const r = await fetch('http://127.0.0.1:5799/api/health');
      if (r.ok) { started = true; break; }
    } catch {}
  }
  check('包内启动脚本能成功拉起服务', started);

  if (started) {
    // 停止
    try {
      execSync(`cmd /c "停止.bat"`, { cwd: TESTDIR, stdio: 'pipe', timeout: 30000 });
    } catch {}
    await wait(2000);
    let alive = true;
    try { await fetch('http://127.0.0.1:5799/api/health'); } catch { alive = false; }
    check('包内停止脚本能正常停止', !alive);
  }
} catch (err) {
  console.log('  ✗ 启动失败：', String(err.message).slice(0, 300));
  ok = false;
}

process.chdir(ROOT);
fs.rmSync(TESTDIR, { recursive: true, force: true });

console.log(`\n  ${ok ? '全部通过 —— 包内启动脚本可用' : '存在问题，见上'}\n`);
if (!ok) process.exit(1);
