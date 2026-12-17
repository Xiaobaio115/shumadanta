"""R64. Run with the bundled interpreter and -B. No product files are written."""
import os, sys, time, hashlib, json
from pathlib import Path
sys.dont_write_bytecode = True
os.environ.update(OPENBLAS_NUM_THREADS='1', OMP_NUM_THREADS='1', OPENCV_OPENCL_RUNTIME='disabled')
import psutil
import numpy as np
import cv2
import PIL
from PIL import Image, ImageDraw, ImageFont

SCRIPT = Path(__file__).resolve()
ROOT = SCRIPT.parents[1]
OUT = ROOT/'verification/r64-sr'
OLD = ROOT/'verification/r63-sr/protocol.json'
SYS = psutil.Process()
SYS.cpu_affinity(SYS.cpu_affinity()[:2])
SYS.nice(psutil.BELOW_NORMAL_PRIORITY_CLASS if os.name == 'nt' else 10)
cv2.setNumThreads(2)
cv2.ocl.setUseOpenCL(False)
sys.path.insert(0, str(ROOT/'worker'))

def hashbytes(raw):
    return hashlib.sha256(raw).hexdigest()

def digest(path):
    return hashbytes(path.read_bytes())

def write(name, data):
    (OUT/name).write_text(json.dumps(data,ensure_ascii=False,indent=2,allow_nan=False)+'\n',encoding='utf8')

def verify():
    assert digest(OLD)=='5ec65ff32d9f96820870eb73cf21a8e213cd96a6f19d49dfe959b0485368943d'
    p=json.loads(OLD.read_text('utf8'))
    for path, h in p['protected'].items():
        if path.startswith('worker/'):
            assert digest(ROOT/path)==h, path
    for s in p['sources']:
        assert digest(ROOT/s['modelInput']['path'])==s['modelInput']['sha256']
        assert len(s['rois'])==3
    return p['sources']

def estimate(im):
    y=cv2.cvtColor(np.asarray(im),cv2.COLOR_RGB2YCrCb)[...,0].astype(np.float32)
    hh=np.diff(np.diff(y,axis=0),axis=1)*.5
    return float(np.median(np.abs(hh)))/.67448975

def prefilter(y, sigma):
    # Input Y only. Estimate local signal variance by subtracting noise power.
    a=y*255.
    mean=cv2.blur(a,(5,5))
    var=np.maximum(cv2.blur(a*a,(5,5))-mean*mean,0.)
    shrink=np.minimum(.75, (24./25.)*sigma**2/np.maximum(var,1e-6))
    delta=np.clip((mean-a)*shrink,-1.5*sigma,1.5*sigma)
    v=(a+delta)/255.
    assert np.isfinite(v).all() and v.min()>=-1e-6 and v.max()<=1.000001
    return v

def infer(sr,im,filtered):
    start=time.perf_counter()
    original=sr._predict
    sigma=estimate(im) if filtered else None
    if filtered:
        sr._predict=lambda net,y:original(net,prefilter(y,sigma))
    try:
        image=sr.apply(im,dict(enabled=True,scale=2,modelId=sr.MODEL_ID))
    finally:
        sr._predict=original
    return image,dict(seconds=time.perf_counter()-start, sigma=sigma, rgbSha256=hashbytes(image.tobytes()))

def luma(im):
    return np.asarray(im,dtype=np.float64) @ np.array([.299,.587,.114])

def rms(a):
    return float(np.sqrt(np.mean(a*a)))

def cosine(a,b):
    return float(np.mean(a*b)/(rms(a)*rms(b)))

def blur(y,sd=1.5,size=11):
    return cv2.GaussianBlur(y,(size,size),sd)

core=np.s_[5:-5,5:-5]

def features(im):
    y=luma(im)
    fine=(y-blur(y,1.2,9))[core]
    gy,gx=np.gradient(blur(y,.85,7))
    xy,xx=np.gradient(gx)
    yy,_=np.gradient(gy)
    g2=gx*gx+gy*gy
    # Tangential second derivative is near zero on a straight level line.
    bend=np.abs(gy*gy*xx-2*gx*gy*xy+gx*gx*yy)/(g2+1.)
    return y,fine,bend[core],np.stack([gy[core],gx[core]])

def ssim(y,r):
    u,v=blur(y),blur(r)
    c1,c2=2.55**2,7.65**2
    a=(2*u*v+c1)/(u*u+v*v+c1)
    b=(2*(blur(y*r)-u*v)+c2)/(blur(y*y)+blur(r*r)-u*u-v*v+c2)
    return float((a*b)[core].mean())

def metrics(f,ref):
    y,hi,curve,g=f
    d=dict(fineRms=rms(hi),bendRms=rms(curve),gradientRms=rms(g))
    if ref is not None:
        r,rhi,rcurve,rg=ref
        d.update(psnrY=float(20*np.log10(255/rms(y-r))),ssimY=ssim(y,r),
                 fineCos=cosine(hi,rhi),gradientCos=cosine(g,rg),
                 fineProjection=float(np.sum(hi*rhi)/np.sum(rhi*rhi)),
                 excessBendRms=rms(np.maximum(curve-rcurve,0)),missingBendRms=rms(np.maximum(rcurve-curve,0)),
                 bendRMSE=rms(curve-rcurve))
    return d

def sheet(name,rows,heads,icc):
    w,h=rows[0][1][0].size
    page=Image.new('RGB',((w+8)*len(heads)-8,(h+32)*len(rows)), '#171c23')
    d=ImageDraw.Draw(page)
    font=ImageFont.load_default(size=14)
    boxes=[]
    for j,(title,images) in enumerate(rows):
        for i,(head,img) in enumerate(zip(heads,images,strict=True)):
            x,y=(w+8)*i,(h+32)*j
            d.text((x+5,y+8),head,fill=('#8fe8cc' if i==len(heads)-1 else '#f0f5fa'),font=font)
            d.text((x+w-6,y+9),title,anchor='rt',fill='#adc0d6',font=ImageFont.load_default(size=12))
            page.paste(img,(x,y+32))
            boxes.append(((x,y+32,x+w,y+32+h),img))
    path=OUT/name
    page.save(path,icc_profile=icc)
    with Image.open(path) as chk:
        assert chk.info['icc_profile']==icc
        for box,img in boxes:
            assert chk.crop(box).tobytes()==img.tobytes()
    return dict(file=name,sha256=digest(path),verifiedCells=len(boxes))

def process(s,seed,sr):
    sid=s['id']
    with Image.open(ROOT/s['modelInput']['path']) as src:
        assert hashbytes(src.tobytes())==s['modelInput']['pixelsSha256']
        icc=src.info['icc_profile']
        gt=src.crop((0,0,src.width//2*2,src.height//2*2))
        lr=gt.resize((gt.width//2,gt.height//2),Image.Resampling.BICUBIC)
        noise=np.random.default_rng(seed).normal(0,6.,(lr.height,lr.width,1))
        noisy=Image.fromarray(np.clip(np.rint(np.asarray(lr)+noise),0,255).astype('uint8'))
        data=dict(sample=sid,referenceSize=gt.size,seed=seed,conditions={})
        pairs={}
        for mode,im in [('down',lr),('noise',noisy),('native',src)]:
            native=mode=='native'
            if not native:
                im.save(OUT/f'{sid}-{mode}-input.png',icc_profile=icc)
            # Both arms execute the same model once, changing only the Y input.
            base,t0=infer(sr,im,False)
            cand,t1=infer(sr,im,True)
            if native:
                assert t0['rgbSha256']==s['modelOutput']['pixelsSha256']
            else:
                assert gt.size==base.size==cand.size
            record=dict(inputSize=im.size,inputRGB=hashbytes(im.tobytes()),baseline=t0,candidate=t1,rois={})
            data['conditions'][mode]=record
            if not native:
                record['wholeFrameYPSNR']={}
                for key,out in [('base',base),('candidate',cand)]:
                    record['wholeFrameYPSNR'][key]=float(20*np.log10(255/rms(luma(gt)-luma(out))))
            for r in s['rois']:
                name=r['name']
                box=r['outputBox' if native else 'sourceBox']
                ims=[img.crop(box) for img in (base,cand)]
                a,b=map(features,ims)
                ref=None if native else features(gt.crop(box))
                old,new=metrics(a,ref),metrics(b,ref)
                rec=dict(box=box,base=old,candidate=new,gradientCosVsBase=cosine(a[3],b[3]),
                         deltaPct={k:100*(new[k]/old[k]-1) for k in ('bendRms','fineRms','gradientRms')})
                if not native:
                    rec['deltaPSNR']=new['psnrY']-old['psnrY']
                    rec['deltaSSIM']=new['ssimY']-old['ssimY']
                    rec['excessBendChangePct']=100*(new['excessBendRms']/old['excessBendRms']-1)
                    rec['fineProjectionRetentionPct']=100*new['fineProjection']/old['fineProjection']
                record['rois'][name]=rec
                pairs[mode,name]=ims
            print(sid,mode,round(t0['seconds'],3),round(t1['seconds'],3),round(t1['sigma'],2),flush=True)
            del base,cand
        rows=[]
        for r in s['rois']:
            n=r['name']
            rows.append((n,[gt.crop(r['sourceBox']), *pairs['down',n], *pairs['noise',n]]))
            # Same crop paired before and after known additive noise.
            for index,key in enumerate(['base','candidate']):
                dy=luma(pairs['noise',n][index])-luma(pairs['down',n][index])
                data['conditions']['noise']['rois'][n][key]['responseToNoiseRms']=rms(dy)
        data['gtSheet']=sheet(sid+'-reference.png',rows,['Reference','FSRCNN','R64','FSRCNN +n','R64 +n'],icc)
        data['nativeSheet']=sheet(sid+'-native.png',[(r['name'],pairs['native',r['name']]) for r in s['rois']],['R61   /   FSRCNN 2x','R64   /   input Wiener + FSRCNN 2x'],icc)
        return data

def main():
    start=time.perf_counter()
    sources=verify()
    from studio_worker import super_resolution as sr
    OUT.mkdir(exist_ok=True)
    protocol=dict(scriptSha256=digest(SCRIPT),parentSha256=digest(OLD),modelSha256=sr.MODEL_SHA256,
                  sources=[dict(id=s['id'],input=s['modelInput'],nativeBaseRGB=s['modelOutput']['pixelsSha256'],rois=s['rois']) for s in sources],
                  version=[sys.version,PIL.__version__,cv2.__version__,np.__version__],
                  degradation='Trim odd bottom row. Pillow RGB bicubic half scale. Second arm adds shared RGB Gaussian noise sigma=6 seeded PCG64 6401/6402 before rounding and clipping. Native arm without HR truth.',
                  candidate='Global sigma = median(abs(HH)) / .67448975, HH = mixed 2x2 difference / 2. 5x5 local Wiener prefilter on Y, shrink at most .75, correction at most 1.5 sigma. Unmodified worker chroma. No output mixing.',
                  assessment='Review native hooks and weave. Check PSNR, SSIM, reference-projected high-pass, excess AND missing contour bending energy, paired response to known noise. Original grain is part of the reference. One candidate, no retuning.')
    write('protocol.json',protocol)
    data=[process(s,6401+i,sr) for i,s in enumerate(sources)]
    verify()
    assert digest(SCRIPT)==protocol['scriptSha256']
    write('report.json',dict(protocolSha256=digest(OUT/'protocol.json'),samples=data,seconds=time.perf_counter()-start,
                           peakProcessMiB=getattr(SYS.memory_info(),'peak_wset',0)/2**20,affinity=SYS.cpu_affinity()))

if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('Run without -O')
    main()
