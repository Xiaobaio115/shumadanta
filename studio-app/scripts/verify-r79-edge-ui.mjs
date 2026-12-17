// node scripts/verify-r79-edge-ui.mjs <report.json from verify-r43-reliability.mjs --full-web>
// --check only verifies the frozen inputs and parses the generated module in memory.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { root } from './environment.mjs';

const frozen = {
  'scripts/verify-r76-hair-repair-ui.mjs': '9b9f4dcd3f51da5aa6e525c1f8e39173e0d73e837864678a1b51b14492c60b30',
  'verification/r74-hair/stroke-plan.json': '97d4e296ea7c681d71d3d89ef5bf4ba42c58e5e1e2711730fc9d694b0f7a74b8',
  'verification/r43-hair-guides/protocol.json': '2732bab1c12c162a522d0140d6da3ce02833e3d31bc469a475ade3aea9f0ec3a',
  'scripts/verify-r58-hair-pixels.py': '244a448ae9d924a25a36885b52221936ece7ed8fecb079918909e3e8225790f0',
  'verification/r34-edge/original-decoded.png': 'a651fa35df696cf6e6c815f9b84edecdf3136c1b76d098ec877452af41d478f6',
};
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const readFile = file => fs.readFileSync(path.resolve(root, file));
const checkOnly = process.argv[2] === '--check';
assert.ok(process.argv.length === 3 && (checkOnly || !process.argv[2].startsWith('-')),
  'Usage: node scripts/verify-r79-edge-ui.mjs <full-web report.json> | --check');
const baseFile = 'scripts/verify-r76-hair-repair-ui.mjs';
const baseBytes = readFile(baseFile);
assert.equal(digest(baseBytes), frozen[baseFile], 'Frozen R76 runner changed');
for (const [file, hash] of Object.entries(frozen)) assert.equal(digest(readFile(file)), hash, file);
assert.equal(JSON.parse(readFile('verification/r74-hair/stroke-plan.json')).operations.length, 8);

// This function is inserted inside the isolated R76 runner, where the real UI helpers live.
async function edgeProbe() {
  await ready();
  const button = page.getByTestId('alpha-probe');
  const readout = page.getByTestId('alpha-probe-readout');
  const stats = page.getByTestId('alpha-probe-stats');
  const box = page.getByTestId('alpha-probe-box');
  const inspection = page.getByTestId('alpha-inspection');
  const overlay = page.getByTestId('alpha-overlay');
  const previousDrafts = await drafts();
  const neutral = async () => {
    assert.deepEqual(await drafts(), previousDrafts, 'Probe changed local draft storage');
    assert.deepEqual(await recipe(), baselineRecipe, 'Probe changed the baseline recipe');
    assert.equal((await read('/photos/' + photoId)).currentRevisionId, savedRevision);
  };
  const painted = async mode => {
    await inspection.selectOption(mode);
    await expect(inspection).toHaveValue(mode);
    await expect(overlay).toHaveAttribute('data-inspection', mode);
    await ready();
    // The probe bar changes fit geometry. Wait through resize and the queued overlay paint.
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())))));
  };
  await expect(button).toBeEnabled();
  await expect(button).toHaveAttribute('aria-pressed', 'false');
  await button.click();
  await expect(button).toHaveAttribute('aria-pressed', 'true');
  await expect(readout).toBeVisible();
  await expect(readout).toContainText('预览');
  await painted('partial');
  await stage.focus();
  const rect = await frame.evaluate(el => el.getBoundingClientRect().toJSON());
  assert.ok(rect && rect.width > 0 && rect.height > 0);
  const at = (u, v) => [Math.round(rect.x + u * rect.width), Math.round(rect.y + v * rect.height)];
  const start = at(.27, .31), end = at(.66, .64);
  const bounds = await stage.boundingBox();
  for (const [x, y] of [start, end]) {
    assert.ok(x > bounds.x && x < bounds.x + bounds.width && y > bounds.y && y < bounds.y + bounds.height,
      'Probe endpoints must be inside the visible image');
  }
  // Independently count cell centres in the painted partial view. The subject is white,
  // background black and partial coverage coloured. These are preview cells, not export pixels.
  const expected = await overlay.evaluate((canvas, {rect, start, end}) => {
    const {width, height} = canvas;
    const data = canvas.getContext('2d').getImageData(0, 0, width, height).data;
    const left = (start[0] - rect.x) / rect.width * width;
    const right = (end[0] - rect.x) / rect.width * width;
    const top = (start[1] - rect.y) / rect.height * height;
    const bottom = (end[1] - rect.y) / rect.height * height;
    let samples = 0, nonzero = 0, partial = 0;
    for (let y = 0; y < height; y++) {
      if (y + .5 < top || y + .5 >= bottom) continue;
      for (let x = 0; x < width; x++) {
        if (x + .5 < left || x + .5 >= right) continue;
        const i = 4 * (y * width + x);
        const r = data[i], g = data[i + 1], b = data[i + 2];
        if (data[i + 3] !== 255) throw new Error('Partial inspection did not paint an opaque diagnostic view');
        samples++;
        if (r || g || b) nonzero++;
        if (r !== g || g !== b) partial++;
      }
    }
    return {samples, nonzero, partial};
  }, {rect, start, end});
  assert.ok(expected.samples > 0 && expected.partial > 0, 'Expected a visible semi-transparent portrait edge');
  const cursor = async ([x, y]) => {
    await page.mouse.move(x, y);
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    const current = await frame.boundingBox();
    for (const prop of ["x","y","width","height"]) assert.equal(current[prop], rect[prop], `Probe changed image ${prop}`);
    const pattern = /预览[\s\S]*?X\s*(\d+)\s+Y\s*(\d+)\s+α\s*(\d+)\s*\/\s*255/;
    await expect(readout).toContainText(pattern);
    const [px, py, alpha] = (await readout.innerText()).match(pattern).slice(1).map(Number);
    assert.equal(px, Math.floor((x - rect.x) / rect.width * 4024));
    assert.equal(py, Math.floor((y - rect.y) / rect.height * 6024));
    assert.ok(alpha >= 0 && alpha <= 255);
    return {x:px, y:py, alpha};
  };
  const readings = [await cursor(start), await cursor(end)];
  await neutral();
  const checkBox = async (a, b) => {
    await expect(box).toBeVisible();
    const actual = await box.boundingBox();
    const wanted = {x:Math.min(a[0], b[0]), y:Math.min(a[1], b[1]),
      width:Math.abs(a[0] - b[0]), height:Math.abs(a[1] - b[1])};
    for (const key of Object.keys(wanted)) {
      assert.ok(Math.abs(actual[key] - wanted[key]) <= 2, JSON.stringify({key, actual, wanted}));
    }
  };
  const readStats = async () => {
    const pattern = /采样\s*(\d+)[\s\S]*?非零\s*(\d+)[\s\S]*?半透明\s*(\d+)/;
    await expect(stats).toBeVisible();
    await expect(stats).toContainText(pattern);
    const [samples, nonzero, partial] = (await stats.innerText()).match(pattern).slice(1).map(Number);
    const counts = {samples, nonzero, partial};
    assert.deepEqual(counts, expected, 'Statistics must match the painted preview');
    return counts;
  };
  const dragBox = async (a, b, cancel = false) => {
    await page.mouse.move(...a);
    await page.mouse.down();
    try {
      await page.mouse.move(...b, {steps:8});
      await checkBox(a, b);
      await expect(stats).toBeHidden();
      if (cancel) {
        await page.keyboard.press('Escape');
        await expect(button).toHaveAttribute('aria-pressed', 'true');
        // Cancelling the in-progress rectangle must reveal the previous committed one.
        await checkBox(start, end);
      }
    } finally {
      await page.mouse.up();
    }
    await checkBox(start, end);
    const result = await readStats();
    await neutral();
    return result;
  };
  const forward = await dragBox(start, end);
  const reverse = await dragBox(end, start);
  assert.deepEqual(reverse, forward);
  await screenshot('r79-partial-reverse');
  const afterCancel = await dragBox(at(.57, .54), at(.43, .43), true);
  assert.deepEqual(afterCancel, reverse);
  await expect(button).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await expect(button).toHaveAttribute('aria-pressed', 'false');
  for (const item of [readout, stats, box]) await expect(item).toBeHidden();
  await painted('overlay');
  await neutral();
  return {inspection:'partial', readings, start, end, expected, forward, reverse, afterCancel,
    escapeCancelledDrag:true, escapeExitedProbe:true, overlayRestored:true, draftUnchanged:true, savedRevision};
}

let runner = baseBytes.toString('utf8');
function replaceOnce(anchor, replacement) {
  assert.equal(runner.split(anchor).length, 2, `Missing or ambiguous R76 anchor: ${anchor}`);
  runner = runner.replace(anchor, () => replacement);
}
replaceOnce("'r76' + '-hair-repair-ui-'", "'r79-edge-ui-'");
replaceOnce('verify-r76-hair-repair-ui.mjs', 'verify-r79-edge-ui.mjs');
replaceOnce('R76 耳后与发冠八笔修边', 'R79 边缘取样与八笔修边');
replaceOnce('Full-size real portrait:', 'R79 partial alpha inspection and two-way preview sampling. Full-size real portrait:');
replaceOnce('Full-size manual hair repair: ', 'R79 edge UI: ');
const anchor = "  await check('H02 head-only pointer gestures";
replaceOnce(anchor, `  await check('E01 partial alpha preview, reverse box, Escape and draft neutrality', ${edgeProbe.toString()});\n${anchor}`);
const provenance = 'report.productInputs=productInputsBefore;';
replaceOnce(provenance, `${provenance}
report.edgeRunner = {file:'scripts/verify-r79-edge-ui.mjs', sha256:hash(path.join(root,'scripts/verify-r79-edge-ui.mjs')),
  generatedSha256:hash(import.meta.filename), frozen:${JSON.stringify(frozen)},
  pointerSha256:hash(path.join(root,'releases/current-web-build.json'))};
assert.equal(plan.operations.length,8);`);
const finish = "  report.finishedAt=new Date().toISOString();write();";
replaceOnce(finish, `  report.edgeInputsUnchanged = Object.entries(report.edgeRunner.frozen).every(([file, expected]) =>
    fs.existsSync(path.join(root,file)) && hash(path.join(root,file)) === expected);
  report.defaultReleaseUnchanged = fs.existsSync(path.join(root,'releases/current-web-build.json')) &&
    hash(path.join(root,'releases/current-web-build.json')) === report.edgeRunner.pointerSha256;
  if (!report.edgeInputsUnchanged || !report.defaultReleaseUnchanged) report.status='failed';
${finish}`);
const creative = "await expect(page.getByTestId('alpha-inspection')).toHaveCount(0);";
replaceOnce(creative, `${creative}await expect(page.getByTestId('alpha-probe')).toHaveCount(0);`);
assert.deepEqual([...runner.matchAll(/await check\('([HE]\d\d) /g)].map(match => match[1]),
  ['H01','E01','H02','H03','H04','H05']);

if (checkOnly) {
  const parsed = spawnSync(process.execPath, ['--input-type=module', '--check'],
    {input:runner, encoding:'utf8', windowsHide:true});
  assert.equal(parsed.status, 0, parsed.stderr || String(parsed.error));
  console.log('Static only: frozen inputs, eight strokes, injection anchors and generated module syntax OK.');
} else {
  const build = JSON.parse(fs.readFileSync(path.resolve(process.argv[2]), 'utf8'));
  assert.ok(build.status === 'passed' && build.webJar?.path && build.frontendInputsUnchanged === true,
    'Pass the successful --full-web build report for the candidate');
  // The candidate intentionally need not match the default release JAR.
  const pointer = 'releases/current-web-build.json';
  const before = digest(readFile(pointer));
  const temp = path.join(root, 'scripts', `.r79-edge-ui-${randomUUID()}.mjs`);
  fs.writeFileSync(temp, runner, {flag:'wx'});
  try {
    assert.equal(digest(readFile(temp)), digest(runner));
    await import(pathToFileURL(temp).href);
  } finally {
    fs.unlinkSync(temp);
    assert.equal(digest(readFile(pointer)), before, 'Default web release pointer changed during verification');
    for (const [file, hash] of Object.entries(frozen)) assert.equal(digest(readFile(file)), hash, file);
  }
}
