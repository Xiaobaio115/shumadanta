"""Single frozen full-frame luma NLM experiment. No production imports or edits."""
import os
os.environ['PYTHONDONTWRITEBYTECODE']='1'
import sys,json,hashlib,time,subprocess,importlib.util,importlib.metadata,platform
from pathlib import Path
from datetime import datetime,timezone
import numpy as np
import cv2
from PIL import Image,ImageDraw
import psutil
ROOT=Path(__file__).resolve().parents[1]
OUT=ROOT/'verification/r61-denoise'
cv2.setNumThreads(8)
cv2.ocl.setUseOpenCL(False)
def load(p):return json.loads((ROOT/p).read_text('utf-8-sig'))
def write(p,x):(OUT/p).write_text(json.dumps(x,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
def sha(p):
 h=hashlib.sha256()
 with Path(p).open('rb') as f:
  for b in iter(lambda:f.read(1024*1024),b''):h.update(b)
 return h.hexdigest()
def rel(p):return Path(p).relative_to(ROOT).as_posix()
def candidate(a,amount=.35):
 if amount==0:return a.copy(),{'off':True}
 assert a.dtype==np.uint8 and a.ndim==3 and a.shape[2] in (3,4)
 rgb=a[:,:,:3]
 y=np.rint(rgb[:,:,0].astype(np.float32)*.2126+rgb[:,:,1].astype(np.float32)*.7152+rgb[:,:,2].astype(np.float32)*.0722).astype(np.uint8)
 blocked=None
 if a.shape[2]==4:
  unsafe=(a[:,:,3]!=255).astype(np.uint8)
  blocked=cv2.dilate(unsafe,np.ones((27,27),np.uint8),borderType=cv2.BORDER_REFLECT_101)!=0
  y[unsafe!=0]=0
 t=time.perf_counter();target=cv2.fastNlMeansDenoising(y,None,10,7,21);nlm_seconds=time.perf_counter()-t
 delta=np.rint(amount*(target.astype(np.float32)-y)).astype(np.int16)
 bounded=np.maximum(-rgb.min(axis=2).astype(np.int16),np.minimum(255-rgb.max(axis=2).astype(np.int16),delta))
 clipped=int(np.count_nonzero(bounded!=delta))
 if blocked is not None:bounded[blocked]=0
 result=a.copy()
 for c in range(3):result[:,:,c]=(rgb[:,:,c].astype(np.int16)+bounded).astype(np.uint8)
 return result,{'nlmSeconds':nlm_seconds,'gamutLimitedPixels':clipped,'alphaSupportLockedPixels':0 if blocked is None else int(blocked.sum()),'changedPixels':int(np.count_nonzero(bounded))}
def invariants():
 # Deterministic synthetic checks only; not additional photographic quality samples.
 rng=np.random.default_rng(61);a=rng.integers(0,256,(64,80,4),dtype=np.uint8);a[:,:,3]=255;a[30:34,36:40,3]=0;a[29,36:40,3]=128
 b,_=candidate(a);d=b[:,:,:3].astype(np.int16)-a[:,:,:3].astype(np.int16)
 other=a.copy();other[a[:,:,3]==0,:3]=255-other[a[:,:,3]==0,:3];c,_=candidate(other)
 checks={'amountZeroExact':bool(np.array_equal(candidate(a,0)[0],a)),'alphaExact':bool(np.array_equal(a[:,:,3],b[:,:,3])),'hiddenRGBExact':bool(np.array_equal(a[a[:,:,3]==0],b[a[:,:,3]==0])),'partialAlphaExact':bool(np.array_equal(a[a[:,:,3]<255],b[a[:,:,3]<255])),'equalChannelDelta':bool(np.all(d[:,:,0]==d[:,:,1]) and np.all(d[:,:,0]==d[:,:,2])),'hiddenRGBDoesNotAffectVisible':bool(np.array_equal(b[a[:,:,3]>0],c[a[:,:,3]>0]))}
 assert all(checks.values()),checks
 return checks

def freeze():
 assert not (OUT/'protocol.json').exists(),'Protocol already frozen'
 old=load('verification/r59-detail/report.json');r60=load('verification/r60-detail/protocol.json');samples=[]
 refs=['verification/r59-detail/README.md','verification/r59-detail/report.json','verification/r60-detail/conclusion.md','verification/r60-detail/protocol.json','verification/r60-detail/report.json','verification/r60-detail/objective-review.json','scripts/r60-detail-candidate.py','scripts/r60-detail-analyze.py','scripts/verify-r43-jpeg-nlm.py','scripts/verify-r43-chroma-candidate.py','.run/r43-background-quality-01/jpeg-candidate-protocol.json']
 for s in r60['samples']:
  r=next(x for x in old['samples'] if x['id']==s['id']);p=ROOT/r['results']['neutral']['output']
  with Image.open(p) as im:mode,size=im.mode,list(im.size)
  samples.append({'id':s['id'],'neutral':rel(p),'neutralSha256':sha(p),'size':size,'mode':mode,'crops':s['crops'],'provenance':s['provenance']})
 assert len(samples)==7 and sum(len(s['crops']) for s in samples)==17
 protocol={'candidateId':'LUMA_PATCH_NLM_EXPERIMENT_1','frozenAt':datetime.now(timezone.utc).isoformat(),'candidateCount':1,'parameters':{'h':10,'templateWindowSize':7,'searchWindowSize':21,'denoise':.35,'clarity':0,'chromaDenoise':0,'threads':8},'method':'Rounded encoded-sRGB Rec709 luma -> grayscale OpenCV fastNlMeansDenoising -> round(.35*(target-luma)) -> constrain common delta to [-minRGB,255-maxRGB] -> add identical integer delta to all RGB channels. No Lab conversion. Encoded channel differences exact; perceptual saturation is not claimed invariant. Different strength semantics from legacy linear RGB median.','alpha':'Preserve alpha and all RGB within radius13 of any nonopaque pixel; replace nonopaque luma with zero before NLM. Radius13 is exact search10+patch3 dependency support, not a quality band.','officialSource':'https://raw.githubusercontent.com/opencv/opencv/4.13.0/doc/py_tutorials/py_non_local_means/py_non_local_means.markdown','parameterBasis':'Official tutorial suggests h=10, patch7, search21. Fixed starting point, not noise calibration. No parameter sweep or result-based revision.','nonDuplicate':'R43 JPEG: Colored h6/hColor8/7/21 on cropped degradation/controls. R43 chroma comparator: Colored h2/hColor7/3/11 on context ROIs. Neither is full-frame natural luminance-only .35 with exact encoded chroma preservation.','samples':samples,'limits':{'batchSeconds':1200,'childRssBytes':8*1024**3,'rssSamplingSeconds':.1,'candidateRunsPerSample':1},'scope':'Reuse full neutral exports; no RAW re-decode, source copies, environment install, product changes or old evidence changes. Complete full-frame processing and save before ROI extraction. Cost excludes original RAW/production chain.','decision':'Inspect all17 fixed native-scale ROIs vs neutral/legacy/R60. Highpass includes real texture, gradient proxies are not quality gates. Retain only if smooth-region grain reduction and fine-texture retention jointly support improvement; mixed evidence means reject integration. No clean truth or independent human receipt.','smoothROIs':r60['decisionRules']['denoiseSmoothProtection'],'versions':{p:importlib.metadata.version(p) for p in ['numpy','Pillow','opencv-python-headless','psutil']},'python':platform.python_version(),'scriptSha256':sha(__file__),'protectedReferences':{p:sha(ROOT/p) for p in refs},'productionIntegrated':False}
 write('protocol.json',protocol);print('FROZEN',len(samples),'images /17 ROI',flush=True)

def child(sample_id):
 p=load('verification/r61-denoise/protocol.json');assert sha(__file__)==p['scriptSha256']
 s=next(x for x in p['samples'] if x['id']==sample_id);src=ROOT/s['neutral'];assert sha(src)==s['neutralSha256']
 t=time.perf_counter()
 with Image.open(src) as im:a=np.array(im);icc=im.info.get('icc_profile');dpi=im.info.get('dpi')
 read_seconds=time.perf_counter()-t;t=time.perf_counter();b,stats=candidate(a,p['parameters']['denoise']);compute=time.perf_counter()-t
 invariant=True
 for start in range(0,a.shape[0],128):
  d=b[start:start+128,:,:3].astype(np.int16)-a[start:start+128,:,:3].astype(np.int16)
  invariant &= bool(np.all(d[:,:,0]==d[:,:,1]) and np.all(d[:,:,0]==d[:,:,2]))
 assert invariant
 output=OUT/(sample_id+'-full.png');t=time.perf_counter();kw={}
 if icc:kw['icc_profile']=icc
 if dpi:kw['dpi']=dpi
 Image.fromarray(b).save(output,**kw);save_seconds=time.perf_counter()-t
 with Image.open(output) as im:
  assert im.size==tuple(s['size']) and im.mode==s['mode'] and im.info.get('icc_profile')==icc
 row={'id':sample_id,'output':rel(output),'outputSha256':sha(output),'readSeconds':read_seconds,'computeSeconds':compute,'saveSeconds':save_seconds,'stats':stats,'invariants':{'equalChannelDelta':invariant,'alphaHiddenRGB':'all7 inputs RGB; alpha checks are separate synthetic invariants','sizeModeICCExact':True}}
 write(sample_id+'-result.json',row);print(sample_id,round(compute,3),'seconds',flush=True)

def run():
 p=load('verification/r61-denoise/protocol.json');assert not (OUT/'report.json').exists();checks=invariants();start=time.perf_counter();rows=[];failure=None
 for s in p['samples']:
  assert not (OUT/(s['id']+'-result.json')).exists(),'No rerun permitted'
  t=time.perf_counter();peak=0
  with (OUT/(s['id']+'-execution.log')).open('w',encoding='utf-8') as log:
   proc=subprocess.Popen([sys.executable,'-B',__file__,'child',s['id']],cwd=ROOT,stdout=log,stderr=subprocess.STDOUT,env={**os.environ,'PYTHONDONTWRITEBYTECODE':'1'})
   ps=psutil.Process(proc.pid)
   while proc.poll() is None:
    try:peak=max(peak,ps.memory_info().rss)
    except psutil.NoSuchProcess:pass
    if peak>p['limits']['childRssBytes'] or time.perf_counter()-start>p['limits']['batchSeconds']:
     failure='Resource budget exceeded';proc.kill();proc.wait();break
    time.sleep(.1)
  if proc.returncode!=0:failure=failure or f'child failed {s["id"]}, code {proc.returncode}'
  if failure:break
  r=load('verification/r61-denoise/'+s['id']+'-result.json');r['measurement']={'wallSeconds':time.perf_counter()-t,'peakRssBytes':peak,'rssSamplingSeconds':.1,'scope':'fresh child imports + neutralPNG load + full-frame NLM + validation + PNG encode + hash; original RAW decode excluded'};rows.append(r)
  write('progress.json',{'completed':rows,'elapsedSeconds':time.perf_counter()-start});print('DONE',s['id'],r['measurement'],flush=True)
 write('report.json',{'protocolSha256':sha(OUT/'protocol.json'),'samples':rows,'syntheticInvariantChecks':checks,'failure':failure,'batchSeconds':time.perf_counter()-start,'qualityAccepted':False,'productionIntegrated':False})
 if failure:raise RuntimeError(failure)

def analyze():
 p=load('verification/r61-denoise/protocol.json');new=load('verification/r61-denoise/report.json');old=load('verification/r59-detail/report.json');r60=load('verification/r60-detail/report.json')
 spec=importlib.util.spec_from_file_location('oldanalysis',ROOT/'scripts/r60-detail-analyze.py');mod=importlib.util.module_from_spec(spec);spec.loader.exec_module(mod)
 rows=[];(OUT/'crops').mkdir(exist_ok=True)
 for s in p['samples']:
  a=next(x for x in old['samples'] if x['id']==s['id']);b=next(x for x in r60['samples'] if x['id']==s['id']);c=next(x for x in new['samples'] if x['id']==s['id'])
  paths={'neutral':s['neutral'],'legacy':a['results']['denoise']['output'],'r60':b['results']['denoise']['output'],'r61':c['output']}
  images={k:Image.open(ROOT/v) for k,v in paths.items()}
  for name,box in s['crops'].items():
   crops={k:v.crop(box).convert('RGB') for k,v in images.items()};stats={k:mod.diagnostics(crops['neutral'],v) for k,v in crops.items()};w,h=crops['neutral'].size
   sheet=Image.new('RGB',(2*w+12,2*(h+28)+12),'#202225');draw=ImageDraw.Draw(sheet)
   for i,(k,label) in enumerate([('neutral','Neutral 100%'),('legacy','Legacy median .35'),('r60','R60 coherence .35'),('r61','R61 luma NLM .35')]):
    x=(i%2)*(w+12);y=(i//2)*(h+40);sheet.paste(crops[k],(x,y+28));draw.text((x+5,y+7),label,fill='white')
   dest=OUT/'crops'/(s['id']+'-'+name+'-compare.png');sheet.save(dest)
   rows.append({'id':s['id']+'/'+name,'box':box,'sheet':rel(dest),'metrics':stats,'noiseProxyRelativeToLegacy':stats['r61']['highPassLumaRms']/stats['legacy']['highPassLumaRms']-1,'textureErrorRelativeToLegacy':stats['r61']['coherentGradientError']/max(stats['legacy']['coherentGradientError'],1e-12)-1})
   for im in crops.values():im.close()
  for im in images.values():im.close()
  print('ANALYZED',s['id'],flush=True)
 unchanged={k:sha(ROOT/k)==v for k,v in p['protectedReferences'].items()};inputs={s['id']:sha(ROOT/s['neutral'])==s['neutralSha256'] for s in p['samples']}
 write('objective-review.json',{'rows':rows,'metricsDefinition':'Reused unchanged R60 diagnostics: encoded luma HP RMS includes real detail; coherent gradient error vs neutral includes noise. Descriptive only, no calibrated acceptance thresholds. 5px derivative border excluded; displayed ROI unchanged.','protectedReferencesUnchanged':unchanged,'neutralInputsUnchanged':inputs,'humanReceipts':0,'productionIntegrated':False})
 assert all(unchanged.values()) and all(inputs.values())
if __name__=='__main__':
 {'freeze':freeze,'run':run,'analyze':analyze,'child':lambda:child(sys.argv[2])}[sys.argv[1]]()
