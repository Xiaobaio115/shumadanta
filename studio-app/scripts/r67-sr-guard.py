"""Offline R67. Run from studio-app with .venv/Scripts/python.exe -B -X utf8 scripts/r67-sr-guard.py."""
import sys, time, json, importlib.util, hashlib, csv
from pathlib import Path
sys.dont_write_bytecode=True
SCRIPT=Path(__file__).resolve()
ROOT=SCRIPT.parents[1]
OUT=ROOT/'verification/r67-sr'
PARENT=ROOT/'verification/r64-sr'
assert __debug__
def digest(p): return hashlib.sha256(p.read_bytes()).hexdigest()
assert digest(SCRIPT.with_name('r64-sr.py'))=='e27a4c4417ccc6ab5829dda71ecb52caa10dd3ef2e88a01ac0911e36eb4d162e'
spec=importlib.util.spec_from_file_location('r64',SCRIPT.with_name('r64-sr.py'))
r=importlib.util.module_from_spec(spec)
spec.loader.exec_module(r)
r.OUT=OUT   # All R64 sheet and JSON helpers now write only in the new experiment directory.
import cv2, numpy as np
from PIL import Image
from studio_worker import super_resolution as sr

def local(a):
    box=lambda x: cv2.blur(x,(7,7))
    m=box(a)
    sd=np.sqrt(np.maximum(0.,box(a*a)-m*m))
    x=cv2.Sobel(a,cv2.CV_32F,1,0,scale=.125)
    y=cv2.Sobel(a,cv2.CV_32F,0,1,scale=.125)
    xx,xy,yy=box(x*x),box(x*y),box(y*y)
    coherence=np.sqrt((xx-yy)**2+4*xy**2)/(xx+yy+1.)
    return m,sd,coherence

def guard(y,sigma):
    # Input-only smooth limits, not a mix of restored outputs. No GT or ROI access.
    a=y*255.
    m,sd,c=local(a)
    ramp=lambda x: np.clip(x,0.,1.)
    dark=ramp((88-m)/36)*ramp((22-sd)/9)
    ordered=ramp((c-.20)/.40)
    cap=(.48-.34*dark)*(1-.94*ordered)
    mu=cv2.blur(a,(5,5))
    var=np.maximum(cv2.blur(a*a,(5,5))-mu*mu,1e-6)
    k=np.minimum(cap,.96*sigma*sigma/var*(1-.90*ordered))
    return (a+np.clip((mu-a)*k,-1.5*sigma,1.5*sigma))/255.

def run(im,key):
    start=time.perf_counter()
    if key!='guard': return r.infer(sr,im,key=='r64')
    predict=sr._predict
    sigma=r.estimate(im)
    sr._predict=lambda net,y: predict(net,guard(y,sigma))
    try: out=sr.apply(im,dict(enabled=True,scale=2,modelId=sr.MODEL_ID))
    finally: sr._predict=predict
    return out,dict(seconds=time.perf_counter()-start,sigma=sigma,rgbSha256=r.hashbytes(out.tobytes()))

def mask_for(lr,box,name):
    y=cv2.cvtColor(np.asarray(lr),cv2.COLOR_RGB2YCrCb)[...,0].astype(np.float32)
    m,sd,c=local(y)
    x,t,b,d=box
    use=(m<=60)&(sd<=12) if name=='hair-dark' else (c>=.55)&(sd>=12)
    return np.repeat(np.repeat(use,2,0),2,1)[t:d,x:b][r.core]

def measure(f,ref,mask=None):
    if mask is None: return r.metrics(f,ref)
    y,h,b,_=f
    z,h0,b0,_=ref
    h,h0,b,b0=[a[mask] for a in (h,h0,b,b0)]
    return dict(n=int(mask.sum()),psnrY=float(20*np.log10(255/r.rms((y-z)[r.core][mask]))),
        fineProjection=float(np.sum(h*h0)/np.sum(h0*h0)),fineRms=r.rms(h),fineCos=r.cosine(h,h0),
        bendRms=r.rms(b),excessBendRms=r.rms(np.maximum(b-b0,0)),missingBendRms=r.rms(np.maximum(b0-b,0)),bendRMSE=r.rms(b-b0))

keys=['base','r64','guard']
headers=['FSRCNN','R64','R67']
def process(s,old,index,table):
    sid=s['id']
    src=Image.open(ROOT/s['modelInput']['path']);src.load()
    icc=src.info['icc_profile']
    gt=src.crop((0,0,src.width//2*2,src.height//2*2))
    lr=gt.resize((gt.width//2,gt.height//2),Image.Resampling.BICUBIC)
    def noise(seed):
        e=np.random.default_rng(seed).normal(0,6.,(lr.height,lr.width,1))
        return Image.fromarray(np.clip(np.rint(np.asarray(lr)+e),0,255).astype(np.uint8))
    modes={'down':lr,'noise':noise(6401+index),'noise2':noise(6701+index),'noise3':noise(6711+index),'native':src}
    data=dict(sample=sid,conditions={},sheets=[])
    crops={}
    for mode,im in modes.items():
        native=mode=='native'
        record=dict(inputRGB=r.hashbytes(im.tobytes()),runs={},rois={})
        data['conditions'][mode]=record
        previous=old['conditions'].get(mode)
        if previous:
            assert previous['inputRGB']==record['inputRGB']
            if not native:
                with Image.open(PARENT/f'{sid}-{mode}-input.png') as archived: assert archived.tobytes()==im.tobytes()
        for key in keys:
            out,t=run(im,key)
            record['runs'][key]=t
            if previous and key!='guard': assert t['rgbSha256']==previous['baseline' if key=='base' else 'candidate']['rgbSha256']
            if previous and key=='guard':
                repeat,rt=run(im,key)
                assert rt['rgbSha256']==t['rgbSha256']
                record['repeat']=rt
                del repeat
            for roi in s['rois']:
                box=roi['outputBox' if native else 'sourceBox']
                crops[mode,roi['name'],key]=out.crop(box)
            del out
        for roi in s['rois']:
            name=roi['name'];box=roi['sourceBox']
            ref=None if native else r.features(gt.crop(box))
            masks={name:None}
            if not native and name in ('hair-dark','weave'):
                masks[name+'-subset']=mask_for(lr,box,name)
            for label,mask in masks.items():
                vals=record['rois'][label]={}
                for key in keys:
                    crop=crops[mode,name,key]
                    f=r.features(crop)
                    v=vals[key]=measure(f,ref,mask)
                    if mode.startswith('noise'):
                        diff=f[0]-r.luma(crops['down',name,key])
                        v['responseToNoiseRms']=r.rms(diff if mask is None else diff[r.core][mask])
                    if mask is None and previous and key!='guard':
                        hist=previous['rois'][name]['base' if key=='base' else 'candidate']
                        for k,x in v.items(): assert abs(hist[k]-x)<1e-8,(k,hist[k],x)
                for key in keys[1:]:
                    v,b=vals[key],vals['base']
                    row=dict(sample=sid,mode=mode,roi=label,arm=key)
                    for k in ('psnrY','ssimY','fineCos','fineProjection','excessBendRms','missingBendRms','bendRMSE','responseToNoiseRms','fineRms','bendRms'):
                        row[k]=None if k not in v else v[k]-b[k] if k in ('psnrY','ssimY','fineCos') else 100*(v[k]/b[k]-1)
                    table.append(row)
        print(sid,mode,[round(v['seconds'],3) for v in record['runs'].values()],flush=True)
    for mode in ['down','noise','native']:
        rows=[]
        for roi in s['rois']:
            name=roi['name']
            images=[crops[mode,name,k] for k in keys]
            if mode!='native': images=[gt.crop(roi['sourceBox'])]+images
            rows.append((name,images))
        data['sheets'].append(r.sheet(f'{sid}-{mode}.png',rows,headers if mode=='native' else ['Reference']+headers,icc))
    focus='hair-dark' if index==0 else 'weave'
    # Fixed central 128x128 crops, nearest neighbor, no contrast normalization.
    rows=[]
    for mode in ('down','noise'):
        ref=gt.crop(next(q['sourceBox'] for q in s['rois'] if q['name']==focus))
        imgs=[ref]+[crops[mode,focus,k] for k in keys]
        rows.append((mode,[im.crop((32,32,160,160)).resize((384,384),Image.Resampling.NEAREST) for im in imgs]))
    data['sheets'].append(r.sheet(f'{focus}-3x.png',rows,['Reference']+headers,icc))
    return data

def main():
    start=time.perf_counter();OUT.mkdir(exist_ok=True)
    sources=r.verify()
    old=json.loads((PARENT/'report.json').read_text('utf8'))
    assert digest(PARENT/'report.json')=='8e0c9709f2d6828f792c69e2caaa9b6e6ab1d1d5a33a595fb486a2c10230c150'
    assert digest(PARENT/'protocol.json')==old['protocolSha256']
    protocol=dict(script=digest(SCRIPT),parentReport=digest(PARENT/'report.json'),parentProtocol=old['protocolSha256'],model=digest(sr.MODEL_PATH),
      sources=[dict(id=s['id'],sha=s['modelInput']['sha256'],rois=s['rois'],seeds=[6401+i,6701+i,6711+i]) for i,s in enumerate(sources)],
      method='R64 input Wiener with 7x7 luminance, local SD and Sobel tensor coherence caps. One FSRCNN pass, same tiling and chroma. No use of masks or reference in inference.',
      evaluation='Same Bicubic x0.5 and shared RGB noise sigma=6. Subset on clean LR, nearest x2, core excludes 5px: hair-dark mean<=60, SD<=12; weave coherence>=.55, SD>=12. Native has no HR truth. CSV: PSNR, SSIM, fineCos absolute delta; others percent change vs matching baseline.',
      check='All six archived RGB inputs and twelve historical outputs must match. Repeat guard on down, noise, native. Two extra seeds per photo.',
      versions=[sys.version,r.PIL.__version__,cv2.__version__,np.__version__],affinity=r.SYS.cpu_affinity())
    r.write('protocol.json',protocol)
    table=[];data=[process(s,old['samples'][i],i,table) for i,s in enumerate(sources)]
    assert digest(SCRIPT)==protocol['script'] and r.verify()==sources
    with (OUT/'changes.csv').open('w',encoding='utf8',newline='') as file:
        w=csv.DictWriter(file,fieldnames=table[0].keys());w.writeheader();w.writerows(table)
    r.write('report.json',dict(protocolSha256=digest(OUT/'protocol.json'),samples=data,seconds=time.perf_counter()-start,peakProcessMiB=getattr(r.SYS.memory_info(),'peak_wset',0)/2**20))
if __name__=='__main__': main()
