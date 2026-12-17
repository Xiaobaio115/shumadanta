"""Check cached R67 native previews against independently rendered larger areas."""
import os
os.environ['OPENBLAS_NUM_THREADS']='1'
from pathlib import Path
import hashlib, json
from time import perf_counter
import numpy as np
from PIL import Image
from r67_denoise_preview import Preview, _alg
_alg['cv2'].setNumThreads(1)
root=Path(__file__).resolve().parents[1]
proto=root/'verification/r61-denoise/protocol.json'
samples={row['id']:row for row in json.loads(proto.read_text('utf-8-sig'))['samples']}
amounts=[0,.01,.35,.49,.5,.51,.85,1.]
report={'productionIntegrated':False,'qualityAccepted':False,'amounts':amounts,'checks':[],'real':[], 'hashes':{}}
def sha(p):
    with p.open('rb') as f: return hashlib.file_digest(f,'sha256').hexdigest()
for p in [Path(__file__).resolve(),proto,*[root/'scripts'/v for v in ('r67_denoise_preview.py','r67-denoise-cpu.py','r65-denoise-cpu.py')]]:
    report['hashes'][p.relative_to(root).as_posix()]=sha(p)

def check(im,box,offset,name):
    t=perf_counter(); model=Preview(im,box,offset=offset); init=(perf_counter()-t)*1000
    x,y,r,b=box; timings=[]
    for a in amounts:
        got=model.render(a)
        ref=_alg['denoise'](np.asarray(im),a,origin=offset[::-1])[y:b,x:r]
        assert np.array_equal(got,ref),(name,a,np.count_nonzero(got!=ref))
    for i in range(61):
        t=perf_counter();model.render((i*11%99+1)/100);timings.append(1000*(perf_counter()-t))
    result=dict(name=name,box=box,offset=offset,initialMs=init,sliderMedianMs=float(np.median(timings)),sliderP95Ms=float(np.percentile(timings,95)),cacheBytes=model.size_bytes(),differentPixels=0,impulses=len(model.residual))
    print(name,round(init),round(result['sliderMedianMs'],2),result['impulses'],flush=True)
    report['checks'].append(result)
    return model
rng=np.random.default_rng(67);rgb=rng.integers(121,135,(103,119,3),dtype=np.uint8)
rgb[::13,::13]=255;rgb[4::13,4::13]=0
im=Image.fromarray(rgb);model=check(im,(0,0,71,79),(0,0),'top-left');assert len(model.residual)>0
saved=model.render(.35);im.paste('red',(0,0,80,90));assert np.array_equal(saved,model.render(.35))
rgba=np.dstack((rgb,np.full(rgb.shape[:2],255,np.uint8)));rgba[40:54,67:78,3]=128;rgba[80:,42:46,3]=0
check(Image.fromarray(rgba),(20,30,119,103),(4,5),'bottom-right-alpha')
check(Image.fromarray(rgb),(81,35,82,36),(9,7),'single-pixel')
for step in range(4):
    n=iter([False]*step+[True]);
    try: Preview(im,(4,5,21,22),cancelled=lambda:next(n))
    except InterruptedError: pass
    else: raise AssertionError('missed cancellation')
for bad in [(0,0,0,1),(-1,0,3,4),(0,1,600,600),(0,0,3.2,4)]:
    try: Preview(Image.new('RGB',(601,601)),bad)
    except ValueError: pass
    else: raise AssertionError('invalid crop')
for a in [-.1,1.1,float('nan')]:
    try: model.render(a)
    except ValueError: pass
    else: raise AssertionError('invalid amount')
for key,x,y in [('singer',3840,1536),('singer',3328,1536),('canon-pair-6400',2816,1792)]:
    sample=samples[key]; p=root/sample['neutral']; assert sha(p)==sample['neutralSha256'];report['hashes'][p.relative_to(root).as_posix()]=sample['neutralSha256']
    with Image.open(p) as im:
        for size in ([128,256,512] if x==3840 else [256]):
            d=size//2+31; offset=(x-d,y-d)
            patch=im.crop((*offset,x+d,y+d)); check(patch,(31,31,31+size,31+size),offset,f'{key}-{x}-{size}')
            report['real'].append(report['checks'][-1]['name'])
report.update(equalComparisons=len(amounts)*len(report['checks']),cancellationPoints=4,rejectedInputs=7)
(root/'verification/r67-denoise/preview.json').write_text(json.dumps(report,indent=2)+'\n','utf8')
