import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolveRuntimeBuild } from './runtime-build.mjs';
import { POINTER } from './select-r63-web-build.mjs';

const root=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const frontend=path.join(root,'frontend');
const run='.run/r76-locate-move-'+randomUUID();
const absolute=path.join(root,run);
fs.mkdirSync(absolute,{recursive:true});
const hash=b=>createHash('sha256').update(b).digest('hex');
const rel=f=>path.relative(root,f).replaceAll('\\','/');
const spec='frontend/tests/browser/r76-locate-move.spec.ts';
const report={status:'running',startedAt:new Date().toISOString(),runDir:run,headless:true,api:'Playwright fixture only',checks:[]};
let code=1;
try {
  const before=fs.readFileSync(path.join(root,POINTER));
  const build=resolveRuntimeBuild({projectRoot:root});
  report.selectedBuild={jar:rel(build.jar),sha256:build.sha256,sourceReceipt:JSON.parse(before).sourceReceipt};
  report.test={file:spec,sha256:hash(fs.readFileSync(path.join(root,spec)))};
  const cli=path.join(frontend,'node_modules/@playwright/test/cli.js');
  const result=spawnSync(process.execPath,[cli,'test','tests/browser/r76-locate-move.spec.ts','--reporter=json','--workers=1'],
    {cwd:frontend,encoding:'utf8',windowsHide:true,timeout:240000,maxBuffer:16*1024*1024});
  fs.writeFileSync(path.join(absolute,'playwright.stdout.json'),result.stdout??'');
  fs.writeFileSync(path.join(absolute,'playwright.stderr.log'),result.stderr??'');
  if(result.error)throw result.error;
  code=result.status??1;
  const data=JSON.parse(result.stdout);
  report.playwright={startTime:data.stats.startTime,durationMs:data.stats.duration,expected:data.stats.expected,
    unexpected:data.stats.unexpected,skipped:data.stats.skipped,flaky:data.stats.flaky,errors:data.errors};
  const cases=data.suites.flatMap(s=>s.specs.map(x=>({name:x.title,passed:x.ok===true,
    status:x.tests[0]?.results[0]?.status,retries:x.tests[0]?.results[0]?.retry??0,
    errors:x.tests[0]?.results[0]?.errors??[]})));
  report.checks=cases;
  const names=['RADIAL','BRUSH','POLYGON'];
  if(code!==0||cases.length!==3||cases.some((c,i)=>!c.passed||c.status!=='passed'||c.retries!==0||!c.name.includes(names[i]))||
    data.stats.expected!==3||data.stats.unexpected!==0||data.stats.flaky!==0||data.stats.skipped!==0||data.errors.length)
    throw new Error('Three locator-move regression cases did not all pass cleanly');
  if(hash(fs.readFileSync(path.join(root,spec)))!==report.test.sha256)throw new Error('Test source changed during run');
  const after=fs.readFileSync(path.join(root,POINTER));if(!after.equals(before))throw new Error('Selected build changed during test');
  report.status='passed';
} catch(e) { report.status='failed';report.error=String(e?.stack??e); }
finally {
  report.finishedAt=new Date().toISOString();
  fs.writeFileSync(path.join(absolute,'report.json'),JSON.stringify(report,null,2)+'\n',{flag:'wx'});
  console.log(JSON.stringify({report:run+'/report.json',status:report.status,checks:report.checks.length,jarSha256:report.selectedBuild?.sha256}));
}
if(report.status!=='passed')process.exitCode=1;
