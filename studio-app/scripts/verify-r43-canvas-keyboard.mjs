import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { root, python } from './environment.mjs';

const reportPath = path.resolve(root, process.argv[2] || '');
assert.ok(process.argv[2], 'Supply a successful isolated full-web build report');
const build = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
assert.equal(build.status, 'passed'); assert.ok(build.webJar);
const hash = p => createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const rel = p => path.relative(root, p).replaceAll('\\', '/');
const jar = path.resolve(root, build.webJar.path); assert.equal(hash(jar), build.webJar.sha256);
const run = path.join(root, '.run', 'r43-canvas-keyboard-' + randomUUID());
fs.mkdirSync(run); const staticRoot = path.join(run, 'static'); fs.mkdirSync(staticRoot);
fs.copyFileSync(import.meta.filename, path.join(run, 'runner.mjs'));
const report = { status: 'running', startedAt: new Date().toISOString(), runDir: rel(run),
  build: { report: rel(reportPath), sha256: hash(reportPath), jar: rel(jar), jarSha256: hash(jar) },
  scope: 'Canvas Space key ownership, focus interruption, native buttons and draft preservation using exact packaged web assets',
  limits: ['HTTP business responses are explicit existing test fixtures; no real import/export or Worker claim',
    'Repeat and window blur are explicit injections; focus transfers partly use DOM focus. Native Space/Tab/Enter and button activation use headless Edge; no real cross-window or screen-reader claim',
    'No desktop application or visible browser; no production data access'],
  inputs: {}, checks: [], processIdentities: [] };
const write = () => fs.writeFileSync(path.join(run, 'report.json'), JSON.stringify(report, null, 2) + '\n');
for (const p of ['frontend/tests/browser/canvas-keyboard.spec.ts', 'frontend/tests/browser/backend.fixture.ts']) {
  report.inputs[p] = hash(path.join(root, p)); fs.copyFileSync(path.join(root, p), path.join(run, path.basename(p)));
}
write();
const unpack = spawnSync(python, ['-B', '-X', 'utf8', '-c', `import json,sys,zipfile,pathlib,hashlib
request=json.load(sys.stdin); dest=pathlib.Path(request['dest']).resolve(); manifest={}
with zipfile.ZipFile(request['jar']) as z:
 for item in z.infolist():
  prefix='BOOT-INF/classes/static/'
  if not item.filename.startswith(prefix) or item.is_dir():continue
  name=item.filename[len(prefix):]; out=(dest/name).resolve()
  if not out.is_relative_to(dest):raise RuntimeError('Unsafe archive path')
  data=z.read(item);out.parent.mkdir(parents=True,exist_ok=True);out.write_bytes(data)
  manifest[name]=hashlib.sha256(data).hexdigest()
print(json.dumps(manifest))`], { input: JSON.stringify({ jar, dest: staticRoot }), encoding: 'utf8', windowsHide: true });
assert.equal(unpack.status, 0, unpack.stderr); report.assets = JSON.parse(unpack.stdout);
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.ico': 'image/x-icon' };
const server = http.createServer((req, res) => {
  try {
    const requested = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
    const name = requested === '/' ? 'index.html' : requested.slice(1);
    if (!Object.hasOwn(report.assets, name)) { res.writeHead(404); res.end(); return; }
    const file = path.join(staticRoot, name);
    res.writeHead(200, { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    fs.createReadStream(file).pipe(res);
  } catch { res.writeHead(400); res.end(); }
});
let child, monitor, timer, port;
const processHelper = `import sys,json,psutil
r=json.load(sys.stdin);found={}
def same(i):
 try:
  p=psutil.Process(i['pid']);return p if abs(p.create_time()-i['created'])<.001 else None
 except psutil.NoSuchProcess:return None
for i in r.get('known',[]):
 p=same(i)
 if p:found[p.pid]=p
if r.get('pid'):
 try:
  p=psutil.Process(r['pid'])
  if p.ppid()!=r['parent']:raise RuntimeError('Unexpected child owner')
  found[p.pid]=p
 except psutil.NoSuchProcess:pass
for p in list(found.values()):
 try:
  for q in p.children(recursive=True):found[q.pid]=q
 except psutil.NoSuchProcess:pass
items=[]
for p in found.values():
 try:items.append({'pid':p.pid,'created':p.create_time(),'command':p.cmdline()})
 except psutil.NoSuchProcess:pass
if r['op']=='stop':
 alive=[]
 for i in reversed(items):
  p=same(i)
  if p:
   try:p.terminate();alive.append(p)
   except psutil.NoSuchProcess:pass
 _,left=psutil.wait_procs(alive,timeout=5)
 if left:raise RuntimeError('Owned processes remain: '+str([p.pid for p in left]))
 print(json.dumps({'stopped':[p.pid for p in alive],'remaining':[]}))
else:print(json.dumps(items))`;
function processes(op) {
  const result = spawnSync(python, ['-B', '-X', 'utf8', '-c', processHelper], {
    input: JSON.stringify({ op, parent: process.pid, pid: child?.exitCode === null ? child.pid : undefined,
      known: report.processIdentities }), encoding: 'utf8', windowsHide: true, timeout: 15000 });
  assert.equal(result.status, 0, result.stderr); return JSON.parse(result.stdout);
}
function remember() {
  for (const item of processes('remember')) if (!report.processIdentities.some(p => p.pid === item.pid && p.created === item.created)) report.processIdentities.push(item);
}
try {
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  port = server.address().port; report.port = port;
  const results = path.join(run, 'results.json'), config = path.join(run, 'playwright.config.mjs');
  fs.writeFileSync(config, `import { defineConfig } from ${JSON.stringify(pathToFileURL(path.join(root, 'frontend/node_modules/@playwright/test/index.mjs')).href)};
export default defineConfig(${JSON.stringify({ testDir: path.join(root, 'frontend/tests/browser'), testMatch: 'canvas-keyboard.spec.ts',
    timeout: 25000, expect: { timeout: 4000 }, workers: 1, fullyParallel: false, retries: 0,
    outputDir: path.join(run, 'test-results'), reporter: [['json', { outputFile: results }]],
    use: { baseURL: `http://127.0.0.1:${port}`, channel: 'msedge', headless: true,
      viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce', screenshot: 'only-on-failure', trace: 'retain-on-failure' } })});`);
  const fd = fs.openSync(path.join(run, 'playwright.log'), 'wx');
  child = spawn(process.execPath, [path.join(root, 'frontend/node_modules/@playwright/test/cli.js'), 'test', '--config', config],
    { cwd: path.join(root, 'frontend'), windowsHide: true, stdio: ['ignore', fd, fd],
      env: { ...process.env, TEMP: run, TMP: run, TMPDIR: run, PYTHONDONTWRITEBYTECODE: '1' } });
  child.once('close', () => fs.closeSync(fd));
  monitor = setInterval(() => { try { remember(); } catch (e) { report.monitorError = String(e); } }, 1000);
  timer = setTimeout(() => { report.timedOut = true; try { processes('stop'); } catch (e) { report.timeoutCleanupError = String(e); } }, 180000);
  report.exitStatus = await new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', resolve); });
  clearTimeout(timer); clearInterval(monitor);
  if (fs.existsSync(results)) {
    const data = JSON.parse(fs.readFileSync(results, 'utf8')); report.resultFile = rel(results); report.stats = data.stats;
    const collect = suite => { for (const spec of suite.specs || []) report.checks.push({ title: spec.title, passed: spec.ok,
      results: spec.tests.map(t => ({ status: t.status, results: t.results.map(r => ({ status: r.status, error: r.error?.message })) })) });
      for (const nested of suite.suites || []) collect(nested); };
    for (const suite of data.suites || []) collect(suite);
  }
  assert.equal(report.exitStatus, 0, 'Canvas keyboard checks failed; see results.json and playwright.log');
  assert.equal(report.checks.length, 7); assert.ok(report.checks.every(c => c.passed));
  report.status = 'passed';
} catch (error) { report.status = 'failed'; report.error = error.stack || String(error); }
finally {
  clearInterval(monitor); clearTimeout(timer);
  try { report.cleanup = processes('stop'); } catch (error) { report.cleanupError = String(error); report.status = 'failed'; }
  server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
  if (port) {
    const probe = net.createServer();
    try { await new Promise((resolve, reject) => { probe.once('error', reject); probe.listen(port, '127.0.0.1', resolve); });
      await new Promise(resolve => probe.close(resolve)); report.portReleased = true;
    } catch { report.portReleased = false; report.status = 'failed'; }
  }
  report.inputsUnchanged = Object.entries(report.inputs).every(([p, h]) => hash(path.join(root, p)) === h);
  report.buildUnchanged = hash(jar) === build.webJar.sha256;
  if (!report.inputsUnchanged || !report.buildUnchanged || report.monitorError || report.timedOut) report.status = 'failed';
  report.finishedAt = new Date().toISOString(); write();
  console.log(JSON.stringify({ status: report.status, checks: report.checks.length, report: rel(path.join(run, 'report.json')) }));
}
process.exitCode = report.status === 'passed' ? 0 : 1;
