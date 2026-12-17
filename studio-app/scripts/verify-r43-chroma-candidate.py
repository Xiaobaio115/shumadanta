"""Frozen, bounded development comparison on explicitly allowlisted safe RAW exports."""
import os
for key in ('OMP_NUM_THREADS','OPENBLAS_NUM_THREADS','MKL_NUM_THREADS','NUMEXPR_NUM_THREADS'):
    os.environ[key] = '1'
import gc, hashlib, json, sys, threading, time, uuid
from pathlib import Path
ROOT = Path(__file__).resolve().parents[1]
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT/'worker'))
import numpy as np
import psutil
from PIL import Image, ImageDraw
from studio_worker.creative import apply_detail
from studio_worker.chroma_denoise import apply, LUMA
import cv2
cv2.setNumThreads(1)
OLD = ROOT/'.run/r43-raw-detail-e862ad83-5b50-4bee-9180-0de63a5e0486'
OUT = ROOT/'.run'/('r43-chroma-candidate-'+str(uuid.uuid4()))
OUT.mkdir()
started = time.monotonic()
stop = threading.Event()
peak = [0]
def sha(p):
    with Path(p).open('rb') as f: return hashlib.file_digest(f, 'sha256').hexdigest()
def write(name, data): (OUT/name).write_text(json.dumps(data, ensure_ascii=False, indent=2)+'\n', 'utf8')
def watch():
    while not stop.wait(.05):
        peak[0] = max(peak[0], psutil.Process().memory_info().rss)
        if peak[0] > 1536*1024**2 or time.monotonic()-started > 240:
            write('resource-abort.json', {'peakRssBytes':peak[0], 'seconds':time.monotonic()-started})
            os._exit(3)
threading.Thread(target=watch, daemon=True).start()
def sheet(name, images, labels):
    w,h=images[0].size
    panel=Image.new('RGB',(len(images)*w+12*(len(images)-1),h+30),'#202225')
    draw=ImageDraw.Draw(panel)
    for i,(im,label) in enumerate(zip(images,labels)):
        panel.paste(im,(i*(w+12),30));draw.text((i*(w+12)+4,8),label,fill='white')
    panel.save(OUT/name)
    panel.close()
crops=json.loads((OLD/'crops.frozen.json').read_text('utf8'))
# Established source coordinates and fixed parameters are frozen before processing.
plan={'purpose':'Development colour-noise comparison, not held-out acceptance or AI denoising',
      'inputs':{},'crops':crops,'parameters':{'baseline':{'denoise':.35},'candidate':{'method':'CHROMA_LOCAL_V1','amount':.75,'radius':3,'epsilon':.12**2},'nlmComparator':{'h':2,'hColor':7,'templateWindowSize':3,'searchWindowSize':11}},
      'gate':{'lumaMaxCodeError':1,'syntheticChromaRmseRatioMax':.65,'fullFrameSecondsMax':30,'rssMiBMax':1536,'visual':'less colour speckle; feather/eye/sign edges retained; no new obvious bleeding'},
      'limits':['Two already-observed development samples only','No clean ground truth for real samples','NLM comparator only; no production dependency','Compressed-image restoration and luminance denoising are outside the feature']}
for name in ['canon-m5','nikon-lights']:
    result=json.loads((OLD/(name+'-neutral-result.json')).read_text('utf8'))
    source=OLD/'data'/result['outputs'][0]['tempKey']
    assert sha(source)==result['outputs'][0]['sha256']
    plan['inputs'][name]={'path':source.relative_to(ROOT).as_posix(),'sha256':sha(source)}
for file in [Path(__file__), ROOT/'worker/studio_worker/chroma_denoise.py', ROOT/'worker/studio_worker/creative.py']:
    (OUT/file.name).write_bytes(file.read_bytes())
plan['sourceHashes']={p.name:sha(p) for p in OUT.glob('*.py')}
write('plan.frozen.json',plan)
report={'status':'computed-awaiting-visual-review','planSha256':sha(OUT/'plan.frozen.json'),'regions':[],'fullFrames':[]}
for name,item in plan['inputs'].items():
    with Image.open(ROOT/item['path']) as src:
        src.load()
        for label,box in crops[name].items():
            l,t,r,b=box; halo=12
            context=src.crop((l-halo,t-halo,r+halo,b+halo)).convert('RGB')
            core=(halo,halo,halo+r-l,halo+b-t)
            original=context.crop(core)
            base=apply_detail(context,{'denoise':.35}).crop(core)
            candidate=apply(context,.75).crop(core)
            nlm=Image.fromarray(cv2.cvtColor(cv2.fastNlMeansDenoisingColored(cv2.cvtColor(np.asarray(context),cv2.COLOR_RGB2BGR),None,2,7,3,11),cv2.COLOR_BGR2RGB)).crop(core)
            a=np.asarray(original).astype(float); c=np.asarray(candidate).astype(float)
            err=np.abs((c-a)@LUMA)
            assert err.max()<=1
            file=name+'-'+label+'.png'
            sheet(file,[original,base,candidate,nlm],['original / native','median 0.35','chroma 0.75','NLM 2 / 7'])
            report['regions'].append({'sample':name,'region':label,'lumaMaxCodeError':float(err.max()),'lumaMeanCodeError':float(err.mean()),'comparison':file})
            for im in [context,original,base,candidate,nlm]: im.close()
        begin=time.monotonic(); filtered=apply(src,.75); elapsed=time.monotonic()-begin
        target=OUT/(name+'-chroma.png');filtered.save(target,icc_profile=src.info.get('icc_profile')); filtered.close()
        report['fullFrames'].append({'sample':name,'size':list(src.size),'seconds':elapsed,'path':target.name,'sha256':sha(target)})
        assert elapsed<30
    gc.collect()
# Independent clean synthetic reference: neutral luminance texture plus chromatic-only noise.
y,x=np.mgrid[:257,:321]; clean_y=.45+.12*np.sin(x*.47)+.05*np.sin(y*.2)
clean=np.repeat(clean_y[...,None],3,axis=2)
rng=np.random.default_rng(431201); noise=rng.normal(0,.025,(*clean_y.shape,2))
noisy=clean+np.stack([noise[...,0],-(LUMA[0]*noise[...,0]+LUMA[2]*noise[...,1])/LUMA[1],noise[...,1]],axis=-1)
noisy=np.rint(np.clip(noisy,0,1)*255).astype(np.uint8); clean=np.rint(clean*255).astype(np.uint8)
img=Image.fromarray(noisy); candidate=apply(img,.75); c=np.asarray(candidate).astype(float)
old_error=np.sqrt(np.mean((noisy.astype(float)-clean)**2));new_error=np.sqrt(np.mean((c-clean)**2))
report['synthetic']={'seed':431201,'rgbRmseBefore':float(old_error),'rgbRmseAfter':float(new_error),'ratio':float(new_error/old_error)}
assert new_error/old_error<.65
sheet('synthetic.png',[Image.fromarray(clean),img,candidate],['clean reference','synthetic chroma noise','chroma 0.75'])
report.update({'seconds':time.monotonic()-started,'peakRssBytes':peak[0], 'artifacts':{p.name:sha(p) for p in OUT.glob('*.png')}})
write('report.json',report); stop.set()
print(json.dumps({'out':str(OUT),'fullFrames':report['fullFrames'],'synthetic':report['synthetic'],'peakMiB':peak[0]/1024**2},ensure_ascii=False))
