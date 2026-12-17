// Read-only validation for the R70 selector. All file reads participate in io.unchanged().
import {crc32,inflateSync} from 'node:zlib';
import {check,same,keys,flags,passed,results,services,screenshots,sha,subset} from './select-r63-web-build.mjs';

const CHECKS=['frozen-inputs','actual-worker-import','studio-skin','creative-simple',
  'same-jar-restart-recovery','bounded-real-worker-scope','cleanup-and-preservation'];
const SOURCE='1b889e7d4092b4df8332cd53ac636f35b26f3d84611115299f09acf9cf6fb847';
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const digest=v=>typeof v==='string' && /^[0-9a-f]{64}$/.test(v);
const phases=['current','bypass'];
function canonical(v) {
  if(Array.isArray(v))return v.map(canonical);
  if(!v||typeof v!=='object')return v;
  return Object.fromEntries(Object.keys(v).sort((a,b)=>a.localeCompare(b)).map(k=>[k,canonical(v[k])]));
}
const hashRecipe=v=>sha(JSON.stringify(canonical(v)));

function inputs(io,r,b,cur,buildRef) {
  const d=r.runDir,prefix='.run/r70-skin-live-';
  check(d.startsWith(prefix)&&UUID.test(d.slice(prefix.length)),'Skin run directory');
  same([b.status,b.exitStatus,buildRef.file],['passed',0,b.runDir+'/report.json'],'Skin build report');
  same(r.build,{report:buildRef.file,sha256:buildRef.sha256,jar:b.webJar.path,jarSha256:b.webJar.sha256},'Skin build and JAR');
  same(io.read(buildRef.file,buildRef.sha256),b,'Skin frozen build');
  io.ref(b.webJar.path,b.webJar.sha256);
  same(r.runner.file,'scripts/verify-r70-skin-live.mjs','Skin runner');
  io.ref(r.runner.file,r.runner.sha256);io.ref(d+'/runner.mjs',r.runner.sha256);
  same(r.buildInputs,b.inputs,'Skin build inputs');same(r.sourceInputs,{...cur.frontend,...cur.backend},'Skin sources');
  same(r.productInputs,cur.product,'Skin product inputs');
  same(r.backendSourceBindings.map(e=>[e.current,e.frozen,e.sha256]).sort(),
    Object.entries(cur.backend).map(([p,h])=>[p,b.runDir+'/source/'+p,h]).sort(),'Backend source bindings');
  same(r.workerInputs,cur.runtime,'Skin Worker runtime');same(r.workerSources,cur.worker,'Skin Worker sources');
  same(r.workerBytecodeBefore,cur.bytecode,'Worker bytecode before');same(r.workerBytecodeAfter,cur.bytecode,'Worker bytecode after');
  same(r.modelHashes,subset(cur.models,'worker/models/',true),'Skin models');
  const env=r.workerRuntime;
  same([env.python,env.cwd,env.module,env.bytecodeDisabled],['.venv/Scripts/python.exe','worker','studio_worker',true],'Worker environment');
  io.ref(env.python,env.pythonSha256);
  flags(r,'sourceInputsUnchanged productSourcesUnchanged buildInputsUnchanged workerSourcesUnchanged workerInputsUnchanged workerBytecodeUnchanged modelHashesUnchanged workerRuntimeUnchanged inputSampleUnchanged jarUnchanged buildReportUnchanged runnerUnchanged');
  same(r.protectedBefore,cur.protected,'Skin protected baseline');flags(r.protectedUnchanged,'data backend/target frontend/dist');
  flags(r.isolation,'headless windowsHide noRecursiveRunDiscovery');flags(r.browser,'headless windowsHide');same(r.isolation.data,d+'/data','Skin isolation');
  services(io,r,false);
  same(r.capabilities.map(c=>c.generation),[1,2],'Skin service generations');
  for(const {generation,beforeWorker,afterActualWorker,identities} of r.capabilities) {
    const ready=r.lifecycle.find(e=>e.event==='ready'&&e.generation===generation);
    same(r.base,'http://127.0.0.1:'+ready.port,'Skin loopback');
    check(identities.some(i=>i.pid===ready.backendPid&&i.command.includes('--server.port='+ready.port)),'Skin port');
    same(identities,r.identities.slice(0,identities.length),'Skin worker identities');
    for(const tool of ['FACE_LANDMARKS','FACE_PROTECTION','SHARED_FACE_PROTECTION','SKIN_RANGE','LOCAL_RETOUCH']) {
      check(!beforeWorker.tools.some(t=>t.toolId===tool&&t.availability==='READY') &&
        afterActualWorker.tools.some(t=>t.toolId===tool&&t.availability==='READY'&&t.executorKinds.includes('CPU')),'Skin readiness '+tool);
    }
    for(const role of ['backend','worker'])io.ref(`${d}/${role}-${generation}.log`);
  }
}

function cpu(attempts,jobId,workerId) {
  const a=attempts[0];
  check(UUID.test(jobId)&&workerId?.startsWith('cpu-')&&Date.parse(a.started_at)<=Date.parse(a.finished_at),'Skin CPU job');
  same([attempts.length,a.job_id,a.attempt_no,a.state,a.worker_id],[1,jobId,1,'SUCCEEDED',workerId],'Skin CPU attempt');
  return JSON.parse(a.metrics_json);
}
function portrait(io,r,ingest) {
  const file='verification/r10-samples/NHQ202009150002.png',manifest=file.replace('.png','-metadata.json');
  const {manifestSha256}=r.sources[0],item=io.read(manifest,manifestSha256).collection.items[0];
  same(item.data[0].nasa_id,'NHQ202009150002','Skin NASA ID');
  same(r.sources,[{file,manifest,manifestSha256,sha256:SOURCE,author:item.data[0].photographer,title:item.data[0].title,sourceUrl:item.href}],'Skin sample');
  const original=r.originalBefore,size=io.bytes(file,SOURCE).length;
  check(/^originals\/[a-f0-9-]{36}\.png$/.test(original.storage_key),'Skin original storage');
  same(original,{storage_key:original.storage_key,file:r.runDir+'/data/'+original.storage_key,sha256:SOURCE,byte_size:size},'Skin original');
  io.ref(original.file,SOURCE);io.ref(r.runDir+'/oracle/originals/portrait.png',SOURCE);
  const {photoId,projectId,source,ingestJobs,attempts}=ingest,lm=r.landmarks;
  check(UUID.test(photoId)&&UUID.test(projectId),'Skin import IDs');
  same(source,{photoId,orientation:1,originalSha256:SOURCE},'Skin photo');
  same([ingest.capabilityGeneration,ingestJobs.length,attempts.length],[1,1,1],'Skin import');
  const worker=attempts[0][0].worker_id,meta=cpu(attempts[0],ingestJobs[0],worker).metadata;
  same([meta.width,meta.height,meta.orientation,meta.format,meta.isRaw],[1280,799,1,'PNG',false],'Skin metadata');
  const det=cpu(lm.attempts,lm.jobId,worker).faceDetection;
  same([lm.photoId,lm.sourceSha256,lm.state,lm.faces,lm.version],[photoId,SOURCE,'SUCCEEDED',1,'mediapipe-landmarks-v1'],'Skin landmark job');
  same([det.version,det.sourceSha256,det.width,det.height,det.faces.length,det.truncated,det.skippedFaces,det.modelSha256,det.detectorModelSha256],
    [lm.version,SOURCE,1280,799,1,false,0,r.modelHashes['face_landmarker.task'],r.modelHashes['face_detection_yunet_2023mar.onnx']],'Skin detection');
  const face=det.faces[0];
  check(face.mesh.length===478&&face.mesh.every(p=>p.length===2&&p.every(Number.isFinite)),'Skin mesh');
  return face;
}

function recipeAndMapping(r,source,face) {
  const {selectedLayerId,otherLayerId,baseline}=r;
  const initial={schemaVersion:2,pipelineVersion:'dual-v2',source,
    decode:{profileId:'raw-linear-srgb-v1',decoderVersion:'cpu-m1'},
    colorNodes:[{id:'color-1',kind:'BASIC_COLOR',version:1,enabled:true,
      params:{exposureEv:0,temperatureOffset:0,tint:0,contrast:0,highlights:0,shadows:0,saturation:0}}],
    geometry:{targets:[],manualControlPoints:[]},localAdjustments:[],
    background:{mode:'KEEP',foregroundMaskId:null,backgroundBlobId:null},
    detail:{denoise:0,clarity:0,superResolution:{enabled:false,scale:2,modelId:null}},
    framing:{crop:{x:0,y:0,width:1,height:1},rotateQuarterTurns:0,flipX:false,flipY:false},overlays:[],modelManifest:[]};
  same(r.initialRecipe,initial,'Skin initial recipe');
  check(selectedLayerId!==otherLayerId&&[selectedLayerId,otherLayerId].every(id=>id.startsWith('retouch-')&&UUID.test(id.slice(8))),'Skin layer IDs');
  const {recipe}=baseline,features=recipe.localAdjustments[1].mask.features;
  same(features.map(f=>f.id),['eye-1','eye-2','mouth'],'Protected features');
  check(features.every(f=>f.enabled===true&&[f.x,f.y,f.rx,f.ry].every(n=>Number.isFinite(n)&&n>0&&n<=1)&&Number.isFinite(f.angle)),'Skin protection');
  const [sampleX,sampleY]=face.mesh[280],xs=face.mesh.map(p=>p[0]),ys=face.mesh.map(p=>p[1]);
  check(sampleX>=face.x&&sampleX<=face.x+face.width&&sampleY>=face.y&&sampleY<=face.y+face.height,'Skin cheek');
  const sample={version:1,enabled:true,sampleX,sampleY,tolerance:.09,softness:.5};
  const layer={kind:'LOCAL_RETOUCH',version:1,enabled:true};
  const localAdjustments=[{...layer,id:otherLayerId,params:{amount:.35,radius:.006,detailProtection:.65},
    mask:{kind:'RADIAL',x1:.25,y1:.25,x2:.75,y2:.75,feather:.5,inverted:false}},
    {...layer,id:selectedLayerId,params:{amount:.42,radius:.01,detailProtection:.7,skinRange:sample,sharedProtection:{version:1,enabled:true}},
      mask:{kind:'PROTECTED_RADIAL',version:1,x1:Math.min(...xs),x2:Math.max(...xs),y1:Math.min(...ys),y2:Math.max(...ys),
        feather:.5,inverted:false,protection:1,features}}];
  const crop={x:5.1/100,y:3.7/100,width:86.3/100,height:89.1/100};
  const framing={crop,rotateQuarterTurns:1,flipX:true,flipY:false};
  same(recipe,{...initial,localAdjustments,framing},'Skin two-layer recipe');
  same(baseline.draftHash,hashRecipe(recipe),'Skin baseline recipe hash');
  // This fixture rotates clockwise and flips horizontally: transpose the cropped pixel indices.
  const width=1280,height=799,sx=Math.floor(sampleX*width),sy=Math.floor(sampleY*height);
  const left=Math.floor(crop.x*width),top=Math.floor(crop.y*height),right=Math.ceil((crop.x+crop.width)*width),bottom=Math.ceil((crop.y+crop.height)*height);
  const x=sy-top,y=sx-left,fullWidth=bottom-top,fullHeight=right-left;
  check(x>=0&&x<fullWidth&&y>=0&&y<fullHeight,'Skin sample outside crop');
  const center={x:(x+.5)/fullWidth,y:(y+.5)/fullHeight};
  const origin=(p,n)=>Math.max(0,Math.min(p-128,n-256));
  const box={left:origin(x,fullWidth),top:origin(y,fullHeight),width:256,height:256,fullWidth,fullHeight};
  same(r.mapping,{sample,source:{width,height},sourcePixel:{x:sx,y:sy},sourceCenter:{x:(sx+.5)/width,y:(sy+.5)/height},
    cropPixels:{left,top,right,bottom},framing,outputPixel:{x,y},center,box},'Skin sample pixel mapping');
  const bypass=structuredClone(recipe);bypass.localAdjustments[1].enabled=false;
  return [recipe,bypass];
}
function preservation(r,ingest) {
  const {draftSha256,historySha256,revisionIds,photoId,canvasSrc,previewSrc}=r.baseline;
  check(digest(draftSha256)&&digest(historySha256)&&revisionIds.length===1&&UUID.test(revisionIds[0])&&photoId===ingest.photoId,'Skin baseline');
  const actions=[{name:'撤销草稿操作',disabled:false},{name:'重做草稿操作',disabled:true}];
  same(r.preservation,['setup',...phases,'return-current','closed','creative','restart'].map((phase,i)=>({
    phase,draftSha256,historySha256,revisionIds,unchanged:true,...(i<5?{draftActions:actions}:{})})),'Skin draft and history preservation');
  const root='/api/v1/photos/'+photoId,preview=root+'/draft-previews';
  const writes=[];
  for(const n of r.network) {
    if(n.event==='read')same(n.method,'GET','Skin read');
    else {
      same([n.event,n.method],['mutation','POST'],'Skin mutation');
      if(n.phase==='setup-layers'&&n.path===preview)continue; // Debounced canvas renders during setup.
      writes.push([n.phase,n.path]);
    }
  }
  same(writes,[['setup','/api/v1/projects'],['setup',`/api/v1/projects/${ingest.projectId}/imports`],
    ['setup-layers',root+'/face-landmarks'],...phases.map(p=>[p,preview])],'Skin mutations');
  const read=(phase,path)=>r.network.some(n=>n.event==='read'&&n.phase===phase&&n.path===path);
  check([canvasSrc,previewSrc].every(s=>/^\/api\/v1\/artifacts\/[a-f0-9-]{36}\/content$/.test(s))&&read('setup-layers',previewSrc),'Skin baseline canvas');
  same(r.detailPosts.map(p=>[p.phase,p.path]),phases.map(p=>[p,preview]),'Skin detail posts');
  same(new Set([ingest.ingestJobs[0],r.landmarks.jobId,...r.records.map(a=>a.jobId)]).size,4,'Skin job identities');
  for(const field of [a=>a.ticket.renderKey,a=>a.artifact.id,a=>a.sha256])same(new Set(r.records.map(field)).size,2,'Skin distinct renders');
  for(const [i,label] of phases.entries()) {
    const a=r.records[i];
    check(read(label,'/api/v1/jobs/'+a.jobId)&&read(label,a.artifact.url)&&a.artifact.url!==previewSrc&&a.artifact.url!==canvasSrc,'Skin job and image reads '+label);
  }
}
function display(v,a,box) {
  same([v.src,v.size,v.physical,v.midpointVisible,v.browserSha256],[a.url,[256,256],[256,256],true,a.sha256],'Skin display');
  const [map,img,mark]=v.navigator;
  check(img.width>0&&img.height>0&&v.navigator.length===3,'Skin navigator dimensions');
  const expected={left:img.left+img.width*box.left/box.fullWidth,top:img.top+img.height*box.top/box.fullHeight,
    width:img.width*box.width/box.fullWidth,height:img.height*box.height/box.fullHeight};
  for(const k of keys(expected))check([map[k],img[k],mark[k]].every(Number.isFinite)&&Math.abs(map[k]-img[k])<1&&Math.abs(mark[k]-expected[k])<1,'Skin navigator '+k);
}
function record(r,i,recipe,worker) {
  const label=phases[i],a=r.records[i],{ticket,artifact,jobId,workerMetrics:m}=a,full=r.fullRenders[i];
  const {box,center}=r.mapping,{photoId,revisionIds:[revisionId]}=r.baseline;
  const {detailRegion}=r.detailPosts[i].request,draftHash=hashRecipe(recipe),renderKey=ticket.renderKey;
  same(keys(detailRegion),['x','y'],'Skin center keys');
  check(['x','y'].every(k=>Number.isFinite(detailRegion[k])&&Math.abs(detailRegion[k]-center[k])<=1e-12),'Skin request center');
  const request={recipe,draftHash,detailRegion,basisRevisionId:revisionId,maxEdge:256,previewQuality:'EXACT'};
  same(r.detailPosts[i].request,request,label+' skin recipe');
  same(a.request,{...request,renderKey},label+' skin job request');
  check(digest(renderKey)&&UUID.test(artifact.id)&&digest(a.sha256),'Skin ticket identity');
  same(ticket,{jobId,revisionId,renderKey,previewQuality:'EXACT',draftHash},label+' skin ticket');
  same([a.label,a.photoId,a.revisionId,a.state,a.generation,a.box,a.metrics],[label,photoId,revisionId,'SUCCEEDED',1,box,{detailRegion:box}],label+' skin job');
  same(m,cpu(a.attempts,jobId,worker),label+' skin Worker metrics');
  same([m.detailRegion,m.requestedPreviewQuality,m.effectivePreviewQuality,m.sourceWidth,m.sourceHeight,m.workingWidth,m.workingHeight],
    [box,'EXACT','EXACT',1280,799,1280,799],label+' skin EXACT');
  for(const metrics of [m,full.metrics])same([metrics.outputBitDepth,metrics.outputColorSpace,metrics.decoderVersion,metrics.pipelineVersion],
    [8,'sRGB','cpu-m1','dual-v2'],label+' skin output format');
  same(a.file,`${r.runDir}/${label}.png`,label+' skin path');
  same(artifact,{id:artifact.id,role:'PREVIEW',mime:'image/png',width:256,height:256,size:artifact.size,sha256:a.sha256,
    url:`/api/v1/artifacts/${artifact.id}/content`},label+' skin artifact');
  display(a.display,artifact,box);if(!i)display(r.returnCurrent,artifact,box);
  const tempKey=`tmp/${label}/one/export.png`;
  same(full,{label,method:'studio_worker.rendering.execute_task',type:'EXPORT',recipe,draftHash,file:`${r.runDir}/oracle/${tempKey}`,
    role:'EXPORT',tempKey,sha256:full.sha256,size:full.size,mime:'image/png',width:box.fullWidth,height:box.fullHeight,metrics:full.metrics},label+' skin full render');
  check(!('detailRegion' in full.metrics)&&digest(full.sha256),label+' skin full output');
}

// Only the runner's non-interlaced 8-bit PNGs. Bound inflate to the independently
// derived dimensions and verify CRCs before applying the five PNG row filters.
function paeth(a,b,c) {
  const x=Math.abs(b-c),y=Math.abs(a-c),z=Math.abs(a+b-2*c);
  return x<=y&&x<=z?a:y<=z?b:c;
}
function rgba(bytes,w,h) {
  check(bytes.subarray(0,8).toString('hex')==='89504e470d0a1a0a','Skin PNG signature');
  const chunks=[];let pos=8,done=false,channels;
  while(pos+12<=bytes.length&&!done) {
    const length=bytes.readUInt32BE(pos),end=pos+8+length,type=bytes.toString('latin1',pos+4,pos+8);
    check(end+4<=bytes.length&&crc32(bytes.subarray(pos+4,end))===bytes.readUInt32BE(end),'Skin PNG CRC');
    const data=bytes.subarray(pos+8,end);
    if(pos===8) {
      same([type,length,data.readUInt32BE(0),data.readUInt32BE(4),data[8],data.readUIntBE(10,3)],['IHDR',13,w,h,8,0],'Skin PNG header');
      check(data[9]===2||data[9]===6,'Skin PNG RGB/RGBA');channels=data[9]===2?3:4;
    } else if(type==='IDAT')chunks.push(data);
    else if(type==='IEND')done=length===0;
    else same(type,'iCCP','Skin PNG chunk');
    pos=end+4;
  }
  check(done&&pos===bytes.length&&chunks.length,'Skin PNG end');
  const stride=w*channels+1,size=stride*h,raw=inflateSync(Buffer.concat(chunks),{maxOutputLength:size});
  same(raw.length,size,'Skin PNG rows');
  const out=Buffer.alloc(w*h*4,255);
  for(let row=0,dst=0;row<h;row++) {
    const start=row*stride,filter=raw[start];check(filter<=4,'Skin PNG filter');
    for(let i=start+1;i<start+stride;i++) {
      const prev=i>start+channels,a=prev?raw[i-channels]:0,b=row?raw[i-stride]:0,c=row&&prev?raw[i-stride-channels]:0;
      raw[i]+=filter===0?0:filter===1?a:filter===2?b:filter===3?(a+b)>>1:paeth(a,b,c);
      out[dst++]=raw[i];if(channels===3&&dst%4===3)dst++;
    }
  }
  return out;
}
function pixels(io,r,i) {
  const label=phases[i],a=r.records[i],f=r.fullRenders[i],cmp=r.comparisons[i],box=r.mapping.box;
  const reference=`${r.runDir}/${label}-reference.png`;
  const preview=io.bytes(a.file,a.sha256),full=io.bytes(f.file,f.sha256);
  same([preview.length,full.length],[a.artifact.size,f.size],label+' skin file sizes');
  const part=rgba(preview,256,256),image=rgba(full,f.width,f.height),ref=rgba(io.bytes(reference,cmp.referenceSha256),256,256);
  for(let y=0;y<256;y++) {
    const start=((y+box.top)*f.width+box.left)*4;
    check(part.subarray(y*1024,(y+1)*1024).equals(image.subarray(start,start+1024)),label+' skin full crop pixels');
  }
  check(part.equals(ref),label+' skin reference pixels');
  const hash=sha(part);
  same(cmp,{label,part:a.file,full:f.file,box,reference,referenceSha256:cmp.referenceSha256,pixels:65536,pngPixelsSha256:hash,
    fullCropPixelsSha256:hash,differentPixels:0,differentChannels:0,maxDelta:0},label+' skin comparison');
  return part;
}
function effect(r,[a,b]) {
  let differentPixels=0,differentChannels=0,maximumChannelDifference=0;
  for(let i=0;i<a.length;i+=4) {
    check(a[i+3]===255&&b[i+3]===255,'Skin opacity');
    const before=differentChannels;
    for(let j=i;j<i+3;j++)if(a[j]!==b[j]) {
      differentChannels++;maximumChannelDifference=Math.max(maximumChannelDifference,Math.abs(a[j]-b[j]));
    }
    if(differentChannels>before)differentPixels++;
  }
  check(differentPixels>0,'Skin bypass had no effect');
  const e=r.effect;
  same([e.candidateFile,e.appliedFile,e.fileSha256,e.pixelSha256,e.sizes,e.pixelsEqual,e.fileBytesEqual,e.alphaEqual,e.alphaExtrema,
    e.differentPixels,e.differentChannels,e.maximumChannelDifference],
    [r.records[0].file,r.records[1].file,r.records.map(a=>a.sha256),[sha(a),sha(b)],[[256,256],[256,256]],false,false,true,[[255,255],[255,255]],
      differentPixels,differentChannels,maximumChannelDifference],'Skin measured effect');
  return differentPixels;
}
// Find the unscaled preview in the viewport without assuming a fixed scroll position.
function verifyScreens(io,r,[current,bypass]) {
  const names=['ui-setup','ui-current','ui-bypass','ui-return-current','ui-creative-manual','ui-restart'];
  screenshots(io,r,names);
  same(new Set(r.screenshots.map(s=>s.sha256)).size,6,'Distinct skin screenshots');
  const expected=[null,current,bypass,current,null,null];
  for(const [i,shot] of r.screenshots.entries()) {
    same(shot.file,r.runDir+'/'+names[i]+'.png','Skin screenshot order');
    const screen=rgba(io.bytes(shot.file,shot.sha256),1440,1000),part=expected[i];
    if(!part)continue;
    const offset=screen.indexOf(part.subarray(0,1024));
    check(offset>=0&&offset%4===0&&offset/4%1440<=1440-256,'Skin screenshot image '+names[i]);
    for(let y=0;y<256;y++) {
      const start=offset+1440*4*y;
      check(screen.subarray(start,start+1024).equals(part.subarray(y*1024,(y+1)*1024)),'Skin screenshot pixels '+names[i]);
    }
  }
}

export function skin(io,r,b,cur,buildRef) {
  passed(r,b.finishedAt);
  same([r.schemaVersion,r.requiredChecks,r.modes],[1,CHECKS,['studio','creative']],'Skin contract');
  const [frozen,ingest,studio,creative,restart,scope,stop]=results(r,CHECKS);
  inputs(io,r,b,cur,buildRef);
  const jarSha256=b.webJar.sha256,{selectedLayerId,otherLayerId}=r;
  same(frozen,{jarSha256,sourceFiles:keys(r.sourceInputs).length,workerFiles:keys(r.workerSources).length,inputSha256:SOURCE},'Skin frozen inputs');
  same(creative,{manualExpanded:true,selectedLayerId,advancedToolsHidden:true},'Skin creative mode');
  same(restart,{restarts:1,sameJarSha256:jarSha256,recoveryOffered:true,draftUnchanged:true,historyUnchanged:true},'Skin restart');
  same(scope,{modes:2,saves:0,uiExports:0,restarts:1,detailPosts:2,fullWorkerExports:2,records:2,noHttpMocks:true,originalUnchanged:true},'Skin scope');
  same(stop,{serviceGenerations:2,serviceRemaining:0,browserRemaining:0,protectedUnchanged:r.protectedUnchanged,sourceAndWorkerUnchanged:true},'Skin cleanup');
  for(const field of ['records','fullRenders','detailPosts','comparisons'])same(r[field].length,2,'Skin '+field);
  const face=portrait(io,r,ingest),recipes=recipeAndMapping(r,ingest.source,face);
  preservation(r,ingest);
  recipes.forEach((recipe,i)=>record(r,i,recipe,ingest.attempts[0][0].worker_id));
  const parts=phases.map((_,i)=>pixels(io,r,i)),changedPixels=effect(r,parts);
  same(studio,{selectedLayerId,otherLayerId,onlySelectedDisabled:true,returnedToCurrent:true,center:r.mapping.center,box:r.mapping.box,
    comparisons:2,changedPixels},'Skin studio');
  verifyScreens(io,r,parts);
  return {jarSha256,checks:r.checks.length,records:2,comparisons:2,differentPixels:0,changedPixels,previewPosts:2,
    fullWorkerExports:2,preservation:r.preservation.length,screenshots:r.screenshots.length,onlySelectedDisabled:true,returnedToCurrent:true};
}
