import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {createRequire} from 'node:module';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {execFileSync} from 'node:child_process';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const zipPath = path.resolve(root, '../outputs/画质评审-R75-补充包.zip');
const {chromium, expect} = createRequire(path.resolve(root, 'frontend/package.json'))('@playwright/test');
if (!fs.existsSync(zipPath)) throw new Error(`missing package: ${zipPath}`);
const sha = crypto.createHash('sha256').update(fs.readFileSync(zipPath)).digest('hex');
const temp = fs.mkdtempSync(path.join(root, '.run', 'r75-portable-'));
const errors = [];
const expected = ['index.html', 'README.txt', 'images/paired.jpg', 'images/ear-255.png', 'images/ear-128.png', 'images/ear-0.png', 'images/crown-255.png', 'images/crown-128.png', 'images/crown-0.png', 'images/eight-strokes.png', 'images/one-stroke.png'];
try {
  execFileSync('tar', ['-xf', zipPath, '-C', temp], {stdio: 'ignore'});
} catch {
  throw new Error('unable to extract package with tar');
}
const listed = [];
function walk(dir, prefix = '') {
  for (const entry of fs.readdirSync(dir, {withFileTypes: true}).sort((a, b) => a.name.localeCompare(b.name))) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) walk(path.join(dir, entry.name), rel); else listed.push(rel.replaceAll('\\', '/'));
  }
}
walk(temp);
if (JSON.stringify(listed.sort()) !== JSON.stringify(expected.slice().sort())) throw new Error(`unexpected entries: ${JSON.stringify(listed)}`);
const browser = await chromium.launch({channel: 'msedge', headless: true});
try {
  const page = await browser.newPage({offline: true, viewport: {width: 1366, height: 800}});
  page.on('pageerror', e => errors.push(e.message));
  page.on('requestfailed', r => errors.push(r.url()));
  const file = pathToFileURL(path.join(temp, 'index.html')).href;
  await page.goto(file);
  await expect(page.locator('h1')).toContainText('同一张照片');
  await expect(page.locator('img')).toHaveCount(3);
  const dims = await page.locator('img').evaluateAll(imgs => imgs.map(img => [img.naturalWidth, img.naturalHeight]));
  if (JSON.stringify(dims) !== JSON.stringify([[1304, 434], [636, 272], [1215, 271]])) throw new Error(`bad initial dimensions: ${JSON.stringify(dims)}`);
  const refs = await page.locator('a[href],img[src]').evaluateAll(els => els.map(el => el.href || el.src));
  for (const ref of refs) {
    if (ref.startsWith('file:')) {
      const u = new URL(ref); const target = fileURLToPath(u);
      if (!fs.existsSync(target)) throw new Error(`missing local reference: ${ref}`);
    }
  }
  for (const bg of [128, 0, 255]) {
    await page.click(`[data-bg="${bg}"]`);
    await page.locator('img').evaluateAll(imgs => Promise.all(imgs.map(img => img.decode())));
    const state = await page.locator('#state').textContent();
    if (!state.includes(bg === 255 ? '白底' : bg === 128 ? '中灰' : '黑底')) throw new Error(`bad state: ${state}`);
    const srcs = await page.locator('.strip img').evaluateAll(imgs => imgs.map(img => img.getAttribute('src')));
    if (!srcs.every(src => src.endsWith(`-${bg}.png`))) throw new Error(`bad switched sources: ${srcs}`);
  }
  await page.setViewportSize({width: 375, height: 800});
  if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)) throw new Error('portable page has horizontal overflow');
  if (errors.length) throw new Error(`browser errors: ${errors.join('; ')}`);
  console.log(JSON.stringify({status: 'passed', zip: zipPath, bytes: fs.statSync(zipPath).size, sha256: sha, files: listed.length, images: 9, refs: refs.length, backgrounds: 3, errors}, null, 2));
} finally {
  await browser.close();
  fs.rmSync(temp, {recursive: true, force: true});
}
