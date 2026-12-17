// Offline, independently reviewable R59 evidence gate. No builds, services or tests are run.
// node scripts/select-r59-web-build.mjs --build=<report> --workflow=<report>
//   --hair=<report> --brush=<Playwright results.json> --worker=<existing receipt> [--check-only|--select]
// Default: audit only. Only --select copies a JAR and atomically replaces the runtime pointer.
// Missing config hashes in build.frontendInputs are a gate failure, never inferred from today's files.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

const project = fs.realpathSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'));
const protectedDirs = ['data', 'backend/target', 'frontend/dist'];
const pointerName = 'releases/current-web-build.json';
const evidenceName = 'verification/R59-EVIDENCE.json';
const own = (v, k) => Object.hasOwn(v, k);
const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const assert = (ok, message) => { if (!ok) throw new Error(message); };
const nonempty = v => typeof v === 'string' && v.trim().length > 0;
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const sorted = v => Object.fromEntries(Object.entries(v).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
const rel = p => path.relative(project, p).replaceAll('\\', '/');
const bytecode = p => p.split('/').includes('__pycache__') || /\.py[co]$/i.test(p);

function local(name) {
  assert(nonempty(name) && !name.includes('\0'), 'Missing or invalid local path');
  const file = path.resolve(project, name), relative = path.relative(project, file);
  assert(relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative), `Path outside project: ${name}`);
  let cursor = project;
  for (const part of relative.split(path.sep)) {
    assert(!part.includes(':'), `Unsupported path: ${name}`);
    cursor = path.join(cursor, part);
    try {
      const stat = fs.lstatSync(cursor);
      assert(!stat.isSymbolicLink() && (stat.isFile() || stat.isDirectory()), `Linked or special path: ${name}`);
    } catch (e) { if (e.code !== 'ENOENT') throw e; }
  }
  return file;
}
function bytes(name) {
  const p = local(name);
  assert(fs.statSync(p).isFile(), `Not a file: ${name}`);
  return fs.readFileSync(p);
}
function hash(name) { return sha(bytes(name)); }
function digest(value, label) {
  assert(typeof value === 'string' && /^[a-f\d]{64}$/i.test(value), `${label}: missing SHA-256`);
  return value.toLowerCase();
}
function manifest(value, label) {
  assert(object(value), `${label}: missing file/hash map`);
  const result = {};
  for (const [name, h] of Object.entries(value)) {
    const key = rel(local(name));
    assert(!own(result, key), `${label}: duplicate path ${key}`);
    result[key] = digest(h, `${label}.${key}`);
  }
  return sorted(result);
}
function same(actual, expected, label) {
  const added = Object.keys(actual).filter(k => !own(expected, k));
  const missing = Object.keys(expected).filter(k => !own(actual, k));
  const changed = Object.keys(actual).filter(k => own(expected, k) && actual[k] !== expected[k]);
  assert(!added.length && !missing.length && !changed.length,
    `${label}: file set/hash mismatch ${JSON.stringify({added, missing, changed})}`);
}
function snapshot(name, include = () => true) {
  // Never discover receipts by traversing .run, even through a caller-supplied path.
  const start = local(name);
  assert(!rel(start).split('/').includes('.run'), 'Recursive .run traversal is prohibited');
  const result = {exists: fs.existsSync(start), directories: [], files: {}};
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, {withFileTypes: true}).sort((a, b) => a.name.localeCompare(b.name))) {
      const file = local(path.join(dir, entry.name)), key = rel(file);
      if (entry.isDirectory()) {
        if (entry.name === '__pycache__' && !include(key + '/example.pyc')) continue;
        result.directories.push(key); walk(file);
      } else {
        assert(entry.isFile(), `Non-regular entry: ${key}`);
        if (include(key)) result.files[key] = hash(file);
      }
    }
  }
  if (result.exists) { assert(fs.statSync(start).isDirectory(), `Not a directory: ${name}`); walk(start); }
  result.files = sorted(result.files); result.directories.sort(); return result;
}
function frontendInventory() {
  const files = {...snapshot('frontend/src').files, ...snapshot('frontend/public').files};
  assert(Object.keys(files).some(p => p.startsWith('frontend/src/')), 'Empty frontend/src');
  // All direct config/lock/environment inputs, plus nested config directories. Documentation is not a build input.
  for (const entry of fs.readdirSync(local('frontend'), {withFileTypes: true})) {
    const name = entry.name, key = 'frontend/' + name;
    if (entry.isDirectory() && ['config', 'configs'].includes(name)) Object.assign(files, snapshot(key).files);
    else if (/^(?:package(?:-lock)?\.json|npm-shrinkwrap\.json|(?:pnpm-lock|yarn\.lock|bun\.lockb?)(?:\.yaml)?|index\.html|tsconfig.*\.json|.*\.config\.[^.]+|\.env(?:\..*)?|\.npmrc)$/.test(name)) files[key] = hash(key);
  }
  for (const key of ['frontend/package.json', 'frontend/index.html', 'frontend/tsconfig.json']) assert(own(files, key), `Missing frontend config: ${key}`);
  assert(Object.keys(files).some(p => /^frontend\/vite\.config\./.test(p)), 'Missing Vite config');
  return sorted(files);
}
function workerInventory() {
  const runtime = snapshot('worker/studio_worker', p => !bytecode(p)).files;
  Object.assign(runtime, snapshot('worker/models').files);
  for (const entry of fs.readdirSync(local('worker'), {withFileTypes: true})) {
    if (/^requirements.*\.txt$/.test(entry.name)) runtime['worker/' + entry.name] = hash('worker/' + entry.name);
  }
  const tests = snapshot('worker/tests', p => p.endsWith('.py') && !bytecode(p)).files;
  assert(Object.keys(runtime).some(p => p.startsWith('worker/studio_worker/')) &&
    Object.keys(runtime).some(p => /^worker\/requirements.*\.txt$/.test(p)) && Object.keys(tests).length, 'Incomplete worker inventory');
  return {runtime: sorted(runtime), tests};
}
function noErrors(value, label) {
  for (const key of ['error', 'errors', 'cleanupError', 'cleanupErrors', 'browserCleanupError', 'serviceError', 'pageErrors']) {
    if (!own(value, key)) continue;
    const v = value[key];
    assert(v == null || v === '' || v === 0 || (Array.isArray(v) && v.length === 0), `${label}.${key}: failure evidence`);
  }
}
function passed(value, label, checks = false) {
  assert(object(value) && value.status === 'passed', `${label}: status must be passed`);
  noErrors(value, label);
  if (checks || own(value, 'checks')) {
    assert(Array.isArray(value.checks) && value.checks.length > 0, `${label}: missing checks`);
    const names = new Set();
    for (const c of value.checks) {
      assert(object(c) && nonempty(c.name) && c.passed === true && !names.has(c.name), `${label}: every check must pass and have a unique name`);
      noErrors(c, label + '.check'); names.add(c.name);
    }
  }
}
function totals(value, label) {
  assert(object(value) && Number.isSafeInteger(value.tests) && value.tests > 0 &&
    ['failures', 'errors', 'skipped'].every(k => value[k] === 0), `${label}: all tests must pass without failures/errors/skips`);
}
function lifecycle(value, label) {
  assert(Array.isArray(value.lifecycle) && value.lifecycle.length > 0 && Array.isArray(value.identities) && value.identities.length > 0,
    `${label}: missing lifecycle/identities`);
  const active = new Map(), stopped = new Set(), seenGenerations = new Set();
  let previousTime = -Infinity, starts = 0;
  for (const event of value.lifecycle) {
    const at = Date.parse(event.at);
    assert(Number.isFinite(at) && at >= previousTime && Number.isSafeInteger(event.generation) && event.generation > 0, `${label}: invalid lifecycle order/generation`);
    previousTime = at;
    if (event.event === 'started') {
      assert(['backend', 'worker'].includes(event.role) && Number.isSafeInteger(event.pid) && event.pid > 0 && !seenGenerations.has(event.generation), `${label}: invalid service start`);
      const list = active.get(event.generation) || [];
      assert(!list.some(x => x.role === event.role || x.pid === event.pid), `${label}: duplicate service start`);
      assert(value.identities.some(i => i.pid === event.pid), `${label}: service start missing process identity`);
      list.push(event); active.set(event.generation, list); starts++;
    } else {
      assert(event.event === 'stopped' && active.has(event.generation) && Array.isArray(event.stopped) &&
        Array.isArray(event.remaining) && event.remaining.length === 0, `${label}: missing/failed service cleanup`);
      const list = active.get(event.generation);
      assert(list.some(x => x.role === 'backend') && list.some(x => x.role === 'worker') && list.every(x => event.stopped.includes(x.pid)), `${label}: cleanup does not cover started services`);
      for (const pid of event.stopped) { assert(Number.isSafeInteger(pid) && pid > 0, `${label}: invalid stopped PID`); stopped.add(pid); }
      active.delete(event.generation); seenGenerations.add(event.generation);
    }
  }
  assert(starts > 0 && active.size === 0 && value.lifecycle.at(-1).event === 'stopped', `${label}: lifecycle not closed`);
  for (const i of value.identities) assert(Number.isSafeInteger(i.pid) && Number.isFinite(i.created) && i.created > 0 &&
    Array.isArray(i.command) && i.command.length > 0 && stopped.has(i.pid), `${label}: identity lacks cleanup evidence`);
  return {generations: seenGenerations.size, identities: value.identities.length, remaining: [],
    kind: 'recorded-service-cleanup', liveProcessOrPortProbe: false};
}
function workerJUnit(xml) {
  // Parse the pytest JUnit structure without executing XML, processes or external entities.
  // Counts alone cannot certify full discovery: test classnames must cover every test module.
  assert(!/<!DOCTYPE|<!ENTITY|<!\[CDATA\[/i.test(xml), 'Worker XML: unsupported declarations');
  const text = xml.replace(/^\uFEFF/, '').replace(/<\?xml\s[^?]*\?>/g, '').replace(/<!--[\s\S]*?-->/g, '');
  const tokens = [...text.matchAll(/<([^<>]+)>/g)], stack = [], suites = [], cases = [];
  let end = 0, roots = 0;
  for (const token of tokens) {
    const content = text.slice(end, token.index);
    assert(!/[<>]/.test(content) && (content.trim() === '' || ['system-out','system-err','property'].includes(stack.at(-1))), 'Worker XML: malformed text');
    end = token.index + token[0].length;
    const raw = token[1];
    if (raw.startsWith('/')) {
      assert(/^\/[\w-]+\s*$/.test(raw) && stack.pop() === raw.slice(1).trim(), 'Worker XML: mismatched closing tag');
      continue;
    }
    const match = raw.match(/^([\w-]+)([\s\S]*?)(\/?)$/);
    assert(match, 'Worker XML: malformed tag');
    const [, name, attributes, selfClosing] = match, attrs = {}, attrPattern = /\s+([\w:.-]+)\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/gy;
    let offset = 0, attr;
    while ((attr = attrPattern.exec(attributes)) !== null) {
      assert(!own(attrs, attr[1]), 'Worker XML: duplicate attribute');
      attrs[attr[1]] = attr[2] ?? attr[3]; offset = attrPattern.lastIndex;
    }
    assert(attributes.slice(offset).trim() === '', 'Worker XML: invalid attributes');
    const parent = stack.at(-1);
    const allowed = {testsuites:[undefined], testsuite:['testsuites'], testcase:['testsuite'], properties:['testsuite','testcase'], property:['properties'], 'system-out':['testsuite','testcase'], 'system-err':['testsuite','testcase']};
    assert(own(allowed, name) && allowed[name].includes(parent), 'Worker XML: failed/skipped or unsupported test structure: ' + name);
    if (!parent) roots++;
    if (name === 'testsuite') {
      const counts = {};
      for (const key of ['tests','failures','errors','skipped']) {
        assert(/^\d+$/.test(attrs[key] ?? ''), 'Worker XML: missing suite ' + key);
        counts[key] = Number(attrs[key]);
        assert(Number.isSafeInteger(counts[key]), 'Worker XML: invalid suite ' + key);
      }
      totals(counts, 'Worker XML suite'); suites.push(counts);
    }
    if (name === 'testcase') {
      assert(nonempty(attrs.classname) && nonempty(attrs.name), 'Worker XML: missing testcase identity');
      cases.push({classname:attrs.classname, name:attrs.name});
    }
    if (!selfClosing) stack.push(name);
  }
  assert(stack.length === 0 && roots === 1 && text.slice(end).trim() === '' && suites.length === 1, 'Worker XML: expected one complete pytest suite');
  assert(cases.length === suites[0].tests && new Set(cases.map(c => JSON.stringify([c.classname,c.name]))).size === cases.length,
    'Worker XML: testcase count/identity differs');
  return {counts:suites[0], cases};
}

function brushResults(value) {
  noErrors(value, 'brush');
  const stats = value.stats;
  assert(object(stats) && Number.isSafeInteger(stats.expected) && stats.expected > 0 &&
    ['unexpected', 'flaky', 'skipped'].every(k => stats[k] === 0), 'brush: expected only passed Playwright results');
  let count = 0;
  const modes = new Set();
  function walk(suites) {
    assert(Array.isArray(suites), 'brush: missing Playwright suites');
    for (const suite of suites) {
      assert(object(suite) && Array.isArray(suite.specs), 'brush: malformed suite');
      for (const spec of suite.specs) {
        assert(spec.ok === true && Array.isArray(spec.tests) && spec.tests.length > 0, 'brush: failing/empty spec');
        for (const t of spec.tests) {
          assert(t.expectedStatus === 'passed' && t.status === 'expected' && Array.isArray(t.results) && t.results.length > 0, 'brush: skipped/flaky/expected-failure test');
          for (const r of t.results) { assert(r.status === 'passed', 'brush: non-passed attempt'); noErrors(r, 'brush.result'); }
          count++;
        }
        if (path.basename(spec.file || suite.file || '') === 'r59-brush-path.spec.ts') {
          for (const mode of ['studio', 'creative']) if (new RegExp('\\b' + mode + ':').test(spec.title)) modes.add(mode);
        }
      }
      if (suite.suites) walk(suite.suites);
    }
  }
  walk(value.suites);
  assert(count === stats.expected && modes.size === 2, 'brush: counts disagree or studio/creative brush coverage missing');
  return {tests: count, kind: 'Playwright-Vite-mocked-HTTP', jarTest: false,
    historicalSourceIdentity: 'not recorded by native Playwright JSON; not claimed', stats};
}
function options(args) {
  const result = {select: false}, seen = new Set();
  for (const arg of args) {
    const m = /^--(build|workflow|hair|brush|worker)=(.+)$/.exec(arg);
    const key = m?.[1] || arg.slice(2);
    assert(!seen.has(key), `Duplicate option: ${arg}`); seen.add(key);
    if (m) result[key] = m[2];
    else { assert(arg === '--select' || arg === '--check-only', `Unknown option: ${arg}`); if (arg === '--select') result.select = true; }
  }
  assert(!(seen.has('select') && seen.has('check-only')), '--select and --check-only are mutually exclusive');
  for (const key of ['build', 'workflow', 'hair', 'brush', 'worker']) assert(nonempty(result[key]), `Missing --${key}=<report>`);
  return result;
}
function atomicJson(name, value) {
  atomicBytes(name, Buffer.from(JSON.stringify(value, null, 2) + '\n'));
}
function atomicBytes(name, data) {
  const target = local(name), temp = local(name + '.' + randomUUID() + '.tmp');
  fs.mkdirSync(path.dirname(target), {recursive: true});
  let fd;
  try {
    fd = fs.openSync(temp, 'wx'); fs.writeFileSync(fd, data); fs.fsyncSync(fd); fs.closeSync(fd); fd = undefined;
    local(name); fs.renameSync(temp, target);
  } finally { if (fd !== undefined) fs.closeSync(fd); if (fs.existsSync(temp)) fs.unlinkSync(temp); }
}

function main(args) {
  const opt = options(args);
  const run = '.run/r59-delivery-audit-' + randomUUID(), output = run + '/report.json';
  fs.mkdirSync(local(run), {recursive: true});
  const report = {status: 'running', mode: opt.select ? 'select' : 'check-only', startedAt: new Date().toISOString(), runDir: run,
    scope: 'R59 offline receipt audit; no stage completion or image-quality acceptance claim', selected: false,
    inputs: {}, references: {}, checks: [], limits: ['No tests rerun', 'No live process/port probe',
      'Brush Playwright JSON does not record historical source hashes or a JAR identity', 'Hair quality acceptance remains separate from workflow passage']};
  const refs = new Map(), sourceFiles = {};
  let lock, before, pointerBytes, originalPointerBytes, selectedBytes, previousBuild, releasesBefore, workerTreeBefore, backendBefore, frontendTestsBefore;
  function remember(name, label, expected) {
    const p = rel(local(name)), h = hash(p);
    if (expected !== undefined) assert(h === digest(expected, label), `${label}: hash mismatch ${p}`);
    if (refs.has(p)) assert(refs.get(p) === h, `${label}: referenced file changed ${p}`);
    refs.set(p, h); report.references[p] = h; return {file: p, sha256: h};
  }
  function read(name, label) {
    const ref = remember(name, label), data = bytes(ref.file);
    assert(sha(data) === ref.sha256, `${label}: receipt changed while reading`);
    return {...ref, value: JSON.parse(data.toString('utf8').replace(/^\uFEFF/, ''))};
  }
  function bindMap(value, label) {
    const map = manifest(value, label);
    for (const [p, h] of Object.entries(map)) remember(p, label, h);
    return map;
  }
  function check(name, fn) {
    try { const result = fn(); report.checks.push({name, passed: true, result}); }
    catch (e) { report.checks.push({name, passed: false, error: e.message}); }
  }
  function guardPointer() {
    const current = fs.existsSync(local(pointerName)) ? bytes(pointerName) : null;
    assert(pointerBytes === null ? current === null : current?.equals(pointerBytes), 'Runtime pointer changed concurrently');
  }
  function protectedState() { return Object.fromEntries(protectedDirs.map(d => [d, snapshot(d)])); }
  function verifyCurrent() {
    for (const [p, h] of refs) assert(hash(p) === h, `Referenced input changed: ${p}`);
    same(frontendInventory(), report.frontendInputs, 'Current frontend');
    const worker = workerInventory(); same(worker.runtime, report.worker.runtimeFileHashes, 'Current worker runtime');
    same(worker.tests, report.worker.testFileHashes, 'Current worker tests');
    assert(isDeepStrictEqual(protectedState(), before), 'Official directories changed during audit');
    for (const [p, h] of Object.entries(releasesBefore)) assert(hash(p) === h, `Previous release changed: ${p}`);
    if (previousBuild) assert(hash(previousBuild.jar) === previousBuild.sha256, 'Previous selected JAR changed');
    same(snapshot('backend/src').files, backendBefore, 'Current backend source');
    same(snapshot('frontend/tests', p => !bytecode(p)).files, frontendTestsBefore, 'Current frontend tests');
    assert(isDeepStrictEqual(snapshot('worker/studio_worker'), workerTreeBefore), 'Worker source/bytecode tree changed during audit');
    guardPointer();
  }
  function saveSnapshot() {
    const entries = {};
    for (const [p, h] of Object.entries(sourceFiles)) {
      const data = bytes(p); assert(sha(data) === h, `Source changed before snapshot: ${p}`);
      const target = run + '/source/' + p;
      fs.mkdirSync(path.dirname(local(target)), {recursive: true}); fs.writeFileSync(local(target), data, {flag: 'wx'});
      entries[p] = {file: target, sha256: h};
    }
    const file = run + '/source-snapshot.json'; atomicJson(file, entries);
    report.sourceSnapshot = {file, sha256: hash(file), files: entries};
    for (const v of Object.values(entries)) remember(v.file, 'source snapshot', v.sha256);
    remember(file, 'source snapshot manifest', report.sourceSnapshot.sha256);
  }
  function save() {
    atomicJson(output, report);
    atomicJson(evidenceName, {...report, auditReport: {file: output, sha256: hash(output)}});
  }
  try {
    lock = fs.openSync(local('.run/r59-selector.lock'), 'wx');
    fs.writeFileSync(lock, JSON.stringify({pid: process.pid, runDir: run, mode: report.mode}));
    // Bind every supplied report before validation; even a failed audit records its exact inputs.
    const inputs = {}, loadingErrors = [];
    for (const name of ['build', 'workflow', 'hair', 'brush', 'worker']) {
      try {
        const ref = remember(opt[name], name); report.inputs[name] = ref;
        inputs[name] = read(ref.file, name);
        const copy = run + '/receipts/' + name + '.json';
        fs.mkdirSync(path.dirname(local(copy)), {recursive: true});
        fs.writeFileSync(local(copy), bytes(ref.file), {flag: 'wx'});
        report.inputs[name].snapshot = remember(copy, name + ' receipt snapshot', ref.sha256).file;
      } catch (e) { loadingErrors.push(`${name}: ${e.message}`); }
    }
    assert(!loadingErrors.length, loadingErrors.join('\n'));
    before = protectedState(); report.protectedBefore = before;
    pointerBytes = fs.existsSync(local(pointerName)) ? bytes(pointerName) : null;
    originalPointerBytes = pointerBytes;
    workerTreeBefore = snapshot('worker/studio_worker');
    report.previousPointer = pointerBytes === null ? null : {file: pointerName, sha256: sha(pointerBytes)};
    releasesBefore = snapshot('releases').files; delete releasesBefore[pointerName];
    if (pointerBytes) {
      previousBuild = JSON.parse(pointerBytes.toString('utf8'));
      assert(previousBuild.version === 1 && previousBuild.databaseVersion === 4 && hash(previousBuild.jar) === digest(previousBuild.sha256, 'previous JAR'), 'Invalid previous runtime selection');
      report.previousBuild = previousBuild;
    }
    const build = inputs.build.value;
    report.frontendInputs = frontendInventory(); Object.assign(sourceFiles, report.frontendInputs);
    const worker = workerInventory(); Object.assign(sourceFiles, worker.runtime, worker.tests);
    for (const name of ['scripts/select-r59-web-build.mjs', 'scripts/verify-r59-alpha-inspection-ui.mjs', 'scripts/verify-r59-hair-repair-ui.mjs']) {
      if (fs.existsSync(local(name))) sourceFiles[name] = hash(name);
    }
    backendBefore = snapshot('backend/src').files;
    frontendTestsBefore = snapshot('frontend/tests', p => !bytecode(p)).files;
    Object.assign(sourceFiles, frontendTestsBefore, backendBefore);
    saveSnapshot();
    check('build passed and candidate JAR identity', () => {
      passed(build, 'build');
      assert(build.exitStatus === 0 && build.frontendInputsUnchanged === true && build.sourceCopyUnchanged === true, 'build: exit/source stability evidence missing');
      assert(object(build.webJar), 'build: missing webJar');
      report.webJar = remember(build.webJar.path, 'build.webJar', digest(build.webJar.sha256, 'build.webJar.sha256'));
      assert(object(build.inputs) && Object.keys(build.inputs).length > 0, 'build: missing frozen inputs');
      bindMap(build.inputs, 'build frozen inputs');
      return report.webJar;
    });
    check('current frontend source, public files and config match build.frontendInputs', () => {
      same(report.frontendInputs, manifest(build.frontendInputs, 'build.frontendInputs'), 'build.frontendInputs (including current config)');
      return {files: Object.keys(report.frontendInputs).length};
    });
    check('official directories match build receipt', () => {
      assert(build.protectedBuildsUnchanged === true && build.officialDataUnchanged === true, 'build: protected directory evidence missing');
      for (const d of protectedDirs) {
        const recorded = d === 'data' ? build.officialDataBefore : build.protectedBefore?.[d];
        same(before[d].files, manifest(recorded, `build.${d}`), `Current ${d}`);
        if (build.protectedAfter?.[d]) same(before[d].files, manifest(build.protectedAfter[d], `build.after.${d}`), `After ${d}`);
      }
      return {matched: true};
    });
    check('worker inherited only with exact current runtime and tests', () => {
      const r = inputs.worker.value; passed(r, 'worker'); totals(r, 'worker');
      assert(r.exitCode === 0 && r.runtimeFilesUnchanged === true && r.testFilesUnchanged === true, 'worker: missing stability/exit evidence');
      same(worker.runtime, manifest(r.runtimeFileHashes, 'worker.runtimeFileHashes'), 'Worker runtime');
      same(worker.tests, manifest(r.testFileHashes, 'worker.testFileHashes'), 'Worker tests');
      const evidence = bindMap(r.evidenceHashes, 'worker.evidenceHashes');
      const log = rel(local(path.join(r.runDir, 'tests.log'))), xml = rel(local(path.join(r.runDir, 'tests.xml')));
      assert(own(evidence, log) && own(evidence, xml), 'worker: missing hashed log/XML');
      const parsed = workerJUnit(bytes(xml).toString('utf8'));
      for (const k of ['tests', 'failures', 'errors', 'skipped']) assert(parsed.counts[k] === r[k], 'worker: XML totals disagree');
      const modules = Object.keys(worker.tests).filter(p => /(?:^|\/)(?:test_[^/]*|[^/]*_test)\.py$/.test(p));
      assert(modules.length > 0, 'worker: no discoverable test modules');
      for (const name of modules) {
        const module = name.slice('worker/'.length, -3).replaceAll('/', '.');
        assert(parsed.cases.some(c => c.classname === module || c.classname.startsWith(module + '.')), 'worker: XML omits test module ' + module);
      }
      const summary = bytes(log).toString('utf8').replace(/\u001b\[[0-9;]*m/g, '').trim().split(/\r?\n/).at(-1).replace(/^=+\s*|\s*=+$/g, '');
      assert(new RegExp('^' + r.tests + ' passed(?:, \\d+ warnings?)? in \\d+(?:\\.\\d+)?s(?: \\([^\\r\\n]*\\))?$').test(summary), 'worker: log does not confirm complete passage');
      report.worker = {kind: 'inherited-exact-inputs-not-rerun', receipt: report.inputs.worker, tests: r.tests,
        runtimeFileHashes: worker.runtime, testFileHashes: worker.tests, evidence};
      return {tests: r.tests, currentInputsMatched: true, rerun: false};
    });
    for (const name of ['workflow', 'hair']) check(`${name}: all checks, build identity and recorded cleanup`, () => {
      const r = inputs[name].value; passed(r, name, true);
      assert(object(r.build) && rel(local(r.build.report)) === inputs.build.file &&
        digest(r.build.sha256, name + '.build') === inputs.build.sha256, `${name}: different build receipt`);
      assert(report.webJar && digest(r.build.jarSha256, name + '.jar') === report.webJar.sha256, `${name}: different JAR hash`);
      remember(r.build.jar, name + '.jar', report.webJar.sha256);
      for (const d of protectedDirs) assert(r.protectedUnchanged?.[d] === true, `${name}: ${d} preservation not confirmed`);
      assert(r.workerSourcesUnchanged === true && r.workerBytecodeUnchanged === true, `${name}: worker changed`);
      same(snapshot('worker/studio_worker', p => !bytecode(p)).files, manifest(r.workerSources, name + '.workerSources'), name + ' worker sources');
      const caches = snapshot('worker/studio_worker', bytecode).files;
      same(caches, manifest(r.workerBytecodeBefore, name + '.workerBytecodeBefore'), name + ' bytecode before');
      same(caches, manifest(r.workerBytecodeAfter, name + '.workerBytecodeAfter'), name + ' bytecode after');
      if (name === 'hair') {
        assert(r.productSourcesUnchanged === true, 'hair: missing product source stability');
        const product = {...snapshot('frontend/src').files, ...snapshot('backend/src').files};
        same(product, manifest(r.productInputs, 'hair.productInputs'), 'Hair current product sources');
        bindMap(r.productInputs, 'hair product inputs');
      }
      // Native verifier output supplies these file/hash references; no invented scenario/schema requirement.
      for (const field of ['inputs', 'screenshots']) {
        assert(Array.isArray(r[field]) && r[field].length > 0, `${name}: missing ${field}`);
        for (const ref of r[field]) remember(ref.file, name + '.' + field, digest(ref.sha256, name + '.' + field));
      }
      const runDir = rel(local(r.runDir));
      assert(runDir.startsWith('.run/') && inputs[name].file === runDir + '/report.json', `${name}: report is outside its recorded runDir`);
      remember(runDir + '/runner.mjs', name + ' frozen verifier');
      const cleanup = lifecycle(r, name);
      report[name] = {checks: r.checks.length, cleanup, scope: r.scope, limits: r.limits || []};
      return report[name];
    });
    check('brush native Playwright results', () => {
      report.brush = brushResults(inputs.brush.value);
      if (inputs.brush.value.config?.configFile) remember(inputs.brush.value.config.configFile, 'brush config');
      return report.brush;
    });
    assert(report.checks.every(c => c.passed), report.checks.filter(c => !c.passed).map(c => `${c.name}: ${c.error}`).join('\n'));
    // Bind inventories and snapshots for every revalidation; original bytes cannot silently drift.
    for (const [p, h] of Object.entries(sourceFiles)) remember(p, 'current source', h);
    verifyCurrent(); report.protectedUnchanged = true;
    if (opt.select) {
      const destination = `releases/r59-web/${report.webJar.sha256}/studio-backend-0.1.0.jar`;
      report.target = {file: destination, sha256: report.webJar.sha256, copied: false};
      verifyCurrent();
      if (fs.existsSync(local(destination))) assert(hash(destination) === report.webJar.sha256, 'Existing release differs; refusing overwrite');
      else {
        fs.mkdirSync(path.dirname(local(destination)), {recursive: true});
        fs.copyFileSync(local(report.webJar.file), local(destination), fs.constants.COPYFILE_EXCL); report.target.copied = true;
      }
      assert(hash(destination) === report.webJar.sha256, 'Release copy hash mismatch');
      verifyCurrent();
      const selected = {version: 1, databaseVersion: 4, jar: destination, sha256: report.webJar.sha256,
        selectedAt: new Date().toISOString(), sourceReceipt: output};
      report.status = 'ready-to-select'; report.selectionCandidate = selected; save();
      verifyCurrent();
      selectedBytes = Buffer.from(JSON.stringify(selected, null, 2) + '\n');
      atomicJson(pointerName, selected);
      assert(bytes(pointerName).equals(selectedBytes), 'Selected pointer changed unexpectedly');
      report.selected = true; report.selectedBuild = selected;
      pointerBytes = selectedBytes; verifyCurrent();
    }
    report.status = 'passed'; report.finishedAt = new Date().toISOString(); save();
    console.log(JSON.stringify({status: report.status, mode: report.mode, selected: report.selected, report: output, evidence: evidenceName}));
  } catch (e) {
    report.status = 'failed'; report.error = e.stack || String(e); report.finishedAt = new Date().toISOString();
    // Roll back only our own pointer. Never overwrite a concurrently selected pointer or delete old packages.
    if (selectedBytes) {
      try {
        assert(fs.existsSync(local(pointerName)) && bytes(pointerName).equals(selectedBytes), 'Cannot roll back a pointer owned by another writer');
        if (originalPointerBytes !== null) atomicBytes(pointerName, originalPointerBytes); else fs.unlinkSync(local(pointerName));
        report.selected = false; report.rollback = 'restored previous selection';
      } catch (error) { report.rollbackError = error.message; }
    }
    if (before) {
      try { report.protectedUnchanged = isDeepStrictEqual(protectedState(), before); }
      catch (error) { report.protectionError = error.message; }
    }
    // Do not overwrite the shared evidence of the lock owner if acquisition failed.
    try { if (lock !== undefined) save(); else atomicJson(output, report); }
    catch (error) { console.error('Unable to save audit: ' + error.message); }
    console.error(JSON.stringify({status: 'failed', report: output, selected: report.selected, error: e.message})); process.exitCode = 1;
  } finally {
    if (lock !== undefined) { fs.closeSync(lock); fs.unlinkSync(local('.run/r59-selector.lock')); }
  }
}
try { main(process.argv.slice(2)); }
catch (error) { console.error(error.message); process.exitCode = 1; }
