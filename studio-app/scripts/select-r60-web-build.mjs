// Offline R60 bounded patch gate. No builds, services, UI or tests are launched.
// CLI: --build=<full-web report> --workflow=<assistant report> [--browser=<mock JSON>]
// Default --check-only; --select is explicit. Workflow schema adaptation fails closed.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash, randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';

// Testable independently of publishing: compare immediately before rename; never unlink target.
export function atomicReplace(target, data, {expected, io = fs} = {}) {
  const temp = target + '.' + randomUUID() + '.tmp';
  let fd;
  try {
    fd = io.openSync(temp, 'wx'); io.writeFileSync(fd, data); io.fsyncSync(fd);
    io.closeSync(fd); fd = undefined;
    if (expected !== undefined) {
      const current = io.existsSync(target) ? io.readFileSync(target) : null;
      if (expected === null ? current !== null : !current?.equals(expected)) throw new Error('Atomic target changed concurrently');
    }
    io.renameSync(temp, target);
  } finally {
    if (fd !== undefined) io.closeSync(fd);
    if (io.existsSync(temp)) io.unlinkSync(temp);
  }
}

// Native schema verified against scripts/verify-r60-assistant-error-ui.mjs.
// Keep all scenario/evidence adaptation here; never accept an aggregate passed count.
export function adaptAssistantWorkflow(r) {
  const require = (ok, message) => { if (!ok) throw new Error('R60 assistant schema: ' + message); };
  const arr = (v, name, nonempty = true) => { require(Array.isArray(v) && (!nonempty || v.length > 0), 'missing ' + name); return v; };
  const eq = (a,b) => isDeepStrictEqual(a,b);
  require(r.status === 'passed', 'status must be passed');
  const checks = arr(r.checks, 'checks');
  for (const c of checks) require(c.passed === true && typeof c.name === 'string' && c.name.length > 0 &&
    Number.isFinite(Date.parse(c.at)) && c.result && !c.error, 'every native check needs passed/at/result');
  require(new Set(checks.map(c => c.name)).size === checks.length, 'duplicate check');
  const expectedNames = [
    'candidate build, product sources, Worker and licensed input are hash-bound',
    'one existing licensed small JPEG imports through actual candidate JAR and Worker',
    ...['studio','creative'].flatMap(mode => [
      mode + ': candidate-only HTTP FAILED error has Chinese recovery guidance without mutations',
      mode + ': removing HTTP injection produces a new real Worker candidate',
      mode + ': one confirmation applies whole recipe and one undo restores it']),
    'backend stale preview rejection atomically creates neither job nor revision',
    'one redo and one explicit save creates exactly one formal revision',
    'same candidate JAR restart preserves only the deliberately saved assistant revision',
    'bounded scope and exact injection/mutation totals'];
  require(eq(checks.map(c=>c.name).sort(), expectedNames.sort()), 'native scenario check set differs; adapt explicitly');
  require(Number.isFinite(Date.parse(r.startedAt)) && Date.parse(r.finishedAt) >= Date.parse(r.startedAt), 'invalid run timestamps');
  require(r.isolation?.data === r.runDir + '/data' && r.isolation.headless === true &&
    r.isolation.windowsHide === true && r.isolation.noRecursiveRunDiscovery === true, 'missing isolation');
  require(r.runner?.file === 'scripts/verify-r60-assistant-error-ui.mjs', 'wrong producer');
  const references = [r.runner, {file:r.runDir + '/runner.mjs',sha256:r.runner.sha256}];
  for (const source of arr(r.sources,'sources')) {
    require(source.license && source.author && source.sourceUrl, 'missing licensed source metadata');
    references.push(source,{file:source.manifest,sha256:source.manifestSha256});
  }
  references.push(...arr(r.screenshots,'screenshots'),...arr(r.records,'records'));
  for (const ref of references) require(ref && typeof ref.file === 'string' && /^[a-f0-9]{64}$/i.test(ref.sha256), 'invalid evidence reference');
  for (const ref of [...r.screenshots,...r.records]) require(ref.file.startsWith(r.runDir+'/'), 'evidence outside recorded run');
  const identity = i => i && Number.isSafeInteger(i.pid) && i.pid > 0 && Number.isFinite(i.created) && i.created > 0 && Array.isArray(i.command) && i.command.length > 0;
  const events=arr(r.lifecycle,'lifecycle');
  require(events.filter(e=>e.event==='ready').length===2 && events.filter(e=>e.event==='stopped').length===2, 'two real service generations required');
  for(const e of events.filter(e=>e.event==='stopped')) require([...arr(e.stopped,'service stopped',false),...arr(e.alreadyExited,'service alreadyExited',false)].every(identity),'service cleanup needs full identities');
  const known = arr(r.browserIdentities,'browserIdentities'), cleanup = r.browserCleanup;
  require(cleanup && arr(cleanup.remaining,'browser remaining',false).length === 0, 'remaining browsers');
  const closed = [...arr(cleanup.stopped,'browser stopped',false),...arr(cleanup.alreadyExited,'browser alreadyExited',false)];
  require(known.every(identity) && closed.every(identity), 'invalid browser process identity');
  require(known.every(i=>closed.some(j=>eq(i,j))) && closed.every(i=>known.some(j=>eq(i,j))), 'browser identity lacks stopped/alreadyExited evidence');
  require(new Set(closed.map(i=>i.pid+':'+i.created)).size===closed.length, 'duplicate browser cleanup identity');
  require(eq(r.injectionCounts,{studio:1,creative:1,total:2}) && r.injectionScopeVerified === true, 'injection totals/scope');
  const failures = arr(r.injectedFailures,'injectedFailures'), modes = arr(r.modes,'modes');
  require(failures.length === 2 && modes.length === 2 && eq(modes.map(m=>m.mode).sort(),['creative','studio']), 'two distinct modes required');
  require(arr(r.candidateCreates,'candidateCreates').length === 4, 'four real candidate POST records required');
  for (const m of modes) {
    const failed = m.failedCandidate, real = m.realCandidate, artifact = m.artifact, injected = failures.filter(f=>f.mode===m.mode);
    require(m.applyCount===1 && m.undoCount===1 && failed?.ticket?.jobId && real?.ticket?.jobId && failed.ticket.jobId!==real.ticket.jobId, 'mode candidate/apply/undo identity');
    for (const c of [failed,real]) require(c.mode===m.mode && c.httpStatus>=200 && c.httpStatus<300 &&
      r.candidateCreates.some(x=>eq(x,c)) && c.request && c.ifMatch, 'candidate missing actual POST evidence');
    require(m.actualFirstJob?.id === failed.ticket.jobId && m.actualFirstJob.errorCode !== 'SYSTEM_FONT_UNAVAILABLE', 'injected failure persisted to backend or wrong first job');
    require(injected.length===1, 'missing per-mode failure');const f=injected[0];
    require(f.kind==='HTTP_RESPONSE_FAULT_INJECTION' && f.method==='GET' && f.httpStatus===200 &&
      f.path==='/api/v1/jobs/'+failed.ticket.jobId && f.jobId===failed.ticket.jobId && f.injectedState==='FAILED' && f.errorCode==='SYSTEM_FONT_UNAVAILABLE', 'incorrect HTTP injection');
    require(f.identity?.draftHash===failed.ticket.draftHash && f.identity.renderKey===failed.ticket.renderKey &&
      f.identity.revisionId===failed.ticket.revisionId && f.identity.photoId===m.actualFirstJob.photoId, 'injection candidate identity mismatch');
    require(['系统字体（微软雅黑）缺失或无法读取','关闭文字图层','修复系统字体后重试','候选未写入草稿；处理后请重新生成'].every(text=>m.errorText?.includes(text)), 'missing Chinese recovery text');
    require(artifact?.jobId===real.ticket.jobId && artifact.revisionId===real.ticket.revisionId && artifact.request?.basisRevisionId===real.ticket.revisionId &&
      artifact.request.draftHash===real.ticket.draftHash && artifact.request.renderKey===real.ticket.renderKey && artifact.request.previewQuality==='EXACT' &&
      eq(artifact.request.recipe,real.request.recipe) && artifact.photoId===m.actualFirstJob.photoId && r.records.some(x=>eq(x,artifact)), 'real Worker artifact identity mismatch');
    const applied=m.appliedArtifact, ticket=m.appliedTicket;
    require(ticket?.previewQuality==='EXACT' && ticket.draftHash===real.ticket.draftHash && ticket.renderKey===real.ticket.renderKey &&
      applied?.jobId===ticket.jobId && applied.photoId===artifact.photoId && applied.revisionId===artifact.revisionId && applied.request?.previewQuality==='EXACT' &&
      applied.request.draftHash===ticket.draftHash && applied.request.renderKey===ticket.renderKey && eq(applied.request.recipe,real.request.recipe) && r.records.some(x=>eq(x,applied)), 'applied ticket/job/artifact identity mismatch');
    for(const [comparison,left,right,checkIcc] of [[m.pixelComparison,artifact,applied,true],
      [m.undoPixelComparison,m.baselineArtifact,{file:m.undoPixelComparison?.appliedFile,sha256:m.undoPixelComparison?.fileSha256?.[1]},false]]) {
      require(comparison && left && comparison.candidateFile===left.file && comparison.appliedFile===right.file && eq(comparison.fileSha256,[left.sha256,right.sha256]) &&
        comparison.decoder==='Pillow RGBA, no resize or tolerance' && comparison.pixelsEqual===true && comparison.differentChannels===0 &&
        Array.isArray(comparison.sizes) && comparison.sizes.length===2 && eq(comparison.sizes[0],comparison.sizes[1]) && comparison.sizes[0].length===2 && comparison.sizes[0].every(n=>Number.isSafeInteger(n)&&n>0) &&
        Array.isArray(comparison.pixelSha256) && comparison.pixelSha256.length===2 && /^[a-f0-9]{64}$/.test(comparison.pixelSha256[0]) && comparison.pixelSha256[0]===comparison.pixelSha256[1] &&
        comparison.fileBytesEqual===(left.sha256===right.sha256), 'decoded pixel/identity comparison failed');
      if(checkIcc) require(comparison.icc?.equalExceptCreationDate===true && Array.isArray(comparison.icc.differentByteOffsets) && comparison.icc.differentByteOffsets.every(n=>Number.isInteger(n)&&n>=24&&n<36), 'ICC differs beyond creation date');
      references.push(left,right);
    }
    require(eq(m.appliedDraft?.recipe,real.request.recipe) && m.appliedDraft.draftHash===real.ticket.draftHash, 'applied whole recipe mismatch');
    for (const phase of [m.mode+' injected failure',m.mode+' real candidate ready']) {
      const entries=arr(r.preservation,'preservation').filter(p=>p.phase===phase); require(entries.length===1 && entries[0].unchanged===true, 'missing candidate preservation');
    }
    const resultFor = suffix => checks.find(c=>c.name===m.mode+suffix).result;
    const failResult=resultFor(': candidate-only HTTP FAILED error has Chinese recovery guidance without mutations');
    require(failResult.jobId===failed.ticket.jobId && failResult.injectedHTTPResponses===1 && failResult.applyDisabled===true && failResult.unchanged===true, 'failed-candidate check evidence');
    const readyResult=resultFor(': removing HTTP injection produces a new real Worker candidate');
    require(readyResult.jobId===real.ticket.jobId && readyResult.sha256===artifact.sha256 && readyResult.identityMatched===true && readyResult.draftUnchanged===true && readyResult.previewQuality==='EXACT', 'real candidate check evidence');
    const applyResult=resultFor(': one confirmation applies whole recipe and one undo restores it');
    for(const key of ['wholeRecipeApplied','baselineRestored','formalUnchanged','undoDisabledAfterSingleUndo']) require(applyResult[key]===true,'apply/undo check evidence '+key);
    require(applyResult.applyCount===1 && applyResult.undoCount===1 && applyResult.appliedImageSha256===applied.sha256 && eq(applyResult.pixelComparison,m.pixelComparison),'apply/undo totals and pixel result');
  }
  const totals=checks.find(c=>c.name==='bounded scope and exact injection/mutation totals').result;
  require(eq(totals,{candidateCreates:4,injectedFailures:2,modes:2,applies:2,undos:2,redoes:1,saves:1,restarts:1}), 'bounded totals');
  const mutations=arr(r.network,'network').filter(n=>n.event==='mutation'&&n.phase!=='setup');
  require(mutations.every(n=>/\/(draft-previews|previews|revisions)$/.test(n.path)), 'out-of-scope mutation');
  const saves=mutations.filter(n=>n.method==='POST'&&n.path.endsWith('/revisions'));
  require(saves.length===1 && saves[0].phase==='save-once','save count');
  require(r.atomicBackend?.status===409 && r.atomicBackend.unchanged===true && eq(r.atomicBackend.before,r.atomicBackend.after), 'stale backend request was not atomic');
  const restart=checks.find(c=>c.name==='same candidate JAR restart preserves only the deliberately saved assistant revision').result;
  require(restart.sameJarSha256===r.build.jarSha256 && restart.formalUnchanged===true && restart.cleanDraft===true,'restart identity/preservation');
  for(const ref of references) require(ref && typeof ref.file==='string' && /^[a-f0-9]{64}$/i.test(ref.sha256), 'invalid final evidence reference');
  return {checks,references,browserCleanup:cleanup,browserCleanupVerified:true,scenariosVerified:true,
    scenarios:{modes:modes.map(m=>m.mode),injectionCounts:r.injectionCounts,totals,httpFaultInjectionOnly:true}};
}

export function auditR60({root, args, workflowAdapter = adaptAssistantWorkflow}) {
const project = fs.realpathSync(root);
const protectedDirs = ['data', 'backend/target', 'frontend/dist'];
const pointerName = 'releases/current-web-build.json';
const evidenceName = 'verification/R60-EVIDENCE.json';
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
        assert(entry.name !== '.run', 'Recursive .run traversal is prohibited');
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
  for (const key of ['error', 'errors', 'cleanupError', 'cleanupErrors', 'browserCleanupError', 'serviceError', 'protectionError', 'saveError', 'pageErrors']) {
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
  assert(Array.isArray(value.lifecycle) && value.lifecycle.length > 0 && Array.isArray(value.identities) && value.identities.length > 0, label + ': missing lifecycle/identities');
  const active = new Map(), generations = new Set(), closed = new Set(), closedPids = new Set();
  const identityKey = i => i.pid + ':' + i.created;
  const identityValid = i => object(i) && Number.isSafeInteger(i.pid) && i.pid > 0 && Number.isFinite(i.created) && i.created > 0 && Array.isArray(i.command) && i.command.length > 0;
  for (const i of value.identities) assert(identityValid(i), label + ': invalid process identity');
  let previousTime = -Infinity;
  for (const event of value.lifecycle) {
    // Historical R59 culling readiness has no timestamp; starts/stops always do.
    if (event.at !== undefined || event.event !== 'ready') {
      const time = Date.parse(event.at); assert(Number.isFinite(time) && time >= previousTime, label + ': invalid lifecycle order'); previousTime = time;
    }
    assert(Number.isSafeInteger(event.generation) && event.generation > 0, label + ': invalid lifecycle generation');
    const gen = event.generation;
    if (event.event === 'started') {
      assert(!generations.has(gen) && ['backend','worker'].includes(event.role) && Number.isSafeInteger(event.pid) && event.pid > 0, label + ': invalid service start');
      const list = active.get(gen) || [];
      assert(!list.some(e=>e.role===event.role || e.pid===event.pid) && value.identities.some(i=>i.pid===event.pid), label + ': duplicate/unidentified service start');
      list.push(event); active.set(gen,list);
    } else if (event.event === 'ready') {
      const list = active.get(gen);
      assert(list?.some(e=>e.role==='backend' && e.pid===event.backendPid) && list.some(e=>e.role==='worker') &&
        event.jarSha256===value.build.jarSha256 && event.workerOnline===true && event.workerConfigured===true, label + ': readiness identity mismatch');
    } else {
      assert(event.event==='stopped' && active.has(gen) && Array.isArray(event.stopped) && Array.isArray(event.remaining) && event.remaining.length===0, label + ': missing/failed service cleanup');
      const done=[...event.stopped,...(event.alreadyExited || [])], pids=new Set();
      for(const item of done) {
        if(Number.isSafeInteger(item) && item>0) {pids.add(item);closedPids.add(item);}
        else {
          assert(identityValid(item) && value.identities.some(i=>isDeepStrictEqual(i,item)), label + ': cleanup process identity mismatch');
          pids.add(item.pid);closed.add(identityKey(item));
        }
      }
      const starts=active.get(gen);
      assert(starts.some(e=>e.role==='backend') && starts.some(e=>e.role==='worker') && starts.every(e=>pids.has(e.pid)), label + ': cleanup does not cover services');
      active.delete(gen); generations.add(gen);
    }
  }
  assert(generations.size>0 && active.size===0 && value.lifecycle.at(-1).event==='stopped', label + ': lifecycle not closed');
  for(const i of value.identities) assert(closed.has(identityKey(i)) || closedPids.has(i.pid), label + ': identity lacks cleanup evidence');
  return {generations:generations.size,identities:value.identities.length,remaining:[],kind:'recorded-service-cleanup',liveProcessOrPortProbe:false};
}
const allowed = ['frontend/src/domain/export-batches.ts', 'frontend/src/stores/assistant.ts'];
function options(args) {
  const result = {select: false}, seen = new Set();
  for (const arg of args) {
    const m = /^--(build|workflow|browser)=(.+)$/.exec(arg), key = m?.[1] || arg.slice(2);
    assert(!seen.has(key), `Duplicate option: ${arg}`); seen.add(key);
    if (m) result[key] = m[2];
    else { assert(['--check-only', '--select'].includes(arg), `Unknown option: ${arg}`); if (arg === '--select') result.select = true; }
  }
  assert(!(seen.has('select') && seen.has('check-only')), 'Mutually exclusive modes');
  for (const key of ['build', 'workflow']) assert(nonempty(result[key]), `Missing --${key}=<report>`);
  return result;
}
function atomicJson(name, value, expected) {
  const target = local(name); fs.mkdirSync(path.dirname(target), {recursive: true});
  atomicReplace(target, Buffer.from(JSON.stringify(value, null, 2) + '\n'), {expected});
}
function protectedState() { return Object.fromEntries(protectedDirs.map(d => [d, snapshot(d)])); }
function subset(map, predicate) { return sorted(Object.fromEntries(Object.entries(map).filter(([p]) => predicate(p)))); }
function frozenInputs(build, label) {
  const prefix = rel(local(build.runDir)) + '/source/';
  assert(prefix.startsWith('.run/'), `${label}: isolated runDir required`);
  const map = manifest(build.inputs, label + '.inputs'), normalized = {};
  assert(Object.keys(map).length > 0, `${label}: missing frozen inputs`);
  for (const [p, h] of Object.entries(map)) {
    assert(p.startsWith(prefix), `${label}: input outside frozen source ${p}`);
    const key = p.slice(prefix.length);
    assert(!own(normalized, key), `${label}: duplicate frozen input`); normalized[key] = h;
  }
  return {map, normalized: sorted(normalized), prefix};
}
function keepOldTests(current, old, label) {
  for (const [p, h] of Object.entries(old)) assert(current[p] === h, `${label}: old test deleted or changed ${p}`);
}
function browserResults(r) {
  noErrors(r, 'browser'); const s = r.stats;
  assert(object(s) && s.expected === 2 && ['unexpected', 'flaky', 'skipped'].every(k => s[k] === 0), 'browser: two passed mock tests required');
  let count = 0;
  const walk = suites => {
    assert(Array.isArray(suites), 'browser: missing suites');
    for (const suite of suites) {
      assert(Array.isArray(suite.specs), 'browser: missing specs');
      for (const spec of suite.specs) {
        assert(spec.ok === true && path.basename(spec.file || suite.file || '') === 'r60-assistant-failure.spec.ts', 'browser: wrong spec');
        assert(Array.isArray(spec.tests) && spec.tests.length > 0, 'browser: empty tests');
        for (const test of spec.tests) {
          assert(test.expectedStatus === 'passed' && test.status === 'expected' && Array.isArray(test.results) && test.results.length > 0, 'browser: skipped/flaky test');
          for (const result of test.results) { assert(result.status === 'passed', 'browser: non-passed attempt'); noErrors(result, 'browser result'); }
          count++;
        }
      }
      if (suite.suites) walk(suite.suites);
    }
  };
  walk(r.suites); assert(count === 2, 'browser: count mismatch');
  return {tests: count, kind: 'Vite-mocked-HTTP', sameJar: false, historicalSourceIdentity: 'not recorded by native JSON; not claimed'};
}
const opt = options(args), run = '.run/r60-delivery-audit-' + randomUUID(), output = run + '/report.json';
fs.mkdirSync(local(run), {recursive: true});
const report = {status: 'running', mode: opt.select ? 'select' : 'check-only', startedAt: new Date().toISOString(), runDir: run,
  scope: 'R60 bounded frontend patch offline evidence gate', selected: false, inputs: {}, references: {}, checks: [],
  limits: ['No builds, tests, services or UI launched by this selector', 'No live process or port probe',
    'R59 alpha8 + hair5 + culling5 are inherited on the old JAR; not rerun on the R60 JAR',
    'Hair quality remains unaccepted; no whole-stage completion claim'], hairQualityAccepted: false};
const refs = new Map(), locks = [];
let before, pointerBytes, originalPointerBytes, selectedBytes, committed = false, currentInventory, releasesBefore;
let evidenceBytes = fs.existsSync(local(evidenceName)) ? bytes(evidenceName) : null;
function remember(name, label, expected) {
  const file = rel(local(name)), sha256 = hash(file);
  if (expected !== undefined) assert(sha256 === digest(expected, label), `${label}: hash mismatch ${file}`);
  if (refs.has(file)) assert(refs.get(file) === sha256, `${label}: referenced input changed ${file}`);
  refs.set(file, sha256); report.references[file] = sha256; return {file, sha256};
}
function read(name, label, expected) {
  const ref = remember(name, label, expected), data = bytes(ref.file);
  assert(sha(data) === ref.sha256, `${label}: receipt changed while reading`);
  return {...ref, value: JSON.parse(data.toString('utf8').replace(/^\uFEFF/, ''))};
}
function bind(map, label) { const m = manifest(map, label); for (const [p,h] of Object.entries(m)) remember(p, label, h); return m; }
function input(name, file, expected) {
  const r = read(file, name, expected), target = run + '/receipts/' + name + '.json';
  fs.mkdirSync(path.dirname(local(target)), {recursive: true}); fs.writeFileSync(local(target), bytes(r.file), {flag: 'wx'});
  report.inputs[name] = {file: r.file, sha256: r.sha256, snapshot: remember(target, name + ' snapshot', r.sha256).file}; return r;
}
function record(name, fn) {
  try { const result = fn(); report.checks.push({name, passed: true, result}); return result; }
  catch (e) { report.checks.push({name, passed: false, error: e.message}); throw e; }
}
function inventory() {
  return {frontend: frontendInventory(), backend: snapshot('backend/src').files,
    migrations: snapshot('database/migrations').files, fixtures: snapshot('contracts/fixtures').files,
    pom: hash('backend/pom.xml'), worker: workerInventory(), workerTree: snapshot('worker/studio_worker'),
    tests: snapshot('frontend/tests').files};
}
function verifyCurrent() {
  for (const [p,h] of refs) assert(hash(p) === h, `Referenced input changed: ${p}`);
  assert(isDeepStrictEqual(inventory(), currentInventory), 'Source inventory changed during audit (including additions/deletions)');
  assert(isDeepStrictEqual(protectedState(), before), 'Official directories changed during audit');
  for (const [p,h] of Object.entries(releasesBefore)) assert(hash(p) === h, `Previous release changed: ${p}`);
  assert(bytes(pointerName).equals(pointerBytes), 'Runtime pointer changed concurrently');
}
function save() {
  atomicJson(output, report);
  const value = {...report, auditReport: {file: output, sha256: hash(output)}};
  atomicJson(evidenceName, value, evidenceBytes); evidenceBytes = bytes(evidenceName);
}
function sourceSnapshot(map) {
  const files = {};
  for (const [p,h] of Object.entries(map)) {
    const data = bytes(p); assert(sha(data) === h, `Source changed before snapshot: ${p}`);
    const file = run + '/source/' + p; fs.mkdirSync(path.dirname(local(file)), {recursive: true});
    fs.writeFileSync(local(file), data, {flag: 'wx'}); files[p] = remember(file, 'source snapshot', h); remember(p, 'current source', h);
  }
  const file = run + '/source-snapshot.json'; atomicJson(file, files);
  report.sourceSnapshot = {...remember(file, 'source manifest'), files};
}
try {
  // Also cooperate with the R59 writer. A failed lock acquisition owns no shared evidence.
  for (const name of ['.run/r59-selector.lock', '.run/r60-selector.lock']) {
    const fd = fs.openSync(local(name), 'wx'); locks.push({name, fd}); fs.writeFileSync(fd, JSON.stringify({pid: process.pid, runDir: run}));
  }
  before = protectedState(); report.protectedBefore = before;
  originalPointerBytes = pointerBytes = bytes(pointerName);
  const previous = JSON.parse(pointerBytes.toString('utf8')); report.previousBuild = previous;
  releasesBefore = snapshot('releases').files; delete releasesBefore[pointerName];
  currentInventory = inventory();
  const baseline = input('r59', 'verification/R59-EVIDENCE.json'), r59 = baseline.value;
  const supplemental = input('r59Supplemental', 'verification/R59-SUPPLEMENTAL-EVIDENCE.json'), supplement = supplemental.value;
  const buildInput = input('build', opt.build), build = buildInput.value;
  const workflowInput = input('workflow', opt.workflow), workflow = workflowInput.value;
  let oldBuild, oldSource, oldCulling;
  record('R59 selected baseline, frozen receipts and source bytes', () => {
    passed(r59, 'R59', true);
    assert(r59.selected === true && r59.protectedUnchanged === true && isDeepStrictEqual(previous, r59.selectedBuild), 'R59 is not the current selected baseline');
    assert(previous.version === 1 && previous.databaseVersion === 4 && previous.sha256 === r59.webJar.sha256, 'Invalid R59 selection');
    remember(previous.jar, 'R59 selected JAR', previous.sha256);
    const audit = read(r59.auditReport.file, 'R59 audit', r59.auditReport.sha256).value;
    const {auditReport: _a, ...withoutAudit} = r59;
    assert(isDeepStrictEqual(audit, withoutAudit) && previous.sourceReceipt === r59.auditReport.file, 'R59 audit/selection mismatch');
    oldSource = read(r59.sourceSnapshot.file, 'R59 source manifest', r59.sourceSnapshot.sha256).value;
    assert(isDeepStrictEqual(oldSource, r59.sourceSnapshot.files), 'R59 source manifest mismatch');
    for (const [p, ref] of Object.entries(oldSource)) {
      assert(rel(local(p)) === p && ref.file === r59.runDir + '/source/' + p, 'Invalid R59 frozen source location');
      remember(ref.file, 'R59 frozen source', ref.sha256);
    }
    for (const [key, ref] of Object.entries(r59.inputs)) {
      const r = input('r59-' + key, ref.snapshot, ref.sha256);
      if (key === 'build') oldBuild = r.value;
    }
    assert(oldBuild, 'Missing R59 frozen build'); passed(oldBuild, 'R59 build');
    assert(oldBuild.webJar.sha256 === previous.sha256, 'R59 frozen build JAR mismatch');
    remember(oldBuild.webJar.path, 'R59 build JAR', previous.sha256);
    assert(supplement.frozenSelection.file === baseline.file && supplement.frozenSelection.sha256 === baseline.sha256 &&
      supplement.release.sha256 === previous.sha256 && supplement.release.file === previous.jar, 'R59 supplemental selection mismatch');
    for (const key of ['culling', 'faceBrowser', 'sharedProtectionPixels']) {
      const ref = supplement[key]?.receipt; assert(object(ref), `Missing supplemental ${key}`);
      const r = input('r59-' + key, ref.file, ref.sha256); if (key === 'culling') oldCulling = r.value;
    }
    return {jarSha256: previous.sha256, sourceFiles: Object.keys(oldSource).length};
  });
  record('Only the two allowed frontend product files differ from R59', () => {
    const frozen = sorted(Object.fromEntries(Object.entries(oldSource).map(([p,r]) => [p, digest(r.sha256, p)])));
    const oldFront = manifest(r59.frontendInputs, 'R59 frontend');
    same(subset(frozen, p => own(oldFront, p)), oldFront, 'R59 frontend snapshot');
    const current = currentInventory.frontend;
    same(Object.fromEntries(Object.keys(current).map(p => [p, 'present'])), Object.fromEntries(Object.keys(oldFront).map(p => [p, 'present'])), 'Frontend product/config file set');
    const changed = Object.keys(current).filter(p => current[p] !== oldFront[p]);
    assert(changed.length === allowed.length && changed.every(p => allowed.includes(p)), `Unauthorized frontend product/config changes: ${changed.join(', ')}`);
    for (const p of allowed) assert(own(current, p) && own(oldFront, p), 'Allowed patch file missing');
    const backendOld = subset(frozen, p => p.startsWith('backend/src/'));
    same(subset(currentInventory.backend, p => !p.startsWith('backend/src/test/')), subset(backendOld, p => !p.startsWith('backend/src/test/')), 'Backend product source');
    keepOldTests(currentInventory.backend, subset(backendOld, p => p.startsWith('backend/src/test/')), 'Backend');
    keepOldTests(currentInventory.tests, subset(frozen, p => p.startsWith('frontend/tests/')), 'Frontend');
    const worker = currentInventory.worker;
    same(worker.runtime, manifest(r59.worker.runtimeFileHashes, 'R59 worker runtime'), 'Worker runtime/model inheritance');
    same(worker.tests, manifest(r59.worker.testFileHashes, 'R59 worker tests'), 'Worker test inheritance');
    same(subset(frozen, p => own(worker.runtime, p) || own(worker.tests, p)), {...worker.runtime, ...worker.tests}, 'R59 frozen worker');
    bind(r59.worker.evidence, 'R59 worker evidence');
    report.frontendInputs = current; report.worker = r59.worker;
    report.patch = {allowed, changed, addedProductFiles: [], deletedProductFiles: [],
      addedTests: [...Object.keys(currentInventory.tests), ...Object.keys(currentInventory.backend).filter(p => p.startsWith('backend/src/test/'))].filter(p => !own(frozen, p))};
    return report.patch;
  });
  record('Actual successful full-web build and exact candidate inventories', () => {
    passed(build, 'build');
    assert(build.exitStatus === 0 && build.frontendInputsUnchanged === true && build.sourceCopyUnchanged === true, 'build: missing successful exit/source stability');
    assert(build.command?.args?.includes('package'), 'build: actual package command missing');
    assert(build.protectedBuildsUnchanged === true && build.officialDataUnchanged === true, 'build: official protection missing');
    same(currentInventory.frontend, manifest(build.frontendInputs, 'build.frontendInputs'), 'Build frontend inventory');
    for (const d of protectedDirs) same(before[d].files, manifest(d === 'data' ? build.officialDataBefore : build.protectedBefore?.[d], 'build.' + d), 'Build protected ' + d);
    const candidate = frozenInputs(build, 'build'), old = frozenInputs(oldBuild, 'R59 build');
    bind(candidate.map, 'build frozen inputs'); bind(old.map, 'R59 frozen inputs');
    const isOriginal = p => !p.startsWith('backend/src/main/resources/static/') && p !== 'backend/pom.xml';
    const oldOriginal = subset(old.normalized, isOriginal), newOriginal = subset(candidate.normalized, isOriginal);
    keepOldTests(newOriginal, subset(oldOriginal, p => p.startsWith('backend/src/test/')), 'Build backend');
    same(subset(newOriginal, p => !p.startsWith('backend/src/test/')), subset(oldOriginal, p => !p.startsWith('backend/src/test/')), 'Build backend/config/migration inheritance');
    same(subset(candidate.normalized, p => p.startsWith('backend/src/') && !p.startsWith('backend/src/main/resources/static/')), currentInventory.backend, 'Build current backend file set');
    same(subset(candidate.normalized, p => p.startsWith('database/migrations/')), currentInventory.migrations, 'Build current migrations');
    same(subset(candidate.normalized, p => p.startsWith('contracts/fixtures/')), currentInventory.fixtures, 'Build current fixtures');
    assert(candidate.normalized['backend/pom.original.xml'] === currentInventory.pom, 'Current backend POM drift');
    // Only run-local isolation paths in the transformed POM may differ.
    const canonicalPom = b => bytes(rel(local(b.runDir)) + '/source/backend/pom.xml').toString('utf8')
      .replaceAll(local(b.runDir).replaceAll('\\', '/'), '<RUN>').replaceAll(local(b.runDir), '<RUN>');
    assert(canonicalPom(build) === canonicalPom(oldBuild), 'Transformed build POM changed beyond isolation path');
    assert(Object.keys(candidate.normalized).some(p => p.startsWith('backend/src/main/resources/static/')), 'Build has no generated frontend');
    report.webJar = remember(build.webJar?.path, 'candidate JAR', digest(build.webJar?.sha256, 'candidate JAR'));
    assert(report.webJar.file === rel(local(build.runDir)) + '/build/studio-backend-0.1.0.jar' && report.webJar.sha256 !== previous.sha256, 'Candidate must be a fresh isolated JAR');
    for (const name of ['typecheck.log', 'frontend-tests.log', 'frontend-build.log', 'maven.log']) remember(build.runDir + '/' + name, 'actual build log');
    assert(/BUILD SUCCESS/.test(bytes(build.runDir + '/maven.log').toString('utf8')), 'Build log has no Maven success');
    const tests = read(build.runDir + '/frontend-tests.json', 'actual frontend tests').value;
    assert(tests.success === true && tests.numTotalTests > 0 && tests.numPassedTests === tests.numTotalTests &&
      ['numFailedTests','numPendingTests','numTodoTests','numFailedTestSuites','numPendingTestSuites'].every(k => tests[k] === 0), 'Frontend test failures/skips or incomplete totals');
    assert(Array.isArray(tests.testResults) && tests.testResults.length > 0, 'Missing frontend test results');
    let count = 0;
    for (const suite of tests.testResults) {
      assert(suite.status === 'passed' && Array.isArray(suite.assertionResults), 'Failed frontend suite');
      for (const result of suite.assertionResults) { assert(result.status === 'passed', 'Failed/skipped frontend case'); count++; }
    }
    assert(count === tests.numTotalTests, 'Frontend test count mismatch');
    return {jar: report.webJar, frontendTests: count, actualBuild: true};
  });
  record('Old 18 workflow groups stay bound to the old JAR', () => {
    const counts = {alpha: 8, hair: 5, culling: 5}, flows = {alpha: JSON.parse(bytes(report.inputs['r59-workflow'].snapshot)),
      hair: JSON.parse(bytes(report.inputs['r59-hair'].snapshot)), culling: oldCulling};
    assert(supplement.counts?.sameJarWorkflowGroups === 18 && isDeepStrictEqual(supplement.counts.sameJarBreakdown, counts), 'R59 supplemental counts mismatch');
    for (const [key, r] of Object.entries(flows)) {
      passed(r, 'R59 ' + key, true);
      assert(r.checks.length === counts[key] && r.build?.jarSha256 === previous.sha256 && r.build.sha256 === r59.inputs.build.sha256 && r.build.report === r59.inputs.build.file, 'Old workflow/JAR identity mismatch');
      remember(r.build.jar, 'old workflow JAR', previous.sha256); lifecycle(r, 'R59 ' + key);
    }
    report.inheritedWorkflows = {kind: 'inherited-old-JAR-affected-scope-analysis', jar: {file: previous.jar, sha256: previous.sha256},
      groups: 18, breakdown: counts, rerunOnCandidate: false, candidateWorkflowGroupsClaimed: 0, hairQualityAccepted: false,
      affectedScope: [
        {file: allowed[1], impact: 'Assistant candidate failure messaging and candidate state guards; requires new real assistant workflow evidence.'},
        {file: allowed[0], impact: 'Shared job failure text also reaches export/batch consumers; old hair/export flows are historical evidence, not a rerun of changed messaging.'}],
      inheritanceBasis: 'All remaining frontend/config and backend/Worker/model inputs match R59. Alpha, hair and culling retain old-JAR receipts only.',
      supplemental: report.inputs.r59Supplemental};
    return report.inheritedWorkflows;
  });
  record('New assistant workflow exact JAR/source, real checks and cleanup', () => {
    assert(workflow.status === 'passed', 'workflow: status must be passed'); noErrors(workflow, 'workflow');
    assert(object(workflow.build) && rel(local(workflow.build.report)) === buildInput.file && workflow.build.sha256 === buildInput.sha256, 'workflow: different build receipt');
    assert(workflow.build.jarSha256 === report.webJar.sha256, 'workflow: different JAR hash');
    remember(workflow.build.jar, 'workflow JAR', report.webJar.sha256);
    for (const key of ['workerSourcesUnchanged','modelHashesUnchanged','jarUnchanged','buildReportUnchanged','runnerUnchanged','inputSampleUnchanged','sourceInputsUnchanged','productSourcesUnchanged','workerRuntimeUnchanged','workerBytecodeUnchanged'])
      assert(workflow[key] === true, 'workflow: missing stability ' + key);
    for (const d of protectedDirs) {
      assert(workflow.protectedUnchanged?.[d] === true, 'workflow: protection unconfirmed ' + d);
      same(before[d].files, manifest(workflow.protectedBefore?.[d], 'workflow protection'), 'workflow protected ' + d);
    }
    same(snapshot('worker/studio_worker', p => !bytecode(p)).files, manifest(workflow.workerSources, 'workflow worker sources'), 'Workflow worker sources');
    const modelMap = {};
    assert(object(workflow.modelHashes) && Object.keys(workflow.modelHashes).length > 0, 'workflow: missing model hashes');
    for (const [name,h] of Object.entries(workflow.modelHashes)) modelMap['worker/models/' + name] = h;
    for (const [p,h] of Object.entries(manifest(modelMap, 'workflow models'))) {
      assert(currentInventory.worker.runtime[p] === h, 'workflow: model differs from inherited runtime'); remember(p, 'workflow model', h);
    }
    const runtime = workflow.workerRuntime;
    assert(runtime?.cwd === 'worker' && runtime.module === 'studio_worker' && runtime.bytecodeDisabled === true, 'workflow: invalid Worker runtime');
    remember(runtime.python, 'workflow Python runtime', digest(runtime.pythonSha256, 'Python runtime'));
    assert(isDeepStrictEqual(runtime, oldCulling.workerRuntime), 'Worker interpreter/runtime drift from R59');
    const expectedSources = {...currentInventory.frontend, ...currentInventory.backend};
    same(manifest(workflow.sourceInputs, 'workflow sourceInputs'), expectedSources, 'Workflow source binding');
    bind(workflow.sourceInputs, 'workflow source inputs');
    same(manifest(workflow.productInputs, 'workflow productInputs'), {...snapshot('frontend/src').files,...currentInventory.backend}, 'Workflow complete product binding');
    const bytecodeMap=snapshot('worker/studio_worker',bytecode).files;
    same(bytecodeMap,manifest(workflow.workerBytecodeBefore,'workflow bytecode before'),'Workflow bytecode before');
    same(bytecodeMap,manifest(workflow.workerBytecodeAfter,'workflow bytecode after'),'Workflow bytecode after');
    const workflowRun=rel(local(workflow.runDir));assert(workflowRun.startsWith('.run/'),'Workflow run must be isolated');
    const canonical=remember(workflowRun+'/report.json','canonical workflow',workflowInput.sha256);
    assert(workflowInput.file===canonical.file || workflowInput.file==='verification/r60-assistant-runtime/'+path.basename(workflowRun)+'.json','Workflow must be canonical report or byte-identical run mirror');
    // Native schema is interpreted in exactly one adapter. Test injection is an in-process
    // dependency only; no CLI option or environment variable can bypass the real adapter.
    const adapted = workflowAdapter(workflow);
    assert(object(adapted) && Array.isArray(adapted.checks) && adapted.checks.length > 0, 'workflow adapter: missing checks');
    const names = new Set();
    for (const c of adapted.checks) {
      assert(nonempty(c.name) && c.passed === true && !names.has(c.name), 'workflow: every actual check must pass with a unique name');
      noErrors(c, 'workflow check'); names.add(c.name);
    }
    assert(Array.isArray(adapted.references) && adapted.references.length > 0, 'workflow adapter: missing hashed evidence');
    for (const ref of adapted.references) remember(ref.file, 'workflow evidence', digest(ref.sha256, 'workflow reference'));
    assert(adapted.browserCleanupVerified === true && adapted.scenariosVerified === true, 'workflow: browser cleanup/scenario evidence incomplete');
    const cleanup = lifecycle(workflow, 'workflow');
    report.workflow = {receipt: report.inputs.workflow, jar: report.webJar, sourceBound: true, checks: adapted.checks,
      cleanup, browserCleanup: adapted.browserCleanup, scenarios: adapted.scenarios, kind: 'real-Worker-with-injected-HTTP-failure',
      limits: ['HTTP FAILED SYSTEM_FONT_UNAVAILABLE is injected; no claim the machine lacks fonts', ...(workflow.limits || [])]};
    return report.workflow;
  });
  if (opt.browser) record('Independent optional mocked HTTP browser evidence', () => {
    const b = input('browser', opt.browser); report.browser = browserResults(b.value); return report.browser;
  });
  sourceSnapshot({...currentInventory.frontend, ...currentInventory.backend, ...currentInventory.migrations,
    ...currentInventory.fixtures, 'backend/pom.xml': currentInventory.pom, ...currentInventory.worker.runtime,
    ...currentInventory.worker.tests, ...currentInventory.tests});
  verifyCurrent(); report.protectedUnchanged = true;
  if (opt.select) {
    const destination = `releases/r60-web/${report.webJar.sha256}/studio-backend-0.1.0.jar`;
    verifyCurrent(); report.target = {file: destination, sha256: report.webJar.sha256, copied: false};
    fs.mkdirSync(path.dirname(local(destination)), {recursive: true});
    if (fs.existsSync(local(destination))) assert(hash(destination) === report.webJar.sha256, 'Existing release differs; refusing overwrite');
    else { fs.copyFileSync(local(report.webJar.file), local(destination), fs.constants.COPYFILE_EXCL); report.target.copied = true; }
    assert(hash(destination) === report.webJar.sha256, 'Release copy hash mismatch'); verifyCurrent();
    const selected = {version: 1, databaseVersion: 4, jar: destination, sha256: report.webJar.sha256, selectedAt: new Date().toISOString(), sourceReceipt: output};
    report.status = 'ready-to-select'; report.selectionCandidate = selected; save(); verifyCurrent();
    selectedBytes = Buffer.from(JSON.stringify(selected, null, 2) + '\n');
    atomicReplace(local(pointerName), selectedBytes, {expected: pointerBytes}); committed = true;
    pointerBytes = selectedBytes; report.selected = true; report.selectedBuild = selected; verifyCurrent();
  }
  report.status = 'passed'; report.finishedAt = new Date().toISOString(); save();
} catch (e) {
  report.status = 'failed'; report.error = e.stack || String(e); report.finishedAt = new Date().toISOString();
  if (committed) {
    try { atomicReplace(local(pointerName), originalPointerBytes, {expected: selectedBytes}); report.selected = false; report.rollback = 'restored previous selection'; }
    catch (error) { report.rollbackError = error.message; }
  }
  if (before) { try { report.protectedUnchanged = isDeepStrictEqual(protectedState(), before); } catch (error) { report.protectionError = error.message; } }
  try { if (locks.length === 2) save(); else atomicJson(output, report); } catch (error) { report.saveError = error.message; }
} finally {
  for (const {name, fd} of locks.reverse()) { fs.closeSync(fd); fs.unlinkSync(local(name)); }
}
return {report, output, evidence: evidenceName};
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = auditR60({root: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), args: process.argv.slice(2)});
    console.log(JSON.stringify({status: result.report.status, mode: result.report.mode, selected: result.report.selected, report: result.output, evidence: result.evidence, error: result.report.error}));
    if (result.report.status !== 'passed') process.exitCode = 1;
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
