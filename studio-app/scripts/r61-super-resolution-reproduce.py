"""R61 bounded current FSRCNN attribution. Offline; immutable protocol; sequential EXPORTs.
Usage: .venv/Scripts/python.exe -B -X utf8 scripts/r61-super-resolution-reproduce.py freeze|run|validate
All writes are confined to verification/r61-super-resolution (including its isolated .run).
"""
from __future__ import annotations
import os
for k,v in {'OMP_NUM_THREADS':'2','OPENBLAS_NUM_THREADS':'1','MKL_NUM_THREADS':'1','NUMEXPR_NUM_THREADS':'1','PYTHONDONTWRITEBYTECODE':'1'}.items(): os.environ[k]=v
import ast, copy, hashlib, io, json, platform, shutil, socket, subprocess, sys, threading, time, uuid, zipfile
from datetime import datetime
from pathlib import Path
sys.dont_write_bytecode=True
ROOT=Path(__file__).resolve().parents[1]
OUT=ROOT/'verification/r61-super-resolution'; RUN=OUT/'.run'
MEM=768*1024**2; SECONDS=120

def now(): return datetime.now().astimezone().isoformat()
def sha(p):
    with Path(p).open('rb') as f: return hashlib.file_digest(f,'sha256').hexdigest()
def rel(p): return Path(p).resolve().relative_to(ROOT).as_posix()
def read(p): return json.loads(Path(p).read_text('utf8'))
def write(p,d):
    p=Path(p); assert p.resolve().is_relative_to(OUT.resolve()); p.parent.mkdir(parents=True,exist_ok=True)
    p.write_text(json.dumps(d,ensure_ascii=False,indent=2)+'\n','utf8')
def image_info(p):
    from PIL import Image,ImageCms
    with Image.open(p) as im:
        icc=im.info.get('icc_profile'); a=im.getchannel('A') if 'A' in im.getbands() else None
        return dict(path=rel(p),sha256=sha(p),pixelsSha256=hashlib.sha256(im.tobytes()).hexdigest(),size=list(im.size),mode=im.mode,
                    alphaPresent=a is not None,alphaExtrema=list(a.getextrema()) if a else None,
                    iccBytes=len(icc or b''),iccSha256=hashlib.sha256(icc).hexdigest() if icc else None,
                    iccDescription=ImageCms.getProfileDescription(ImageCms.ImageCmsProfile(io.BytesIO(icc))).strip() if icc else None)
def ast_named(text,name):
    node=next(n for n in ast.parse(text).body if getattr(n,'name',None)==name)
    return hashlib.sha256(ast.dump(node,include_attributes=False).encode()).hexdigest()
def recovery():
    old=read(ROOT/'verification/r28-super-resolution-e2e.json')
    current=ROOT/'worker/studio_worker/super_resolution.py'
    digest=sha(current); recorded=old['runtimeFileHashes']['worker/studio_worker/super_resolution.py']
    assert digest==recorded
    return {'sourceReport':'verification/r28-super-resolution-e2e.json','sourceReportSha256':sha(ROOT/'verification/r28-super-resolution-e2e.json'),
            'currentSuperResolutionSha256':digest,'historicalSuperResolutionSha256':recorded,'entireSuperResolutionModuleByteIdentical':True,
            'unchangedPaths':['check_output: output-pixel guard before allocation','apply: disabled returns original image','_tile: premultiplied translucent boundary policy'],
            'historicalChecks':[c for c in old['checks'] if any(s in c['name'] for s in ['超预算','关闭超分','裁剪旋转'])],
            'claim':'Historical actual oversize rejection and disable recovery inherited for unchanged SR guard/off path only; separate cropped positive is not same-image crop recovery. Current config remains 25M pixels; no current UI/JAR or whole Limits class equivalence claimed.',
            'limitation':'Historical release zip named by delivery report is absent; whole old rendering/config source equivalence is not asserted. R28 runtime hash proves SR module identity, not whole pipeline identity.',
            'alphaClaim':'Entire _tile policy unchanged; current RGB natural photos do not test translucent edges.'}
def freeze():
    if (OUT/'protocol.json').exists():
        p=read(OUT/'protocol.json'); assert p['runnerSha256']==sha(__file__);print('existing frozen protocol',sha(OUT/'protocol.json'));return
    from PIL import Image
    import PIL,numpy,cv2,psutil
    OUT.mkdir(parents=True,exist_ok=True);(RUN/'source/studio_worker').mkdir(parents=True,exist_ok=True);(RUN/'source/models').mkdir(exist_ok=True);(RUN/'data/originals').mkdir(parents=True,exist_ok=True)
    sources={}
    for f in sorted((ROOT/'worker/studio_worker').glob('*.py')):
        sources[rel(f)]=sha(f);shutil.copyfile(f,RUN/'source/studio_worker'/f.name)
    model={}
    for name in ['FSRCNN_x2.pb','fsrcnn-manifest.json','FSRCNN-LICENSE.txt','NOTICE.txt']:
        f=ROOT/'worker/models'/name
        if f.exists():model[rel(f)]=sha(f);shutil.copyfile(f,RUN/'source/models'/name)
    assert model['worker/models/FSRCNN_x2.pb']=='366b33f0084c7b3f2bf6724f0a2c77bca94fcec9d7b6d72389d330073b380d5c'
    manifest=read(ROOT/'verification/r25-samples/manifest.json'); samples=[]; protected={**sources,**model}
    for id,name,box,rois in [
        ('singer-1024','singer.jpg',[2380,1280,3404,2304],{'hair-grain':[120,120,312,312],'hair-highlight':[500,200,692,392],'hair-dark':[400,650,592,842]}),
        ('hat-full','closed-eyes-hat.jpg',None,{'weave':[250,160,442,352],'skin':[430,290,622,482],'arm-sky':[70,30,262,222]})]:
        s=next(s for s in manifest['samples'] if s['filename']==name); assert s['status']=='downloaded' and not s.get('excluded')
        assert sha(ROOT/s['localPath'])==s['sha256'];protected[s['localPath']]=s['sha256']
        receipt_path=ROOT/'verification/r59-detail/tasks'/(Path(name).stem+'-neutral-result.json');receipt=read(receipt_path)
        neutral=ROOT/receipt['output'];assert sha(neutral)==receipt['image']['sha256']
        protected[rel(receipt_path)]=sha(receipt_path);protected[rel(neutral)]=sha(neutral)
        with Image.open(neutral) as im:
            if box:
                dest=RUN/'data/originals'/(id+'.png');im.crop(box).save(dest,icc_profile=im.info.get('icc_profile'))
            else:
                dest=RUN/'data/originals'/name;shutil.copyfile(ROOT/s['localPath'],dest)
        samples.append(dict(id=id,provenance=s,sourceSha256=s['sha256'],input=image_info(dest),derivationBox=box,
                            derivation='Lossless native 1024 crop from existing verified R59 neutral EXPORT; newly materialized, no resampling.' if box else 'Original licensed full JPEG; no crop or resize.',
                            neutralReceipt=rel(receipt_path),neutral=receipt['output'],rois=rois,photoId=str(uuid.uuid4())))
    for f in ['contracts/R59-EXIT-AUDIT.md','verification/r59-detail/README.md','verification/r59-detail/protocol.json','verification/r34-detail/quality.json','verification/r34-detail/visual-review.json','verification/r28-quality/quality.json','verification/r28-super-resolution-e2e.json','verification/r25-samples/manifest.json','worker/tests/test_r28_super_resolution.py','verification/r28-worker-tests.xml']:
        protected[f]=sha(ROOT/f)
    inherited=recovery();write(OUT/'inherited-recovery.json',inherited)
    prior=read(ROOT/'verification/r28-super-resolution-e2e.json'); reused=[]
    for row in prior['records']:
        f=Path(row['file']);reused.append(dict(path=rel(f),exists=f.exists(),hashMatches=f.exists() and sha(f)==row['artifact']['sha256']))
    protocol=dict(schema=1,frozenAt=now(),runnerSha256=sha(__file__),scope='A09/P1-G3b bounded current source worker quality attribution; no product edits or candidate sweep',
        runDirectory=rel(RUN),limits={'memoryBytes':MEM,'taskSeconds':SECONDS,'maxPixels':25000000,'sequential':True,'cpuAffinityCount':2,'opencvThreads':2,'rssSamplingSeconds':.05},
        model=read(ROOT/'worker/models/fsrcnn-manifest.json'),modelFiles=model,workerSources=sources,protected=protected,samples=samples,
        versions={'python':platform.python_version(),'Pillow':PIL.__version__,'numpy':numpy.__version__,'opencv':cv2.__version__,'psutil':psutil.__version__},
        reuseAudit={'R34':'Only context crops, not requested 1024/full-frame.','R28FullOutputs':reused,'R28FullChainSame':all(sources.get(k)==v for k,v in prior['runtimeFileHashes'].items() if k in sources),
                    'decision':'Do not certify historical full output as current full chain. Reuse R59 neutral full images and R28 unchanged resource/alpha-path receipts; execute only two current EXPORTs.'},
        srConfig={'enabled':True,'scale':2,'modelId':'fsrcnn-x2-v1'},
        compare={'baseline':'Pillow BICUBIC from exact captured full model input; resize complete input, then crop fixed doubled ROIs. Original native ROI saved separately; overview labels use nearest2x.',
                 'metrics':['luma mean absolute adjacent variation','luma RMS FSRCNN minus bicubic','RGB maximum difference'],
                 'acceptance':'No numeric aesthetic threshold; visible granular/curl artifacts keep quality open; stronger edges alone are not recovered detail. No HR ground truth.',
                 'historicalCore':'singer [2500,1400,2756,1656], hat [250,160,506,416] compare R34 pixel outputs where tile context allows; differences do not alone mean regression.'},
        stop='Exactly two sequential current-source exports. No extra model, no candidate runtime, no threshold tuning. Refuse source/protocol drift; never overwrite complete result.',
        alpha='Two RGB natural photos; assert no accidental alpha. Historical translucent policy inherited with exact SR module hash, no new transparency acceptance.',
        currentBuildBoundary='Frozen current Python source and installed dependencies, not a newly verified backend/JAR/UI release.')
    write(OUT/'protocol.json',protocol);(OUT/'protocol.sha256').write_text(sha(OUT/'protocol.json')+'\n','ascii')
    print(json.dumps({'frozen':rel(OUT/'protocol.json'),'hash':sha(OUT/'protocol.json'),'samples':[s['input']['size'] for s in samples]},ensure_ascii=False))
def verify():
    p=read(OUT/'protocol.json');assert sha(OUT/'protocol.json')==(OUT/'protocol.sha256').read_text().strip();assert p['runnerSha256']==sha(__file__)
    changed=[f for f,h in p['protected'].items() if sha(ROOT/f)!=h];assert not changed,changed
    for f,h in {**p['workerSources'],**p['modelFiles']}.items():assert sha(RUN/'source'/Path(f).relative_to('worker'))==h
    for s in p['samples']:assert sha(ROOT/s['input']['path'])==s['input']['sha256']
    return p

def child(spec_path):
    p=verify();spec=read(spec_path);s=next(s for s in p['samples'] if s['id']==spec['sample'])
    def deny(*a,**k): raise RuntimeError('R61 offline network disabled')
    socket.socket.connect=socket.socket.connect_ex=socket.create_connection=deny
    sys.path.insert(0,str(RUN/'source'))
    import psutil
    process=psutil.Process();affinity=process.cpu_affinity()[:2];process.cpu_affinity(affinity)
    if os.name=='nt':process.nice(psutil.BELOW_NORMAL_PRIORITY_CLASS)
    from studio_worker import super_resolution as sr
    from studio_worker.config import Limits
    from studio_worker.rendering import execute_task
    original=sr.apply; captured=[]
    def capture(im,*args,**kw):
        dest=OUT/'inputs'/(s['id']+'-model-input.png');dest.parent.mkdir(exist_ok=True)
        im.save(dest,**({'icc_profile':im.info['icc_profile']} if im.info.get('icc_profile') else {}))
        captured.append(image_info(dest));return original(im,*args,**kw)
    sr.apply=capture
    start=time.perf_counter();peak=[process.memory_info().rss];done=threading.Event();stages=[]
    def monitor():
        while not done.wait(.05):
            peak[0]=max(peak[0],process.memory_info().rss)
            if peak[0]>MEM or time.perf_counter()-start>SECONDS:
                write(OUT/'tasks'/(s['id']+'-abort.json'),{'rssBytes':peak[0],'elapsedSeconds':time.perf_counter()-start});os._exit(3)
    threading.Thread(target=monitor,daemon=True).start()
    def progress(stage,value):
        if not stages or stages[-1]['stage']!=stage:stages.append({'stage':stage,'seconds':time.perf_counter()-start})
    result=execute_task(spec['task'],RUN/'data',Limits(memory_bytes=MEM,max_seconds=SECONDS),progress)
    elapsed=time.perf_counter()-start;peak[0]=max(peak[0],process.memory_info().rss);done.set()
    assert len(captured)==1
    info=image_info(RUN/'data'/result['outputs'][0]['tempKey']);assert info['sha256']==result['outputs'][0]['sha256']
    write(OUT/'tasks'/(s['id']+'-result.json'),dict(sample=s['id'],protocolSha256=sha(OUT/'protocol.json'),specSha256=sha(spec_path),result=result,output=info,modelInput=captured[0],stages=stages,
        measurement={'elapsedSeconds':elapsed,'sampledPeakRssBytes':peak[0],'osPeakWorkingSetBytes':getattr(process.memory_info(),'peak_wset',None),'cpuAffinity':affinity,'scope':'execute_task decode/render/encode including model-input evidence capture; imports excluded; RSS sampled 50ms'},
        effectiveQuality={'value':'EXACT','basis':'EXPORT full native grid; no FAST preview branch','emittedByWorker':False},finishedAt=now()))
def run():
    p=verify();sys.path.insert(0,str(RUN/'source'))
    from studio_worker.recipe import DEFAULTS
    import psutil
    for s in p['samples']:
        result=OUT/'tasks'/(s['id']+'-result.json');specpath=OUT/'tasks'/(s['id']+'.json')
        if result.exists():
            d=read(result);assert d['specSha256']==sha(specpath) and d['protocolSha256']==sha(OUT/'protocol.json')
            for k in ['output','modelInput']:assert sha(ROOT/d[k]['path'])==d[k]['sha256']
            print('reuse',s['id'],flush=True);continue
        assert psutil.virtual_memory().available>MEM*2,'Insufficient headroom; no concurrent overcommit'
        recipe=copy.deepcopy(DEFAULTS);recipe['source']={'photoId':s['photoId'],'originalSha256':s['input']['sha256'],'orientation':1};recipe['detail']['superResolution']=p['srConfig']
        job=str(uuid.uuid4());attempt=str(uuid.uuid4());task={'job':{'id':job,'type':'EXPORT','photoId':s['photoId'],'revisionId':str(uuid.uuid4()),'request':{'recipe':recipe,'options':{'format':'PNG','quality':95}}},
            'input':{'storageKey':'originals/'+Path(s['input']['path']).name,'size':(ROOT/s['input']['path']).stat().st_size,'sha256':s['input']['sha256']},'attemptId':attempt,'leaseToken':str(uuid.uuid4()),'outputPrefix':f'tmp/{job}/{attempt}/'}
        if not specpath.exists():write(specpath,{'sample':s['id'],'task':task})
        print('start',s['id'],flush=True)
        done=subprocess.run([sys.executable,'-B','-X','utf8',str(Path(__file__).resolve()),'child',str(specpath)],capture_output=True,text=True,encoding='utf8',timeout=SECONDS+20,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
        (OUT/'tasks'/(s['id']+'.log')).write_text(done.stdout+done.stderr,'utf8');assert done.returncode==0,done.stderr
        print(json.dumps(read(result)['measurement']),flush=True)
    verify()
if __name__=='__main__':
    mode=sys.argv[1]
    if mode=='freeze':freeze()
    elif mode=='run':run()
    elif mode=='child':child(Path(sys.argv[2]))
    elif mode=='validate':verify();print('frozen protocol/source/model/input checks passed')
    else:raise ValueError(mode)
