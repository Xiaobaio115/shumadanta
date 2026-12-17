"""Audit captured R26 real-image evidence without claiming subjective quality passed."""
from pathlib import Path
from datetime import datetime,timezone
import hashlib,json
from PIL import Image,ImageChops
APP=Path(__file__).resolve().parents[1]
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def read(p):return json.loads((APP/p).read_text('utf-8-sig'))
checks=[]
def check(name,**facts):checks.append({'name':name,'passed':True,**facts})
r=read('verification/r26-beauty/recipes.json');c=read('verification/r26-beauty/comparison.json');replay=read('verification/r26-beauty/recipe-replay.json')
assert c['recipeSha256']==replay['recipeSha256']==sha(APP/'verification/r26-beauty/recipes.json')
assert c['scriptSha256']==sha(APP/'scripts/compare-r26-beauty.py')
assert replay['status']=='passed' and replay['samples']==5 and replay['faces']==10
assert replay['inputSha256']==r['inputSha256']==sha(APP/'.run/r26-beauty/input.json')
assert r['landmarksSha256']==sha(APP/'verification/r25-quality/landmarks.json')
for group in (replay['sourceHashes'],replay['proxyHashes'],c['runtimeHashes']):
 for relative,value in group.items():assert sha(APP/relative)==value,relative
check('actualProductRecipesMatch',photos=5,faces=10)
assert len(r['samples'])==len(c['samples'])==5
for s in r['samples']:
 assert sha(APP/s['source']['localPath'])==s['source']['sha256']
 assert sha(Path(s['reference']))==s['referenceSha256']
methods=[l['selected']['method'] for s in r['samples'] for l in s['layers']]
assert methods.count('consensus')==8 and methods.count('geometry')==2
check('originalsAndReferencesUnchanged',consensusFaces=8,overlapFallbackFaces=2)
findings=[];variants=0;reused=0
for s in c['samples']:
 assert len(s['variants'])==(6 if s['file']=='group-four.jpg' else 4)
 for v in s['variants']:
  variants+=1;reused+=int(v['reusedVerifiedOutput'])
  assert sha(Path(v['output']))==v['sha256']
  assert v['outsideMaxChange']==0
  if v['protectedCoreMaxChange']:findings.append((s['file'],v['level'],v['protectedCoreMaxChange']))
  if v['level'] in ('NATURAL','BALANCED'):assert v['protectedCoreMaxChange']==0
 for crop in s['crops']:assert sha(APP/crop['path'])==crop['sha256']
assert variants==22 and reused==16
assert findings==[('group-four.jpg','POLISHED',2),('group-four.jpg','OLD_POLISHED',2)],findings
assert c['status']=='completed-with-findings'
check('outputsAndIndependentMeasurementsVerified',variants=variants,reusedVerifiedRenders=reused,newRenders=variants-reused,findings=findings)
before=read('verification/r26-beauty/comparison-before-overlap-guard.json')
old_group=next(s for s in before['samples'] if s['file']=='group-four.jpg')
assert next(v for v in old_group['variants'] if v['level']=='BALANCED')['protectedCoreMaxChange']==1
check('firstAttemptRegressionPreservedAndResolved',level='BALANCED',beforeMax=1,afterMax=0)
web=read('verification/r26-beauty-e2e.json');assert web['status']=='passed'
exports=[r for r in web['records'] if 'metrics' in r];assert len(exports)==3
for row in exports:
 v=next(v for sample in c['samples'] if sample['file']==row['name'] for v in sample['variants'] if v['level']=='NATURAL')
 assert sha(Path(row['output']))==row['metrics']['outputSha256']
 with Image.open(row['output']) as exported,Image.open(v['output']) as measured:
  assert exported.size==measured.size
  assert ImageChops.difference(exported.convert('RGB'),measured.convert('RGB')).getextrema()==((0,0),(0,0),(0,0))
check('productionExportsMatchOfflineEvaluationPixels',photos=3,maxChannelDifference=0)
result={'status':'passed','qualityStatus':'completed-with-findings','recordedAt':datetime.now(timezone.utc).isoformat(),'scope':'Evidence integrity and explicit regression bounds; not full portrait-quality acceptance.','checks':checks,'evidenceHashes':{p:sha(APP/p) for p in ['verification/r26-beauty/recipes.json','verification/r26-beauty/comparison.json','verification/r26-beauty/recipe-replay.json','verification/r26-beauty/comparison-before-overlap-guard.json','scripts/audit-r26-beauty.py','scripts/verify-r26-beauty.mjs','verification/r26-beauty-e2e.json']}}
(APP/'verification/r26-beauty/audit.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n','utf-8');print(json.dumps(result,ensure_ascii=False,indent=2))
