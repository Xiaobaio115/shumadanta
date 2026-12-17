"""Freeze R26 local web from immutable R25; historical evidence stays unchanged."""
from pathlib import Path
from datetime import datetime,timezone
import hashlib,json,zipfile,posixpath,re
APP=Path(__file__).resolve().parents[1];PROJECT=APP.parent;PREFIX='digitaltart-r26-local-web/'
def sha(b):return hashlib.sha256(b).hexdigest()
def digest(p):return sha(p.read_bytes())
def read(p):return json.loads((APP/p).read_text('utf-8-sig'))
def hashes(group):
 for relative,value in group.items():assert digest(APP/relative)==value,relative

def main():
 base=read('verification/r25-package.json');archive=Path(base['archive']);assert digest(archive)==base['sha256']
 destination=APP/'releases/digitaltart-r26-local-web.zip';assert not destination.exists(),'Existing releases are immutable'
 contents={}
 with zipfile.ZipFile(archive) as old:
  assert old.testzip() is None
  for f in base['manifest']['files']:
   data=old.read('digitaltart-r25-local-web/'+f['path']);assert sha(data)==f['sha256'] and len(data)==f['size'];contents[f['path']]=data
 allowed={'交付使用说明.md','studio-app/backend/target/studio-backend-0.1.0.jar'};changes=[]
 for relative,original in list(contents.items()):
  p=PROJECT/relative;assert p.is_file() and not p.is_symlink();current=p.read_bytes()
  if current!=original:
   assert relative in allowed,'Unreviewed historical change: '+relative
   changes.append({'path':relative,'beforeSha256':sha(original),'afterSha256':sha(current)});contents[relative]=current
 assert {r['path'] for r in changes}==allowed
 tests=read('verification/r26-tests-runtime.json');assert tests['status']=='passed' and tests['frontend']['tests']==825 and tests['java']['tests']==1100
 hashes(tests['sourceHashes']);hashes(tests['evidenceHashes']);assert digest(APP/'backend/target/studio-backend-0.1.0.jar')==tests['jarSha256']
 worker=read('verification/r25-worker-runtime.json');assert worker['status']=='passed' and worker['tests']==1982
 assert digest(APP/'verification/r25-worker-runtime.json')==tests['worker']['recordSha256']
 for group in ('runtimeFileHashes','testFileHashes','evidenceHashes'):hashes(worker[group])
 web=read('verification/r26-beauty-e2e.json');assert web['status']=='passed' and web['ownedServicesStopped'] and web['userDataUnchanged']
 assert len(web['checks'])==11 and all(c['passed'] for c in web['checks']);assert not web['pageErrors'] and not web['unexpectedHttpErrors']
 hashes(web['runtimeFileHashes']);assert len(web['samplingResults'])==3
 for result in web['samplingResults']:assert result['undoRedoVerified'] and result['presetStateVerified'] and result['fullUndoRedoVerified']
 samples=read('verification/r25-samples/manifest.json')['samples'];assert len(samples)==8
 for s in samples:
  assert digest(APP/s['localPath'])==s['sha256']
  for key in ('sourceEvidence','metadataEvidence'):assert digest(APP/s[key])==s[key+'Sha256']
 for r in web['records']:
  if 'metrics' not in r:continue
  assert r['metrics']['status']=='passed' and r['metrics']['sourceUnchanged'] and r['metrics']['outsideMaxChange']==0
  for key in ('output','reference'):assert digest(Path(r[key]))==r['metrics'][key+'Sha256']
  for crop in r['metrics']['nativeCrops']:assert digest(APP/crop['path'])==crop['sha256']
 audit=read('verification/r26-beauty/audit.json');assert audit['status']=='passed' and audit['qualityStatus']=='completed-with-findings';hashes(audit['evidenceHashes'])
 replay=read('verification/r26-beauty/recipe-replay.json');assert replay['status']=='passed';hashes(replay['sourceHashes']);hashes(replay['proxyHashes'])
 comparison=read('verification/r26-beauty/comparison.json');assert comparison['status']=='completed-with-findings';hashes(comparison['runtimeHashes'])
 for s in comparison['samples']:
  for v in s['variants']:assert digest(Path(v['output']))==v['sha256']
  for crop in s['crops']:assert digest(APP/crop['path'])==crop['sha256']
 extra=['verification/R26-DELIVERY.md','verification/R26-QUALITY.md','contracts/RELEASE-R26-BEAUTY-SAMPLING.md',
 'verification/r26-web-clean-undo-harness-failure.json','verification/r26-web-clean-undo-harness-failure.log','verification/r26-tests-runtime.json','verification/r26-frontend-tests.json','verification/r26-frontend-tests.log','verification/r26-build.log','verification/r26-beauty-e2e.json','verification/r26-web.log',
 'verification/r26-beauty/recipes.json','verification/r26-beauty/comparison.json','verification/r26-beauty/recipe-replay.json','verification/r26-beauty/audit.json','verification/r26-beauty/recipes-before-overlap-guard.json','verification/r26-beauty/comparison-before-overlap-guard.json',
 'scripts/prepare-r26-beauty.py','scripts/measure-r26-beauty.mjs','scripts/compare-r26-beauty.py','scripts/audit-r26-beauty.py','scripts/verify-r26-beauty.mjs','scripts/record-r26-tests.py','scripts/package-r26-release.py','scripts/verify-r26-package.py',
 'verification/R25-BEAUTY-DIAGNOSIS.md','verification/r25-beauty-diagnosis.json','scripts/diagnose-r25-beauty.py']
 extra+=sorted(k for k in tests['evidenceHashes'] if k.startswith('verification/r26-java-tests/'))
 for relative in sorted(set(extra)):
  p=APP/relative;assert p.is_file() and not p.is_symlink();contents['studio-app/'+relative]=p.read_bytes()
 assert not any('/data/' in n or n.lower().endswith(('.nef','.arw','.cr2','.db')) or re.search(r'/r2[56]-.*\.(png|jpe?g)$',n,re.I) for n in contents)
 for relative in ['交付使用说明.md','studio-app/verification/R26-DELIVERY.md','studio-app/verification/R26-QUALITY.md','studio-app/contracts/RELEASE-R26-BEAUTY-SAMPLING.md','studio-app/verification/R25-BEAUTY-DIAGNOSIS.md']:
  for link in re.findall(r'\]\(([^)]+)\)',contents[relative].decode('utf-8-sig')):
   if '://' in link or link.startswith('#'):continue
   target=posixpath.normpath(posixpath.join(posixpath.dirname(relative),link.split('#')[0].strip('<>')));assert target in contents,(relative,link)
 with zipfile.ZipFile(APP/'backend/target/studio-backend-0.1.0.jar') as jar:
  embedded={n.removeprefix('BOOT-INF/classes/static/') for n in jar.namelist() if n.startswith('BOOT-INF/classes/static/') and not n.endswith('/')}
  dist={p.relative_to(APP/'frontend/dist').as_posix():p for p in (APP/'frontend/dist').rglob('*') if p.is_file()};assert embedded==set(dist)
  for n,p in dist.items():assert jar.read('BOOT-INF/classes/static/'+n)==p.read_bytes()
 manifest={'release':'R26-local-web','createdAt':datetime.now(timezone.utc).isoformat(),'basis':{'release':'R25-local-web','archiveSha256':base['sha256'],'historicalEvidence':'Earlier evidence is retained byte-for-byte for its own builds. Worker unchanged evidence is explicitly reused; not rerun.'},
 'changesFromR25':changes,'tests':{'frontend':825,'java':1100,'workerHistorical':1982,'workerRerun':False,'webChecks':11},'qualityStatus':'completed-with-findings','scope':'Local web increment. M2/M3 quality gaps remain; M4 not started. No desktop installer, original portraits or user database included.',
 'currentEvidence':[{'path':'studio-app/verification/'+n,'sha256':digest(APP/'verification'/n)} for n in ('r26-tests-runtime.json','r26-beauty-e2e.json','r26-beauty/audit.json')],
 'files':[{'path':n,'size':len(b),'sha256':sha(b)} for n,b in contents.items()]}
 with zipfile.ZipFile(destination,'x',zipfile.ZIP_DEFLATED,compresslevel=6) as out:
  for n,b in contents.items():out.writestr(PREFIX+n,b)
  out.writestr(PREFIX+'release-manifest.json',json.dumps(manifest,ensure_ascii=False,indent=2)+'\n')
 with zipfile.ZipFile(destination) as out:
  assert out.testzip() is None and len(out.namelist())==len(contents)+1
  for f in manifest['files']:
   b=out.read(PREFIX+f['path']);assert sha(b)==f['sha256'] and b==(PROJECT/f['path']).read_bytes()
 assert digest(archive)==base['sha256']
 result={'status':'passed','archive':str(destination),'bytes':destination.stat().st_size,'sha256':digest(destination),'files':len(contents),'contentsVerified':True,'manifest':manifest}
 (APP/'verification/r26-package.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n','utf-8');print(json.dumps({k:v for k,v in result.items() if k!='manifest'},ensure_ascii=False))
if __name__=='__main__':main()
