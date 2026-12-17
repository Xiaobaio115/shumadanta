"""R62 immutable single-candidate experiment. freeze -> run; only R62 writes; no inference."""
from __future__ import annotations
import os
for k,v in {'OMP_NUM_THREADS':'2','OPENBLAS_NUM_THREADS':'1','MKL_NUM_THREADS':'1','NUMEXPR_NUM_THREADS':'1','PYTHONDONTWRITEBYTECODE':'1'}.items():os.environ[k]=v
import hashlib,importlib.util,io,json,platform,socket,subprocess,sys,threading,time
from datetime import datetime
from pathlib import Path
sys.dont_write_bytecode=True
ROOT=Path(__file__).resolve().parents[1];OUT=ROOT/'verification/r62-super-resolution'
CANDIDATE=ROOT/'scripts/r62-super-resolution-candidate.py';MEM=768*1024**2;SECONDS=120

def load():
    spec=importlib.util.spec_from_file_location('r62_candidate',CANDIDATE);m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m);return m

def now():return datetime.now().astimezone().isoformat()
def sha(p):
    with Path(p).open('rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()
def rel(p):return Path(p).resolve().relative_to(ROOT).as_posix()
def read(p):return json.loads(Path(p).read_text('utf8'))
def write(p,d):
    p=Path(p);assert p.resolve().is_relative_to(OUT.resolve());p.parent.mkdir(parents=True,exist_ok=True);p.write_text(json.dumps(d,ensure_ascii=False,indent=2)+'\n','utf8')
def image_info(path):
    from PIL import Image,ImageCms
    with Image.open(path) as im:
        icc=im.info.get('icc_profile',b'');return {'path':rel(path),'sha256':sha(path),'pixelsSha256':hashlib.sha256(im.tobytes()).hexdigest(),'size':list(im.size),'mode':im.mode,'iccSha256':hashlib.sha256(icc).hexdigest(),'iccBytes':len(icc),'iccDescription':ImageCms.getProfileDescription(ImageCms.ImageCmsProfile(io.BytesIO(icc))).strip() if icc else None}
def freeze():
    if (OUT/'protocol.json').exists():verify();print('reuse frozen protocol');return
    import numpy,cv2,PIL,psutil
    c=load();old=read(ROOT/'verification/r61-super-resolution/protocol.json');report=read(ROOT/'verification/r61-super-resolution/report.json')
    protected=dict(old['protected']); protected.update({x['path']:x['sha256'] for x in read(ROOT/'verification/r61-super-resolution/artifacts.json')['files']})
    protected['verification/r61-super-resolution/artifacts.json']=sha(ROOT/'verification/r61-super-resolution/artifacts.json')
    for f,h in protected.items():assert sha(ROOT/f)==h, f
    scripts={rel(f):sha(f) for f in [Path(__file__),CANDIDATE]}
    p={'schema':1,'frozenAt':now(),'candidateId':c.CANDIDATE_ID,'candidateCount':1,'parameters':c.PARAMS,'scripts':scripts,'protected':protected,
       'sources':[{'id':r['sample'],'modelInput':r['modelInput'],'modelOutput':r['output'],'bicubic':r['bicubic'],'rois':[{'name':x['name'],'sourceBox':x['sourceBox'],'outputBox':x['outputBox']} for x in r['rois']]} for r in report['records']],
       'method':'Source-grid Gaussian/Sobel/7x7 structure tensor, smoothstep coherence and strength confidence; w=.08+.92*confidence; bilinear upscale w; C_RGB=M_RGB+(1-w)*(Y_B-Y_M), clipping/rounding only at output. Equal delta per RGB channel keeps model chroma before gamut clipping. Encoded sRGB luma, not linear-light processing.',
       'scope':'Offline postprocessing of existing R61 decoded/model PNGs. No FSRCNN invocation, no current complete export integration. Entire candidate output before fixed ROI crops.',
       'resourceLimits':{'cpuCount':2,'opencvThreads':2,'maxRssBytes':MEM,'maxSecondsPerProcess':SECONDS,'sequential':True,'samplingSeconds':.05},
       'versions':{'python':platform.python_version(),'numpy':numpy.__version__,'opencv':cv2.__version__,'Pillow':PIL.__version__,'psutil':psutil.__version__},
       'acceptance':{'visual':'All three singer ROIs must visibly eliminate prominent short-arc/curl artifacts while retaining visible continuous long hair edges; hat weave must remain visible without new broken/merged pattern; skin/sky no new blocks or color fringes. Merely reduced contrast is not elimination.',
                     'antiBicubicCollapse':'For each whole image, RMS(C-B)/RMS(M-B) >= .15 and nonidentical RGB pixels; necessary only, never a visual-quality pass.',
                     'structureNegativeCheck':'Where source-guided output weight >= .70, RMS retained model luma residual >= .50 and candidate gradient-energy norm / model norm >= .90; an empty mask is inconclusive. Auxiliary protection, not ground truth.',
                     'decision':'Visual pass plus all safeguards required to call clear improvement; residual reduction or average sharpness alone insufficient. Unclear or failed => stop, no tuning, no integration write set.'},
       'syntheticChecks':['Disabled exact pixel/ICC identity','Zero RGB luma residual exact identity','Deterministic repetition','Strict dimensions/mode','Opaque RGB/RGBA equivalent','Alpha channel exact preservation','Nonopaque-neighborhood colors unchanged except hidden RGB cleared','Hidden transparent RGB cannot affect visible result','ICC byte-exact PNG encode/readback'],
       'alphaPolicy':'Source fully-opaque radius16 support, nearest2x; candidate changes only eligible opaque output. All other existing model colors retained, alpha unchanged, alpha0 RGB zero. This checks the postoperator, not FSRCNN inference.',
       'ICC':'Propagate exact existing model ICC bytes without generating or transforming profile.',
       'stop':'One frozen parameter set; two sequential full inputs, same six ROIs, no tuning/model run/environment or source-image copy. Keep all R61 files and product sources immutable.'}
    write(OUT/'protocol.json',p);(OUT/'protocol.sha256').write_text(sha(OUT/'protocol.json')+'\n','ascii');print(json.dumps({'frozen':p['frozenAt'],'sha256':sha(OUT/'protocol.json'),'protectedFiles':len(protected),'parameters':c.PARAMS}))
def verify():
    p=read(OUT/'protocol.json');assert sha(OUT/'protocol.json')==(OUT/'protocol.sha256').read_text().strip()
    for f,h in {**p['protected'],**p['scripts']}.items():assert sha(ROOT/f)==h,f
    return p

def sheet(path,images,labels):
    from PIL import Image,ImageDraw
    w,h=images[0].size;out=Image.new('RGB',(w*len(images)+12*(len(images)-1),h+30),'#252525');d=ImageDraw.Draw(out)
    for i,(im,text) in enumerate(zip(images,labels)):out.paste(im,(i*(w+12),30));d.text((i*(w+12)+4,8),text,fill='white')
    out.save(path)
def synthetic(c,icc):
    import numpy as np,cv2
    from PIL import Image
    hh,ww=80,96;yy,xx=np.mgrid[:hh,:ww];rgb=np.stack((30+xx,60+yy,90+(xx+yy)//3),2).astype(np.uint8)
    src=Image.fromarray(rgb);b=src.resize((ww*2,hh*2),Image.Resampling.BICUBIC);marr=np.asarray(b).astype(np.int16);pattern=np.where(np.indices((hh*2,ww*2))[1]%9<4,4,-4);marr=np.clip(marr+pattern[...,None],0,255).astype(np.uint8);model=Image.fromarray(marr);model.info['icc_profile']=icc
    out,w,_=c.apply(src,model,b);out2,_,_=c.apply(src,model,b);off,_,_=c.apply(src,model,b,False);zero,_,_=c.apply(src,b,b)
    checks={'disabledPixels':off.tobytes()==model.tobytes(),'disabledICC':off.info.get('icc_profile')==icc,'zeroResidualIdentity':zero.tobytes()==b.tobytes(),'deterministic':out.tobytes()==out2.tobytes()}
    for name,s0,m0,b0 in [('size',src,src,b),('mode',src,model.convert('RGBA'),b)]:
        try:c.apply(s0,m0,b0);checks[name+'Rejected']=False
        except ValueError:checks[name+'Rejected']=True
    opaque_src=src.convert('RGBA');opaque_model=model.convert('RGBA');opaque_model.info['icc_profile']=icc
    rgba,_,_=c.apply(opaque_src,opaque_model,b.convert('RGBA'));checks['opaqueRgbRgbaSame']=rgba.convert('RGB').tobytes()==out.tobytes()
    alpha=np.full((hh,ww),255,np.uint8);alpha[:,:8]=0;alpha[:,8:12]=128
    sa=np.dstack((rgb,alpha));ma=np.dstack((marr,cv2.resize(alpha,(ww*2,hh*2),interpolation=cv2.INTER_LINEAR)));ba=np.dstack((np.asarray(b),ma[...,3]));ma[ma[...,3]==0,:3]=0
    sim=Image.fromarray(sa);mim=Image.fromarray(ma);mim.info['icc_profile']=icc;bim=Image.fromarray(ba)
    ao,aw,_=c.apply(sim,mim,bim);arr=np.asarray(ao)
    checks['alphaExact']=np.array_equal(arr[...,3],ma[...,3]);checks['hiddenRgbZero']=bool(np.all(arr[arr[...,3]==0,:3]==0))
    unsafe=cv2.resize(cv2.erode((alpha==255).astype(np.uint8),np.ones((33,33),np.uint8),borderType=cv2.BORDER_REPLICATE),(ww*2,hh*2),interpolation=cv2.INTER_NEAREST)==0
    checks['protectedEdgeColorsExact']=np.array_equal(arr[unsafe,:3],ma[unsafe,:3])
    changed=sa.copy();changed[alpha==0,:3]=[255,0,255];hidden,_,_=c.apply(Image.fromarray(changed),mim,bim);checks['hiddenSourceRgbNoVisibleEffect']=np.array_equal(np.asarray(hidden),arr)
    dest=OUT/'synthetic/rgba-output.png';dest.parent.mkdir(exist_ok=True);ao.save(dest,icc_profile=ao.info['icc_profile'])
    with Image.open(dest) as reread:checks['iccBytesExact']=reread.info.get('icc_profile')==icc;checks['pngPixelsExact']=reread.tobytes()==ao.tobytes()
    assert all(checks.values()),checks
    return {'scope':'Small generated arrays and fabricated model-like residual; no real model inference or natural-photo acceptance','checks':checks,'output':image_info(dest)}
def child(id):
    p=verify()
    def deny(*a,**kw):raise RuntimeError('R62 offline network disabled')
    socket.socket.connect=socket.socket.connect_ex=socket.create_connection=deny
    import numpy as np,cv2,psutil
    from PIL import Image
    proc=psutil.Process();affinity=proc.cpu_affinity()[:2];proc.cpu_affinity(affinity)
    if os.name=='nt':proc.nice(psutil.BELOW_NORMAL_PRIORITY_CLASS)
    c=load();start=time.perf_counter();peak=[proc.memory_info().rss];done=threading.Event()
    def monitor():
        while not done.wait(.05):
            peak[0]=max(peak[0],proc.memory_info().rss)
            if peak[0]>MEM or time.perf_counter()-start>SECONDS:
                write(OUT/'tasks'/(id+'-abort.json'),{'rss':peak[0],'elapsed':time.perf_counter()-start});os._exit(3)
    threading.Thread(target=monitor,daemon=True).start()
    for folder in ['outputs','crops','tasks']:(OUT/folder).mkdir(exist_ok=True)
    if id=='synthetic':
        with Image.open(ROOT/p['sources'][0]['modelOutput']['path']) as im:result=synthetic(c,im.info['icc_profile'])
    else:
        s=next(x for x in p['sources'] if x['id']==id)
        with Image.open(ROOT/s['modelInput']['path']) as source,Image.open(ROOT/s['modelOutput']['path']) as model,Image.open(ROOT/s['bicubic']['path']) as bic:
            t=time.perf_counter();candidate,weights,details=c.apply(source,model,bic);operator_seconds=time.perf_counter()-t
            dest=OUT/'outputs'/(id+'-candidate.png');candidate.save(dest,icc_profile=model.info['icc_profile'])
            wpath=OUT/'outputs'/(id+'-weights.png');Image.fromarray(np.rint(weights*65535).astype(np.uint16)).save(wpath)
            def metrics(box=None):
                a=np.asarray(candidate if box is None else candidate.crop(box),dtype=np.float32);b=np.asarray(bic if box is None else bic.crop(box),dtype=np.float32);m=np.asarray(model if box is None else model.crop(box),dtype=np.float32)
                w=weights if box is None else weights[box[1]:box[3],box[0]:box[2]]
                ay,by,my=map(c.luminance,[a,b,m]);res=my-by;newres=ay-by
                def rms(v):return float(np.sqrt(np.mean(v*v)))
                strong=w>=.7
                mgx=cv2.Sobel(my,cv2.CV_32F,1,0,ksize=3);mgy=cv2.Sobel(my,cv2.CV_32F,0,1,ksize=3);agx=cv2.Sobel(ay,cv2.CV_32F,1,0,ksize=3);agy=cv2.Sobel(ay,cv2.CV_32F,0,1,ksize=3)
                ratio=rms(a-b)/max(rms(m-b),1e-12)
                ret=rms(newres[strong])/max(rms(res[strong]),1e-12) if strong.any() else None
                edge=float(np.sqrt(np.mean((agx*agx+agy*agy)[strong])/max(np.mean((mgx*mgx+mgy*mgy)[strong]),1e-12))) if strong.any() else None
                return {'meanWeight':float(w.mean()),'weightLowFraction':float(np.mean(w<.3)),'weightStrongFraction':float(strong.mean()),'rgbResidualRatioVsBicubic':ratio,'lumaResidualRmsOld':rms(res),'lumaResidualRmsCandidate':rms(newres),'rgbDifferentFromBicubicFraction':float(np.any(a!=b,axis=2).mean()),'rgbChangedFromModelFraction':float(np.any(a!=m,axis=2).mean()),'strongLumaResidualRetention':ret,'strongGradientNormRatio':edge,'antiCollapseGate':bool(ratio>=.15 and np.any(a!=b)),'structureAuxGate':None if ret is None else bool(ret>=.5 and edge>=.9)}
            overall=metrics();rois=[]
            for roi in s['rois']:
                box=roi['outputBox'];f=OUT/'crops'/(id+'-'+roi['name']+'-compare.png');sheet(f,[bic.crop(box),model.crop(box),candidate.crop(box)],['Bicubic / native output','FSRCNN R61 / preserved','R62 confidence blend / offline'])
                wi=Image.fromarray(np.rint(weights[box[1]:box[3],box[0]:box[2]]*255).astype(np.uint8));wf=OUT/'crops'/(id+'-'+roi['name']+'-weights.png');wi.save(wf)
                rois.append({**roi,'comparison':image_info(f),'weightMap':image_info(wf),'metrics':metrics(box)})
            result={'sample':id,'output':image_info(dest),'weights':image_info(wpath),'operator':details,'operatorSeconds':operator_seconds,'overallMetrics':overall,'rois':rois,'iccExact':image_info(dest)['iccSha256']==s['modelOutput']['iccSha256']}
    peak[0]=max(peak[0],proc.memory_info().rss);done.set()
    result.update(protocolSha256=sha(OUT/'protocol.json'),finishedAt=now(),measurement={'totalSeconds':time.perf_counter()-start,'sampledPeakRssBytes':peak[0],'osPeakWorkingSetBytes':getattr(proc.memory_info(),'peak_wset',None),'cpuAffinity':affinity,'scope':'PNG reads + offline operator + save + fixed-ROI metrics/comparisons; no original decode or model inference'})
    write(OUT/'tasks'/(id+'-result.json'),result);print(json.dumps({'id':id,'measurement':result['measurement'],'metrics':result.get('overallMetrics'),'checks':result.get('checks')},ensure_ascii=False))
def run():
    p=verify();import psutil
    for id in [x['id'] for x in p['sources']]+['synthetic']:
        f=OUT/'tasks'/(id+'-result.json')
        if f.exists():
            d=read(f);assert d['protocolSha256']==sha(OUT/'protocol.json');assert sha(ROOT/d['output']['path'])==d['output']['sha256'];print('reuse',id);continue
        assert psutil.virtual_memory().available>MEM*2
        result=subprocess.run([sys.executable,'-B','-X','utf8',str(Path(__file__).resolve()),'child',id],text=True,encoding='utf8',capture_output=True,timeout=SECONDS+20,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
        (OUT/'tasks').mkdir(exist_ok=True);(OUT/'tasks'/(id+'.log')).write_text(result.stdout+result.stderr,'utf8');assert result.returncode==0,result.stderr;print(result.stdout,flush=True)
    verify()
if __name__=='__main__':
    mode=sys.argv[1]
    if mode=='freeze':freeze()
    elif mode=='run':run()
    elif mode=='child':child(sys.argv[2])
    elif mode=='validate':verify();print('frozen hashes verified')
    else:raise ValueError(mode)
