// One offline candidate. The CLI accepts no alternate roots, receipts or hashes.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {inflateRawSync} from 'node:zlib';
import {atomicReplace} from './select-r61-web-build.mjs';
import {files,current,inherit,fullweb,staticFiles,services,workflow,hair,screenshots,passed,results,flags,check,same,sha,json,now,POINTER,JAR,STATIC,subset,keys,list} from './select-r63-web-build.mjs';

const ROOT=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const INDEX='verification/R63-EVIDENCE.json', EVIDENCE='verification/R66-EVIDENCE.json';
const INPUTS={
  build:['.run/r43-reliability-14656624-c025-4fe8-bcec-4036ff82ed36/report.json','babc21fca089949e5c6a9e55aa6150a0d4ba0dfe14f80e2d17c494116c38ef2a'],
  workflow:['verification/r61-clarity-runtime/run-293ae29e-0feb-4d2f-9671-3323cb828801/report.json','8a2ac89ef2c6f461c99dbecbd05c365037774d44158d72636eb9d3f444a528f5'],
  hair:['.run/r63-hair-repair-ui-9a01af88-230b-4f30-99f9-b933b3268b01/report.json','4c31ee4db4e9f218974665c42018bf8c77ba1d6a05fadd07b6d7e6ab235311f3'],
  glass:['.run/r66-glass-ui-b618a1d1-9085-418f-9543-f5957fe30979/report.json','e6c917721c3b78190c94373b376c46ec7122cad2d09f099b1415940628b40f31'],
  pixels:['verification/r66-glass/results.json','bb6715ceafafe39ea2945df268435fd054ec560f9f16a803022e179b8a7b7e44'],
};
const QUALITY={qualityComplete:false,hairQualityAccepted:false,glassQualityAccepted:false,visualAcceptance:'REQUIRES_REVIEW'};

export function previousPointer(bytes) {
  same(sha(bytes),'9e7684028710fe870d56643397216dc632bda4eb1b0ec5cdbb0c113f92c4ea45','Expected R63 pointer');
  const p=JSON.parse(bytes);
  check(p.version===1 && p.databaseVersion===4 && p.jar===`releases/r63-web/${p.sha256}/${JAR}`,'R63 pointer format');
  return p;
}

function baseline(io,report,previous,p,cur) {
  const index=io.read(INDEX,'e43e0510cd81fb8270fdc707c38172596aebe89b528ef9b7f26323182e97803f');
  same(p.sourceReceipt,index.report.file,'R63 receipt');
  const old=io.read(p.sourceReceipt,index.report.sha256);
  for (const r of [index,old]) check(r.selected===true && r.status==='passed' && r.qualityComplete===false &&
    r.hairQualityAccepted===false && r.visualAcceptance==='REQUIRES_REVIEW','R63 selection');
  same(old.runDir+'/report.json',p.sourceReceipt,'R63 audit location');
  same(index.receipts,old.receipts,'R63 receipts');same(index.inherited,old.inherited,'R63 inheritance');
  same(old.webJar.sha256,p.sha256,'R63 selected JAR');io.ref(p.jar,p.sha256);
  for (const {file,sha256} of Object.values(old.receipts)) {
    same(sha256,old.references[file],'R63 reference '+file);io.ref(file,sha256);
  }
  const anchors={index:old.inherited.index.sha256,plan:old.references['verification/r63-hair/strokes.json'],
    protocol:old.references['verification/r43-hair-guides/protocol.json'],original:old.references['verification/r34-edge/original-decoded.png']};
  const {backup,...chain}=old.inherited, worker={receipts:{}};
  same(backup,{file:old.runDir+'/previous-web-build.json',sha256:chain.pointerSha256},'R63 backup');
  const r61=inherit(io,worker,io.bytes(backup.file,backup.sha256),cur,anchors);
  same(worker.inherited,chain,'R61 chain');same(worker.workerBinding,old.workerBinding,'R63 Worker binding');
  same(worker.receipts.worker,old.receipts.worker,'R63 Worker receipt');
  report.inherited={pointer:p,pointerSha256:sha(previous),receipt:index.report,index:io.ref(INDEX),rerun:false};
  report.workerBinding=worker.workerBinding;report.receipts.worker=worker.receipts.worker;
  const ref=old.receipts.build, base=io.read(ref.file,ref.sha256);
  same(base.runDir+'/report.json',ref.file,'R63 build location');
  same(base.webJar,{path:old.webJar.file,sha256:p.sha256},'R63 build JAR');
  // Re-check the original Maven suites with the archived R63 frontend manifest.
  // Current frontend files are checked separately against the new receipt below.
  for (const [file,hash] of Object.entries(base.frontendInputs)) same(old.references[file],hash,'R63 frontend '+file);
  const totals=fullweb(io,base,{...cur,frontend:base.frontendInputs},r61,{});
  same(totals,old.checks.find(c=>c.name==='fullweb' && c.passed)?.result,'R63 fullweb');
  for (const [file,hash] of Object.entries(report.references)) {
    if (file.startsWith(base.runDir+'/')) same(hash,old.references[file],'R63 archived build '+file);
  }
  return {base,old,anchors};
}

// Both archives are hash-pinned. Compare uncompressed non-web entries, including
// dependencies. Only the embedded isolated POM may differ, checked against source.
function backendEntries(jar,pomHash) {
  const end=jar.lastIndexOf(Buffer.from('504b0506','hex')), entries=Object.create(null);
  check(end>=0 && end+22===jar.length,'JAR end');
  let at=jar.readUInt32LE(end+16);
  for (let i=0;i<jar.readUInt16LE(end+10);i++) {
    check(jar.readUInt32LE(at)===0x02014b50,'JAR directory');
    const n=jar.readUInt16LE(at+28),name=jar.toString('utf8',at+46,at+46+n);
    const pos=jar.readUInt32LE(at+42),len=jar.readUInt32LE(at+20),method=jar.readUInt16LE(at+10);
    at+=46+n+jar.readUInt16LE(at+30)+jar.readUInt16LE(at+32);
    if (name.endsWith('/') || name.startsWith('BOOT-INF/classes/static/')) continue;
    check(!Object.hasOwn(entries,name) && [0,8].includes(method) && jar.readUInt32LE(pos)===0x04034b50,'JAR entry '+name);
    const start=pos+30+jar.readUInt16LE(pos+26)+jar.readUInt16LE(pos+28);
    const data=jar.subarray(start,start+len);
    entries[name]=sha(method===8?inflateRawSync(data,{maxOutputLength:64*1024*1024}):data);
  }
  const pom='META-INF/maven/cn.digitaltart/studio-backend/pom.xml';
  same(at,end,'JAR directory size');same(entries[pom],pomHash,'Embedded POM');delete entries[pom];
  return entries;
}

export function backendEvidence(b,base,ref) {
  same(b.backendTestEvidence,{kind:'inherited-exact-inputs',report:ref.file,sha256:ref.sha256,totals:base.totals},'Backend inheritance');
  same(b.totals,base.totals,'Backend totals');
  for (const field of ['inheritedTests','suites','evidence']) same(b[field],[],field);
  const cmd=JSON.parse(JSON.stringify(base.command).replaceAll(path.basename(base.runDir),path.basename(b.runDir)));
  cmd.args.splice(-1,0,'-Dmaven.test.skip=true');same(b.command,cmd,'Offline package command');
  same(b.exitStatus,0,'Package exit');
}

function build(io,b,cur,{base,old}) {
  const d=b.runDir,source=d+'/source/';passed(b,old.finishedAt);
  flags(b,'nativeConfig frontendInputsUnchanged sourceCopyUnchanged protectedBuildsUnchanged officialDataUnchanged');
  backendEvidence(b,base,old.receipts.build);
  io.snapshot('scripts/verify-r43-reliability.mjs',d+'/verify-r43-reliability.snapshot.mjs');
  same(b.frontendInputs,cur.frontend,'Current frontend');
  const changed=[...new Set([...keys(base.frontendInputs),...keys(cur.frontend)])].filter(k=>base.frontendInputs[k]!==cur.frontend[k]).sort();
  same(changed,['components/BrushOverlay.vue','components/MaskControls.vue','components/PhotoCanvas.vue','domain/brush-coverage.ts','stores/canvas-view.ts','style.css'].map(p=>'frontend/src/'+p),'R66 frontend scope');
  same(b.inputs,io.inventory(d+'/source'),'Frozen inventory');
  const frozen=subset(b.inputs,source,true),pom=frozen['backend/pom.xml'];delete frozen['backend/pom.xml'];
  for (const p of keys(frozen)) if (p.startsWith(STATIC)) delete frozen[p];
  same(frozen,cur.frozen,'Backend, migrations and fixtures vs R63');
  const priorPom=base.runDir+'/source/backend/pom.xml';
  same(io.bytes(source+'backend/pom.xml').toString(),io.bytes(priorPom).toString().replaceAll(base.runDir,d),'Isolated POM');
  same(b.webJar.path,d+'/build/'+JAR,'Candidate path');
  const jar=io.bytes(b.webJar.path,b.webJar.sha256);
  staticFiles(jar,subset(b.inputs,source+STATIC,true));
  const entries=backendEntries(jar,pom);
  same(entries,backendEntries(io.bytes(base.webJar.path,base.webJar.sha256),base.inputs[priorPom]),'R63 packaged backend');
  same({...b.protectedBefore,data:b.officialDataBefore},cur.protected,'Build protected baseline');
  const log=io.bytes(d+'/maven.log','f518b8e02c83c27e7c7c8756f3649575aae7a1f4677223d34f0033f412c294a1').toString();
  check(log.includes('BUILD SUCCESS') && log.includes('Tests are skipped.'),'Maven package log');
  for (const name of ['frontend-build','typecheck','frontend-tests']) io.ref(d+'/'+name+'.log');
  const t=io.read(d+'/frontend-tests.json','7871d7456fc8306a963f0360a0741ce1748a7ebb99091d3af5d556c4fef09bfc');
  check(t.success===true && t.numTotalTests===2420 && t.numPassedTests===2420 &&
    ['numFailedTests','numPendingTests','numTodoTests','numFailedTestSuites','numPendingTestSuites'].every(k=>t[k]===0),'Frontend totals');
  let count=0,brush=0;
  for (const suite of list(t.testResults,'Frontend suites')) {
    same(suite.status,'passed','Frontend suite');
    for (const a of list(suite.assertionResults,'Frontend cases')) {same(a.status,'passed','Frontend case');count++;}
    if (suite.name.replaceAll('\\','/').endsWith('/frontend/tests/brush-coverage.test.ts')) brush+=suite.assertionResults.length;
  }
  same([count,brush],[2420,7],'Frontend and brush tests');
  return {frontendTests:count,brushTests:brush,backendTests:base.totals.tests,backendRerun:false,backendEntries:keys(entries).length,changed};
}

export function glassChecks(g,p) {
  same(g.expectedHttpConflicts,[],'Glass HTTP conflicts');same(g.qualityComplete,false,'Glass quality');
  const [draw,trans,solid,restart]=results(g,[
    'G01 Import full-size glass and draw translucent glass, stem, foot and highlights',
    'G02 Transparent PNG preserves partial coverage',
    'G03 Export same brush with light and dark solid backgrounds',
    'G04 Restart and recover saved brush, re-export RGBA',
  ]);
  same(draw,{size:[2048,1536],strokes:11},'Glass input');
  const exports=[trans.beforeExport,solid.white,solid.black,solid.restored,restart.after];
  const ids=exports.map(e=>e.revisionId);
  check(ids.every(id=>typeof id==='string' && id.length>0) && new Set(ids.slice(0,4)).size===4 && ids[3]===ids[4],'Restart revision');
  same([p.webReport,p.webReportSHA256],INPUTS.glass,'Pixel report origin');
  same(p.jar,g.build.sha256,'Pixel JAR');same(p.source,g.source,'Pixel source');
  same([p.qualityAccepted,p.transparent,p.partial,p.opaque,p.maxAlphaDelta,p.restoredDiff,p.restartDiff],
    [false,2765701,380027,0,0,0,0],'Glass pixel counts and replay');
  for (const e of [trans,restart]) same([e.changedPixels,e.transparentPixels,e.partialPixels],[0,p.transparent,p.partial],'Export counts');
  const {bowl,stem,highlight,rightGlass,outside}=p.regions;
  check(0<bowl && bowl<stem && stem<highlight && highlight<=1 && rightGlass===0 && outside===0,'Glass regions');
  same(p.solids,{0:{maxCodeDifference:0,pixelsBeyondOne:0},255:{maxCodeDifference:1,pixelsBeyondOne:0}},'Solid composites');
  const cmp=p.r64Comparison;
  check(cmp.maxStrokeDeltaPx>=0 && cmp.maxStrokeDeltaPx<0.001 && cmp.rgbChanged===0 && cmp.alphaChanged===14 && cmp.maxAlphaDelta===1,'R64 comparison');
  flags(g.inspection,'draftPreserved undoRedo simpleMode restoredView');
  same(g.inspection.colors,{
    matte:{inside:[54,54,54,255],outside:[0,0,0,255]},
    'on-white':{inside:[247,242,238,255],outside:[255,255,255,255]},
    'on-gray':{inside:[152,141,133,255],outside:[128,128,128,255]},
    'on-black':{inside:[106,87,72,255],outside:[0,0,0,255]},
  },'Inspection colors');
  same(g.inspection.probes.map(q=>[q.x,q.y,q.percent]),[[170,126,21],[209,122,88.7],[221,330,50],[422,170,0],[80,120,0]],'Inspection probes');
  same(p.probes.length,5,'Pixel probe count');
  for (const [i,{x,y,percent}] of g.inspection.probes.entries()) {
    const q=p.probes[i];
    same(q.pixel,[Math.floor(x*2048/640),Math.floor(y*1536/480)],'Original pixel');
    check(q.percent===percent && Number.isFinite(q.replayedPercent) && Math.abs(q.replayedPercent-percent)<=0.050001 &&
      Number.isInteger(q.alphaByte) && q.alphaByte>=0 && q.alphaByte<=255 && Math.abs(q.alphaByte-percent*2.55)<=0.627501,'Probe alpha');
  }
  return exports;
}

export function glassRecipe(recipe,source) {
  const [layer]=recipe.localAdjustments;
  same(recipe.source.originalSha256,source.sha256,'Recipe source');
  check(recipe.localAdjustments.length===1 && layer.enabled===true && layer.kind==='LOCAL_COLOR' && layer.mask.kind==='BRUSH' &&
    layer.mask.inverted===false && layer.mask.strokes.length===11 && layer.mask.strokes.every(s=>s.mode==='ADD'),'Glass brush');
  same(recipe.background,{mode:'TRANSPARENT',foregroundMaskId:layer.id,backgroundBlobId:null},'Transparent background');
}

function glass(io,g,p) {
  const d=g.runDir, images=glassChecks(g,p);
  io.ref(g.source.file,g.source.sha256);
  io.snapshot('scripts/verify-r64-glass-ui.mjs',d+'/runner.mjs');
  io.snapshot('scripts/r66-inspect-brush.mjs',d+'/r66-inspect-brush.mjs');
  io.ref(d+'/runner.mjs','6a4143fcf5b26bb154ed9bd722fe40a3b42dc7b45002e675329e09c4e9d433a9');
  io.ref(d+'/r66-inspect-brush.mjs','ed8eb454726f0c2ae4a93b87b4cad9cab63387eda588848aeae0cc5f21bd6278');
  io.ref('scripts/r64-glass-pixels.py','50cabeb3d06916026df4e29edc0e386d19fa27965c83248a3ce1aca3e31e8ad3');
  const prior='.run/r64-glass-ui-0557b419-b8fa-47a0-bba7-2ebcbfbf922c/glass';
  io.ref(prior+'.json','e73e447e6abc0517edfb2b56a34f84beea40cf465e9b2333c9f7875fd1419ca3');
  io.ref(prior+'.png','29ed3d84fd4b374a25535e3af6b0e640af491ff75f0d4d7d1a25a754fad7d28c');
  screenshots(io,g,['inspection-matte','inspection-on-white','inspection-on-gray','inspection-on-black','paint','glass-ui','white-ui','black-ui','restore-ui']);
  const recipe=io.read(d+'/glass.json','0d9b46533233178982a42edeb31f4c34286d653fa17987ab1cd567cce2c54a78');
  glassRecipe(recipe,g.source);
  for (const [i,name] of ['glass','white','black','restore','restart'].entries()) {
    const image=images[i],color=[null,'#FFFFFF','#000000'][i];
    same(image.file,d+'/'+name+'.png','PNG location');
    const png=io.bytes(image.file,image.sha256);
    same(png.subarray(0,16).toString('hex'),'89504e470d0a1a0a0000000d49484452','PNG header');
    same([png.readUInt32BE(16),png.readUInt32BE(20),png[24],png[25]],[2048,1536,8,color?2:6],'Export format '+name);
    if (i>0 && i<4) same(io.read(d+'/'+name+'.json'),color?{...recipe,background:{...recipe.background,mode:'SOLID',color}}:recipe,'Recipe '+name);
  }
  for (const [name,hash] of Object.entries({overview:'b431134c7a1ed782e4c2c1b524f355aafb6b011b7309743b762589a4342e86e5',
    bowl:'4634f742e59d592bf3b072d3b3063a8134ae43dfe44a7275c4f7c5aed8e2b5cf',foot:'1f706a55e6552bc96d184052e35ee7e6b0ce892a2e7629fd67e3172e0fb4e1dd'}))
    io.ref('verification/r66-glass/'+name+'.png',hash);
  return {probes:p.probes.length,partial:p.partial,restoredDiff:p.restoredDiff,restartDiff:p.restartDiff,r64Comparison:p.r64Comparison};
}

function review(io,report,previous) {
  const pointer=previousPointer(previous),receipts=report.receipts,docs={};
  for (const [key,[file,sha256]] of Object.entries(INPUTS)) {
    const doc=docs[key]=io.read(file,sha256);receipts[key]={file,sha256};
    if (key!=='pixels') same(doc.runDir+'/report.json',file,key+' path');
  }
  const record=(name,result)=>report.checks.push({name,passed:true,result});
  const cur=current(io), history=baseline(io,report,previous,pointer,cur), b=docs.build;
  record('inherited-worker',{tests:report.workerBinding.tests,rerun:false});
  record('fullweb',build(io,b,cur,history));report.webJar={file:b.webJar.path,sha256:b.webJar.sha256};
  for (const key of ['workflow','hair','glass']) {
    const r=docs[key];passed(r,b.finishedAt);
    if (key==='glass') same(r.build,{jar:b.webJar.path,sha256:b.webJar.sha256,sourceReceipt:receipts.build.file},'Glass build');
    else {
      same(r.build,{report:receipts.build.file,sha256:receipts.build.sha256,jar:b.webJar.path,jarSha256:b.webJar.sha256},key+' build');
      same(r.productInputs,cur.product,key+' product');
    }
    same(r.workerSources,cur.worker,key+' Worker');
    same(r.workerBytecodeBefore,cur.bytecode,key+' bytecode before');same(r.workerBytecodeAfter,cur.bytecode,key+' bytecode after');
    flags(r,'productSourcesUnchanged workerSourcesUnchanged workerBytecodeUnchanged');flags(r.protectedUnchanged,'data backend/target frontend/dist');
    services(io,r,key!=='workflow');
    const result=key==='workflow'?workflow(io,r,b,cur,history.old):key==='hair'?hair(io,r,history.anchors):glass(io,r,docs.pixels);
    record(key,{...result,steps:r.checks.length});
  }
}

export function mode(args) {
  check(args.length===0 || (args.length===1 && ['--check-only','--select'].includes(args[0])),'Expected --check-only or --select alone');
  return args[0]==='--select'?'select':'check-only';
}

// The transaction has no direct filesystem access. Only the CLI wires up writes.
export function commitSelection(store,report,previous) {
  const {read,replace,remove,verify,exists}=store,run=report.runDir,output=run+'/report.json';
  const dest=`releases/r66-web/${report.webJar.sha256}/${JAR}`,backup=run+'/previous-web-build.json';
  const pointer=json({version:1,databaseVersion:4,jar:dest,sha256:report.webJar.sha256,selectedAt:now(),sourceReceipt:output});
  let committed=false,reportBytes,ownEvidence;
  try {
    check(!exists(EVIDENCE),'R66 evidence already exists');
    store.prepare(run,dest);
    if (!exists(dest)) replace(dest,read(report.webJar.file),null);
    store.bind(dest,report.webJar.sha256);
    replace(backup,previous,null);report.inherited.backup=store.bind(backup,sha(previous));
    verify(previous);
    replace(POINTER,pointer,previous);committed=true;report.selected=true;
    report.finishedAt=now();report.status='passed';
    const bytes=json(report);replace(output,bytes,null);reportBytes=bytes;
    const evidence=json({schemaVersion:1,status:'passed',selected:true,...QUALITY,report:{file:output,sha256:sha(bytes)},
      receipts:report.receipts,inherited:report.inherited,limits:report.limits});
    function verifyPublished() {
      verify(pointer);check(read(output).equals(bytes),'Concurrent report change');
    }
    verifyPublished();replace(EVIDENCE,evidence,null);ownEvidence=evidence;
    verifyPublished();check(read(EVIDENCE).equals(evidence),'Concurrent evidence change');
  } catch (e) {
    report.status='failed';report.error=e.message;report.finishedAt=now();
    if (committed) {
      try {replace(POINTER,previous,pointer);report.selected=false;report.rollback='restored R63';}
      catch (err) {report.selected=null;report.rollbackError=err.message;}
      if (ownEvidence) try {remove(EVIDENCE,ownEvidence);} catch (err) {report.evidenceRollbackError=err.message;}
      try {replace(output,json(report),reportBytes??null);} catch (err) {report.reportWriteError=err.message;}
    }
    throw new Error(JSON.stringify({error:report.error,run,selected:report.selected,rollback:report.rollback,rollbackError:report.rollbackError,
      evidenceRollbackError:report.evidenceRollbackError,reportWriteError:report.reportWriteError}));
  }
}

const locks=[59,60,61,63,66].map(n=>`.run/r${n}-selector.lock`);
function audit(select) {
  const report={schemaVersion:1,mode:select?'select':'check-only',startedAt:now(),status:'running',selected:false,...QUALITY,
    checks:[],references:{},receipts:{},limits:[
      'Offline audit of pinned receipts. Backend inherited from R63 and Worker via R63 from R61, neither rerun.',
      'Glass has a source stability flag, no independent product inventory. Hair and glass lack separate browser identities.',
      'Pixel results were checked against the receipts and artifacts, not regenerated. Visual review remains open.',
      'Cooperative selector locks and byte checks cannot exclude arbitrary external writers.',
    ]};
  const io=files(fs.realpathSync(ROOT),report.references),{local,raw}=io,held=[];
  const exists=p=>fs.existsSync(local(p));
  function verify(expected) {
    io.unchanged();check(raw(POINTER).equals(expected),'Concurrent pointer change');
    if (!select) for (const lock of locks) check(!exists(lock),'Selector busy '+lock);
    for (const {file,token} of held) check(raw(file).equals(token),'Changed selector lock '+file);
  }
  try {
    if (select) report.runDir='.run/r66-delivery-audit-'+randomUUID();
    for (const file of locks) {
      if (!select) {check(!exists(file),'Selector busy '+file);continue;}
      const token=json({pid:process.pid,run:report.runDir}),fd=fs.openSync(local(file),'wx');
      held.push({file,token,fd});fs.writeFileSync(fd,token);
    }
    check(!exists(EVIDENCE),'R66 evidence already exists');
    const previous=raw(POINTER);review(io,report,previous);verify(previous);
    const dest=`releases/r66-web/${report.webJar.sha256}/${JAR}`;
    if (exists(dest)) io.ref(dest,report.webJar.sha256);
    if (!select) {
      check(!exists(EVIDENCE),'Concurrent evidence change');
      report.status='passed';report.finishedAt=now();return report;
    }
    commitSelection({read:raw,exists,verify,bind:io.ref,
      prepare(run,file) {fs.mkdirSync(local(run));fs.mkdirSync(path.dirname(local(file)),{recursive:true});},
      replace:(p,bytes,expected)=>atomicReplace(local(p),bytes,{expected}),
      remove(p,expected) {check(raw(p).equals(expected),'Concurrent evidence change');fs.unlinkSync(local(p));},
    },report,previous);
    return report;
  } finally {
    for (const {file,fd,token} of held.reverse()) {
      try {fs.closeSync(fd);if (raw(file).equals(token)) fs.unlinkSync(local(file));else throw new Error('Ownership changed');}
      catch (err) {console.error('Check lock '+file,err.message);process.exitCode=1;}
    }
  }
}

export function checkOnly() {return audit(false);}
if (process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  try {
    const r=audit(mode(process.argv.slice(2))==='select');
    console.log(JSON.stringify({status:r.status,mode:r.mode,selected:r.selected,...QUALITY,webJar:r.webJar,
      checks:r.checks,report:r.runDir && r.runDir+'/report.json',limits:r.limits},null,2));
  } catch (err) {console.error(err.message);process.exitCode=1;}
}
