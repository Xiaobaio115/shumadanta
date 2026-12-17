"""Read-only diagnosis of the frozen R62 weight math; no candidate apply/inference."""
import os
for k,v in {'OMP_NUM_THREADS':'2','OPENBLAS_NUM_THREADS':'1','MKL_NUM_THREADS':'1','PYTHONDONTWRITEBYTECODE':'1'}.items():os.environ[k]=v
import hashlib,json,time,threading
from pathlib import Path
import numpy as np
import cv2,psutil
from PIL import Image,ImageDraw
ROOT=Path(__file__).resolve().parents[1];OUT=ROOT/'verification/r62-super-resolution'
def sha(p):
    with Path(p).open('rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()
def write(name,value):
    (OUT/name).write_text(json.dumps(value,ensure_ascii=False,indent=2,allow_nan=False)+'\n',encoding='utf8')
def box(mask):
    y,x=np.nonzero(mask)
    return [int(x.min()),int(y.min()),int(x.max()+1),int(y.max()+1)] if len(x) else None
proc=psutil.Process();proc.cpu_affinity(proc.cpu_affinity()[:2]);cv2.setNumThreads(2)
if os.name=='nt':proc.nice(psutil.BELOW_NORMAL_PRIORITY_CLASS)
start=time.perf_counter();peak=[proc.memory_info().rss];done=threading.Event()
def watch():
    while not done.wait(.05):
        peak[0]=max(peak[0],proc.memory_info().rss)
        if peak[0]>768*1024**2 or time.perf_counter()-start>120:os._exit(97)
threading.Thread(target=watch,daemon=True).start()
p=json.loads((OUT/'protocol.json').read_text('utf8'))
assert sha(OUT/'protocol.json')==(OUT/'protocol.sha256').read_text().strip()
rows=[]
for s in p['sources']:
    id=s['id'];paths=[ROOT/s[k]['path'] for k in ('modelInput','modelOutput','bicubic')]
    for k,f in zip(('modelInput','modelOutput','bicubic'),paths):assert sha(f)==s[k]['sha256']
    receipt=json.loads((OUT/'tasks'/f'{id}-result.json').read_text('utf8'))
    assert sha(ROOT/receipt['output']['path'])==receipt['output']['sha256']
    with Image.open(paths[0]) as im:src=np.asarray(im,dtype=np.float32)
    y=src[...,0]*.299+src[...,1]*.587+src[...,2]*.114
    guide=cv2.GaussianBlur(y,(7,7),1.,borderType=cv2.BORDER_REFLECT_101)
    gx=cv2.Sobel(guide,cv2.CV_32F,1,0,ksize=3,scale=1/8,borderType=cv2.BORDER_REFLECT_101)
    gy=cv2.Sobel(guide,cv2.CV_32F,0,1,ksize=3,scale=1/8,borderType=cv2.BORDER_REFLECT_101)
    def avg(a):return cv2.boxFilter(a,-1,(7,7),normalize=True,borderType=cv2.BORDER_REFLECT_101)
    xx,yy,xy=avg(gx*gx),avg(gy*gy),avg(gx*gy);energy=xx+yy
    def ss(a,lo,hi):
        t=np.clip((a-lo)/(hi-lo),0,1);return t*t*(3-2*t)
    with np.errstate(invalid='ignore'):
        coh=np.sqrt((xx-yy)**2+4*xy*xy)/(energy+1e-6)
        native=.08+.92*ss(coh,.25,.75)*ss(np.sqrt(energy),1.,4.)
    weights=cv2.resize(native,tuple(s['modelOutput']['size']),interpolation=cv2.INTER_LINEAR)
    bad=~np.isfinite(weights);nbad=~np.isfinite(native)
    # A direct nonnegative window sum checks suspected floating box-filter roundoff.
    coords=np.argwhere(energy<0);padx=np.pad(gx*gx,3,mode='reflect');pady=np.pad(gy*gy,3,mode='reflect')
    direct=[]
    for py,px in coords:
        direct.append(float((padx[py:py+7,px:px+7].sum(dtype=np.float64)+pady[py:py+7,px:px+7].sum(dtype=np.float64))/49))
    with Image.open(paths[1]) as im:model=np.asarray(im)
    with Image.open(paths[2]) as im:bic=np.asarray(im)
    with Image.open(ROOT/receipt['output']['path']) as im:cand=np.asarray(im)
    allblack=np.all(cand[...,:3]==0,axis=2);newblack=bad & allblack & np.any(model[...,:3]!=0,axis=2)
    row={'sample':id,'sourceSha256':s['modelInput']['sha256'],'candidateSha256':receipt['output']['sha256'],
         'energyMin':float(energy.min()),'negativeEnergyCount':len(coords),'negativeEnergyBoxSource':box(energy<0),
         'directNonnegativeWindowEnergyMin':min(direct) if direct else None,'directNonnegativeWindowEnergyMax':max(direct) if direct else None,
         'nativeNonfiniteWeights':int(nbad.sum()),'outputNonfiniteWeights':int(bad.sum()),'outputNonfiniteBox':box(bad),
         'nonfiniteCandidateBlackPixels':int((bad & allblack).sum()),'newBlackPixelsAtNonfiniteWeight':int(newblack.sum()),
         'candidateEqualsModelAtNonfinite':int(np.all(cand[bad]==model[bad],axis=1).sum()),
         'roiNonfiniteCounts':{r['name']:int(bad[r['outputBox'][1]:r['outputBox'][3],r['outputBox'][0]:r['outputBox'][2]].sum()) for r in s['rois']},
         'finiteWeightsMin':float(weights[~bad].min()),'finiteWeightsMax':float(weights[~bad].max()),'finiteWeightsMean':float(weights[~bad].mean()),
         'numericallyValid':bool(not bad.any())}
    if bad.any():
        folder=OUT/'diagnostics';folder.mkdir(exist_ok=True)
        mask=folder/f'{id}-nonfinite-mask.png';Image.fromarray(bad.astype(np.uint8)*255).save(mask)
        py,px=np.argwhere(newblack if newblack.any() else bad)[0]
        h,w=bad.shape;l=max(0,min(int(px)-32,w-64));t=max(0,min(int(py)-32,h-64));crop=[l,t,l+64,t+64]
        sheet=Image.new('RGB',(3*256+16,280),'#252525');d=ImageDraw.Draw(sheet)
        for i,(label,a) in enumerate([('R61 model',model),('R62 frozen output',cand),('Nonfinite weight mask',bad.astype(np.uint8)*255)]):
            tile=Image.fromarray(a).crop(crop).resize((256,256),Image.Resampling.NEAREST).convert('RGB')
            sheet.paste(tile,(i*264,24));d.text((i*264+4,5),label,fill='white')
        f=folder/f'{id}-nonfinite-closeup.png';sheet.save(f)
        row.update(maskPath=mask.relative_to(ROOT).as_posix(),closeupPath=f.relative_to(ROOT).as_posix(),closeupOutputBox=crop,
                   firstAffectedPixel={'xy':[int(px),int(py)],'modelRGB':model[py,px].tolist(),'bicubicRGB':bic[py,px].tolist(),'candidateRGB':cand[py,px].tolist()})
    rows.append(row)
    del src,y,guide,gx,gy,xx,yy,xy,energy,coh,native,weights,bad,nbad,padx,pady,model,bic,cand
peak[0]=max(peak[0],proc.memory_info().rss);done.set()
result={'protocolSha256':sha(OUT/'protocol.json'),'scope':'Diagnostic replay of frozen source-grid weight arithmetic only; no apply(), new candidate, output repair or model inference. Direct sums diagnose negatives, never feed candidate.',
        'records':rows,'measurement':{'seconds':time.perf_counter()-start,'sampledPeakRssBytes':peak[0],'osPeakWorkingSetBytes':getattr(proc.memory_info(),'peak_wset',None),'cpuAffinity':proc.cpu_affinity()},
        'decision':'Reject numerically nonfinite output. Preserve raw NaN receipts/logs and frozen candidate. No repair or parameter retune in this experiment.'}
write('numerical-diagnostic.json',result);print(json.dumps(result,ensure_ascii=False,allow_nan=False))
