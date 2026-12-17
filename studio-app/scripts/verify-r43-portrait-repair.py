"""Three frozen licensed portrait spots: full-frame render, old output replay, support and neutrality."""
import sys,json,time,uuid,hashlib,threading,copy
from pathlib import Path
from datetime import datetime,timezone
import numpy as np
import psutil
from PIL import Image,ImageOps,ImageDraw
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'worker'))
from studio_worker.imaging import render,Decoded,mask_weights
from studio_worker.recipe import DEFAULTS
BASE=ROOT/'.run/r43-portrait-repair-1e3059d8-d6dc-4219-8a16-7c4eeca23642'
FROZEN_SHA256='6c52703e599fadb9bec33e36f386e8ab85e851a33302c4dcb7ca1be7122764c0'
METHOD='BOUNDARY_V2' if '--v2' in sys.argv else 'BOUNDARY_V1'
RUN=ROOT/'.run'/(('r43-portrait-repair-v2-' if METHOD=='BOUNDARY_V2' else 'r43-portrait-repair-quality-')+str(uuid.uuid4()));RUN.mkdir()
rel=lambda p:Path(p).relative_to(ROOT).as_posix()
sha=lambda p:hashlib.sha256(Path(p).read_bytes()).hexdigest()
record=lambda p:dict(path=rel(p),sha256=sha(p))
def manifest(folder):
 return {rel(p):sha(p) for p in sorted(folder.rglob('*')) if p.is_file() and '__pycache__' not in p.parts}
report=dict(status='running',startedAt=datetime.now(timezone.utc).isoformat(),runDir=rel(RUN),checks=[],
 method=METHOD,scope='Three real portrait small spots with fixed selections and source points; not complete natural portrait acceptance',
 limits=['No clean photographic ground truth; native visual review is agent review, not an ordinary user study',
 'One JPEG per lighting/skin scene; does not establish large-area, hair-edge or all-skin quality',
 METHOD+' uses bounded unselected neighbours; weak/no support uses its versioned texture fallback',
 'Sources can transfer blemishes or unrelated texture; this is CPU sampling, not generative restoration'],
 frozen=record(BASE/'frozen-cases.json'),inputs=[record(BASE/'baseline.json'),record(ROOT/'verification/r25-samples/manifest.json')],
 workerSources=manifest(ROOT/'worker/studio_worker'),testSources={rel(p):sha(p) for p in (ROOT/'worker/tests').glob('*.py')},cases=[])
(RUN/'runner.py').write_bytes(Path(__file__).read_bytes())
def write(): (RUN/'report.json').write_text(json.dumps(report,indent=2,ensure_ascii=False)+chr(10),encoding='utf8')
write();print(rel(RUN),flush=True)
stop=threading.Event();rss=[psutil.Process().memory_info().rss]
def monitor():
 while not stop.wait(.02):rss[0]=max(rss[0],psutil.Process().memory_info().rss)
thread=threading.Thread(target=monitor,daemon=True);thread.start()
try:
 assert sha(BASE/'frozen-cases.json')==FROZEN_SHA256
 frozen=json.loads((BASE/'frozen-cases.json').read_text());baseline=json.loads((BASE/'baseline.json').read_text())
 samples=json.loads((ROOT/'verification/r25-samples/manifest.json').read_text())['samples']
 for c in frozen['cases']:
  sample=next(s for s in samples if s['filename']==c['file']);input_path=ROOT/sample['localPath'];assert sha(input_path)==sample['sha256']
  image=ImageOps.exif_transpose(Image.open(input_path)).convert('RGB');w,h=image.size;assert [w,h]==c['size'];original=np.asarray(image).copy()
  layer=copy.deepcopy(next(x['layer'] for x in baseline['cases'] if x['id']==c['id']))
  def output(layers):
   return render(Decoded(image,dict(width=w,height=h)),{**copy.deepcopy(DEFAULTS),'localAdjustments':layers})
  old=[]
  for method in ['CLONE','TEXTURE_V1']:
   if method=='CLONE':layer['params'].pop('method',None)
   else:layer['params']['method']=method
   result=output([layer]);expected=Image.open(BASE/(c['id']+'-'+method+'.png'));np.testing.assert_array_equal(result,expected)
   old.append(dict(method=method,changedComponents=0,expected=record(BASE/(c['id']+'-'+method+'.png'))))
  layer['params']['method']=METHOD;start=time.perf_counter();result=output([layer]);elapsed=time.perf_counter()-start
  values=np.asarray(result);changed=np.any(values!=original,axis=2);support=mask_weights(layer['mask'],w,h,0,h)>0
  assert changed.any();assert not changed[~support].any();np.testing.assert_array_equal(np.asarray(image),original)
  neutral=[]
  for mode in ['zero','disabled','no-source','removed']:
   test=copy.deepcopy(layer)
   if mode=='zero':test['params']['amount']=0
   elif mode=='disabled':test['enabled']=False
   elif mode=='no-source':test['params'].update(sourceOffsetX=0,sourceOffsetY=0)
   neutral_result=output([] if mode=='removed' else [test]);np.testing.assert_array_equal(neutral_result,original);neutral.append(dict(mode=mode,changedComponents=0))
  faces=[]
  if c['id']=='group-cheek':
   for box in [[.32,.23,.41,.36],[.435,.30,.56,.50],[.61,.315,.75,.58],[.21,.085,.26,.15],[.32,0,.36,.06],[.88,.045,.96,.16]]:
    left,top,right,bottom=int(box[0]*w),int(box[1]*h),int(np.ceil(box[2]*w)),int(np.ceil(box[3]*h));n=int(changed[top:bottom,left:right].sum());assert n==0;faces.append(dict(box=box,changedPixels=n))
  result.save(RUN/(c['id']+'-boundary.png'));Image.open(BASE/(c['id']+'-TEXTURE_V1.png')).crop(c['crop']).save(RUN/(c['id']+'-texture-native.png'))
  crops=[image.crop(c['crop']),Image.open(BASE/(c['id']+'-TEXTURE_V1.png')).crop(c['crop']),result.crop(c['crop'])];cw,ch=crops[0].size;board=Image.new('RGB',(cw*3,ch+24),'#202020');draw=ImageDraw.Draw(board)
  for i,(name,crop) in enumerate(zip(['Original','Texture V1',METHOD],crops)):board.paste(crop,(i*cw,24));draw.text((i*cw+5,6),name,fill='white')
  board.save(RUN/(c['id']+'-comparison.png'))
  info=dict(id=c['id'],input=record(input_path),author=sample['author'],license=sample['license'],size=c['size'],layer=layer,fullFrameRenderSeconds=elapsed,changedPixels=int(changed.sum()),outsideSupportChangedPixels=0,oldReplay=old,neutral=neutral,otherVisibleFaces=faces,output=record(RUN/(c['id']+'-boundary.png')),comparison=record(RUN/(c['id']+'-comparison.png')))
  report['cases'].append(info);report['checks'].append(dict(name=c['id']+' full-frame old-replay / support / four neutral paths',passed=True));write();print(c['id']+' passed',flush=True)
 assert manifest(ROOT/'worker/studio_worker')==report['workerSources'];report['workerSourcesUnchanged']=True;report['status']='passed'
except Exception as error:
 report['status']='failed';report['error']=repr(error);raise
finally:
 stop.set();thread.join();report['peakProcessRssBytes']=rss[0];report['finishedAt']=datetime.now(timezone.utc).isoformat();write()
print(json.dumps(dict(report=rel(RUN/'report.json'),status=report['status'],cases=len(report['cases']))))
