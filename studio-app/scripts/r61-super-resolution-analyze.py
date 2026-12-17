"""Analyze already completed R61 exports; no inference or production writes."""
import hashlib, importlib.util, json, sys
from pathlib import Path
sys.dont_write_bytecode=True
spec=importlib.util.spec_from_file_location('r61',Path(__file__).with_name('r61-super-resolution-reproduce.py'));m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
import numpy as np
from PIL import Image,ImageDraw
p=m.verify();OUT=m.OUT;ROOT=m.ROOT
(OUT/'crops').mkdir(exist_ok=True)
def y(im):return np.asarray(im.convert('RGB'),dtype=np.float64)@np.array([.299,.587,.114])
def variation(a):return float((np.abs(np.diff(a,axis=0)).mean()+np.abs(np.diff(a,axis=1)).mean())/2)
def sheet(path,images,labels):
    w,h=images[0].size;canvas=Image.new('RGB',(w*len(images)+12*(len(images)-1),h+30),'#252525');draw=ImageDraw.Draw(canvas)
    for i,(im,label) in enumerate(zip(images,labels)):
        canvas.paste(im,(i*(w+12),30));draw.text((i*(w+12)+5,8),label,fill='white')
    canvas.save(path)
records=[]
for s in p['samples']:
    d=m.read(OUT/'tasks'/(s['id']+'-result.json'))
    with Image.open(ROOT/d['modelInput']['path']) as src, Image.open(ROOT/d['output']['path']) as model:
        assert model.size==(src.width*2,src.height*2) and model.mode=='RGB' and d['output']['iccDescription']=='sRGB built-in'
        bic=src.resize(model.size,Image.Resampling.BICUBIC);dest=OUT/'inputs'/(s['id']+'-bicubic2x.png');bic.save(dest,icc_profile=model.info['icc_profile'])
        with Image.open(ROOT/s['neutral']) as prior:
            ref=prior.crop(s['derivationBox']) if s['derivationBox'] else prior
            neutral_equal=ref.mode==src.mode and ref.size==src.size and ref.tobytes()==src.tobytes()
        assert neutral_equal,'R59 neutral/model-input mismatch'
        rois=[]
        for name,box in s['rois'].items():
            box2=tuple(v*2 for v in box);a=src.crop(box);b=bic.crop(box2);c=model.crop(box2)
            a.save(OUT/'crops'/(s['id']+'-'+name+'-original.png'))
            dest=OUT/'crops'/(s['id']+'-'+name+'-compare.png')
            sheet(dest,[a.resize(b.size,Image.Resampling.NEAREST),b,c],['Source pixels / nearest 2x','Bicubic / native output','FSRCNN / native output'])
            by,cy=y(b),y(c);bv,cv=variation(by),variation(cy)
            rois.append(dict(name=name,sourceBox=box,outputBox=box2,comparison=m.image_info(dest),bicubicLumaAdjacentVariation=bv,fsrcnnLumaAdjacentVariation=cv,variationChangePercent=(cv/bv-1)*100,lumaRmsVsBicubic=float(np.sqrt(np.mean((by-cy)**2))),rgbMaxDifference=int(np.abs(np.asarray(b,dtype=int)-np.asarray(c,dtype=int)).max())))
        # Original R34 256px core within a 320px context, compared with complete present input.
        stem='singer' if s['id']=='singer-1024' else 'closed-eyes-hat';history=next(x for x in m.read(ROOT/'verification/r34-detail/quality.json')['samples'] if x['sourceManifestEntry']['filename']==stem+'.jpg'); original_box=next(x for x in history['variants'] if x['name']=='fsrcnn2x-texture')['inputCoreBox']; offset=s['derivationBox'][:2] if s['derivationBox'] else [0,0]; box=[v-offset[i%2] for i,v in enumerate(original_box)]
        current=model.crop(tuple(v*2 for v in box));hist=ROOT/'verification/r34-detail'/(stem+'-texture-fsrcnn2x.png')
        with Image.open(hist) as old:
            diff=np.abs(np.asarray(current,dtype=int)-np.asarray(old,dtype=int))
            historical=dict(path=m.rel(hist),sha256=m.sha(hist),pixelEqual=bool(np.all(diff==0)),maxDifference=int(diff.max()),meanDifference=float(diff.mean()),sourceBox=original_box,currentInputBox=box,scope='R34 receipt exact core coordinates; different whole input/tile context; no historical full-frame resource reuse.')
        overview=src.copy();overview.thumbnail((640,640));overview.save(OUT/'crops'/(s['id']+'-overview.png'))
        records.append(dict(sample=s['id'],source=s['input'],modelInput=d['modelInput'],output=d['output'],bicubic=m.image_info(OUT/'inputs'/(s['id']+'-bicubic2x.png')),measurement=d['measurement'],rois=rois,historicalCore=historical,modelInputEqualsExistingNeutral=neutral_equal))
report=dict(status='computed-awaiting-visual-review',protocolSha256=m.sha(OUT/'protocol.json'),records=records,qualityAccepted=False,independentHumanReceipts=0,candidateCount=0,productionModified=False,scope=p['currentBuildBoundary'],metricsAreNotQualityGates=True)
m.write(OUT/'report.json',report)
print(json.dumps([{'sample':r['sample'],'historical':r['historicalCore'],'rois':[{k:x[k] for k in ['name','variationChangePercent','lumaRmsVsBicubic']} for x in r['rois']]} for r in records],ensure_ascii=False,indent=2))
