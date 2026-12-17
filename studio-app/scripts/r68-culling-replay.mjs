// Replay the fixed real-photo caches through the product domain and in-memory Vue renderer.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync, writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const mode = process.argv[2] ?? '--check';
assert.ok(process.argv.length <= 3 && ['--write', '--check'].includes(mode), 'Use --check or --write');
const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(new URL('../frontend/package.json', import.meta.url));
const sha = b => createHash('sha256').update(b).digest('hex');
function read(file, expected) {
  const data = readFileSync(path.join(root, file));
  if (expected) assert.equal(sha(data), expected, file);
  return data;
}
const evidenceSha256 = 'e2bd6316d9b4b9c75d29ce95feb57e1e070848d1ddfd20f1f33fd0d3d6945349';
const old = JSON.parse(read('verification/r67-culling/evidence.json', evidenceSha256));
for (const [file, hash] of Object.entries(old.files)) read(`verification/r67-culling/${file}`, hash);
const photos = new Map(old.sources.map(s => [s.file, s.sha256]));
for (const s of old.sources) read(s.localPath, s.sha256);
const ts = require('typescript');
const {compileScript, parse} = require('vue/compiler-sfc');
const {h, version: vue} = require('vue');
const {renderToString} = require('vue/server-renderer');
const runtime = {};
require.extensions['.ts'] = require.extensions['.vue'] = (mod, file) => {
  const name = path.relative(root, file).replaceAll('\\', '/');
  const bytes = read(name);
  runtime[name] = sha(bytes);
  let source = bytes.toString('utf8');
  if (name.endsWith('.vue')) {
    const {descriptor, errors} = parse(source, {filename: name});
    assert.deepEqual(errors, []);
    source = compileScript(descriptor, {id:'r68', inlineTemplate:true, templateOptions:{ssr:true}}).content;
  }
  mod._compile(ts.transpileModule(source, {compilerOptions:{module:ts.ModuleKind.CommonJS,
    target:ts.ScriptTarget.ES2022}}).outputText, file);
};
const {reviewFaces, eyeReviewText} = require('./src/domain/culling-faces.ts');
const {rotateReviewGeometry} = require('./tests/culling-roll.fixture.ts');
const panel = require('./src/components/CullingFaceReview.vue').default;
let renderChecks = 0;
async function checkPanel(face) {
  for (const easy of [true, false]) {
    const html = await renderToString(h(panel, {easy, busy:false, item:{photoId:'fixture', analysis:{}},
      state:{status:'ready', faces:[face], message:'', skipped:0, truncated:false}}));
    const text = [...html.matchAll(/<p class="needs-review"[^>]*>([^<]*)<\/p>/g)].map(m => m[1].trim());
    assert.deepEqual(text, face.eyes.map((e, i) => `画面${e.side}眼 · ${eyeReviewText(e, face.expression.eyes[i].hint)}`));
    assert.ok(html.includes(face.caution));
    assert.equal(html.includes('face-review-measurements'), !easy);
    assert.equal(html.includes('旧版定位结果'), !face.expression.available);
    renderChecks++;
  }
}

// Track the same mesh pair across reversals of screen left and right.
function pose(d, id) {
  const face = d.faces.find(f => f.id === id);
  const point = i => [face.mesh[i][0] * d.width, face.mesh[i][1] * d.height];
  const eyes = [[33,133], [362,263]].map(([key, end]) => {
    const [x,y] = point(key), [u,v] = point(end);
    return {key, x:(x+u)/2, y:(y+v)/2, spanPx:Math.hypot(u-x,v-y)};
  }).sort((a,b) => a.x-b.x);
  const [l,r] = eyes, [x,y] = point(1), dx = r.x-l.x, dy = r.y-l.y;
  const gapPx = Math.hypot(dx,dy);
  return {eyes, gapPx, noseProjection:((x-l.x)*dx+(y-l.y)*dy)/(gapPx*gapPx)};
}
function byMesh(d, f) {
  return pose(d, f.id).eyes.map(({key}, i) => ({key, profileRisk:f.eyes[i].profileRisk,
    state:f.eyes[i].state, hint:f.expression.eyes[i].hint, blink:f.expression.eyes[i].blink}))
    .sort((a,b) => a.key-b.key);
}
const degrees = Array.from({length:25}, (_,i) => i*15-180);
const cache = new Map(), inputs = {};
let rotationChecks = 0, detected = 0;
for (const file of ['verification/r31-quality/landmarks.json','verification/r43-culling-signals/fixture.json']) {
  inputs[file] = old.history[file];
  const {samples} = JSON.parse(read(file, inputs[file]));
  for (const {file:name, sourceSha256, metrics:{faceDetection:d}} of samples) {
    assert.ok(!cache.has(name) && photos.has(name));
    assert.equal(sourceSha256, photos.get(name));
    assert.equal(d.sourceSha256, sourceSha256);
    const before = JSON.stringify(d);
    const faces = reviewFaces(d, d);
    cache.set(name, {d, faces});
    detected += faces.length;
    for (const f of faces) await checkPanel(f);
    const legacy = structuredClone(d);
    for (const f of legacy.faces) delete f.expression;
    for (const f of reviewFaces(legacy, legacy)) await checkPanel(f);
    for (const angle of degrees) {
      const rotated = rotateReviewGeometry(d, angle);
      const results = reviewFaces(rotated, rotated);
      assert.equal(results.length, faces.length);
      for (const face of faces) {
        const r = results.find(f => f.id === face.id);
        assert.deepEqual(byMesh(rotated, r), byMesh(d, face), `${name} ${face.id} ${angle}`);
        rotationChecks++;
      }
    }
    assert.equal(JSON.stringify(d), before);
  }
}
assert.deepEqual([cache.size, detected, rotationChecks, renderChecks], [18,21,525,84]);
const counts = {A:{}, B:{}}, risks = [], changedText = [];
const round = n => Number(n.toFixed(4));
const rows = old.rows.map(({id, file, sourceSha256, faceId, eyes}) => {
  const {d, faces} = cache.get(file);
  assert.equal(d.sourceSha256, sourceSha256);
  const f = faces.find(item => item.id === faceId);
  if (faceId === null) assert.equal(faces.length, 0);
  else assert.ok(f?.expression.available);
  const geometry = f && pose(d, faceId);
  const group = counts[id[0]];
  const results = eyes.map((prior, i) => {
    const {position, previous, signal:before, detail} = prior;
    const crop = detail && `../r67-culling/reader/${detail.src}`;
    const hint = f ? f.expression.eyes[i].hint : 'UNDETECTED';
    assert.equal(hint, prior.hint, `${id} ${position}`);
    const key = `${previous}/${hint}`;
    group[key] = (group[key] ?? 0) + 1;
    if (!f) return {position, previous, crop, hint, before, after:null};
    const eye = f.eyes[i];
    assert.equal(f.expression.eyes[i].side, prior.side);
    assert.deepEqual([eye.side, eye.state, eye.ratio], [prior.side, prior.state, prior.ratio]);
    const after = eyeReviewText(eye, hint);
    const tag = id + eye.side;
    if (after !== before) changedText.push(tag);
    if (eye.profileRisk) {
      assert.equal(hint, 'UNCERTAIN');
      assert.equal(eye.ratio, null);
      assert.ok(after.includes('可能遮挡'));
      risks.push(tag);
    }
    if (hint === 'CLOSED' || hint === 'NARROW_SIGNAL') assert.equal(after, before);
    if (hint === 'OPEN_SIGNAL') assert.ok(after.startsWith('睁闭待核实'));
    return {position, previous, crop, hint, before, after, ...eye, spanPx:round(geometry.eyes[i].spanPx)};
  });
  return {id, file, sourceSha256, faceId, noseProjection:geometry ? round(geometry.noseProjection) : null,
    gapPx:geometry ? round(geometry.gapPx) : null, caution:f?.caution ?? null, eyes:results};
});
const eyes = rows.flatMap(r => r.eyes);
assert.equal(new Set(rows.map(r => `${r.file}/${r.faceId}`)).size, 24);
assert.equal(eyes.length, 48);
assert.deepEqual(counts, old.previousBySignal);
assert.deepEqual(risks, ['A05右', 'B01左', 'B06左']);
const summary = {photos:cache.size, targets:rows.length, detected, eyeSlots:eyes.length,
  unchangedHints:eyes.length, strongRetained:eyes.filter(e => e.hint === 'CLOSED').length,
  weakRetained:eyes.filter(e => e.hint === 'NARROW_SIGNAL').length, risks, changedText,
  renderChecks, rotationChecks};
const report = {scope:'R67 cached detections, geometry rotations and Vue SSR only',
  freshInference:false, browserRun:false, humanReviewReceived:false, eyeQualityAccepted:false,
  evidenceSha256, pack:old.pack, inputs, runtime, vue, typescript:ts.version,
  scriptSha256:sha(readFileSync(fileURLToPath(import.meta.url))), summary, degrees,
  previousBySignal:counts, rows};
const output = 'verification/r68-culling/report.json';
const data = JSON.stringify(report, null, 2) + '\n';
assert.doesNotMatch(data, /[a-z]:[\\/]|file:\/\/|\/Users\/|\/home\//i);
if (mode === '--write') writeFileSync(path.join(root, output), data, {flag:'wx'});
assert.equal(sha(read(output)), sha(data), 'R68 report differs from replay');
console.log(JSON.stringify(summary));
