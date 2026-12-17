// All executions use disposable projects outside the workspace. Never invoke --select.
// Run: node --test scripts/tests/select-r59-web-build.test.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import assert from 'node:assert/strict';

const selector = fs.readFileSync(new URL('../select-r59-web-build.mjs', import.meta.url));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
function fixture(t) {
  const parent = fs.realpathSync(os.tmpdir()), root = fs.mkdtempSync(path.join(parent, 'r59-selector-test-'));
  t.after(() => {
    const actual = fs.realpathSync(root);
    assert.equal(path.dirname(actual), parent);
    assert.ok(path.basename(actual).startsWith('r59-selector-test-'));
    fs.rmSync(actual, {recursive: true, force: true});
  });
  const p = name => path.join(root, name);
  const write = (name, data) => { fs.mkdirSync(path.dirname(p(name)), {recursive: true}); fs.writeFileSync(p(name), data); };
  const json = (name, value) => write(name, JSON.stringify(value, null, 2) + '\n');
  const digest = name => hash(fs.readFileSync(p(name)));
  const manifest = names => Object.fromEntries(names.map(n => [n, digest(n)]));
  write('scripts/select-r59-web-build.mjs', selector);
  const frontend = ['frontend/src/main.ts', 'frontend/public/sample.txt', 'frontend/package.json',
    'frontend/package-lock.json', 'frontend/index.html', 'frontend/tsconfig.json', 'frontend/vite.config.ts',
    'frontend/vitest.config.ts', 'frontend/playwright.config.ts'];
  for (const f of frontend) write(f, f + '\n');
  write('frontend/tests/browser/r59-brush-path.spec.ts', '// brush test\n');
  write('backend/src/main/App.java', '// backend\n');
  const runtime = ['worker/studio_worker/main.py', 'worker/models/model.bin', 'worker/requirements.txt'];
  const workerTests = ['worker/tests/test_main.py'];
  for (const f of [...runtime, ...workerTests]) write(f, f + '\n');
  write('worker/studio_worker/__pycache__/main.pyc', 'unchanged bytecode');
  const caches = manifest(['worker/studio_worker/__pycache__/main.pyc']);
  const official = ['data/keep.txt', 'backend/target/old.jar', 'frontend/dist/old.js'];
  for (const f of official) write(f, 'official ' + f);
  write('releases/old/studio-backend-0.1.0.jar', 'previous release');
  write('releases/older/keep.jar', 'older release');
  const pointer = {version: 1, databaseVersion: 4, jar: 'releases/old/studio-backend-0.1.0.jar',
    sha256: digest('releases/old/studio-backend-0.1.0.jar'), selectedAt: '2026-01-01T00:00:00.000Z', sourceReceipt: 'historical'};
  json('releases/current-web-build.json', pointer);
  const names = {build: '.run/build/report.json', workflow: '.run/workflow/report.json', hair: '.run/hair/report.json',
    brush: '.run/brush/results.json', worker: '.run/worker/report.json'};
  const jar = '.run/build/build/studio-backend-0.1.0.jar'; write(jar, 'candidate JAR');
  write('.run/build/source/backend/pom.xml', '<project/>');
  const build = {status: 'passed', runDir: '.run/build', exitStatus: 0, frontendInputsUnchanged: true, sourceCopyUnchanged: true,
    webJar: {path: jar, sha256: digest(jar)}, inputs: manifest(['.run/build/source/backend/pom.xml']),
    frontendInputs: manifest(frontend), protectedBuildsUnchanged: true, officialDataUnchanged: true,
    protectedBefore: {'backend/target': manifest([official[1]]), 'frontend/dist': manifest([official[2]])}, officialDataBefore: manifest([official[0]])};
  json(names.build, build);
  function workflow(runDir) {
    write(runDir + '/runner.mjs', '// frozen verifier');
    write(runDir + '/portrait.png', 'portrait'); write(runDir + '/screenshot.png', 'screenshot');
    return {status: 'passed', runDir, scope: 'Existing R57/R58 text is deliberately accepted',
      build: {report: names.build, sha256: digest(names.build), jar, jarSha256: digest(jar)},
      checks: [{name: 'R57 historical display text; current identity', passed: true}, {name: 'R58 other display text', passed: true}],
      pageErrors: [], protectedUnchanged: {data: true, 'backend/target': true, 'frontend/dist': true},
      workerSources: manifest([runtime[0]]), workerSourcesUnchanged: true,
      workerBytecodeBefore: caches, workerBytecodeAfter: caches, workerBytecodeUnchanged: true,
      inputs: [{file: runDir + '/portrait.png', sha256: digest(runDir + '/portrait.png')}],
      screenshots: [{file: runDir + '/screenshot.png', sha256: digest(runDir + '/screenshot.png')}],
      lifecycle: [{event: 'started', role: 'backend', generation: 1, pid: 10, at: '2026-01-01T00:00:00Z'},
        {event: 'started', role: 'worker', generation: 1, pid: 20, at: '2026-01-01T00:00:01Z'},
        {event: 'stopped', generation: 1, stopped: [10, 20, 30], remaining: [], at: '2026-01-01T00:00:02Z'}],
      identities: [10, 20, 30].map(pid => ({pid, created: 1700000000 + pid, parent: 1, command: ['process']}))};
  }
  const flow = workflow('.run/workflow'), hair = workflow('.run/hair');
  Object.assign(hair, {productSourcesUnchanged: true, productInputs: manifest(['frontend/src/main.ts', 'backend/src/main/App.java'])});
  write('.run/worker/tests.log', '1 passed in 0.01s\n');
  write('.run/worker/tests.xml', '<testsuites><testsuite tests="1" failures="0" errors="0" skipped="0"><testcase classname="tests.test_main" name="test_ok" /></testsuite></testsuites>');
  const worker = {status: 'passed', runDir: '.run/worker', runtimeFileHashes: manifest(runtime), testFileHashes: manifest(workerTests),
    runtimeFilesUnchanged: true, testFilesUnchanged: true, exitCode: 0, tests: 1, failures: 0, errors: 0, skipped: 0,
    evidenceHashes: manifest(['.run/worker/tests.log', '.run/worker/tests.xml'])};
  write('.run/brush/playwright.config.mjs', 'export default {};');
  const brush = {config: {configFile: p('.run/brush/playwright.config.mjs')}, errors: [],
    stats: {expected: 2, unexpected: 0, flaky: 0, skipped: 0}, suites: [{file: 'r59-brush-path.spec.ts', specs:
      ['studio', 'creative'].map(mode => ({title: 'R59 ' + mode + ': paint', ok: true, file: 'r59-brush-path.spec.ts',
        tests: [{expectedStatus: 'passed', status: 'expected', results: [{status: 'passed', errors: []}]}]}))}]};
  const values = {build, workflow: flow, hair, brush, worker};
  const save = () => { for (const [k, v] of Object.entries(values)) json(names[k], v); };
  save();
  const original = manifest([...official, 'releases/current-web-build.json', pointer.jar, 'releases/older/keep.jar']);
  function run(extra = []) {
    save();
    const result = spawnSync(process.execPath, ['scripts/select-r59-web-build.mjs', ...Object.entries(names).map(([k, v]) => `--${k}=${v}`), ...extra],
      {cwd: root, encoding: 'utf8', windowsHide: true, timeout: 30000});
    assert.ifError(result.error);
    for (const [name, h] of Object.entries(original)) assert.equal(digest(name), h, 'Audit altered ' + name);
    assert.equal(fs.existsSync(p('releases/r59-web')), false, 'Audit must not copy candidate JAR');
    const evidence = fs.existsSync(p('verification/R59-EVIDENCE.json')) ? JSON.parse(fs.readFileSync(p('verification/R59-EVIDENCE.json'))) : null;
    return {result, evidence};
  }
  return {root, p, write, json, digest, manifest, frontend, runtime, names, values, run, save, original};
}

test('default and --check-only audit exact identities, retain packages, bind receipts and source snapshots', t => {
  const f = fixture(t);
  for (const flags of [[], ['--check-only']]) {
    const {result, evidence} = f.run(flags);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(evidence.status, 'passed'); assert.equal(evidence.mode, 'check-only'); assert.equal(evidence.selected, false);
    assert.equal(evidence.worker.kind, 'inherited-exact-inputs-not-rerun');
    assert.equal(evidence.brush.jarTest, false); assert.equal(evidence.workflow.checks, 2);
    assert.equal(f.digest(evidence.auditReport.file), evidence.auditReport.sha256);
    const report = JSON.parse(fs.readFileSync(f.p(evidence.auditReport.file)));
    assert.deepEqual(report.inputs, evidence.inputs);
    for (const [k, ref] of Object.entries(evidence.inputs)) {
      assert.equal(ref.sha256, f.digest(f.names[k])); assert.equal(ref.sha256, f.digest(ref.snapshot));
    }
    for (const name of ['frontend/src/main.ts', 'frontend/vite.config.ts', 'backend/src/main/App.java',
      'worker/studio_worker/main.py', 'worker/models/model.bin', 'worker/tests/test_main.py', 'scripts/select-r59-web-build.mjs']) {
      const ref = evidence.sourceSnapshot.files[name]; assert.ok(ref, name); assert.equal(ref.sha256, f.digest(ref.file));
    }
    assert.equal(fs.existsSync(f.p('.run/r59-selector.lock')), false);
  }
});

const rejectionCases = [
  ['superseded build after frontend edit', f => f.write('frontend/src/main.ts', 'fixed face detection'), /frontendInputs/],
  ['new frontend source omitted by old build', f => f.write('frontend/src/new.ts', 'new'), /frontendInputs/],
  ['removed frontend source', f => fs.unlinkSync(f.p('frontend/public/sample.txt')), /frontendInputs/],
  ['build without config hashes', f => { for (const k of Object.keys(f.values.build.frontendInputs)) if (!k.startsWith('frontend/src/') && !k.startsWith('frontend/public/')) delete f.values.build.frontendInputs[k]; }, /frontendInputs.*config/],
  ['changed config', f => f.write('frontend/vite.config.ts', 'changed config'), /frontendInputs/],
  ['new config input', f => f.write('frontend/.env.production', 'PUBLIC_FLAG=new'), /frontendInputs/],
  ['worker runtime change refuses inheritance', f => f.write('worker/studio_worker/main.py', 'new algorithm'), /Worker runtime/],
  ['worker new module refuses inheritance', f => f.write('worker/studio_worker/extra.py', 'new'), /Worker runtime/],
  ['worker removed module refuses inheritance', f => fs.unlinkSync(f.p('worker/studio_worker/main.py')), /worker inventory|Worker runtime/],
  ['worker model change refuses inheritance', f => f.write('worker/models/model.bin', 'new model'), /Worker runtime/],
  ['worker requirements change refuses inheritance', f => f.write('worker/requirements.txt', 'new dependency'), /Worker runtime/],
  ['worker test change refuses inheritance', f => f.write('worker/tests/test_main.py', 'changed test'), /Worker tests/],
  ['worker evidence hash mismatch', f => f.write('.run/worker/tests.log', '0 passed'), /worker.evidenceHashes/],
  ['worker missing evidence', f => { delete f.values.worker.evidenceHashes; }, /worker.evidenceHashes/],
  ['worker skipped tests', f => { f.values.worker.skipped = 1; }, /all tests must pass/],
  ['workflow wrong build receipt', f => { f.values.workflow.build.sha256 = 'a'.repeat(64); }, /different build receipt/],
  ['hair old JAR', f => { f.values.hair.build.jarSha256 = 'b'.repeat(64); }, /different JAR/],
  ['candidate hash missing', f => { delete f.values.build.webJar.sha256; }, /missing SHA-256/],
  ['artifact hash missing', f => { delete f.values.hair.screenshots[0].sha256; }, /missing SHA-256/],
  ['worker malformed XML', f => { f.write('.run/worker/tests.xml', '<testsuites><testsuite tests="1" failures="0" errors="0" skipped="0"><testcase classname="tests.test_main" name="ok" />'); f.values.worker.evidenceHashes = f.manifest(['.run/worker/tests.log', '.run/worker/tests.xml']); }, /complete pytest suite/],
  ['worker XML omits current module', f => { f.write('worker/tests/test_other.py', 'test_other'); f.values.worker.testFileHashes = f.manifest(['worker/tests/test_main.py', 'worker/tests/test_other.py']); }, /XML omits test module/],
  ['candidate bytes changed', f => f.write('.run/build/build/studio-backend-0.1.0.jar', 'tampered'), /hash mismatch/],
  ['workflow running', f => { f.values.workflow.status = 'running'; }, /status must be passed/],
  ['hair running', f => { f.values.hair.status = 'running'; }, /status must be passed/],
  ['failed workflow check', f => { f.values.workflow.checks[1].passed = false; }, /every check must pass/],
  ['no workflow checks', f => { f.values.workflow.checks = []; }, /missing checks/],
  ['cleanup missing', f => { f.values.workflow.lifecycle.pop(); }, /lifecycle not closed/],
  ['cleanup remaining process', f => { f.values.workflow.lifecycle[2].remaining = [30]; }, /failed service cleanup/],
  ['cleanup misses started worker', f => { f.values.workflow.lifecycle[2].stopped = [10, 30]; }, /does not cover/],
  ['cleanup misses child identity', f => { f.values.workflow.lifecycle[2].stopped = [10, 20]; }, /identity lacks cleanup/],
  ['cleanup error overrides passed', f => { f.values.hair.cleanupError = 'busy'; }, /failure evidence/],
  ['bytecode changed', f => f.write('worker/studio_worker/__pycache__/main.pyc', 'different'), /bytecode before/],
  ['workflow protection unconfirmed', f => { f.values.workflow.protectedUnchanged.data = false; }, /preservation not confirmed/],
  ['build protection hashes wrong', f => { f.values.build.officialDataBefore['data/keep.txt'] = 'a'.repeat(64); }, /Current data/],
  ['hair product changed', f => f.write('backend/src/main/App.java', 'changed'), /Hair current product/],
  ['artifact changed', f => f.write('.run/hair/screenshot.png', 'changed'), /hash mismatch/],
  ['brush count-only success', f => { f.values.brush.suites = []; }, /coverage missing/],
  ['brush missing creative case', f => { f.values.brush.suites[0].specs.pop(); f.values.brush.stats.expected = 1; }, /coverage missing/],
  ['brush flaky', f => { f.values.brush.stats.flaky = 1; }, /only passed/],
  ['brush failing nested result', f => { f.values.brush.suites[0].specs[0].tests[0].results[0].status = 'failed'; }, /non-passed attempt/],
  ['brush expected failure', f => { f.values.brush.suites[0].specs[0].tests[0].expectedStatus = 'failed'; }, /expected-failure/],
  ['brush global error', f => { f.values.brush.errors = [{message: 'teardown failed'}]; }, /failure evidence/],
];
for (const [name, mutate, expected] of rejectionCases) test(name, t => {
  const f = fixture(t); mutate(f); const {result, evidence} = f.run(['--check-only']);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.ok(evidence); assert.equal(evidence.status, 'failed'); assert.equal(evidence.selected, false);
  assert.match(evidence.error, expected);
  assert.equal(f.digest(evidence.auditReport.file), evidence.auditReport.sha256);
  for (const ref of Object.values(evidence.inputs)) assert.equal(f.digest(ref.snapshot), ref.sha256);
});

test('does not discover unrelated .run receipts or follow links in evidence paths', t => {
  const f = fixture(t);
  f.write('.run/unrelated/poison/report.json', 'not JSON');
  assert.equal(f.run().result.status, 0);
  // Junction creation on Windows does not require symlink privilege.
  fs.symlinkSync(f.p('.run/worker'), f.p('.run/linked-worker'), process.platform === 'win32' ? 'junction' : 'dir');
  f.names.worker = '.run/linked-worker/report.json';
  const {result, evidence} = f.run();
  assert.equal(result.status, 1); assert.match(evidence.error, /Linked or special path/);
});

test('existing selector lock fails without replacing another audit evidence', t => {
  const f = fixture(t); f.write('.run/r59-selector.lock', 'other owner'); f.write('verification/R59-EVIDENCE.json', '{"owner":"other"}');
  const {result, evidence} = f.run(); assert.equal(result.status, 1); assert.deepEqual(evidence, {owner: 'other'});
  assert.equal(fs.readFileSync(f.p('.run/r59-selector.lock'), 'utf8'), 'other owner');
});

test('unknown and duplicate CLI options fail before writing audit output', t => {
  const f = fixture(t);
  for (const flags of [['--publish'], ['--check-only', '--check-only'], ['--build=' + f.names.build]]) {
    const {result, evidence} = f.run(flags); assert.equal(result.status, 1); assert.equal(evidence, null);
  }
});
