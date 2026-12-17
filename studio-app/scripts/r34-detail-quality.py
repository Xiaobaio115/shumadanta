"""R34 F06 offline native quality evidence. No services/network/live-source writes.
Run .venv/Scripts/python.exe -B -X utf8 scripts/r34-detail-quality.py --prepare
then without --prepare after selecting crops from the safe source overviews.
"""
from __future__ import annotations
import os
for key,value in {'OMP_NUM_THREADS':'2','OPENBLAS_NUM_THREADS':'1','MKL_NUM_THREADS':'1','NUMEXPR_NUM_THREADS':'1'}.items(): os.environ[key]=value
import argparse, gc, hashlib, json, math, sys, threading, time
from datetime import datetime
from pathlib import Path
sys.dont_write_bytecode=True
ROOT=Path(__file__).resolve().parents[1]
OUT=ROOT/'verification/r34-detail'; OUT.mkdir(parents=True,exist_ok=True)
sys.path.insert(0,str(ROOT/'worker'))
import numpy as np
import psutil
from PIL import Image, ImageDraw, ExifTags
from studio_worker.imaging import decode_image, render
from studio_worker.recipe import DEFAULTS
from studio_worker.config import Limits
from studio_worker.creative import apply_detail
from studio_worker import super_resolution as sr
LIMIT=1280*1024**2
limits=Limits(memory_bytes=LIMIT,max_seconds=420)
started=time.monotonic(); peak=[0]; stopped=threading.Event()
def monitor():
 while not stopped.wait(.05):
  peak[0]=max(peak[0],psutil.Process().memory_info().rss)
  if peak[0]>LIMIT or time.monotonic()-started>420:
   (OUT/'resource-abort.json').write_text(json.dumps({'rss':peak[0],'seconds':time.monotonic()-started}),'utf8'); os._exit(3)
threading.Thread(target=monitor,daemon=True).start()
def sha(p):
 with Path(p).open('rb') as f: return hashlib.file_digest(f,'sha256').hexdigest()
def rel(p): return Path(p).relative_to(ROOT).as_posix()
def write(name,obj): (OUT/name).write_text(json.dumps(obj,ensure_ascii=False,indent=2)+'\n','utf8')
def sheet(path,images,labels):
 w,h=images[0].size; canvas=Image.new('RGB',(len(images)*w+12*(len(images)-1),h+36),'#202225'); d=ImageDraw.Draw(canvas)
 for i,(im,label) in enumerate(zip(images,labels)):
  canvas.paste(im,(i*(w+12),36)); d.text((i*(w+12)+6,10),label,fill='white')
 canvas.save(path); canvas.close()
def metadata(path):
 result={}
 try:
  with Image.open(path) as im:
   ex=im.getexif(); tags={**dict(ex),**ex.get_ifd(34665)}
   result={'storedSize':list(im.size),'exif':{ExifTags.TAGS.get(k,str(k)):str(v) for k,v in tags.items() if k in [271,272,34855,33434,33437,36867,305,274]},'format':im.format}
   if im.format=='JPEG':
    result['jpegQuantizationTables']=im.quantization; result['jpegBitsPerStoredPixel']=path.stat().st_size*8/(im.width*im.height)
 except Exception as e: result['metadataReadError']=str(e)
 return result
SPECS=[('nikon-d90.nef','verification/r23-samples/manifest.json'),('singer.jpg','verification/r25-samples/manifest.json'),('closed-eyes-hat.jpg','verification/r25-samples/manifest.json')]
# Source coordinates in full worker-decoded native pixels; defined after safe overview inspection.
CROPS={
 'nikon-d90': [('texture',(1500,1200,1884,1584)),('smooth',(2300,700,2684,1084))],
 'singer': [('texture',(2500,1400,2884,1784)),('skin',(3800,1600,4184,1984)),('background',(4500,1000,4884,1384))],
 'closed-eyes-hat': [('texture',(250,160,634,544))],
}
def main(prepare):
 protected={rel(p):sha(p) for p in (ROOT/'worker/studio_worker').glob('*.py')}
 protected.update({rel(ROOT/p):sha(ROOT/p) for p in ['contracts/M2-M3-EXIT-AUDIT.md','worker/models/FSRCNN_x2.pb','worker/models/fsrcnn-manifest.json','verification/r23-samples/manifest.json','verification/r25-samples/manifest.json']})
 report={'startedAt':datetime.now().astimezone().isoformat(),'status':'prepared' if prepare else 'computed-awaiting-visual-review','scriptSha256':sha(__file__),'scope':'Existing licensed local photos only; source-native detail on complete decoded images. FSRCNN on context crops, not full-frame 2x acceptance. No synthetic noise/recompression or ground-truth quality claim.','resources':{'limits':limits.to_dict(),'environment':{k:os.environ[k] for k in ['OMP_NUM_THREADS','OPENBLAS_NUM_THREADS','MKL_NUM_THREADS','NUMEXPR_NUM_THREADS']},'opencvWorkerThreads':2,'rssWatchdogBytes':LIMIT,'timeWatchdogSeconds':420},'model':{'id':sr.MODEL_ID,'sha256':sha(sr.MODEL_PATH)},'samples':[],'protectedOriginalSha256':protected}
 for name,manifest_path in SPECS:
  m=json.loads((ROOT/manifest_path).read_text('utf8')); s=next(s for s in m['samples'] if s['filename']==name)
  assert s['status']=='downloaded' and not s.get('excluded') and 'excluded' not in str(s).lower()
  path=ROOT/s['localPath']; assert path.name!='contact.jpg'; assert sha(path)==s['sha256']
  report['protectedOriginalSha256'][rel(path)]=s['sha256']; stem=path.stem
  row={'sourceManifestEntry':s,'sourceManifestPath':manifest_path,'metadata':metadata(path),'variants':[]}
  t=time.monotonic(); decoded=decode_image(path,limits); row['decodeMetadata']=decoded.metadata; image=render(decoded,DEFAULTS,limits=limits).convert('RGB'); del decoded; gc.collect()
  row['decodeSeconds']=time.monotonic()-t; row['decodedSize']=list(image.size)
  thumb=image.copy(); thumb.thumbnail((960,720)); thumb.save(OUT/(stem+'-overview.png')); thumb.close()
  if prepare:
   report['samples'].append(row); image.close(); gc.collect(); continue
  crop_defs=CROPS[stem]; originals={label:image.crop(box) for label,box in crop_defs}
  row['cropBoxes']={label:list(box) for label,box in crop_defs}; row['detailRadius']=min(16,max(1,math.floor(min(image.size)*.003+.5)))
  for label,im in originals.items(): im.save(OUT/(stem+'-'+label+'-original.png'))
  variants={}
  for variant,params in [('denoise',{'denoise':.35,'clarity':0}),('clarity',{'denoise':0,'clarity':.3})]:
   t=time.monotonic(); result=apply_detail(image,params); elapsed=time.monotonic()-t
   variants[variant]={label:result.crop(box) for label,box in crop_defs}; result.close(); del result; gc.collect()
   row['variants'].append({'name':variant,'params':params,'fullFrameProcessing':True,'seconds':elapsed})
   for label,im in variants[variant].items(): im.save(OUT/(stem+'-'+label+'-'+variant+'.png'))
   print(stem,variant,round(elapsed,3),flush=True)
  for label,box in crop_defs:
   sheet(OUT/(stem+'-'+label+'-detail-native.png'),[originals[label],variants['denoise'][label],variants['clarity'][label]],['original / native','denoise 0.35 / native','clarity 0.30 / native'])
  # Native 256 square cores, plus 32 input pixels context on each side. No input downsampling.
  for label,box in crop_defs:
   x,y=box[0]+64,box[1]+64; context=(x-32,y-32,x+256+32,y+256+32); source=image.crop(context)
   config={'enabled':True,'scale':2,'modelId':sr.MODEL_ID}; t=time.monotonic(); model=sr.apply(source,config,limits=limits,tile_size=256); elapsed=time.monotonic()-t
   bic=source.resize(model.size,Image.Resampling.BICUBIC); core=(64,64,576,576)
   model_core=model.crop(core); bic_core=bic.crop(core)
   model_core.save(OUT/(stem+'-'+label+'-fsrcnn2x.png')); bic_core.save(OUT/(stem+'-'+label+'-bicubic2x.png'))
   sheet(OUT/(stem+'-'+label+'-2x-native.png'),[bic_core,model_core],['bicubic 2x / output native','FSRCNN 2x / output native'])
   row['variants'].append({'name':'fsrcnn2x-'+label,'config':config,'contextBox':list(context),'inputCoreBox':[x,y,x+256,y+256],'inputContextSize':list(source.size),'outputContextSize':list(model.size),'outputCoreSize':list(model_core.size),'seconds':elapsed,'reference':'bicubic interpolation only; no higher-resolution ground truth'})
   for im in [source,model,bic,model_core,bic_core]: im.close()
  for group in [originals,*variants.values()]:
   for im in group.values(): im.close()
  image.close(); gc.collect(); report['samples'].append(row)
  write('quality.json',report)
 report['finishedAt']=datetime.now().astimezone().isoformat(); report['elapsedSeconds']=time.monotonic()-started; report['processPeakRssBytes']=peak[0]
 report['changedProtectedInputs']=[p for p,digest in report['protectedOriginalSha256'].items() if sha(ROOT/p)!=digest]
 assert not report['changedProtectedInputs']
 report['artifacts']=[{'path':rel(p),'sha256':sha(p),'bytes':p.stat().st_size} for p in sorted(OUT.glob('*.png'))]
 write('preflight.json' if prepare else 'quality.json',report)
 stopped.set(); print(json.dumps({'status':report['status'],'seconds':report['elapsedSeconds'],'peakMiB':peak[0]/1024**2},ensure_ascii=False),flush=True)
if __name__=='__main__':
 parser=argparse.ArgumentParser(); parser.add_argument('--prepare',action='store_true'); main(parser.parse_args().prepare)
