"""Re-render the R26 real-photo matrix with cross-face protection, retain R26 evidence."""
from pathlib import Path
import copy,hashlib,json,sys,time,importlib.util
import numpy as np
from PIL import Image,ImageDraw
APP=Path(__file__).resolve().parents[1];sys.path.insert(0,str(APP/'worker'))
from studio_worker.imaging import local_adjustments
spec=importlib.util.spec_from_file_location('r26comparison',APP/'scripts/compare-r26-beauty.py');oracle=importlib.util.module_from_spec(spec);spec.loader.exec_module(oracle)
OUT=APP/'verification/r27-beauty';OUT.mkdir(exist_ok=True)
RUN=APP/'.run/r27-beauty-quality';RUN.mkdir(exist_ok=True)
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
source=APP/'verification/r26-beauty/recipes.json';samples=json.loads(source.read_text())['samples']
prior=json.loads((APP/'verification/r26-beauty/comparison.json').read_text())
report={'status':'running','sourceRecipeSha256':sha(source),'scope':'Five real photos, three levels, legacy replay and independent protected-core checks. Limited sample matrix, not broad portrait-quality certification.','samples':[]}
for sample in samples:
 reference=Path(sample['reference']);assert sha(reference)==sample['referenceSha256']
 original=Image.open(reference).convert('RGB');entry={'file':sample['file'],'faces':len(sample['layers']),'variants':[]};images=[]
 for level in ['NATURAL','BALANCED','POLISHED']:
  layers=[dict(id='face-'+str(i),kind='LOCAL_RETOUCH',version=1,enabled=True,mask=copy.deepcopy(l['mask']),params=copy.deepcopy(l['levels'][level])) for i,l in enumerate(sample['layers'])]
  old=next(v for s in prior['samples'] if s['file']==sample['file'] for v in s['variants'] if v['level']==level)
  old_file=Path(old['output']);assert sha(old_file)==old['sha256']
  start=time.monotonic();legacy=local_adjustments(original.copy(),layers,lambda *a:None)
  np.testing.assert_array_equal(np.asarray(legacy),np.asarray(Image.open(old_file).convert('RGB')))
  for l in layers:l['params']['sharedProtection']=dict(version=1,enabled=True)
  image=local_adjustments(original.copy(),layers,lambda *a:None)
  metrics=oracle.safety(original,image,layers)
  assert metrics['protectedCoreMaxChange']==0 and metrics['outsideMaxChange']==0,metrics
  if len(layers)==1:np.testing.assert_array_equal(np.asarray(image),np.asarray(legacy))
  target=RUN/(Path(sample['file']).stem+'-'+level+'.png');image.save(target)
  entry['variants'].append({'level':level,**metrics,'legacyReplayIdentical':True,'legacyProtectedCoreMaxChange':old['protectedCoreMaxChange'],'output':str(target),'sha256':sha(target),'seconds':round(time.monotonic()-start,2)})
  images.append(image);print(sample['file'],level,json.dumps(metrics),flush=True)
 if len(sample['layers'])>1:
  for i,l in enumerate(sample['layers']):
   m=l['mask'];w,h=original.size;box=(max(0,int(m['x1']*w)-16),max(0,int(m['y1']*h)-16),min(w,int(m['x2']*w)+16),min(h,int(m['y2']*h)+16));cw,ch=box[2]-box[0],box[3]-box[1]
   canvas=Image.new('RGB',(cw*4,ch+26),'#222222');text=ImageDraw.Draw(canvas)
   for j,(name,img) in enumerate(zip(['Original','Natural','Balanced','Polished'],[original,*images])):canvas.paste(img.crop(box),(j*cw,26));text.text((j*cw+4,6),name+' | 100%',fill='white')
   target=OUT/('group-face-'+str(i+1)+'.png');canvas.save(target)
 report['samples'].append(entry);(OUT/'comparison.json').write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
report['status']='passed';report['scriptSha256']=sha(Path(__file__));report['runtimeHashes']={p.relative_to(APP).as_posix():sha(p) for p in (APP/'worker/studio_worker').glob('*.py')};(OUT/'comparison.json').write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
