"""Freeze R33 without replacing any prior archive or acceptance evidence."""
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
 base=read('verification/r32-package.json');old=Path(base['archive']);assert digest(old)==base['sha256']
 dest=APP/'releases/digitaltart-r33-local-web.zip';assert not dest.exists(),'Releases are immutable'
 tests=read('verification/r33-tests-runtime.json');assert tests['status']=='passed'
 assert tests['frontend']['tests']==995 and tests['java']['tests']==1163 and tests['worker']['tests']==2236
 for k in ('sourceHashes','evidenceHashes'):verify_hashes(tests[k])
 web=read('verification/r33-background-e2e.json');assert web['status']=='passed' and web['ownedServicesStopped'] and web['userDataUnchanged']
 assert len(web['checks'])==6 and all(c['passed'] for c in web['checks']) and web['pageErrors']==web['unexpectedHttpErrors']==[]
 verify_hashes(web['runtimeFileHashes'])
 assert tests['jarSha256']==digest(APP/'backend/target/studio-backend-0.1.0.jar')
 for record in ('verification/r33-web-review.json','verification/r33-quality/visual-review.json'):
  view=read(record);assert view['status'] in ('reviewed','reviewed-with-limitations')
  for image in view['images']:assert digest(APP/image['path'])==image['sha256']
 contents={};changes=[]
 allowed={'交付使用说明.md','studio-app/backend/target/studio-backend-0.1.0.jar','studio-app/contracts/M2-M3-EXIT-AUDIT.md'}
 allowed.update('studio-app/worker/studio_worker/'+n+'.py' for n in ('imaging','recipe','rendering','supervisor','process'))
 with zipfile.ZipFile(old) as bundle:
  assert bundle.testzip() is None
  for f in base['manifest']['files']:
   p=f['path'];b=bundle.read(old.stem+'/'+p);assert sha(b)==f['sha256'];current=(PROJECT/p).read_bytes()
   if b!=current:
    assert p in allowed,'Unexpected change: '+p
    changes.append({'path':p,'beforeSha256':sha(b),'afterSha256':sha(current)});b=current
   contents[p]=b
 extras=[p for p in (APP/'verification').rglob('*') if p.is_file() and 'r33' in str(p.relative_to(APP)).lower() and p.suffix.lower() in ('.json','.xml','.log','.md')]
 extras += [p for p in (APP/'scripts').glob('*r33*') if p.suffix in ('.py','.mjs')]
 extras += [APP/'worker/studio_worker/image_background.py',APP/'contracts/NEXT-M3-IMAGE-BACKGROUND.md']
 for p in extras:contents['studio-app/'+p.relative_to(APP).as_posix()]=p.read_bytes()
 assert not any('/data/' in p or p.endswith(('.db','.arw','.nef')) or re.search(r'/r2[56789]-.*\.(png|jpe?g)$',p,re.I) for p in contents)
 with zipfile.ZipFile(APP/'backend/target/studio-backend-0.1.0.jar') as jar:
  dist={p.relative_to(APP/'frontend/dist').as_posix():p for p in (APP/'frontend/dist').rglob('*') if p.is_file()}
  embedded={n.removeprefix('BOOT-INF/classes/static/') for n in jar.namelist() if n.startswith('BOOT-INF/classes/static/') and not n.endswith('/')}
  assert embedded==set(dist)
  for n,p in dist.items():assert jar.read('BOOT-INF/classes/static/'+n)==p.read_bytes()
 manifest={'release':'R33-local-web','createdAt':datetime.now(timezone.utc).isoformat(),'basis':{'release':'R32-local-web','archiveSha256':base['sha256']},'changesFromR32':changes,'tests':{'frontend':995,'java':1163,'worker':2236,'webChecks':6},'scope':'Local immutable JPEG/PNG image backgrounds, cover positioning, linear premultiplied alpha, import race protection, shared mode drafts and exact restart replay. Complex cutout edge quality and other M2/M3 exit items remain open. No desktop update or user data.', 'files':[{'path':n,'size':len(b),'sha256':sha(b)} for n,b in contents.items()]}
 with zipfile.ZipFile(dest,'x',zipfile.ZIP_DEFLATED,compresslevel=6) as bundle:
  for n,b in contents.items():bundle.writestr(dest.stem+'/'+n,b)
  bundle.writestr(dest.stem+'/release-manifest.json',json.dumps(manifest,ensure_ascii=False,indent=2)+'\n')
 with zipfile.ZipFile(dest) as bundle:
  assert bundle.testzip() is None and len(bundle.namelist())==len(contents)+1
  for f in manifest['files']:
   b=bundle.read(dest.stem+'/'+f['path']);assert sha(b)==f['sha256'] and b==(PROJECT/f['path']).read_bytes()
 assert digest(old)==base['sha256']
 result={'status':'passed','archive':str(dest),'bytes':dest.stat().st_size,'sha256':digest(dest),'files':len(contents),'contentsVerified':True,'manifest':manifest}
 (APP/'verification/r33-package.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n','utf-8')
 print(json.dumps({k:v for k,v in result.items() if k!='manifest'},ensure_ascii=False))
if __name__=='__main__':main()
