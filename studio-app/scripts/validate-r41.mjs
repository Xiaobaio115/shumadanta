import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {root,python} from './environment.mjs';
const sha=p=>createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const run=path.join(root,'.run','r41-validation-'+randomUUID());fs.mkdirSync(run,{recursive:true});
const rel=p=>path.relative(root,p).replaceAll('\\','/');
const prior=JSON.parse(fs.readFileSync(path.join(root,'verification/r40-validation.json'),'utf8'));
const sourceInputs=Object.fromEntries([...Object.keys(prior.sourceInputs),"frontend/tests/r41-face-provenance.test.ts","frontend/tests/r41-face-instance.test.ts"].map(p=>[p,sha(path.join(root,p))]));
const receipt={version:'r41-workspace',startedAt:new Date().toISOString(),status:'running',releaseCreated:false,runDir:rel(run),sourceInputs};
const report=path.join(root,'verification/r41-validation.json');assert.ok(!fs.existsSync(report),'Never overwrite a previous receipt');
const write=()=>fs.writeFileSync(report,JSON.stringify(receipt,null,2)+'\n');write();
fs.copyFileSync(path.join(root,'scripts/validate-r41.mjs'),path.join(run,'runner.mjs'));
const env={...process.env,TEMP:run,TMP:run,TMPDIR:run,NODE_COMPILE_CACHE:path.join(run,'node-cache'),PYTHONDONTWRITEBYTECODE:'1',JAVA_TOOL_OPTIONS:((process.env.JAVA_TOOL_OPTIONS||'')+' -Djava.io.tmpdir='+run).trim()};
function exec(args,logname,cwd=root){
 const log=path.join(run,logname),fd=fs.openSync(log,'wx');const startedAt=new Date().toISOString();
 const result=spawnSync(process.execPath,args,{cwd,windowsHide:true,stdio:['ignore',fd,fd],env});fs.closeSync(fd);
 console.log(fs.readFileSync(log,'utf8').slice(-5000));
 assert.equal(result.status,0,result.error?.message||log);
 return {startedAt,finishedAt:new Date().toISOString(),log:rel(log),logSha256:sha(log)};
}
try{
 const resultFile=path.join(run,'frontend-tests.json'),config=path.join(run,'vitest.config.mjs');
 fs.writeFileSync(config,'export default '+JSON.stringify({root:path.join(root,'frontend'),cacheDir:path.join(run,'cache'),test:{include:['tests/**/*.test.ts'],environment:'node',clearMocks:true,cache:false,maxWorkers:2,minWorkers:1,watch:false,reporters:['default','json'],outputFile:{json:resultFile}}})+';\n');
 const testLog=exec([path.join(root,'frontend/node_modules/vitest/vitest.mjs'),'run','--config',config],'frontend-tests.log',path.join(root,'frontend'));
 const tests=JSON.parse(fs.readFileSync(resultFile,'utf8'));assert.equal(tests.success,true);assert.equal(tests.numFailedTests,0);assert.equal(tests.numPendingTests,0);
 receipt.frontend={...testLog,passed:tests.numPassedTests,total:tests.numTotalTests,files:tests.testResults.length,failed:0,fullSuite:true,report:rel(resultFile),reportSha256:sha(resultFile)};write();
 const buildLog=exec([path.join(root,'scripts/rebuild-web.mjs')],'build.log');
 const webFiles={};function walk(p){for(const e of fs.readdirSync(p,{withFileTypes:true})){const q=path.join(p,e.name);if(e.isDirectory())walk(q);else{assert.ok(e.isFile());webFiles[path.relative(path.join(root,'frontend/dist'),q).replaceAll('\\','/')]=sha(q);}}}walk(path.join(root,'frontend/dist'));
 const jar=path.join(root,'backend/target/studio-backend-0.1.0.jar');
 const code='import sys,json,zipfile,hashlib\nwith zipfile.ZipFile(sys.argv[1]) as z:\n print(json.dumps({n[len("BOOT-INF/classes/static/"):]:hashlib.sha256(z.read(n)).hexdigest() for n in z.namelist() if n.startswith("BOOT-INF/classes/static/") and not n.endswith("/")}))';
 const probe=spawnSync(python,['-B','-X','utf8','-c',code,jar],{cwd:root,windowsHide:true,encoding:'utf8',env});assert.equal(probe.status,0,probe.stderr);assert.deepEqual(JSON.parse(probe.stdout),webFiles);
 for(const [p,h]of Object.entries(sourceInputs))assert.equal(sha(path.join(root,p)),h,'Input changed: '+p);
 receipt.sourceInputsUnchangedDuringValidation=true;
 receipt.build={...buildLog,status:'passed',typecheck:true,vite:true,mavenPackage:true,mavenTestsSkipped:true,jarSha256:sha(jar),embeddedStaticMatchesDist:true,webFiles};
 receipt.inherited={java:{scope:'No new Java test run',source:'verification/r40-validation.json'},worker:{scope:'Worker source unchanged; no full Python suite rerun in R41'}};
 receipt.status='code-build-passed-awaiting-live';
}catch(error){receipt.status='failed';receipt.error=error.stack||String(error);process.exitCode=1;}
finally{receipt.finishedAt=new Date().toISOString();write();console.log(JSON.stringify({status:receipt.status,report:rel(report),frontend:receipt.frontend?.passed,jar:receipt.build?.jarSha256}));}
