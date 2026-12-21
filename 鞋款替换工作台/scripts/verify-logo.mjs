/**
 * 把透明 PNG 分别放到白底、深色底、灰底上渲染，检查抠图是否正确
 */
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const OUT = path.join(ROOT, 'tmp', 'logo-verify.png');
const exe = ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'].find((p) => fs.existsSync(p));

const b64 = fs.readFileSync(path.join(ROOT, 'public', 'img', 'logo-1024.png')).toString('base64');

const html = `<html><body style="margin:0;display:flex;font-family:sans-serif">
  <div style="width:340px;height:340px;background:#fff;display:flex;align-items:center;justify-content:center">
    <img src="data:image/png;base64,${b64}" style="width:260px">
  </div>
  <div style="width:340px;height:340px;background:#1f2937;display:flex;align-items:center;justify-content:center">
    <img src="data:image/png;base64,${b64}" style="width:260px">
  </div>
  <div style="width:340px;height:340px;background:#d3d3d3;display:flex;align-items:center;justify-content:center">
    <img src="data:image/png;base64,${b64}" style="width:260px">
  </div>
  <div style="width:340px;height:340px;background:#2563eb;display:flex;align-items:center;justify-content:center">
    <img src="data:image/png;base64,${b64}" style="width:260px">
  </div>
</body></html>`;

const browser = await puppeteer.launch({ executablePath: exe, headless: 'new', args: ['--no-sandbox'] });
const page = await browser.newPage();
await page.setViewport({ width: 1360, height: 340 });
await page.setContent(html, { waitUntil: 'networkidle0' });
await page.screenshot({ path: OUT });
await browser.close();
console.log('已渲染：', OUT);
