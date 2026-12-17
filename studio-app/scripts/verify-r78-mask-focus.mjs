// node studio-app/scripts/verify-r78-mask-focus.mjs [expected-entry.js]
// Read-only dist snapshot, headless Edge and the browser test fixture. JSON on stdout only.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import path from 'node:path';

const frontend = path.resolve(import.meta.dirname, '../frontend');
const staticDir = path.resolve(frontend, '../.run/r43-reliability-7ea3378d-d771-4803-9a51-92b008778f14/source/backend/src/main/resources/static');
const require = createRequire(path.join(frontend, 'package.json'));
const { chromium, expect } = require('@playwright/test');
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const origin = 'https://mask-focus.invalid';
const report = {
  status: 'failed', startedAt: new Date().toISOString(), mode: 'studio',
  script: { path: 'scripts/' + path.basename(import.meta.filename), sha256: sha256(readFileSync(import.meta.filename)) },
  dist: {}, headless: true, api: 'mockBackend', cases: [], errors: [],
};
const assets = new Map();
function snapshot(name) {
  const body = readFileSync(path.join(staticDir, name));
  report.dist[name] = sha256(body);
  assets.set('/' + name, body);
  return body;
}

// Node 22 strips TS types. Resolve the fixture's extensionless recipe import only
// while loading it. No dev server, build, generated test bundle or Playwright runner.
async function loadFixture() {
  const hook = registerHooks({ resolve(id, context, next) {
    return next(id === '../../src/domain/recipe' ? id + '.ts' : id, context);
  } });
  try { return (await import('../frontend/tests/browser/backend.fixture.ts')).mockBackend; }
  finally { hook.deregister(); }
}

async function openStudio(page, mockBackend) {
  const loaded = new Set();
  page.on('pageerror', e => report.errors.push(e.message));
  page.setDefaultTimeout(6000);
  await page.context().route('**/*', route => {
    const url = new URL(route.request().url());
    const key = url.pathname === '/' ? '/index.html' : url.pathname;
    if (url.origin !== origin || !assets.has(key)) {
      report.errors.push('Blocked request: ' + url.href);
      return route.abort();
    }
    loaded.add(key);
    const contentType = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }[path.extname(key)];
    return route.fulfill({ body: assets.get(key), contentType: contentType + '; charset=utf-8' });
  });
  const backend = await mockBackend(page);
  await page.route(origin + '/api/v1/projects/project/{albums,background-sources}', route =>
    route.fulfill({ json: { data: { items: [] } } }));
  await page.goto(origin + '/#/studio/project?photoId=p1');
  await expect(page.locator('.result-pane img')).toBeVisible();
  assert.deepEqual(loaded, new Set(assets.keys()), 'Page must load the hashed HTML, JS and CSS');
  await page.getByRole('button', { name: '蒙版与图层', exact: true }).click();
  return backend;
}

const settle = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
const draft = page => page.evaluate(() => {
  const stores = document.querySelector('#app').__vue_app__.config.globalProperties.$pinia._s;
  const editor = stores.get('editor'), doc = editor.active;
  return {
    recipe: JSON.stringify(doc.draft), stored: localStorage.getItem('tart:draft:p1'),
    hash: doc.hash, dirty: doc.dirty, generation: doc.generation, basis: doc.basisId,
    previewReady: !doc.previewState && !doc.previewError && doc.ticket?.draftHash === doc.hash,
    selected: stores.get('masks').selectedId, undo: editor.canUndoDraft, redo: editor.canRedoDraft,
  };
});

// Measure the rendered SVG or non-transparent brush pixels, independently of
// the production bounds/viewport functions. All screen distances are CSS px.
async function overlayBox(frame, kind) {
  return frame.evaluate((el, kind) => {
    if (kind !== 'BRUSH') {
      const selector = kind === 'RADIAL' ? '.mask-shape > rect[mask]' : '.polygon-fill';
      const fill = el.querySelector(selector);
      if (!fill?.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return null;
      const shape = kind === 'RADIAL' ? el.querySelector('.mask-shape > g > ellipse') : fill;
      const { x, y, width, height } = shape.getBoundingClientRect();
      return { x, y, width, height };
    }
    const canvas = el.querySelector('[data-testid="brush-overlay"]');
    const { width: w, height: h } = canvas, rect = canvas.getBoundingClientRect();
    const pixels = canvas.getContext('2d').getImageData(0, 0, w, h).data;
    let left = w, top = h, right = 0, bottom = 0;
    for (let i = 0; i < w * h; ++i) {
      if (!pixels[i * 4 + 3]) continue;
      const x = i % w, y = Math.floor(i / w);
      left = Math.min(left, x); right = Math.max(right, x + 1);
      top = Math.min(top, y); bottom = Math.max(bottom, y + 1);
    }
    if (!right || !canvas.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return null;
    return { x: rect.x + rect.width * left / w, y: rect.y + rect.height * top / h,
      width: rect.width * (right - left) / w, height: rect.height * (bottom - top) / h };
  }, kind);
}
const centerError = (box, stage) => Math.hypot(box.x + box.width / 2 - stage.x - stage.width / 2,
  box.y + box.height / 2 - stage.y - stage.height / 2);
const inside = (box, stage) => box.x >= stage.x && box.y >= stage.y &&
  box.x + box.width <= stage.x + stage.width && box.y + box.height <= stage.y + stage.height;
const round = n => Number(n.toFixed(2));

async function verify(page, result, backend) {
  const { kind } = result;
  const tools = page.getByTestId('canvas-mask-tools'), frame = page.getByTestId('mask-image-frame');
  const stage = page.locator('.canvas-stage'), locate = tools.getByTestId('locate-mask');
  const toggle = tools.getByRole('checkbox', { name: '显示橙色叠加', exact: true });
  const fit = page.getByRole('button', { name: '适应', exact: true });
  const zoom = async () => Number(await page.getByLabel('预览缩放百分比').inputValue());
  const add = { RADIAL: '添加椭圆蒙版', BRUSH: '添加画笔蒙版', POLYGON: '添加智能套索选区' }[kind];
  await page.getByRole('button', { name: add, exact: true }).click();
  await expect(frame).toBeVisible();
  await expect(locate).toHaveText('定位蒙版');
  if (kind === 'RADIAL') await tools.getByRole('button', { name: '重画范围' }).click();
  if (kind === 'POLYGON') {
    await expect(locate).toBeDisabled();
    await page.getByLabel('套索吸附强度数值', { exact: true }).fill('0');
  }
  await settle(page);
  const image = await frame.boundingBox();
  const point = (x, y) => [image.x + x * image.width, image.y + y * image.height];
  if (kind === 'POLYGON') {
    for (const [x, y] of [[.65, .68], [.79, .68], [.79, .78], [.65, .78]]) await page.mouse.click(...point(x, y));
    await stage.focus();
    await page.keyboard.press('Enter');
  } else {
    const brush = kind === 'BRUSH';
    await page.mouse.move(...(brush ? point(.20, .65) : point(.68, .20)));
    await page.mouse.down();
    await page.mouse.move(...(brush ? point(.30, .71) : point(.80, .28)), { steps: 8 });
    await page.mouse.up();
  }
  await expect(locate).toBeEnabled();
  await expect.poll(async () => {
    const d = await draft(page), saved = JSON.parse(d.stored), mask = saved?.recipe.localAdjustments[0]?.mask;
    return d.previewReady && d.dirty && d.undo && saved?.draftHash === d.hash && JSON.stringify(saved.recipe) === d.recipe &&
      mask?.kind === kind && (kind === 'RADIAL' ? mask.x1 > .6 && mask.y2 < .32 :
        kind === 'BRUSH' ? mask.strokes.length === 1 : mask.points.length >= 3);
  }, { message: 'Wait for the drawn selection and persisted draft to agree' }).toBe(true);
  await settle(page);
  // Drawing may supersede an earlier preview. After the final draft preview
  // settles, hiding, locating and fitting must cause no writes, even previews.
  const writeCount = backend.writes.length;
  const before = await draft(page), full = await frame.boundingBox(), area = await stage.boundingBox();
  const initial = await overlayBox(frame, kind);
  assert.ok(inside(full, area) && centerError(full, area) < 2, 'Initial image must fit');
  assert.ok(initial && centerError(initial, area) > 80 && initial.width < full.width * .3 &&
    initial.height < full.height * .2, 'Expected a small, off-centre mask');
  result.fitPercent = await zoom();
  result.beforeErrorPx = round(centerError(initial, area));
  await expect(toggle).toBeChecked();
  await toggle.uncheck();
  await expect.poll(() => overlayBox(frame, kind)).toBeNull();
  assert.deepEqual(await draft(page), before, 'Hiding overlay changed draft');
  await locate.click();
  await expect(toggle).toBeChecked();
  await expect.poll(() => overlayBox(frame, kind)).not.toBeNull();
  await settle(page);
  const focused = await overlayBox(frame, kind), view = await stage.boundingBox();
  const scale = (await frame.boundingBox()).width / full.width;
  result.focusPercent = await zoom();
  result.magnification = round(scale);
  result.centerErrorPx = round(centerError(focused, view));
  result.overlayRestored = true;
  assert.ok(scale > 2 && result.focusPercent > result.fitPercent * 2 && focused.width > initial.width * 2,
    'Locate must enlarge the image and the selection');
  assert.ok(inside(focused, view) && result.centerErrorPx < (kind === 'BRUSH' ? 10 : 2), 'Mask not centred or clipped');
  assert.deepEqual(await draft(page), before, 'Locate changed draft');
  async function checkFit() {
    await settle(page);
    const restored = await frame.boundingBox();
    assert.ok(inside(restored, await stage.boundingBox()), 'Fit clipped the image');
    for (const key of ['x', 'y', 'width', 'height']) assert.ok(Math.abs(full[key] - restored[key]) < 1, `Fit ${key}`);
    assert.equal(await zoom(), result.fitPercent);
    assert.deepEqual(await draft(page), before, 'Fit changed draft');
  }
  await fit.click();
  await checkFit();
  result.fitButton = true;
  await locate.click();
  await expect(stage).toBeFocused();
  await expect.poll(zoom).toBe(result.focusPercent);
  await page.keyboard.press('0');
  await checkFit();
  result.fitKey = true;
  result.viewWrites = backend.writes.slice(writeCount).map(w => w.path);
  assert.deepEqual(result.viewWrites, [], 'Unexpected writes during viewport operations');
  result.draftUnchanged = true;
  result.draftHash = before.hash;
}

let browser;
try {
  process.chdir(frontend); // mockBackend reads PNG fixtures relative to frontend/.
  const html = snapshot('index.html').toString('utf8');
  for (const [, name] of html.matchAll(/(?:src|href)="\.\/(assets\/[\w.-]+\.(?:js|css))"/g)) snapshot(name);
  report.entry = Object.keys(report.dist).find(name => name.endsWith('.js'));
  assert.ok(report.entry && Object.keys(report.dist).some(name => name.endsWith('.css')), 'Missing dist entry or CSS');
  if (process.argv[2]) assert.equal(path.basename(report.entry), process.argv[2], 'Unexpected dist entry');
  const mockBackend = await loadFixture();
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  report.browser = browser.version();
  for (const kind of ['RADIAL', 'BRUSH', 'POLYGON']) {
    const result = { kind, status: 'failed' };
    report.cases.push(result);
    const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, serviceWorkers: 'block' });
    try {
      const backend = await openStudio(page, mockBackend);
      await verify(page, result, backend);
      for (const { path } of backend.writes) {
        if (/^\/photos\/p1\/(draft-)?previews$/.test(path)) continue;
        const job = backend.jobs[path.match(/^\/jobs\/([^/]+)\/cancel$/)?.[1]];
        assert.ok(job?.type === 'PREVIEW' && job.photoId === 'p1', `Unexpected write: ${path}`);
      }
      result.status = 'passed';
    } catch (e) {
      report.errors.push(`${kind}: ${e.stack}`);
    } finally { await page.close(); }
  }
  for (const [name, hash] of Object.entries(report.dist)) {
    assert.equal(sha256(readFileSync(path.join(staticDir, name))), hash, `${name} changed during test`);
  }
  assert.equal(sha256(readFileSync(import.meta.filename)), report.script.sha256, 'Script changed during test');
  if (!report.errors.length) report.status = 'passed';
} catch (e) {
  report.errors.push(e.stack);
} finally {
  await browser?.close();
  report.finishedAt = new Date().toISOString();
  console.log(JSON.stringify(report, null, 2));
  if (report.status !== 'passed') process.exitCode = 1;
}
