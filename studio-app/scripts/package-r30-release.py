"""Freeze the verified R30 web increment while retaining R29 evidence byte-for-byte."""
from pathlib import Path
import hashlib,json,zipfile,re
from datetime import datetime,timezone
APP=Path(__file__).resolve().parents[1];PROJECT=APP.parent
sha=lambda b:hashlib.sha256(b).hexdigest()
def digest(p):return sha(p.read_bytes())
def read(p):return json.loads((APP/p).read_text('utf-8-sig'))
def verify_hashes(d):
 for p,h in d.items():assert digest(APP/p)==h,p

def main():
 base=read('verification/r29-package.json');old=Path(base['archive']);assert digest(old)==base['sha256']
 dest=APP/'releases/digitaltart-r30-local-web.zip';assert not dest.exists(),'Releases are immutable'
 tests=read('verification/r30-tests-runtime.json');assert tests['status']=='passed'
 assert tests['frontend']['tests']==917 and tests['java']=={'tests':1117,'failures':0,'errors':0,'skipped':0}
 for k in ('sourceHashes','evidenceHashes'):verify_hashes(tests[k])
 worker=read('verification/r30-worker-runtime.json');assert worker['status']=='passed' and worker['tests']==2131
 assert digest(APP/'verification/r30-worker-runtime.json')==tests['worker']['recordSha256']
 for k in ('runtimeFileHashes','testFileHashes','evidenceHashes'):verify_hashes(worker[k])
 web=read('verification/r30-parametric-e2e.json');assert web['status']=='passed' and web['ownedServicesStopped'] and web['userDataUnchanged']
 view=read('verification/r30-web-review.json');assert view['status']=='reviewed'
 for image in view['images']:assert digest(APP/image['path'])==image['sha256']
 assert len(web['checks'])==11 and all(c['passed'] for c in web['checks']) and web['pageErrors']==web['unexpectedHttpErrors']==[]
 verify_hashes(web['runtimeFileHashes'])
 for r in web['records']:
  assert digest(Path(r['output']['file']))==r['output']['artifact']['sha256']
 quality=read('verification/r30-quality.json');assert quality['status']=='reviewed-with-limitations' and len(quality['records'])==3
 assert digest(APP/'verification/r30-parametric-e2e.json')==quality['webReportSha256']
 for image in quality['images']:assert digest(APP/image['path'])==image['sha256']
 matrix=read('verification/r30-quality-matrix.json');assert len(matrix['records'])==36
 assert digest(APP/'verification/r30-quality-matrix.json')==quality['matrixReportSha256']
 for r in matrix['records']:
  assert r['maxOracleError']==0 and r['outsideSupportMax']==0 and r['changedPixels']>0
  assert digest(APP/r['output'])==r['outputSha256']
 contents={};changes=[]
 allowed={'交付使用说明.md','studio-app/backend/target/studio-backend-0.1.0.jar',*[f'studio-app/worker/studio_worker/{n}.py' for n in ('geometry','supervisor')]}
 with zipfile.ZipFile(old) as bundle:
  assert bundle.testzip() is None
  for f in base['manifest']['files']:
   p=f['path'];b=bundle.read(old.stem+'/'+p);assert sha(b)==f['sha256'];current=(PROJECT/p).read_bytes()
   if b!=current:
    assert p in allowed,'Unexpected change: '+p
    changes.append({'path':p,'beforeSha256':sha(b),'afterSha256':sha(current)});b=current
   contents[p]=b
 assert {c['path'] for c in changes}==allowed
 extras=[p for p in (APP/'verification').rglob('*') if p.is_file() and 'r30' in str(p.relative_to(APP)).lower() and p.suffix.lower() in ('.json','.xml','.log','.md')]
 extras += [p for p in (APP/'scripts').glob('*r30*') if p.suffix in ('.py','.mjs') and p.name != 'r30-diagnose-alpha.py']
 extras += [APP/'contracts/NEXT-F03-PARAMETRIC-TARGETS.md',APP/'worker/studio_worker/parametric_geometry.py']
 extras += [APP/'worker/models'/n for n in ('FSRCNN_x2.pb','FSRCNN-LICENSE.txt','fsrcnn-manifest.json','FSRCNN-NOTICES.md')]
 for p in extras:contents['studio-app/'+p.relative_to(APP).as_posix()]=p.read_bytes()
 assert not any('/data/' in p or p.endswith(('.db','.arw','.nef')) or re.search(r'/r2[56789]-.*\.(png|jpe?g)$',p,re.I) for p in contents)
 with zipfile.ZipFile(APP/'backend/target/studio-backend-0.1.0.jar') as jar:
  dist={p.relative_to(APP/'frontend/dist').as_posix():p for p in (APP/'frontend/dist').rglob('*') if p.is_file()}
  embedded={n.removeprefix('BOOT-INF/classes/static/') for n in jar.namelist() if n.startswith('BOOT-INF/classes/static/') and not n.endswith('/')}
  assert embedded==set(dist)
  for n,p in dist.items():assert jar.read('BOOT-INF/classes/static/'+n)==p.read_bytes()
 manifest={'release':'R30-local-web','createdAt':datetime.now(timezone.utc).isoformat(),'basis':{'release':'R29-local-web','archiveSha256':base['sha256']},'changesFromR29':changes,'tests':{'frontend':917,'java':1117,'worker':2131,'webChecks':11,'qualitySamples':3,'qualityCases':36},'scope':'Parametric face/body paired geometry with visible anchors, zero-identity and immediate drafts; three real-photo exports and 36 controlled parameter checks. M2/M3 remain open; no desktop update or user data.', 'files':[{'path':n,'size':len(b),'sha256':sha(b)} for n,b in contents.items()]}
 with zipfile.ZipFile(dest,'x',zipfile.ZIP_DEFLATED,compresslevel=6) as bundle:
  for n,b in contents.items():bundle.writestr(dest.stem+'/'+n,b)
  bundle.writestr(dest.stem+'/release-manifest.json',json.dumps(manifest,ensure_ascii=False,indent=2)+'\n')
 with zipfile.ZipFile(dest) as bundle:
  assert bundle.testzip() is None and len(bundle.namelist())==len(contents)+1
  for f in manifest['files']:
   b=bundle.read(dest.stem+'/'+f['path']);assert sha(b)==f['sha256'] and b==(PROJECT/f['path']).read_bytes()
 assert digest(old)==base['sha256']
 result={'status':'passed','archive':str(dest),'bytes':dest.stat().st_size,'sha256':digest(dest),'files':len(contents),'contentsVerified':True,'manifest':manifest}
 (APP/'verification/r30-package.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n','utf-8')
 print(json.dumps({k:v for k,v in result.items() if k!='manifest'},ensure_ascii=False))
if __name__=='__main__':main()
