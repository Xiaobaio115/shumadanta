"""CPU-only diagnostic ablations of R25 beauty; never changes product defaults."""
from pathlib import Path
import copy,hashlib,json,sys,time
import numpy as np
from PIL import Image
APP=Path(__file__).resolve().parents[1];sys.path.insert(0,str(APP/'worker'))
from studio_worker.imaging import mask_weights
from studio_worker.retouch import retouch,sample_chroma,range_weights

def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def main():
 root=APP/'.run/r25-beauty-diagnosis';root.mkdir(parents=True,exist_ok=True)
 web=json.loads((APP/'verification/r25-samples-e2e.json').read_text('utf-8'))
 source=(APP/Path(web['runDirectory'])).resolve()
 variants=['current','no-skin-gate','no-feature-protection','balanced']
 result={'scope':'Diagnostic ablations only; disabled protections are experiments, never product changes or delivery suggestions. Full-size PNG inputs from R25 production web output.','status':'running','inputs':{},'samples':[]}
 for path in sorted(source.glob('*-record.json')):
  r=json.loads(path.read_text('utf-8'));result['inputs'][path.relative_to(APP).as_posix()]=sha(path)
  original=Image.open(r['reference']).convert('RGB');a=np.asarray(original,dtype=np.int16);w,h=original.size
  sample={'id':r['id'],'size':[w,h],'layers':len(r['recipe']['localAdjustments']),'coverage':[],'variants':[]}
  # Coverage on an explicitly resized proxy is diagnostic, not full-resolution quality evidence.
  proxy=original.copy();proxy.thumbnail((1600,1600));pw,ph=proxy.size;data=np.asarray(proxy)
  for layer in r['recipe']['localAdjustments']:
   m=layer['mask'];raw=mask_weights({**m,'protection':0},pw,ph,0,ph);protected=mask_weights(m,pw,ph,0,ph);cfg=layer['params']['skinRange'];skin=range_weights(data,sample_chroma(proxy,cfg),cfg);covered=raw>0
   sample['coverage'].append({'proxySize':[pw,ph],'facePixels':int(covered.sum()),'baseMean':float(raw[covered].mean()),'protectedMean':float(protected[covered].mean()),'skinMean':float(skin[covered].mean()),'combinedMean':float((protected*skin)[covered].mean())})
  for variant in variants:
   image=original.copy();start=time.monotonic()
   for layer in copy.deepcopy(r['recipe']['localAdjustments']):
    if variant=='no-skin-gate':layer['params']['skinRange']['enabled']=False
    elif variant=='no-feature-protection':layer['mask']['protection']=0
    elif variant=='balanced':
     layer['params'].update(amount=.42,radius=.01,detailProtection=.7)
     layer['params']['skinRange'].update(tolerance=.09,softness=.5)
    image=retouch(image,layer['params'],layer['mask'])
   b=np.asarray(image,dtype=np.int16);diff=np.abs(b-a).max(axis=2)
   record={'variant':variant,'seconds':round(time.monotonic()-start,3),'changedPixels':int(np.count_nonzero(diff)),'maxChannelDifference':int(diff.max()),'meanAbsoluteMaxChannelDifference':float(diff.mean())}
   if variant=='current':
    with Image.open(r['output']) as expected:assert np.array_equal(b,np.asarray(expected.convert('RGB'))),r['id']
    record['matchesProductionOutputExactly']=True
   sample['variants'].append(record);print(r['id'],json.dumps(record),flush=True)
  result['samples'].append(sample)
  # Persist completed samples during long serial work, without claiming final success.
  (APP/'verification/r25-beauty-diagnosis.json').write_text(json.dumps(result,indent=2)+'\n','utf-8')
 result['status']='passed';result['scriptSha256']=sha(Path(__file__))
 result['runtimeHashes']={p.relative_to(APP).as_posix():sha(p) for p in (APP/'worker/studio_worker').glob('*.py')}
 (APP/'verification/r25-beauty-diagnosis.json').write_text(json.dumps(result,indent=2)+'\n','utf-8')
if __name__=='__main__':main()
