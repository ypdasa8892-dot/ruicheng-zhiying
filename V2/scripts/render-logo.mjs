/**
 * 把 logo.svg 渲染成 PNG，便于肉眼检查
 */
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const OUT = path.join(ROOT, 'tmp', 'logo-check.png');
const exe = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
].find((p) => fs.existsSync(p));

const svg = fs.readFileSync(path.join(ROOT, 'public', 'img', 'logo.svg'), 'utf8');
const browser = await puppeteer.launch({ executablePath: exe, headless: 'new', args: ['--no-sandbox'] });
const page = await browser.newPage();
await page.setViewport({ width: 640, height: 640, deviceScaleFactor: 1 });
await page.setContent(
  `<html><body style="margin:0;background:#d6d6d6;display:flex;align-items:center;justify-content:center;width:640px;height:640px">${svg}</body></html>`,
  { waitUntil: 'networkidle0' },
);
await page.screenshot({ path: OUT });
await browser.close();
console.log('渲染完成：', OUT);
