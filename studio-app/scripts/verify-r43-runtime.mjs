import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { root, python } from './environment.mjs';
import { resolveRuntimeBuild, selectWebBuild } from './runtime-build.mjs';
const run = path.join(root,'.run','r43-runtime-'+randomUUID()); fs.mkdirSync(run);
const hash = p => createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const report = {status:'running',runDir:path.relative(root,run),startedAt:new Date().toISOString(),checks:[],limits:['Web launcher only, no desktop or visible browser','Isolated data; no official database migration']};
const save=()=>fs.writeFileSync(path.join(run,'report.json'),JSON.stringify(report,null,2)+'\n');
function tree(dir) {
 if(!fs.existsSync(dir))return {};
 return Object.fromEntries(fs.readdirSync(dir,{withFileTypes:true}).flatMap(e=>{
  const p=path.join(dir,e.name);assert.ok(!e.isSymbolicLink(),'Linked protected input');
  return e.isDirectory()?Object.entries(tree(p)):[[path.relative(root,p).replaceAll('\\','/'),hash(p)]];
 }));
}
const protectedBefore=Object.fromEntries(['data','backend/target','frontend/dist'].map(p=>[p,tree(path.join(root,p))]));
report.sourceHashes=Object.fromEntries(['scripts/dev.mjs','scripts/runtime-build.mjs','scripts/verify-r43-runtime.mjs'].map(p=>[p,hash(path.join(root,p))]));
fs.copyFileSync(import.meta.filename,path.join(run,'runner.mjs'));

const check=(name,result={})=>{report.checks.push({name,passed:true,...result});save();};
const fixture=path.join(run,'fixture');fs.mkdirSync(path.join(fixture,'backend/target'),{recursive:true});
const legacy=path.join(fixture,'backend/target/studio-backend-0.1.0.jar');fs.writeFileSync(legacy,'legacy-fixture');
const candidate=path.join(fixture,'candidate.jar');fs.writeFileSync(candidate,'candidate-fixture');
const selected=selectWebBuild(candidate,{projectRoot:fixture});assert.equal(resolveRuntimeBuild({projectRoot:fixture}).jar,fs.realpathSync(candidate));
check('select and resolve a verified build');
assert.equal(resolveRuntimeBuild({projectRoot:fixture,backendOnly:true}).jar,legacy);check('backend-only keeps explicit backend development build');
fs.appendFileSync(candidate,'tampered');assert.throws(()=>resolveRuntimeBuild({projectRoot:fixture}),/SHA-256/);check('changed JAR refuses launch');
fs.writeFileSync(candidate,'candidate-fixture');const manifest=path.join(fixture,'releases/current-web-build.json');
fs.writeFileSync(manifest,JSON.stringify({...selected,databaseVersion:3}));assert.throws(()=>resolveRuntimeBuild({projectRoot:fixture}),/数据库版本/);check('wrong database manifest refuses launch');
fs.writeFileSync(manifest,JSON.stringify({...selected,jar:'../outside.jar'}));fs.writeFileSync(path.join(run,'outside.jar'),'outside');assert.throws(()=>resolveRuntimeBuild({projectRoot:fixture}),/越界/);check('manifest path cannot leave project');
selectWebBuild(candidate,{projectRoot:fixture});selectWebBuild(legacy,{projectRoot:fixture});assert.equal(resolveRuntimeBuild({projectRoot:fixture}).jar,fs.realpathSync(legacy));check('successful rebuild replaces previous selection');

const buildReport=path.resolve(root,process.argv[2]||'');assert.ok(process.argv[2],'Provide successful R43 full-web report');
const build=JSON.parse(fs.readFileSync(buildReport,'utf8'));assert.equal(build.status,'passed');
const sourceJar=path.resolve(root,build.webJar.path);assert.equal(hash(sourceJar),build.webJar.sha256);
const oldJar=path.join(root,'backend/target/studio-backend-0.1.0.jar');const oldHash=hash(oldJar);
const release=path.join(root,'releases/r43-web',build.webJar.sha256.slice(0,16));fs.mkdirSync(release,{recursive:true});
const jar=path.join(release,'studio-backend-0.1.0.jar');
if(fs.existsSync(jar))assert.equal(hash(jar),build.webJar.sha256);else fs.copyFileSync(sourceJar,jar,fs.constants.COPYFILE_EXCL);
report.sourceReceipt={path:path.relative(root,buildReport),sha256:hash(buildReport)};
const liveManifest=path.join(root,'releases/current-web-build.json');
const previousManifest=fs.existsSync(liveManifest)?fs.readFileSync(liveManifest):null;
if(previousManifest)fs.writeFileSync(path.join(run,'previous-web-build.json'),previousManifest,{flag:'wx'});
const selectedBuild=selectWebBuild(jar,{sourceReceipt:path.relative(root,buildReport).replaceAll('\\','/')});
report.build=selectedBuild;report.legacyJar={sha256:oldHash,path:path.relative(root,oldJar)};save();
check('current launcher selects tested R43 JAR while preserving R42', {sha256:hash(jar)});
const server=net.createServer();await new Promise(r=>server.listen(0,'127.0.0.1',r));const port=server.address().port;await new Promise(r=>server.close(r));
const data=path.join(run,'data');fs.mkdirSync(data);
const log=fs.openSync(path.join(run,'launcher.log'),'w');let child,identities=[];
const helper=`import json,sys,psutil
r=json.load(sys.stdin)
if r['op']=='remember':
 p=psutil.Process(r['pid']);print(json.dumps([{'pid':q.pid,'created':q.create_time()} for q in [p]+p.children(recursive=True)]))
else:
 results=[]
 for i in reversed(r['identities']):
  try:
   p=psutil.Process(i['pid'])
   if abs(p.create_time()-i['created'])<0.001:
    p.kill()
    try:p.wait(8)
    except psutil.NoSuchProcess:pass
    results.append({'pid':i['pid'],'stopped':True})
  except psutil.NoSuchProcess:results.append({'pid':i['pid'],'stopped':True})
 print(json.dumps(results))
`;
function processInfo(request){const r=spawnSync(python,['-B','-X','utf8','-c',helper],{input:JSON.stringify(request),encoding:'utf8',windowsHide:true,timeout:30000});assert.equal(r.status,0,r.stderr);return JSON.parse(r.stdout);}
function remember(){
 for(const i of processInfo({op:'remember',pid:child.pid}))if(!identities.some(x=>x.pid===i.pid&&x.created===i.created))identities.push(i);
}

try{
 child=spawn(process.execPath,[path.join(root,'scripts/dev.mjs'),'--production','--no-worker'],{cwd:root,windowsHide:true,stdio:['ignore',log,log],env:{...process.env,STUDIO_DATA_DIR:data,STUDIO_PORT:String(port),TEMP:run,TMP:run,PYTHONDONTWRITEBYTECODE:'1'}});
 child.on('error',e=>{report.spawnError=e.message;});
 let health;
 for(let i=0;i<100;i++){
  if(child.exitCode!==null)throw new Error('Launcher exited: '+fs.readFileSync(path.join(run,'launcher.log'),'utf8').slice(-2000));
  remember();
  try{const response=await fetch(`http://127.0.0.1:${port}/api/v1/system/health`,{signal:AbortSignal.timeout(800)});if(response.ok){health=await response.json();break;}}catch{}
  await delay(300);
 }
 assert.equal(health?.data?.databaseVersion,4);check('production launcher reaches schema 4 on isolated port',{databaseVersion:4,port});
 const index=await fetch(`http://127.0.0.1:${port}/`);assert.equal(index.status,200);assert.match(await index.text(),/assets\/index/);check('selected JAR serves bundled web interface');
 const logs=fs.readFileSync(path.join(run,'launcher.log'),'utf8');assert.ok(logs.includes('r43-web'));assert.equal(hash(oldJar),oldHash);
 report.status='passed';
}catch(e){report.status='failed';report.error=e.stack;process.exitCode=1;}
finally{
 if(child?.pid&&child.exitCode===null){try{remember();}catch{}}
 report.cleanup=processInfo({op:'stop',identities});fs.closeSync(log);
 report.legacyJarUnchanged=hash(oldJar)===oldHash;
 const probe=net.createServer();try{await new Promise((resolve,reject)=>{probe.once('error',reject);probe.listen(port,'127.0.0.1',resolve)});await new Promise(r=>probe.close(r));report.portReleased=true;}catch{report.portReleased=false;report.status='failed';process.exitCode=1;}
 if(!report.legacyJarUnchanged){report.status='failed';process.exitCode=1;}
 report.protectedUnchanged=Object.fromEntries(Object.entries(protectedBefore).map(([p,v])=>[p,JSON.stringify(v)===JSON.stringify(tree(path.join(root,p)))]));
 report.sourcesUnchanged=Object.entries(report.sourceHashes).every(([p,h])=>hash(path.join(root,p))===h);
 if(!report.sourcesUnchanged||!Object.values(report.protectedUnchanged).every(Boolean)){report.status='failed';process.exitCode=1;}
 if(report.status!=='passed'&&previousManifest){
  const live=JSON.parse(fs.readFileSync(liveManifest,'utf8'));
  if(live.sha256===selectedBuild.sha256&&live.jar===selectedBuild.jar){fs.writeFileSync(liveManifest,previousManifest);report.previousSelectionRestored=true;}
  else report.previousSelectionRestored=false;
 }
 report.finishedAt=new Date().toISOString();save();console.log(JSON.stringify({status:report.status,checks:report.checks.length,report:path.join(run,'report.json')}));
}
