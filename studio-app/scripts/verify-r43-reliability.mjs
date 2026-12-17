import fs from 'node:fs';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { root, findMaven } from './environment.mjs';

// Frozen source copy + independent POM: never compile or report into backend/target.
const fullWeb = process.argv.includes('--full-web');
// Native configuration avoids esbuild traversing parent directories in restricted sandboxes.
const nativeConfig = process.argv.includes('--native-config');
const configArgs = nativeConfig ? ['--configLoader','native'] : [];
const inheritPath = process.argv.find(a => a.startsWith('--inherit-backend='))?.slice('--inherit-backend='.length);
if (inheritPath && !fullWeb) throw new Error('--inherit-backend requires --full-web');
const run = path.join(root, '.run', 'r43-reliability-' + randomUUID());
fs.mkdirSync(run, { recursive: true });
const temp = path.join(run, 'tmp'); fs.mkdirSync(temp);
const rel = p => path.relative(root, p).replaceAll('\\', '/');
const sha = p => createHash('sha256').update(fs.readFileSync(p)).digest('hex');
function files(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const p = path.join(dir, e.name);
    if (e.isSymbolicLink()) throw new Error('Unexpected symlink: ' + p);
    return e.isDirectory() ? files(p) : [p];
  }).sort();
}
function manifest(dir) { return Object.fromEntries(files(dir).map(p => [rel(p), sha(p)])); }
// Include build/config inputs as well as runtime sources; compare the complete set after build.
function frontendInventory() {
  const frontend = path.join(root, 'frontend');
  const inputs = ['src', 'public'].flatMap(d => files(path.join(frontend, d)));
  for (const entry of fs.readdirSync(frontend, {withFileTypes: true})) {
    const name = entry.name, p = path.join(frontend, name);
    if (entry.isSymbolicLink()) throw new Error('Unexpected frontend symlink: ' + p);
    if (entry.isDirectory() && ['config', 'configs'].includes(name)) inputs.push(...files(p));
    else if (entry.isFile() && /^(?:package(?:-lock)?\.json|npm-shrinkwrap\.json|(?:pnpm-lock|yarn\.lock|bun\.lockb?)(?:\.yaml)?|index\.html|tsconfig.*\.json|.*\.config\.[^.]+|\.env(?:\..*)?|\.npmrc)$/.test(name)) inputs.push(p);
  }
  return Object.fromEntries(inputs.map(p => [rel(p), sha(p)]).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
}

const protectedDirs = ['backend/target', 'frontend/dist'];
const protectedBefore = Object.fromEntries(protectedDirs.map(p => [p, manifest(path.join(root, p))]));
// Read-only file hashes; never open the official database through SQLite.
const dataBefore = manifest(path.join(root, 'data'));
const source = path.join(run, 'source');
for (const sub of ['backend/src/main', 'database/migrations', ...(fullWeb ? ['contracts/fixtures','backend/src/test/resources'] : [])]) {
  // Copy file bytes only; directory ACL/attribute copying can fail under Windows sandboxing.
  for (const p of files(path.join(root, sub))) {
    const dest = path.join(source, path.relative(root,p));
    fs.mkdirSync(path.dirname(dest), {recursive:true}); fs.writeFileSync(dest,fs.readFileSync(p));
  }
}
const selected = files(path.join(root, 'backend/src/test/java')).filter(p => fullWeb || /[\\/]R43(?:Migration|Security|Library|Artifact).*\.java$/.test(p));
if (!selected.length) throw new Error('No R43 test sources');
const inherited = fullWeb ? [] : ['MigrationIntegrationTest.java', 'HttpIntegrationTest.java', 'LocalSessionRecoveryTest.java', 'BatchDownloadIntegrationTest.java'];
for (const p of [...selected, ...inherited.map(n => path.join(root, 'backend/src/test/java/cn/digitaltart/studio', n))]) {
  const dest = path.join(source, path.relative(root, p));
  fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.copyFileSync(p, dest);
}
fs.copyFileSync(path.join(root, 'backend/pom.xml'), path.join(source, 'backend/pom.original.xml'));
fs.copyFileSync(import.meta.filename, path.join(run, 'verify-r43-reliability.snapshot.mjs'));
const escaped = s => s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
const posix = p => escaped(p.replaceAll('\\','/'));
let pom = fs.readFileSync(path.join(root, 'backend/pom.xml'), 'utf8');
pom = pom.replace('<build>', '<build>\n<directory>' + posix(path.join(run,'build')) + '</directory>');
pom = pom.replace('<plugins>', '<plugins>\n' +
  '<plugin><groupId>org.apache.maven.plugins</groupId><artifactId>maven-surefire-plugin</artifactId><configuration>' +
  '<reportsDirectory>' + posix(path.join(run,'reports')) + '</reportsDirectory>' +
  '<argLine>-Djava.io.tmpdir=&quot;' + posix(temp) + '&quot; -Djava.awt.headless=true</argLine>' +
  '<systemPropertyVariables><r43.runDir>' + posix(run) + '</r43.runDir>' +
  '<junit.jupiter.execution.parallel.enabled>false</junit.jupiter.execution.parallel.enabled>' +
  '<junit.jupiter.tempdir.cleanup.mode.default>NEVER</junit.jupiter.tempdir.cleanup.mode.default>' +
  '</systemPropertyVariables></configuration></plugin>');
const pomPath = path.join(source,'backend/pom.xml'); fs.writeFileSync(pomPath,pom);
const receipt = { status:'running', startedAt:new Date().toISOString(), runDir:rel(run),
  nativeConfig,
  scope:fullWeb ? 'Full frontend and backend regression + isolated web JAR; no live workflow or whole-stage claim' : 'Library organization + ZIP storage recovery + A14/A17; genuine 001_init.sql v1 fixtures, no packaged-build or whole-stage claim',
  inputs:manifest(source), inheritedTests:inherited,
  limits:['No production-data migration', 'No desktop or browser run', 'No physical disk-loss/power-loss simulation',
    'Synthetic local resources establish references, not model inference or image quality'],
};
const report = path.join(run,'report.json');
const write = () => fs.writeFileSync(report,JSON.stringify(receipt,null,2)+'\n'); write();
console.log('R43 isolated run: '+run);
try {
  if (inheritPath) {
    const previousPath = path.resolve(root,inheritPath), previous = JSON.parse(fs.readFileSync(previousPath,'utf8'));
    if (previous.status !== 'passed' || !previous.webJar || !previous.totals?.tests || previous.totals.failures || previous.totals.errors || previous.totals.skipped)
      throw new Error('Backend inheritance requires successful full-web regression');
    const backendOnly = p => (p.startsWith('backend/src/') && !p.startsWith('backend/src/main/resources/static/')) || p.startsWith('database/migrations/') || p === 'backend/pom.original.xml';
    const normalize = inputs => Object.fromEntries(Object.entries(inputs).map(([p,h]) => [p.split('/source/').slice(1).join('/source/'),h]).filter(([p]) => backendOnly(p)).sort(([a],[b])=>a.localeCompare(b)));
    if (JSON.stringify(normalize(previous.inputs)) !== JSON.stringify(normalize(receipt.inputs))) throw new Error('Backend source, tests, migrations or POM changed; cannot inherit');
    receipt.backendTestEvidence = {kind:'inherited-exact-inputs',report:rel(previousPath),sha256:sha(previousPath),totals:previous.totals};
    receipt.scope = 'Frontend regression + fresh isolated web JAR; backend tests inherited with exact source/test/migration/POM hashes';write();
  }
  if (fullWeb) {
    const frontend = path.join(root,'frontend');
    receipt.frontendInputs = frontendInventory(); write();
    for (const [label, executable, args] of [
      ['typecheck',process.execPath,[path.join(frontend,'node_modules/vue-tsc/bin/vue-tsc.js'),'--noEmit']],
      ['frontend-tests',process.execPath,[path.join(frontend,'node_modules/vitest/vitest.mjs'),'run',...configArgs,...(nativeConfig ? ['--pool=threads'] : []),'--maxWorkers=1','--no-file-parallelism','--reporter=json','--outputFile='+path.join(run,'frontend-tests.json')]],
      ['frontend-build',process.execPath,[path.join(frontend,'node_modules/vite/bin/vite.js'),'build',...configArgs,'--outDir',path.join(source,'backend/src/main/resources/static')]],
    ]) {
      const fd=fs.openSync(path.join(run,label+'.log'),'wx');
      const result=spawnSync(executable,args,{cwd:frontend,windowsHide:true,stdio:['ignore',fd,fd],timeout:240000,env:{...process.env,TEMP:temp,TMP:temp,TMPDIR:temp}}); fs.closeSync(fd);
      if(result.status!==0) throw new Error(label+' failed: '+result.status+' '+(result.error?.message??'')+'; inspect '+label+'.log');
      console.log(label+' passed');
    }
    receipt.frontendInputsUnchanged = JSON.stringify(frontendInventory()) === JSON.stringify(receipt.frontendInputs);
    receipt.inputs=manifest(source); write();
  }
  const home = findMaven(); if (!home) throw new Error('Cached Maven required');
  const boot = fs.readdirSync(path.join(home,'boot')).find(n => n.startsWith('plexus-classworlds') && n.endsWith('.jar'));
  const args = ['-Djava.io.tmpdir='+temp, '-Djava.awt.headless=true', '-Dmaven.home='+home,
    '-Dmaven.multiModuleProjectDirectory='+path.dirname(pomPath), '-Dclassworlds.conf='+path.join(home,'bin/m2.conf'),
    '-classpath',path.join(home,'boot',boot),'org.codehaus.plexus.classworlds.launcher.Launcher',
    '-o','-f',pomPath,'-Dstyle.color=never',
    ...(fullWeb ? [...(inheritPath ? ['-Dmaven.test.skip=true'] : []),'package'] : ['-Dtest=R43Migration*Test,R43Security*Test,R43Library*Test,R43Artifact*Test,MigrationIntegrationTest,HttpIntegrationTest,LocalSessionRecoveryTest,BatchDownloadIntegrationTest','test'])];
  receipt.command = { executable:'java', args, cwd:path.dirname(pomPath), windowsHide:true, offline:true }; write();
  const log = path.join(run,'maven.log'), fd = fs.openSync(log,'wx');
  const result = spawnSync('java',args,{cwd:path.dirname(pomPath),windowsHide:true,stdio:['ignore',fd,fd],
    timeout:fullWeb ? 600000 : 240000, env:{...process.env,TEMP:temp,TMP:temp,TMPDIR:temp}}); fs.closeSync(fd);
  receipt.exitStatus=result.status; receipt.error=result.error?.message;
  if(fullWeb && result.status===0) { const jar=path.join(run,'build/studio-backend-0.1.0.jar'); receipt.webJar={path:rel(jar),sha256:sha(jar)}; }
  receipt.suites = files(path.join(run,'reports')).filter(p => /TEST-.*\.xml$/.test(p)).map(p => {
    const text = fs.readFileSync(p,'utf8'), tag=text.match(/<testsuite\b[^>]*>/)?.[0]||'';
    const attr = name => tag.match(new RegExp('\\b'+name+'="([^"]*)"'))?.[1];
    return {file:rel(p),sha256:sha(p),name:attr('name'),tests:Number(attr('tests')),failures:Number(attr('failures')),
      errors:Number(attr('errors')),skipped:Number(attr('skipped'))};
  });
  receipt.totals = receipt.suites.reduce((a,s) => { for(const k of ['tests','failures','errors','skipped']) a[k]+=s[k];return a; },
    {tests:0,failures:0,errors:0,skipped:0});
  if (inheritPath && result.status===0) receipt.totals = receipt.backendTestEvidence.totals;
  receipt.protectedBuildsUnchanged = protectedDirs.every(p => JSON.stringify(manifest(path.join(root,p)))===JSON.stringify(protectedBefore[p]));
  receipt.officialDataUnchanged = JSON.stringify(manifest(path.join(root,'data')))===JSON.stringify(dataBefore);
  receipt.protectedBefore = protectedBefore; receipt.officialDataBefore = dataBefore;
  receipt.sourceCopyUnchanged = JSON.stringify(manifest(source))===JSON.stringify(receipt.inputs);
  receipt.evidence = files(path.join(run,'evidence')).map(p => ({file:rel(p),sha256:sha(p)}));
  receipt.status = result.status===0 && receipt.totals.tests>0 && !receipt.totals.failures && !receipt.totals.errors &&
    !receipt.totals.skipped && receipt.protectedBuildsUnchanged && receipt.officialDataUnchanged && receipt.sourceCopyUnchanged && (!fullWeb || receipt.frontendInputsUnchanged) ? 'passed':'failed';
  console.log(fs.readFileSync(log,'utf8').slice(-9000));
} catch(e) { receipt.status='failed';receipt.error=e.stack||String(e); }
finally { receipt.finishedAt=new Date().toISOString();write(); console.log(JSON.stringify({report:rel(report),status:receipt.status,totals:receipt.totals})); }
process.exitCode=receipt.status==='passed'?0:1;
