"""Real-source parameter matrix, full-size CPU rendering and independent oracle.
Uses R30 web-imported baselines and measured mesh; no production database writes.
"""
from pathlib import Path
import sys,json,hashlib,importlib.util,time
from copy import deepcopy
import numpy as np
from PIL import Image,ImageOps,ImageDraw
APP=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(APP/'worker'))
from studio_worker.geometry import apply_geometry
from studio_worker.parametric_geometry import validate_targets
spec=importlib.util.spec_from_file_location('oracle',APP/'scripts/r30-parametric-oracle.py')
oracle=importlib.util.module_from_spec(spec);spec.loader.exec_module(oracle)
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
web=json.loads((APP/'verification/r30-parametric-e2e.json').read_text('utf-8'))
assert web['status']=='passed'
out=APP/'verification/r30-quality-matrix';out.mkdir(exist_ok=True)
features={'FACE_WIDTH':[234,454],'JAW_WIDTH':[172,397],'CHIN_LENGTH':[10,152],'EYE_WIDTH':[33,133,362,263],'EYE_HEIGHT':[159,145,386,374],'NOSE_WIDTH':[98,327],'LIP_WIDTH':[61,291]}
records=[];sheets=[]
for tag,record_index,face_index in [('portrait',0,0),('group-open-eye',2,1),('body',1,None)]:
 record=web['records'][record_index];baseline=Path(record['baseline']['file']);assert sha(baseline)==record['baseline']['artifact']['sha256']
 with Image.open(baseline) as im:source=im.copy()
 raw=np.asarray(source);h,w=raw.shape[:2]
 if face_index is not None:
  detection=next(a['faceDetection'] for a in web['resources']['attempts'] if a.get('faceDetection',{}).get('sourceSha256')==record['recipe']['source']['originalSha256'])
  mesh=detection['faces'][face_index]['mesh']
  anchors={name:[mesh[i] for i in ids] for name,ids in features.items()}
 else:
  anchors={'SHOULDERS':[[.34,.34],[.90,.37]],'WAIST':[[.25,.72],[.69,.72]],'HIPS':[[.20,.86],[.75,.86]],'LIMB':[[.34,.54],[.34,.63]]}
 sheet=Image.new('RGB',(1200,len(anchors)*330),'#252525');draw=ImageDraw.Draw(sheet)
 for row,(feature,points) in enumerate(anchors.items()):
  target=dict(id=tag+'-'+feature,kind='PAIRED_RESHAPE',version=1,enabled=True,groupId=tag,feature=feature,anchors=points,amount=0)
  validate_targets([target]);g=dict(targets=[target],manualControlPoints=[])
  assert apply_geometry(source,g) is source
  images=[source];case_records=[]
  union=np.zeros((h,w),bool)
  for amount in [-.25,.25]:
   target=deepcopy(target);target['amount']=amount;g['targets']=[target]
   started=time.monotonic();actual_image=apply_geometry(source,g);elapsed=time.monotonic()-started
   actual=np.asarray(actual_image);expected=raw.copy();support=np.zeros((h,w),bool)
   controls=oracle.points_for(target,w,h)
   for p in controls:
    expected=oracle.apply(expected,p);x,y,dx,dy,r=p;yy,xx=np.ogrid[:h,:w];support|=np.hypot(xx-(x+dx),yy-(y+dy))<r
   union|=support
   error=np.abs(actual.astype(np.int16)-expected.astype(np.int16));delta=np.abs(actual.astype(np.int16)-raw.astype(np.int16))
   stats=dict(sample=tag,feature=feature,amount=amount,width=w,height=h,maxOracleError=int(error.max()),changedPixels=int(np.any(delta>0,axis=2).sum()),outsideSupportMax=int(delta[~support].max()),renderSeconds=round(elapsed,3),baselineSha256=sha(baseline))
   assert stats['maxOracleError']<=1 and stats['outsideSupportMax']==0 and stats['changedPixels']>0,stats
   suffix='minus' if amount<0 else 'plus';name=f'{tag}-{feature}-{suffix}'
   file=out/(name+'.png');actual_image.save(file);stats['output']=file.relative_to(APP).as_posix();stats['outputSha256']=sha(file)
   recipe=deepcopy(record['recipe']);recipe['geometry']['targets']=[target]
   (out/(name+'-recipe.json')).write_text(json.dumps(recipe,indent=2)+'\n','utf-8')
   records.append(stats);case_records.append(stats);images.append(actual_image)
  yy,xx=np.where(union);box=(max(0,int(xx.min())-20),max(0,int(yy.min())-20),min(w,int(xx.max())+21),min(h,int(yy.max())+21))
  for col,image in enumerate(images):
   thumb=ImageOps.contain(image.crop(box).convert('RGB'),(390,290));sheet.paste(thumb,(col*400+(400-thumb.width)//2,row*330+30+(290-thumb.height)//2));draw.text((col*400+8,row*330+8),feature+' '+['original','-25%','+25%'][col],fill='white')
  for image in images[1:]:image.close()
  print(tag,feature,flush=True)
 sheetfile=out/(tag+'-sheet.jpg');sheet.save(sheetfile,quality=94);sheets.append({'path':sheetfile.relative_to(APP).as_posix(),'sha256':sha(sheetfile)})
 source.close()
result={'status':'pixels-passed-visual-review-pending','webReportSha256':sha(APP/'verification/r30-parametric-e2e.json'),'records':records,'sheets':sheets,'limits':'36 single-feature full-size cases on 3 existing photos, not 36 independent subjects; body anchors manually placed. Pixel support is geometric, not person segmentation.'}
(APP/'verification/r30-quality-matrix.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n','utf-8');print(json.dumps({'cases':len(records),'maxError':max(r['maxOracleError'] for r in records)},ensure_ascii=False))
