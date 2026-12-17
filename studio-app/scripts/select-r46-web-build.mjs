// Usage (paths are relative to studio-app, or absolute inside it):
// node scripts/select-r46-web-build.mjs <full-web/report.json> <r44-http/report.json> <r45-keyboard-ui/report.json> <r46-hints-ui/report.json> <worker-full/report.json>
// Offline receipt gate only: never build, run tests, start processes or probe ports.
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { root } from './environment.mjs';
import { resolveRuntimeBuild, selectWebBuild } from './runtime-build.mjs';

const project = fs.realpathSync(root);
const protectedDirs = ['data', 'backend/target', 'frontend/dist'];
const workerDir = 'worker/studio_worker';
const pointerName = 'releases/current-web-build.json';
const usage = 'node scripts/select-r46-web-build.mjs <full-web/report.json> <r44-http/report.json> <r45-keyboard-ui/report.json> <r46-hints-ui/report.json> <worker-full/report.json>';
const own = (value, key) => Object.hasOwn(value, key);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const requireThat = (condition, message) => { if (!condition) throw new Error(message); };
const relative = file => path.relative(project, file).replaceAll('\\', '/');
const sorted = value => Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
const digestBytes = bytes => createHash('sha256').update(bytes).digest('hex');
const digestObject = value => digestBytes(JSON.stringify(sorted(value)));
const isBytecode = name => name.split('/').includes('__pycache__') || /\.py[co]$/i.test(name);


// Exact names and result shapes emitted by verify-r45-selection-keyboard-ui.mjs.
// A legacy U check cannot stand in for keyboard evidence by changing its id.
const keyboardChecks = {
  K01: {name:'K01 Tab reaches labelled whole-mask handle and one-pixel movement has one undo',
    valid:r => Number.isFinite(r.dx) && r.dx > 0 && r.dx <= 1 && r.displayPixelStep === 1 && r.allContoursAligned === true && r.oneUndo === true},
  K02: {name:'K02 focused interior vertex uses one-pixel arrows and ten-pixel Shift arrows',
    valid:r => Number.isSafeInteger(r.vertex) && r.vertex >= 0 && Array.isArray(r.pixelSteps) && r.pixelSteps.length === 2 &&
      r.pixelSteps[0] === 1 && r.pixelSteps[1] === 10 && r.exteriorUnchanged === true},
  K03: {name:'K03 invalid interior-vertex crossing is announced without a history entry',
    valid:r => Number.isSafeInteger(r.acceptedBeforeRejection) && r.acceptedBeforeRejection > 0 && r.acceptedBeforeRejection < 50 &&
      r.repeatedInvalidUnchanged === true && r.invalidAddsNoHistory === true},
  K04: {name:'K04 whole-mask boundary clamp does not add no-op undo entries',
    valid:r => Number.isSafeInteger(r.clampedAt) && r.clampedAt > 0 && r.clampedAt < 120 && r.noOpAddsNoHistory === true},
  K05: {name:'K05 modified and composing arrows cannot move masks or switch photos',
    valid:r => r.guardedArrowVariants === 4 && r.inputIsolated === true}
};


// Exact names/result shapes emitted by verify-r46-object-hints-ui.mjs.
const nonempty = value => typeof value === 'string' && value.trim().length > 0;
const vector2 = value => Array.isArray(value) && value.length === 2 && value.every(Number.isFinite);
const exactFields = (value, fields) => object(value) && Object.keys(value).length === fields.length && fields.every(key => own(value, key));
const normalizedNumber = (value, min, max) => Number.isFinite(value) && value >= min && value <= max;
const exportResult = value => object(value) && nonempty(value.file) && /^[a-f\d]{64}$/.test(value.sha256) && nonempty(value.revisionId);
function validPixelComparison(value) {
  // Pixel/metadata facts come from the headless runner; bind both file hashes below.
  const hashes = ['beforeFileSha256', 'afterFileSha256', 'rgbaSha256Before', 'rgbaSha256After'];
  return object(value) && hashes.every(key => typeof value[key] === 'string' && /^[a-f\d]{64}$/i.test(value[key])) &&
    value.width === 1200 && value.height === 900 && value.changedPixels === 0 && value.maxChannelDifference === 0 &&
    value.rgbaSha256Before.toLowerCase() === value.rgbaSha256After.toLowerCase() &&
    Number.isSafeInteger(value.iccBytesBefore) && value.iccBytesBefore > 36 && value.iccBytesAfter === value.iccBytesBefore &&
    Array.isArray(value.iccDifferingOffsets) && value.iccDifferingOffsets.every(offset => Number.isSafeInteger(offset) && offset >= 24 && offset <= 35) &&
    new Set(value.iccDifferingOffsets).size === value.iccDifferingOffsets.length &&
    value.iccEqualIgnoringCreationTime === true && value.nonIccMetadataEqual === true;
}
const hintChecks = {
  U01: {name:'U01 UI imports real image and closes a rough four-point selection',
    valid:r => ['photoId', 'projectId', 'savedRevision'].every(key => nonempty(r[key]))},
  H01: {name:'H01 visible foreground marker and radius align with source; Escape retains hints without draft writes',
    valid:r => r.noDraftWrite === true && object(r.geometry) && vector2(r.geometry.center) &&
      Math.abs(r.geometry.center[0] - 620/1200) < .001 && Math.abs(r.geometry.center[1] - 310/900) < .001 &&
      vector2(r.geometry.offset) && r.geometry.offset.every(value => Math.abs(value) < .2) &&
      Number.isFinite(r.geometry.radius) && Math.abs(r.geometry.radius - 9) < .2},
  H02: {name:'H02 conflicting real hints fail explicitly and retain markers and original draft',
    valid:r => nonempty(r.jobId) && r.errorCode === 'INVALID_OBJECT_HINTS' && r.retainedHints === true},
  H03: {name:'H03 pointer drag and Space pan cannot create accidental hints',
    valid:r => r.noAccidentalHints === true && vector2(r.pan) && r.pan.some(value => Math.abs(value) > 5)},
  H04: {name:'H04 real v3 applies a hole-preserving result once with undo and redo',
    valid:r => r.oneUndo === true && r.transientHintsCleared === true && object(r.coverage) &&
      r.coverage.hole === false && r.coverage.ring === true && validHintRequest(r.selectionRequest)},
  H05: {name:'H05 clear and mode switch discard transient hints while sharing the exact result draft',
    valid:r => r.sharedDraft === true && r.transientHintsCleared === true && r.creativeProfessionalControlsHidden === true},
  U06: {name:'U06 save and reload retain both contours and UI PNG export completes',
    valid:r => nonempty(r.savedRevision) && exportResult(r.exported) && r.savedRevision === r.exported.revisionId && r.reloadedContours === true},
  H06: {name:'H06 backend restart preserves polygon v2 and produces pixel-identical export',
    valid:r => nonempty(r.savedRevision) && exportResult(r.exported) && r.savedRevision === r.exported.revisionId && r.identicalPixels === true && validPixelComparison(r.comparison)},
  U07: {name:'U07 professional canvas stays usable in three desktop sizes without page errors',
    valid:r => Array.isArray(r.layouts) && r.layouts.length === 3 && [[1024,768],[1440,900],[1920,1080]].every(([width,height], i) => {
      const layout = r.layouts[i];
      return object(layout) && layout.width === width && layout.height === height &&
        Number.isFinite(layout.scrollWidth) && layout.scrollWidth > 0 && layout.scrollWidth <= width + 1 &&
        object(layout.canvas) && Number.isFinite(layout.canvas.width) && layout.canvas.width >= 280 &&
        Number.isFinite(layout.canvas.height) && layout.canvas.height >= 120;
    })}
};
function validHintRequest(value) {
  return exactFields(value, ['analysisVersion', 'points', 'hints']) && value.analysisVersion === 'grabcut-object-v3' &&
    Array.isArray(value.points) && value.points.length === 4 && value.points.every(point => vector2(point) && point.every(n => normalizedNumber(n, 0, 1))) &&
    Array.isArray(value.hints) && value.hints.length === 2 && value.hints.every((hint, index) =>
      exactFields(hint, ['kind', 'x', 'y', 'radius']) && hint.kind === ['foreground', 'background'][index] &&
      normalizedNumber(hint.x, 0, 1) && normalizedNumber(hint.y, 0, 1) && normalizedNumber(hint.radius, .001, .05));
}

// Reject traversal, junctions/symlinks and non-regular inputs/outputs, including parents.
function localPath(name) {
  requireThat(typeof name === 'string' && name.length > 0 && !name.includes('\0'), 'Expected a nonempty project path');
  const file = path.resolve(project, name.replaceAll('\\', '/'));
  const diff = path.relative(project, file);
  requireThat(diff !== '..' && !diff.startsWith('..' + path.sep) && !path.isAbsolute(diff), `Path leaves project: ${name}`);
  let cursor = project;
  for (const part of diff.split(path.sep).filter(Boolean)) {
    requireThat(!part.includes(':'), `Unsupported path component: ${name}`);
    cursor = path.join(cursor, part);
    let stat;
    try { stat = fs.lstatSync(cursor); } catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    requireThat(!stat.isSymbolicLink() && (stat.isDirectory() || stat.isFile()), `Linked or special path rejected: ${cursor}`);
  }
  return file;
}
function fileHash(name) {
  const file = localPath(name);
  requireThat(fs.statSync(file).isFile(), `Not a regular file: ${name}`);
  const hash = createHash('sha256'), buffer = Buffer.allocUnsafe(1024 * 1024);
  const fd = fs.openSync(file, 'r');
  try {
    let count;
    while ((count = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) hash.update(buffer.subarray(0, count));
  } finally { fs.closeSync(fd); }
  return hash.digest('hex');
}
function hashValue(value, label) {
  if (object(value)) {
    const choices = ['sha256', 'hash'].filter(key => own(value, key));
    requireThat(choices.length > 0, `${label}: missing SHA-256`);
    const hashes = choices.map(key => hashValue(value[key], `${label}.${key}`));
    requireThat(hashes.every(hash => hash === hashes[0]), `${label}: conflicting hash fields`);
    return hashes[0];
  }
  requireThat(typeof value === 'string' && /^[a-f\d]{64}$/i.test(value), `${label}: expected a SHA-256 hex digest`);
  return value.toLowerCase();
}
function manifest(value, label, base = '') {
  requireThat(object(value) || Array.isArray(value), `${label}: missing file/hash manifest`);
  const entries = Array.isArray(value) ? value.map(row => {
    requireThat(object(row), `${label}: invalid manifest row`);
    return [row.path ?? row.file, row];
  }) : Object.entries(value);
  const result = {};
  for (const [name, expected] of entries) {
    requireThat(typeof name === 'string' && name.length > 0, `${label}: missing file path`);
    const normalized = path.posix.normalize(name.replaceAll('\\', '/'));
    const candidate = base && !path.isAbsolute(normalized) && !normalized.startsWith(base + '/')
      ? path.join(base, normalized) : normalized;
    const key = relative(localPath(candidate));
    if (base) requireThat(key.startsWith(base + '/'), `${label}: entry outside ${base}: ${name}`);
    requireThat(!own(result, key), `${label}: duplicate path ${key}`);
    result[key] = hashValue(expected, `${label}[${name}]`);
  }
  return sorted(result);
}
function sameManifest(actual, expected, label) {
  const added = Object.keys(actual).filter(key => !own(expected, key));
  const missing = Object.keys(expected).filter(key => !own(actual, key));
  const changed = Object.keys(expected).filter(key => own(actual, key) && actual[key] !== expected[key]);
  requireThat(!added.length && !missing.length && !changed.length,
    `${label}: file set/content changed ${JSON.stringify({added:added.slice(0, 8), missing:missing.slice(0, 8), changed:changed.slice(0, 8)})}`);
}
function snapshot(name) {
  const directory = localPath(name), files = {}, directories = [];
  const exists = fs.existsSync(directory);
  function walk(dir) {
    requireThat(fs.statSync(dir).isDirectory(), `Not a directory: ${dir}`);
    for (const entry of fs.readdirSync(dir, {withFileTypes:true}).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
      const file = localPath(path.join(dir, entry.name));
      if (entry.isDirectory()) { directories.push(relative(file)); walk(file); }
      else { requireThat(entry.isFile(), `Non-regular tree entry: ${file}`); files[relative(file)] = fileHash(file); }
    }
  }
  if (exists) walk(directory);
  return {exists, directories:directories.sort(), files:sorted(files)};
}
function currentFiles(dirs) {
  return sorted(Object.assign({}, ...dirs.map(dir => snapshot(dir).files)));
}
function allTrue(value, label) {
  if (value === true) return;
  requireThat(object(value) && Object.keys(value).length > 0, `${label}: missing affirmative evidence`);
  for (const [key, flag] of Object.entries(value)) requireThat(flag === true, `${label}.${key} must be true`);
}
function passed(report, label, expectedChecks) {
  requireThat(object(report) && report.status === 'passed', `${label}: status must be passed`);
  for (const field of ['error', 'cleanupError', 'browserCleanupError', 'cleanupErrors', 'pageErrors']) {
    const value = report[field];
    requireThat(value == null || value === '' || (Array.isArray(value) && value.length === 0), `${label}.${field}: failure evidence present`);
  }
  if (expectedChecks !== undefined || own(report, 'checks')) {
    requireThat(Array.isArray(report.checks) && report.checks.length > 0, `${label}: missing checks`);
    if (expectedChecks !== undefined) requireThat(report.checks.length === expectedChecks, `${label}: requires exactly ${expectedChecks}/${expectedChecks} checks`);
    const names = new Set();
    for (const [index, check] of report.checks.entries()) {
      requireThat(object(check) && (check.passed === true || check.status === 'passed') &&
        (!own(check, 'passed') || check.passed === true) && (!own(check, 'status') || check.status === 'passed') &&
        check.skipped !== true && !check.error, `${label}: check ${index + 1} did not pass`);
      const name = check.id ?? check.name;
      requireThat(typeof name === 'string' && name.trim() && !names.has(name), `${label}: missing/duplicate check name at ${index + 1}`);
      names.add(name);
    }
  }
}
function totals(value, label) {
  requireThat(object(value) && Number.isSafeInteger(value.tests) && value.tests > 0, `${label}: no passing tests`);
  for (const field of ['failures', 'errors', 'skipped']) requireThat(value[field] === 0, `${label}.${field} must be zero`);
}

function main(args) {
  if (args.length === 1 && args[0] === '--help') { console.log(usage); return; }
  requireThat(args.length === 5 && args.every(arg => !arg.startsWith('--')), `Usage: ${usage}`);
  const run = localPath('.run/r46-web-release-' + randomUUID());
  fs.mkdirSync(run, {recursive:true});
  const output = path.join(run, 'report.json');
  const report = {
    version:1, status:'running', startedAt:new Date().toISOString(), runDir:relative(run),
    scope:'R46 offline web release selection: full-web, R44 HTTP 8/8, R45 keyboard UI 12/12, R46 hints UI 9/9 and full Worker tests',
    arguments:args, checks:[], references:[], selectionAttempted:false, selected:false,
    limits:[
      'Receipts are trusted local execution records, not signed attestations; no tests or services are run here.',
      'Port release and headless execution are checked from receipts only; no live port/process/browser inspection.',
      'RGBA/ICC/metadata comparison is runner evidence bound to both hashed PNG files; the selector does not decode images independently.',
      'Source comparison follows verify-r43-reliability.mjs and verify-r44-selection-holes-evidence.py: generated POM/static are hashed in the frozen copy, excluded from comparison to live backend sources.',
      'Legacy full-web receipts hash frontend src/public, not frontend configuration, dependencies or test bodies; hashes captured now cannot prove their pre-build state.',
      'JAR bytes are verified against full-web and all three workflow receipts; class/static ZIP entries are not independently reconstructed or re-tested.',
      'Worker runtime/tests and full-suite XML/log evidence are checked; trusted local receipts do not prove photographic quality or independent acceptance.',
      'Before/after hashes and pointer ownership checks detect observed changes; they do not lock out unrelated concurrent writers.'
    ]
  };
  const save = () => fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n');
  const check = (name, result = {}) => report.checks.push({name, passed:true, result});
  const references = new Map();
  let previousBytes, previousBuild, selectedBytes, protectedBefore;
  const pointer = path.join(project, pointerName);
  function remember(name, kind, expected) {
    const file = localPath(name), actual = fileHash(file);
    if (expected !== undefined) requireThat(actual === hashValue(expected, kind), `${kind}: hash mismatch for ${relative(file)}`);
    const key = relative(file), existing = references.get(key);
    if (existing) {
      requireThat(existing.sha256 === actual, `Referenced file changed: ${key}`);
      if (!existing.roles.includes(kind)) existing.roles.push(kind);
    } else {
      const ref = {path:key, sha256:actual, roles:[kind]}; references.set(key, ref); report.references.push(ref);
    }
    return {file, sha256:actual, path:key};
  }
  function readReceipt(name, kind, expected) {
    const ref = remember(name, kind, expected), bytes = fs.readFileSync(ref.file);
    requireThat(digestBytes(bytes) === ref.sha256, `${kind}: receipt changed while reading`);
    return {...ref, value:JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''))};
  }
  function verifyReferences() {
    for (const ref of references.values()) requireThat(fileHash(ref.path) === ref.sha256, `Referenced file changed: ${ref.path}`);
  }
  function unchangedPointer() {
    const exists = fs.existsSync(localPath(pointer));
    requireThat(previousBytes === null ? !exists : exists && fs.readFileSync(pointer).equals(previousBytes), 'Selected web pointer changed concurrently; selection stopped');
  }
  function preservePreviousJar() {
    if (previousBuild) requireThat(fileHash(previousBuild.jar) === previousBuild.sha256, 'Previously selected JAR changed');
  }
  function protectedState(stage) {
    const after = Object.fromEntries(protectedDirs.map(dir => [dir, snapshot(dir)]));
    const unchanged = Object.fromEntries(protectedDirs.map(dir => [dir, JSON.stringify(after[dir]) === JSON.stringify(protectedBefore[dir])]));
    report.protectedAfter = after;
    report.protectedUnchanged = unchanged;
    report.protectedCheckedAt = stage;
    for (const dir of protectedDirs) requireThat(unchanged[dir], `${dir} changed during release (${stage})`);
  }
  function frozenBackend(build, label) {
    const sourceRoot = relative(localPath(path.join(build.runDir, 'source')));
    const inputs = manifest(build.inputs, `${label}.inputs`);
    requireThat(Object.keys(inputs).length > 0, `${label}: empty frozen inputs`);
    sameManifest(snapshot(sourceRoot).files, inputs, `${label}: frozen source copy`);
    const result = {};
    for (const [file, hash] of Object.entries(inputs)) {
      requireThat(file.startsWith(sourceRoot + '/'), `${label}: input outside frozen source: ${file}`);
      let name = file.slice(sourceRoot.length + 1);
      if (name === 'backend/pom.xml' || name.startsWith('backend/src/main/resources/static/')) continue;
      if (name === 'backend/pom.original.xml') name = 'backend/pom.xml';
      requireThat(!own(result, name), `${label}: duplicate mapped source ${name}`);
      result[name] = hash;
    }
    requireThat(own(inputs, sourceRoot + '/backend/pom.xml') && own(result, 'backend/pom.xml'), `${label}: missing generated/original POM`);
    return sorted(result);
  }
  function verifyBuildSources(build) {
    const backend = frozenBackend(build, 'full-web');
    const liveBackend = currentFiles(['backend/src/main', 'backend/src/test', 'database/migrations', 'contracts/fixtures']);
    for (const key of Object.keys(liveBackend)) if (key.startsWith('backend/src/main/resources/static/')) delete liveBackend[key];
    liveBackend['backend/pom.xml'] = fileHash('backend/pom.xml');
    sameManifest(liveBackend, backend, 'Current backend source/test/migration/fixtures/POM');
    const frontend = manifest(build.frontendInputs, 'full-web.frontendInputs');
    requireThat(Object.keys(frontend).length > 0, 'full-web: empty frontend source manifest');
    sameManifest(currentFiles(['frontend/src', 'frontend/public']), frontend, 'Current frontend src/public');
    return {matched:true, backendFiles:Object.keys(backend).length, frontendFiles:Object.keys(frontend).length,
      backendManifestSha256:digestObject(backend), frontendManifestSha256:digestObject(frontend),
      backend, frontend, frozenCopyMatched:true, generatedPomAndStaticExcludedFromLiveComparison:true};
  }
  function verifyBackendTests(build, label, chain = new Set()) {
    passed(build, label); totals(build.totals, `${label}.totals`);
    requireThat(build.exitStatus === 0, `${label}: unsuccessful build exitStatus`);
    if (build.backendTestEvidence != null) {
      const evidence = build.backendTestEvidence;
      requireThat(evidence.kind === 'inherited-exact-inputs', `${label}: unsupported backend inheritance`);
      const inherited = readReceipt(evidence.report, `${label}: inherited backend receipt`, hashValue(evidence.sha256, `${label}.backendTestEvidence.sha256`));
      requireThat(!chain.has(inherited.path) && chain.size < 16, 'Cyclic or excessive backend receipt inheritance');
      chain.add(inherited.path);
      const backendOnly = input => Object.fromEntries(Object.entries(input).filter(([name]) =>
        name.startsWith('backend/src/') || name.startsWith('database/migrations/') || name === 'backend/pom.xml'));
      sameManifest(backendOnly(frozenBackend(build, label)), backendOnly(frozenBackend(inherited.value, inherited.path)), `${label}: inherited backend inputs`);
      const inheritedTotals = verifyBackendTests(inherited.value, inherited.path, chain);
      requireThat(JSON.stringify(sorted(build.totals)) === JSON.stringify(sorted(inheritedTotals)) &&
        JSON.stringify(sorted(evidence.totals)) === JSON.stringify(sorted(inheritedTotals)), `${label}: inherited totals differ`);
      return inheritedTotals;
    }
    requireThat(Array.isArray(build.suites) && build.suites.length > 0, `${label}: missing backend suites`);
    const sum = {tests:0, failures:0, errors:0, skipped:0}, seen = new Set();
    for (const suite of build.suites) {
      const ref = remember(suite.file, `${label}: backend suite`, hashValue(suite.sha256, `${label}: suite SHA-256`));
      requireThat(!seen.has(ref.path), `${label}: duplicate backend suite`); seen.add(ref.path);
      // Same XML opening-tag/attribute rule as the existing full-web verifier.
      const tag = fs.readFileSync(ref.file, 'utf8').match(/<testsuite\b[^>]*>/)?.[0];
      requireThat(tag, `${label}: invalid JUnit suite ${ref.path}`);
      for (const key of Object.keys(sum)) {
        const raw = tag.match(new RegExp('\\b' + key + '="([^"]*)"'))?.[1];
        requireThat(raw !== undefined && /^\d+$/.test(raw), `${ref.path}: missing JUnit ${key}`);
        const count = Number(raw);
        requireThat(Number.isSafeInteger(count) && suite[key] === count, `${ref.path}: suite ${key} differs`);
        sum[key] += count;
      }
    }
    totals(sum, `${label}: backend suites`);
    sameManifest(sum, build.totals, `${label}: backend totals`);
    return sum;
  }
  function protectedEvidence(value, label) {
    requireThat(object(value), `${label}: protectedUnchanged must name protected directories`);
    allTrue(value, `${label}.protectedUnchanged`);
    const normalized = Object.fromEntries(Object.entries(value).map(([key, flag]) => [relative(localPath(key)), flag]));
    for (const dir of protectedDirs) requireThat(normalized[dir] === true, `${label}: missing protectedUnchanged[${dir}]`);
    return normalized;
  }
  function historicalProtection(receipt, label) {
    if (receipt.protectedBefore !== undefined) {
      requireThat(object(receipt.protectedBefore), `${label}: invalid protectedBefore`);
      for (const [directory, values] of Object.entries(receipt.protectedBefore)) {
        sameManifest(snapshot(directory).files, manifest(values, `${label}.protectedBefore[${directory}]`), `${label}: protected baseline ${directory}`);
      }
    }
    if (receipt.officialDataBefore !== undefined) sameManifest(snapshot('data').files,
      manifest(receipt.officialDataBefore, `${label}.officialDataBefore`), `${label}: official data baseline`);
  }
  function workerEvidence(receipt, label, protection) {
    const candidates = {sources:[], bytecode:[]};
    const add = (kind, field, value) => {
      if (value !== undefined) candidates[kind].push({field, files:manifest(value, `${label}.${field}`, workerDir)});
    };
    for (const field of ['workerSources', 'workerSourcesBefore', 'workerSourceHashes', 'workerSourcesAfter']) add('sources', field, receipt[field]);
    for (const field of ['workerBytecodeBefore', 'workerBytecodeAfter', 'workerBytecode']) add('bytecode', field, receipt[field]);
    for (const field of ['workerBefore', 'workerAfter']) {
      if (receipt[field] !== undefined) {
        requireThat(object(receipt[field]), `${label}.${field}: invalid Worker snapshot`);
        add('sources', `${field}.sources`, receipt[field].sources);
        add('bytecode', `${field}.bytecode`, receipt[field].bytecode);
      }
    }
    const baselines = receipt.protectedBefore && Object.entries(receipt.protectedBefore).filter(([name]) => relative(localPath(name)) === workerDir);
    if (baselines?.length) {
      for (const [name, value] of baselines) {
        const files = manifest(value, `${label}.protectedBefore[${name}]`, workerDir);
        add('sources', `protectedBefore[${name}] excluding bytecode`, Object.fromEntries(Object.entries(files).filter(([file]) => !isBytecode(file))));
        add('bytecode', `protectedBefore[${name}] bytecode`, Object.fromEntries(Object.entries(files).filter(([file]) => isBytecode(file))));
      }
    }
    const actual = snapshot(workerDir).files, result = {};
    for (const kind of ['sources', 'bytecode']) {
      requireThat(candidates[kind].length > 0, `${label}: missing recognizable Worker ${kind} hashes; unchanged flag alone is insufficient`);
      const flag = kind === 'sources' ? 'workerSourcesUnchanged' : 'workerBytecodeUnchanged';
      let flagEvidence = flag;
      if (own(receipt, flag)) requireThat(receipt[flag] === true, `${label}.${flag} must be true`);
      else {
        requireThat(baselines?.length && protection[workerDir] === true, `${label}: missing ${flag} or protected Worker baseline with unchanged=true`);
        flagEvidence = `protectedUnchanged[${workerDir}] + protectedBefore[${workerDir}]`;
      }
      const current = Object.fromEntries(Object.entries(actual).filter(([name]) => isBytecode(name) === (kind === 'bytecode')));
      if (kind === 'sources') requireThat(Object.keys(current).length > 0, `${label}: Worker sources empty`);
      for (const candidate of candidates[kind]) sameManifest(current, candidate.files, `${label}.${candidate.field}`);
      result[kind] = {matched:true, files:Object.keys(current).length, manifestSha256:digestObject(current),
        fields:candidates[kind].map(candidate => candidate.field), unchangedEvidence:flagEvidence};
    }
    return result;
  }

  function verifyHintExports(value) {
    const result = id => value.checks.find(check => check.name.startsWith(id + ' ')).result;
    const saved = result('U06'), restarted = result('H06');
    requireThat(saved.savedRevision === restarted.savedRevision, 'HINT UI: restart revision differs from saved UI export');
    requireThat(restarted.comparison.beforeFileSha256.toLowerCase() === saved.exported.sha256 &&
      restarted.comparison.afterFileSha256.toLowerCase() === restarted.exported.sha256,
      'HINT UI: pixel comparison file hashes do not bind saved/restart exports');
    const runDir = relative(localPath(value.runDir));
    const exports = [saved.exported, restarted.exported].map((item, index) => {
      const name = relative(localPath(item.file));
      requireThat(name.startsWith(runDir + '/') && name.endsWith('.png'), 'HINT UI: export outside hint run or not PNG');
      return remember(name, 'HINT UI: ' + (index ? 'restart' : 'saved') + ' export', item.sha256);
    });
    requireThat(exports[0].path !== exports[1].path, 'HINT UI: restart must have its own export artifact');
    return {...restarted.comparison};
  }
  function workerInventory() {
    // Match verify-r44-worker.py, with recursive discovery to reject newly added nested inputs.
    const runtime = Object.fromEntries(Object.entries(snapshot(workerDir).files).filter(([name]) => name.endsWith('.py') && !isBytecode(name)));
    const workerRoot = localPath('worker');
    for (const entry of fs.readdirSync(workerRoot, {withFileTypes:true})) {
      if (/^requirements.*\.txt$/.test(entry.name)) {
        const name = 'worker/' + entry.name;
        requireThat(entry.isFile(), 'Worker: non-regular requirements file');
        runtime[name] = fileHash(name);
      }
    }
    Object.assign(runtime, snapshot('worker/models').files);
    const tests = Object.fromEntries(Object.entries(snapshot('worker/tests').files).filter(([name]) => name.endsWith('.py') && !isBytecode(name)));
    requireThat(Object.keys(runtime).some(name => name.startsWith(workerDir + '/')) &&
      Object.keys(runtime).some(name => /^worker\/requirements.*\.txt$/.test(name)), 'Worker: incomplete runtime/requirements inventory');
    requireThat(Object.keys(tests).length > 0, 'Worker: empty test inventory');
    return {runtime:sorted(runtime), tests:sorted(tests)};
  }
  function workerJUnit(xml) {
    // Parse the pytest JUnit structure without executing XML, processes or external entities.
    // Counts alone cannot certify full discovery: test classnames must cover every test module.
    requireThat(!/<!DOCTYPE|<!ENTITY|<!\[CDATA\[/i.test(xml), 'Worker XML: unsupported declarations');
    const text = xml.replace(/^\uFEFF/, '').replace(/<\?xml\s[^?]*\?>/g, '').replace(/<!--[\s\S]*?-->/g, '');
    const tokens = [...text.matchAll(/<([^<>]+)>/g)], stack = [], suites = [], cases = [];
    let end = 0, roots = 0;
    for (const token of tokens) {
      const content = text.slice(end, token.index);
      requireThat(!/[<>]/.test(content) && (content.trim() === '' || ['system-out','system-err','property'].includes(stack.at(-1))), 'Worker XML: malformed text');
      end = token.index + token[0].length;
      const raw = token[1];
      if (raw.startsWith('/')) {
        requireThat(/^\/[\w-]+\s*$/.test(raw) && stack.pop() === raw.slice(1).trim(), 'Worker XML: mismatched closing tag');
        continue;
      }
      const match = raw.match(/^([\w-]+)([\s\S]*?)(\/?)$/);
      requireThat(match, 'Worker XML: malformed tag');
      const [, name, attributes, selfClosing] = match, attrs = {}, attrPattern = /\s+([\w:.-]+)\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/gy;
      let offset = 0, attr;
      while ((attr = attrPattern.exec(attributes)) !== null) {
        requireThat(!own(attrs, attr[1]), 'Worker XML: duplicate attribute');
        attrs[attr[1]] = attr[2] ?? attr[3]; offset = attrPattern.lastIndex;
      }
      requireThat(attributes.slice(offset).trim() === '', 'Worker XML: invalid attributes');
      const parent = stack.at(-1);
      const allowed = {testsuites:[undefined], testsuite:['testsuites'], testcase:['testsuite'], properties:['testsuite','testcase'], property:['properties'], 'system-out':['testsuite','testcase'], 'system-err':['testsuite','testcase']};
      requireThat(own(allowed, name) && allowed[name].includes(parent), 'Worker XML: failed/skipped or unsupported test structure: ' + name);
      if (!parent) roots++;
      if (name === 'testsuite') {
        const counts = {};
        for (const key of ['tests','failures','errors','skipped']) {
          requireThat(/^\d+$/.test(attrs[key] ?? ''), 'Worker XML: missing suite ' + key);
          counts[key] = Number(attrs[key]);
          requireThat(Number.isSafeInteger(counts[key]), 'Worker XML: invalid suite ' + key);
        }
        totals(counts, 'Worker XML suite'); suites.push(counts);
      }
      if (name === 'testcase') {
        requireThat(nonempty(attrs.classname) && nonempty(attrs.name), 'Worker XML: missing testcase identity');
        cases.push({classname:attrs.classname, name:attrs.name});
      }
      if (!selfClosing) stack.push(name);
    }
    requireThat(stack.length === 0 && roots === 1 && text.slice(end).trim() === '' && suites.length === 1, 'Worker XML: expected one complete pytest suite');
    requireThat(cases.length === suites[0].tests && new Set(cases.map(c => JSON.stringify([c.classname,c.name]))).size === cases.length,
      'Worker XML: testcase count/identity differs');
    return {counts:suites[0], cases};
  }
  function verifyWorkerFull(ref) {
    const value = ref.value;
    passed(value, 'Worker full'); totals(value, 'Worker full');
    requireThat(value.exitCode === 0 && value.runtimeFilesUnchanged === true && value.testFilesUnchanged === true,
      'Worker full: exitCode/runtimeFilesUnchanged/testFilesUnchanged must confirm success');
    const runDir = relative(localPath(value.runDir));
    requireThat(runDir.startsWith('.run/') && ref.path === runDir + '/report.json', 'Worker full: receipt outside its runDir');
    const current = workerInventory();
    sameManifest(current.runtime, manifest(value.runtimeFileHashes, 'Worker runtimeFileHashes', 'worker'), 'Current Worker runtime/requirements/models');
    sameManifest(current.tests, manifest(value.testFileHashes, 'Worker testFileHashes', 'worker/tests'), 'Current Worker tests');
    const evidence = manifest(value.evidenceHashes, 'Worker evidenceHashes', runDir);
    const log = runDir + '/tests.log', xml = runDir + '/tests.xml';
    requireThat(own(evidence, log) && own(evidence, xml), 'Worker full: missing hashed tests.log/tests.xml');
    for (const [name, hash] of Object.entries(evidence)) remember(name, 'Worker full test evidence', hash);
    const parsed = workerJUnit(fs.readFileSync(localPath(xml), 'utf8'));
    sameManifest(parsed.counts, Object.fromEntries(Object.keys(parsed.counts).map(key => [key, value[key]])), 'Worker full XML totals');
    const modules = Object.keys(current.tests).filter(name => /(?:^|\/)(?:test_[^/]*|[^/]*_test)\.py$/.test(name));
    requireThat(modules.length > 0, 'Worker full: no discoverable test modules');
    const uncovered = modules.filter(name => {
      const module = name.slice('worker/'.length, -3).replaceAll('/', '.');
      return !parsed.cases.some(test => test.classname === module || test.classname.startsWith(module + '.'));
    });
    requireThat(uncovered.length === 0, 'Worker full: XML omits current test modules ' + JSON.stringify(uncovered));
    const logText = fs.readFileSync(localPath(log), 'utf8').replace(/\u001b\[[0-9;]*m/g, '');
    const summary = logText.trim().split(/\r?\n/).at(-1)?.replace(/^=+\s*|\s*=+$/g, '');
    requireThat(new RegExp('^' + value.tests + ' passed(?:, \\d+ warnings?)? in \\d+(?:\\.\\d+)?s(?: \\([^\\r\\n]*\\))?$').test(summary ?? ''),
      'Worker full: log does not confirm all tests passed without skips/deselection');
    return {...parsed.counts, runtimeFiles:Object.keys(current.runtime).length, testFiles:Object.keys(current.tests).length,
      testModules:modules.length, runtimeManifestSha256:digestObject(current.runtime), testManifestSha256:digestObject(current.tests),
      evidence, currentInputsMatched:true};
  }

  function workflow(ref, label, count, fullWeb, jarSha256) {
    const value = ref.value;
    passed(value, label, count);
    if (label === 'HTTP') {
      requireThat(/r44/i.test([ref.path, value.runDir, value.scope].filter(Boolean).join(' ')), 'HTTP: not identifiable as R44');
    } else if (label === 'HINT UI') {
      const runDir = relative(localPath(value.runDir));
      requireThat(/^\.run\/r46-object-hints-ui-[^/]+$/.test(runDir) && ref.path === runDir + '/report.json' &&
        value.scope === 'Real packaged UI: explicit foreground/background hints, transient input, conflict recovery, shared drafts, restart and export',
        'HINT UI: requires an R46 object hints UI receipt');
    } else {
      const runDir = relative(localPath(value.runDir));
      requireThat(/^\.run\/r45-selection-keyboard-ui-[^/]+$/.test(runDir) && ref.path === runDir + '/report.json' &&
        typeof value.scope === 'string' && /\bR45 polygon keyboard\b/i.test(value.scope), 'UI: requires an R45 keyboard UI receipt; R44 UI receipts are not accepted');
    }
    const expectedIds = label === 'HTTP'
      ? Array.from({length:8}, (_, i) => 'H0' + (i + 1))
      : label === 'HINT UI' ? Object.keys(hintChecks)
      : [...Array.from({length:7}, (_, i) => 'U0' + (i + 1)), ...Object.keys(keyboardChecks)];
    const ids = value.checks.map(check => {
      const name = check.name ?? check.id;
      const id = typeof name === 'string' ? name.match(/^([HUK]\d{2})(?:\s|$)/)?.[1] : undefined;
      requireThat(id && expectedIds.includes(id) && (!own(check, 'id') || check.id === id),
        `${label}: invalid or conflicting check identity ${JSON.stringify({id:check.id, name:check.name})}`);
      if (label === 'UI' && own(keyboardChecks, id)) {
        const expected = keyboardChecks[id];
        requireThat(check.name === expected.name, `${label}: ${id} is not the R45 keyboard check`);
        requireThat(object(check.result) && expected.valid(check.result), `${label}: ${id} missing/invalid keyboard result evidence`);
      }
      if (label === 'HINT UI') {
        const expected = hintChecks[id];
        requireThat(check.name === expected.name, `${label}: ${id} is not the R46 hints check`);
        requireThat(object(check.result) && expected.valid(check.result), `${label}: ${id} missing/invalid hint result evidence`);
      }
      return id;
    });
    requireThat(ids.length === expectedIds.length && new Set(ids).size === expectedIds.length && expectedIds.every(id => ids.includes(id)),
      `${label}: requires exactly ${expectedIds.join(', ')} coverage`);
    requireThat(value.portReleased === true, `${label}.portReleased must be true`);
    if (own(value, 'selectedBuildUnchanged')) requireThat(value.selectedBuildUnchanged === true, `${label}: selected build changed during verification`);
    if (label !== 'HTTP') {
      requireThat(value.selectedBuildUnchanged === true, `${label}.selectedBuildUnchanged must be true`);
      const headless = value.headless === true || value.browser?.headless === true || /headless/i.test([value.scope, ...(Array.isArray(value.limits) ? value.limits : [])].join(' '));
      requireThat(headless && value.headless !== false && value.browser?.headless !== false, `${label}: missing/contradictory headless execution declaration`);
    }
    const exportComparison = label === 'HINT UI' ? verifyHintExports(value) : undefined;
    const build = value.build;
    requireThat(object(build), `${label}: missing build binding`);
    const receiptHashes = ['reportSha256', 'sha256'].filter(key => own(build, key));
    requireThat(receiptHashes.length > 0, `${label}: missing full-web receipt hash`);
    requireThat(relative(localPath(build.report)) === fullWeb.path, `${label}: references a different full-web receipt`);
    for (const field of receiptHashes) requireThat(hashValue(build[field], `${label}.build.${field}`) === fullWeb.sha256, `${label}: full-web receipt hash mismatch`);
    const expected = hashValue(build.jarSha256, `${label}.build.jarSha256`);
    requireThat(expected === jarSha256 && fileHash(build.jar) === expected, `${label}: JAR hash mismatch`);
    const protection = protectedEvidence(value.protectedUnchanged, label);
    historicalProtection(value, label);
    const worker = workerEvidence(value, label, protection);
    return {checks:count, passed:count, checkIds:ids, jar:relative(localPath(build.jar)), jarSha256:expected,
      buildReceiptHashFields:receiptHashes, worker, portReleased:true, protectedUnchanged:protection,
      headlessDeclared:label !== 'HTTP' ? true : undefined, exportComparison};
  }
  function rollback() {
    if (!selectedBytes) return;
    const current = localPath(pointer);
    requireThat(fs.existsSync(current) && fs.readFileSync(current).equals(selectedBytes), 'Rollback refused: pointer no longer belongs to this release; inspect report');
    if (previousBytes === null) fs.unlinkSync(current);
    else {
      const restore = path.join(run, 'restore-web-build.json');
      fs.writeFileSync(restore, previousBytes, {flag:'wx'});
      fs.renameSync(restore, current);
    }
    report.selected = false;
    report.rollback = {status:'passed', previousPointerRestored:true};
  }

  try {
    save();
    protectedBefore = Object.fromEntries(protectedDirs.map(dir => [dir, snapshot(dir)]));
    report.protectedBefore = protectedBefore;
    localPath(pointer);
    previousBytes = fs.existsSync(pointer) ? fs.readFileSync(pointer) : null;
    report.previousPointer = {path:pointerName, existed:previousBytes !== null, sha256:previousBytes === null ? null : digestBytes(previousBytes)};
    if (previousBytes !== null) {
      const backup = path.join(run, 'previous-web-build.json');
      fs.writeFileSync(backup, previousBytes, {flag:'wx'});
      report.previousPointer.backup = relative(backup);
      report.previousPointer.manifest = JSON.parse(previousBytes.toString('utf8'));
      previousBuild = resolveRuntimeBuild({projectRoot:project});
      localPath(previousBuild.jar);
      report.previousPointer.resolvedBuild = {jar:relative(previousBuild.jar), sha256:previousBuild.sha256};
    }
    remember('scripts/select-r46-web-build.mjs', 'release selector implementation');
    remember('scripts/runtime-build.mjs', 'runtime selection API');
    remember('scripts/environment.mjs', 'project root implementation');
    const [fullWeb, http, ui, hintsUi, workerFull] = args.map((arg, index) => readReceipt(arg, ['full-web receipt', 'R44 HTTP receipt', 'R45 keyboard UI receipt', 'R46 hints UI receipt', 'full Worker receipt'][index]));
    requireThat(new Set([fullWeb, http, ui, hintsUi, workerFull].map(ref => ref.path)).size === 5, 'Five distinct receipts are required');
    report.inputReports = Object.fromEntries(Object.entries({fullWeb, http, ui, hintsUi, workerFull}).map(([key, ref]) => [key, {path:ref.path, sha256:ref.sha256}]));
    const build = fullWeb.value;
    passed(build, 'full-web');
    for (const field of ['sourceCopyUnchanged', 'frontendInputsUnchanged', 'protectedBuildsUnchanged', 'officialDataUnchanged']) requireThat(build[field] === true, `full-web.${field} must be true`);
    requireThat(object(build.webJar), 'full-web: missing packaged webJar');
    const sourceJar = localPath(build.webJar.path), jarSha256 = hashValue(build.webJar.sha256, 'full-web.webJar.sha256');
    requireThat(fileHash(sourceJar) === jarSha256, 'full-web: candidate JAR hash mismatch');
    report.build = {jar:relative(sourceJar), jarSha256};
    report.sourceMatch = verifyBuildSources(build);
    historicalProtection(build, 'full-web');
    report.backendTests = verifyBackendTests(build, 'full-web');
    const frontendTests = readReceipt(path.join(build.runDir, 'frontend-tests.json'), 'full-web frontend test result');
    const tests = frontendTests.value;
    requireThat(tests.success === true && Number.isSafeInteger(tests.numTotalTests) && tests.numTotalTests > 0 &&
      tests.numPassedTests === tests.numTotalTests && tests.numFailedTests === 0 && tests.numPendingTests === 0 && tests.numTodoTests === 0, 'full-web: frontend tests are not all passed');
    report.frontendTests = {total:tests.numTotalTests, passed:tests.numPassedTests, receipt:frontendTests.path, sha256:frontendTests.sha256};
    check('full-web build, tests and current sources correspond', {backendTests:report.backendTests.tests, frontendTests:tests.numTotalTests});
    report.http = workflow(http, 'HTTP', 8, fullWeb, jarSha256);
    report.ui = workflow(ui, 'UI', 12, fullWeb, jarSha256);
    report.hintsUi = workflow(hintsUi, 'HINT UI', 9, fullWeb, jarSha256);
    report.workerFull = verifyWorkerFull(workerFull);
    check('R44 HTTP 8/8, R45 keyboard UI 12/12 and R46 hints UI 9/9 bind the same JAR and fully tested current Worker', {jarSha256, workerTests:report.workerFull.tests});
    report.workerSourcesUnchanged = true;
    report.workerBytecodeUnchanged = true;
    report.portReleased = {http:true, ui:true, hintsUi:true};
    const destination = localPath(`releases/r46-web/${jarSha256.slice(0, 16)}/studio-backend-0.1.0.jar`);
    report.target = {path:relative(destination), sha256:jarSha256, copied:false, reused:false};
    requireThat(!fs.existsSync(localPath(pointerName + '.tmp')), 'Runtime selection temporary pointer already exists; inspect it before retrying');
    function verifyCurrent(stage) {
      const validation = {stage, passed:false};
      (report.revalidations ??= []).push(validation);
      try {
        verifyReferences();
        report.sourceMatch.matched = false;
        report.sourceMatch = verifyBuildSources(build);
        report.sourceMatch.checkedAt = stage;
        report.workerSourcesUnchanged = false;
        report.workerBytecodeUnchanged = false;
        workerEvidence(http.value, 'HTTP', report.http.protectedUnchanged);
        workerEvidence(ui.value, 'UI', report.ui.protectedUnchanged);
        workerEvidence(hintsUi.value, 'HINT UI', report.hintsUi.protectedUnchanged);
        report.workerFull = verifyWorkerFull(workerFull);
        report.workerSourcesUnchanged = true;
        report.workerBytecodeUnchanged = true;
        for (const name of [sourceJar, report.http.jar, report.ui.jar, report.hintsUi.jar]) requireThat(fileHash(name) === jarSha256, `${stage}: candidate JAR changed`);
        preservePreviousJar();
        protectedState(stage);
        validation.passed = true;
      } catch (error) { validation.error = error.message; throw error; }
    }
    verifyCurrent('before-copy'); unchangedPointer();
    if (fs.existsSync(destination)) {
      requireThat(fileHash(destination) === jarSha256, 'Existing release JAR differs (including possible 16-character prefix collision); refusing overwrite');
      report.target.reused = true;
    } else {
      fs.mkdirSync(localPath(path.dirname(destination)), {recursive:true});
      localPath(destination);
      fs.copyFileSync(sourceJar, destination, fs.constants.COPYFILE_EXCL);
      report.target.copied = true;
    }
    requireThat(fileHash(destination) === jarSha256, 'Release copy hash mismatch');
    check('immutable release JAR hash verified', report.target);
    verifyCurrent('before-select'); unchangedPointer();
    requireThat(fileHash(destination) === jarSha256, 'Release JAR changed before selection');
    report.selectionAttempted = true;
    save();
    unchangedPointer();
    const selected = selectWebBuild(destination, {projectRoot:project, sourceReceipt:relative(output)});
    // runtime-build.mjs serializes exactly this representation; use it to guard rollback ownership.
    selectedBytes = Buffer.from(JSON.stringify(selected, null, 2) + '\n');
    report.selected = true;
    report.selectedBuild = selected;
    report.selectedPointerSha256 = digestBytes(selectedBytes);
    requireThat(selected.sha256 === jarSha256 && selected.jar === relative(destination), 'Selected manifest does not match verified release');
    requireThat(fs.readFileSync(localPath(pointer)).equals(selectedBytes), 'Selected pointer changed unexpectedly');
    const resolved = resolveRuntimeBuild({projectRoot:project});
    requireThat(resolved.sha256 === jarSha256 && relative(resolved.jar) === relative(destination), 'Runtime resolves a different build');
    verifyCurrent('after-select');
    requireThat(fileHash(destination) === jarSha256 && fs.readFileSync(localPath(pointer)).equals(selectedBytes), 'Selected JAR/pointer changed during final checks');
    check('runtime pointer selected; previous JAR and protected files preserved');
    report.status = 'passed';
    report.finishedAt = new Date().toISOString();
    save();
    console.log(JSON.stringify({status:report.status, report:relative(output), jar:report.target.path, sha256:jarSha256, copied:report.target.copied}));
  } catch (error) {
    report.status = 'failed';
    report.error = error.stack || String(error);
    try { rollback(); } catch (rollbackError) { report.rollback = {status:'failed', error:String(rollbackError)}; }
    if (protectedBefore) try { protectedState('failure'); } catch (protectionError) { report.protectionError = String(protectionError); }
    if (previousBytes !== undefined && !selectedBytes) {
      try { unchangedPointer(); report.originalPointerUnchanged = true; }
      catch (pointerError) { report.originalPointerUnchanged = false; report.pointerError = String(pointerError); }
    }
    report.finishedAt = new Date().toISOString();
    try { save(); } catch (saveError) { console.error(`Could not save release failure receipt: ${saveError.message}`); }
    console.error(JSON.stringify({status:'failed', report:relative(output), error:error.message, selected:report.selected, rollback:report.rollback}));
    process.exitCode = 1;
  }
}

try { main(process.argv.slice(2)); }
catch (error) { console.error(error.message); process.exitCode = 1; }
