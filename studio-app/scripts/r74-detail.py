"""Offline paired probe of the two existing controls. The source itself has unknown noise."""
from pathlib import Path
import sys, json, hashlib
import numpy as np
from PIL import Image, ImageDraw, ImageFont
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'worker'))
from studio_worker.imaging import decode_image
from studio_worker.config import Limits
from studio_worker.creative import apply_detail
OUT=ROOT/'verification/r74-detail'
if not __debug__: raise RuntimeError('Run with assertions enabled')
def digest(p): return hashlib.sha256((ROOT/p).read_bytes()).hexdigest()
def read(p): return json.loads((ROOT/p).read_text(encoding='utf8'))
def verified(r):
    assert digest(r['file'])==r['sha256']
    return ROOT/r['file']
prior=read('verification/r73-detail/report.json')
receipt=read(verified(prior['webReceipt']))
assert all(digest(p)==h for p,h in receipt['workerSources'].items())
img=decode_image(verified(prior['source']),Limits()).image.convert('RGB')
assert img.size==(1024,1024) and prior['side']==112
regions=prior['boxes']; side=112; pad=10
params={'off':(0,0),'color':(0,.30),'basic':(.35,0),'both':(.35,.30)}
seeds=[7401,7402,7403]; y=np.array([.2126,.7152,.0722])
experiments=['unchanged','gray','color','mixed']
results=[]; tiles={}
# A fixed reference is used for all paired trials. The halo covers the chroma
# filter's 6px and median's 1px. Verify cropped vs full-image output below.
def process(a,mode):
    basic,color=params[mode]
    recipe={'denoise':basic,'colorDenoise':{'method':'CHROMA_LOCAL_V1','amount':color},'clarity':0}
    return np.asarray(apply_detail(Image.fromarray(a),recipe))
def rms(v): return float(np.sqrt(np.mean(v**2)))
ref=np.asarray(img); full=process(ref,'both')
for region,(x0,y0) in regions.items():
    a=ref[y0-pad:y0+side+pad,x0-pad:x0+side+pad]; core=np.s_[pad:-pad,pad:-pad]
    assert np.array_equal(process(a,'both')[core],full[y0:y0+side,x0:x0+side])
    b=a[core].astype(float); lum=b@y
    def high(t): return 4*t[1:-1,1:-1]-t[1:-1,:-2]-t[1:-1,2:]-t[:-2,1:-1]-t[2:,1:-1]
    h=high(lum); tiles[region,'ref']=a[core]
    for seed in seeds:
        rng=np.random.default_rng([seed,x0,y0]); gray=rng.normal(0,6,(*a.shape[:2],1)); rgb=rng.normal(0,6,a.shape)
        color=rgb-(rgb@y)[...,None]
        assert np.max(np.abs(color@y))<1e-12
        for kind,noise in zip(experiments,(0,gray,color,color+gray)):
            if kind=='unchanged' and seed!=seeds[0]: continue
            noisy=np.clip(np.rint(a+noise),0,255).astype('uint8')
            for mode in params:
                p=process(noisy,mode)[core]
                if mode=='off': assert np.array_equal(p,noisy[core])
                if kind=='mixed' and seed==seeds[0]: tiles[region,mode]=p
                delta=p.astype(float)-b; lumdiff=delta@y
                results.append(dict(region=region,seed=seed,kind=kind,mode=mode,rgb=rms(delta),luma=rms(lumdiff),chroma=rms(delta-lumdiff[...,None]),detailGain=float((high(p@y)*h).sum()/(h*h).sum())))
assert len(results)==160
summary={}
for kind in experiments:
    summary[kind]={}
    for mode in params:
        group=[r for r in results if r['kind']==kind and r['mode']==mode]
        summary[kind][mode]={k:round(float(np.mean([r[k] for r in group])),4) for k in ['rgb','luma','chroma','detailGain']}
print(json.dumps(summary,indent=2))
OUT.mkdir(exist_ok=True)
board=Image.new('RGB',(1296,1024),'#161a20'); draw=ImageDraw.Draw(board);font=ImageFont.truetype('C:/Windows/Fonts/msyh.ttc',18)
for i,label in enumerate(['参考裁片','加噪后','彩色 30%','基础 35%','两项同时开启']):
    draw.text((224+i*238,35),label,font=font,anchor='mm',fill='#ffe4bc')
for j,(region,label) in enumerate(zip(regions,['成束发丝','眼睑','面颊','零散发丝'])):
    draw.text((55,180+j*238),label,font=font,anchor='mm',fill='#c4cedc')
    for i,mode in enumerate(['ref',*params]):
        board.paste(Image.fromarray(tiles[region,mode]).resize((224,224),Image.Resampling.NEAREST),(112+i*238,66+j*238))
path=OUT/'paired.png';board.save(path)
assert Image.open(path).tobytes()==board.tobytes()
(OUT/'report.json').write_text(json.dumps(dict(source=prior['source'],script=digest(Path(__file__)),workerReceipt=prior['webReceipt'],chart=digest(path),visualAcceptance='REQUIRES_REVIEW',crops=regions,pad=pad,side=side,seeds=seeds,noiseSigma=6,params=params,summary=summary,results=results),ensure_ascii=False,indent=2)+'\n',encoding='utf8')
