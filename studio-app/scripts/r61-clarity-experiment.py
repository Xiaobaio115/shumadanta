"""One R61 candidate; frozen R60 worker; verified read-only original reuse."""
import os
for k,v in {'OMP_NUM_THREADS':'2','OPENBLAS_NUM_THREADS':'1','MKL_NUM_THREADS':'1','NUMEXPR_NUM_THREADS':'1','PYTHONDONTWRITEBYTECODE':'1'}.items():os.environ[k]=v
import copy,importlib.util,json,subprocess,sys,uuid
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1];OUT=ROOT/'verification/r61-clarity';OLD=ROOT/'verification/r59-detail';R60=ROOT/'verification/r60-detail'
def module(n,p):
 s=importlib.util.spec_from_file_location(n,p);m=importlib.util.module_from_spec(s);s.loader.exec_module(m);return m
base=module('r59',ROOT/'scripts/r59-detail-reproduce.py');sha,read,write,now=base.sha,base.read,base.write,base.now

def freeze():
 if (OUT/'protocol.json').exists():
  p=read(OUT/'protocol.json')
  for f,h in p['experimentScripts'].items():assert sha(ROOT/f)==h
  return p
 for d in ['tasks','crops','data']:(OUT/d).mkdir(parents=True,exist_ok=True)
 prior=read(R60/'protocol.json');r59=read(OLD/'report.json');r60=read(R60/'report.json')
 for f,h in prior['workerSources'].items():
  assert sha(ROOT/f)==h and sha(R60/'source/studio_worker'/Path(f).name)==h
 refs={}
 for folder in (OLD,R60):
  for name in ['protocol.json','report.json','objective-review.json','visual-review.json','artifacts.json']:
   f=folder/name
   if f.exists():refs[f.relative_to(ROOT).as_posix()]=sha(f)
 for s in prior['samples']:
  f=OLD/'data'/s['storageKey'];assert sha(f)==s['sha256'];refs[f.relative_to(ROOT).as_posix()]=sha(f)
 for r,variants in [(r59,['neutral','clarity']),(r60,['clarity'])]:
  for s in r['samples']:
   for v in variants:
    e=s['results'][v];assert sha(ROOT/e['output'])==e['image']['sha256'];refs[e['output']]=e['image']['sha256']
 refs['scripts/r60-detail-analyze.py']=sha(ROOT/'scripts/r60-detail-analyze.py')
 refs['scripts/r59-detail-reproduce.py']=sha(ROOT/'scripts/r59-detail-reproduce.py')
 refs['verification/r60-detail/source/r60-detail-candidate.py']=sha(R60/'source/r60-detail-candidate.py')
 p={'frozenAt':now(),'candidateId':'CLARITY_SIGN_PRESERVING_EXPERIMENT_1','candidateCount':1,
 'candidateSha256':sha(ROOT/'scripts/r61-clarity-candidate.py'),
 'experimentScripts':{f.relative_to(ROOT).as_posix():sha(f) for f in ROOT.glob('scripts/r61-clarity-*.py')},
 'workerSources':prior['workerSources'],'protectedReferences':refs,'samples':prior['samples'],
 'parameters':{'clarity':.30,'denoise':0,'colorDenoise':0},
 'change':'R60 noise estimator, gate and local extrema limiter unchanged; replace signed prefiltered enhancement delta with gate * legacy_delta. Per-channel legacy direction retained.',
 'pipeline':'execute_task EXPORT; use R60 frozen worker identical to live; Storage.verify_input delegates ONLY original reads to existing R59 storage; outputs confined to R61. No decode cache claimed: neutral PNG is post-render sRGB8, so original RAW decode remains required.',
 'acceptance':{'A08':'可完全关闭，无明显蜡感/光晕；与原图同步100%检查',
 'quality':'Review all existing 17 ROIs for useful contrast, fine texture, noise and bright/dark halos vs neutral/legacy/R60. No clean reference; diagnostic directions are explanatory, not automatic hard gates. Actual protection regression or merely neutralizing useful effect prevents integration readiness.',
 'protection':'amount0 identity; RGB/RGBA input immutable, alpha unchanged, hidden RGB no leak, exact partial-alpha legacy fallback, whole-image vs default/alternate tiles identical, direction/gain bounded by legacy. These are functional invariants, not new perceptual thresholds.',
 'stop':'One frozen candidate. No parameter sweep, new quality inputs/ROIs, denoise experiments or production writes. Report any failure without tuning.'},
 'recipe':'Experimental injection only; no product version. Backend strict detail validator needs companion explicit method support before future save/restart integration.',
 'limits':prior['limits'],'productionIntegrated':False}
 write(OUT/'protocol.json',p);return p

def child(path):
 p=read(OUT/'protocol.json');assert sha(ROOT/'scripts/r61-clarity-candidate.py')==p['candidateSha256']
 base.OUT=OUT;sys.path.insert(0,str(R60/'source'))
 import studio_worker.creative as creative
 from studio_worker.storage import Storage
 verify=Storage.verify_input
 def reused_original(self,spec,max_bytes):
  assert spec['storageKey'] in {s['storageKey'] for s in p['samples']}
  return verify(Storage(OLD/'data'),spec,max_bytes)
 Storage.verify_input=reused_original
 creative.apply_detail=module('candidate',ROOT/'scripts/r61-clarity-candidate.py').apply_detail
 base.child(path)

def main():
 p=freeze()
 if '--freeze' in sys.argv:print('Frozen '+p['candidateSha256']);return
 assert read(OUT/'protection.json')['passed']
 assert read(OUT/'protection.json')['candidateSha256']==p['candidateSha256']
 for f,h in p['workerSources'].items():assert sha(R60/'source/studio_worker'/Path(f).name)==h
 report={'startedAt':now(),'protocolSha256':sha(OUT/'protocol.json'),'status':'running','samples':[],'productionIntegrated':False}
 for s in p['samples']:
  label=s['id']+'-clarity';spec=OUT/'tasks'/(label+'.json');res=OUT/'tasks'/(label+'-result.json')
  if not spec.exists():
   request=copy.deepcopy(read(OLD/'tasks'/(label+'.json'))['task']);request['job']['id']=str(uuid.uuid4());request['attemptId']=str(uuid.uuid4());request['leaseToken']=str(uuid.uuid4())
   request['outputPrefix']=f"tmp/{request['job']['id']}/{request['attemptId']}/"
   assert request['job']['request']['recipe']['detail']['denoise']==0
   write(spec,{'task':request,'result':str(res),'experimentalCandidateSha256':p['candidateSha256']})
  if not res.exists():
   print('start '+label,flush=True)
   run=subprocess.run([sys.executable,'-B','-X','utf8',str(Path(__file__).resolve()),'--task',str(spec)],capture_output=True,text=True,encoding='utf8',timeout=320,creationflags=subprocess.CREATE_NO_WINDOW if os.name=='nt' else 0)
   (OUT/'tasks'/(label+'.log')).write_text(run.stdout+'\n'+run.stderr,encoding='utf8')
   if run.returncode:raise RuntimeError(run.stderr[-3000:])
  r=read(res);assert r['specSha256']==sha(spec) and sha(ROOT/r['output'])==r['image']['sha256']
  assert r['image']['size']==s['size'] and r['image']['iccPresent']
  r['measurement']['inputReuse']='Verified existing original read directly; decode included; no copied input or baseline.'
  report['samples'].append({'id':s['id'],'results':{'clarity':r}});write(OUT/'report.json',report)
  print('done '+label+' '+str(round(r['measurement']['seconds'],2))+'s',flush=True)
 report.update(status='computed-awaiting-review',finishedAt=now(),workerChanges=[f for f,h in p['workerSources'].items() if sha(ROOT/f)!=h],protectedReferenceChanges=[f for f,h in p['protectedReferences'].items() if sha(ROOT/f)!=h]);write(OUT/'report.json',report)
 print(report['status'],flush=True)
if __name__=='__main__':
 if len(sys.argv)>1 and sys.argv[1]=='--task':child(Path(sys.argv[2]))
 else:main()
