"""Package R25 from immutable R24, validating exact tested runtime and current evidence."""
from pathlib import Path
from datetime import datetime,timezone
import hashlib,json,zipfile,posixpath,re
APP=Path(__file__).resolve().parents[1];PROJECT=APP.parent;PREFIX='digitaltart-r25-local-web/'
def sha(b):return hashlib.sha256(b).hexdigest()
def digest(p):return sha(p.read_bytes())
def read(p):return json.loads((APP/p).read_text('utf-8'))
def main():
 base=read('verification/r24-package.json');archive=Path(base['archive']);assert digest(archive)==base['sha256']
 destination=APP/'releases/digitaltart-r25-local-web.zip';assert not destination.exists(),'Do not overwrite an existing release'
 contents={}
 with zipfile.ZipFile(archive) as old:
  assert old.testzip() is None
  for f in base['manifest']['files']:
   data=old.read('digitaltart-r24-local-web/'+f['path']);assert sha(data)==f['sha256'] and len(data)==f['size'];contents[f['path']]=data
 allowed={'交付使用说明.md','studio-app/backend/target/studio-backend-0.1.0.jar','studio-app/worker/studio_worker/imaging.py'};changes=[]
 for relative,original in list(contents.items()):
  p=PROJECT/relative;assert p.is_file() and not p.is_symlink();current=p.read_bytes()
  if current!=original:
   assert relative in allowed,'Unreviewed historical file change: '+relative
   changes.append({'path':relative,'beforeSha256':sha(original),'afterSha256':sha(current)});contents[relative]=current
 assert {x['path'] for x in changes}==allowed
 tests=read('verification/r25-tests-runtime.json');assert tests['status']=='passed'
 for group in ('sourceHashes','evidenceHashes'):
  for relative,value in tests[group].items():assert digest(APP/relative)==value,relative
 assert digest(APP/'backend/target/studio-backend-0.1.0.jar')==tests['jarSha256']
 worker=read('verification/r25-worker-runtime.json');assert worker['status']=='passed' and worker['tests']==1982
 assert digest(APP/'verification/r25-worker-runtime.json')==tests['worker']['recordSha256']
 for group in ('runtimeFileHashes','testFileHashes','evidenceHashes'):
  for relative,value in worker[group].items():assert digest(APP/relative)==value,relative
 web=read('verification/r25-samples-e2e.json');assert web['status']=='passed' and web['ownedServicesStopped'] and web['userDataUnchanged']
 assert len(web['checks'])==11 and all(c['passed'] for c in web['checks'])
 assert not web['pageErrors'] and not web['unexpectedHttpErrors']
 for relative,value in web['runtimeFileHashes'].items():assert digest(APP/relative)==value,relative
 probes=read('verification/r25-quality/landmarks.json');assert len(probes['samples'])==8
 for relative,value in probes['inputs'].items():assert digest(APP/relative)==value,relative
 samples=read('verification/r25-samples/manifest.json');assert len(samples['samples'])==8
 extra=['verification/R25-DELIVERY.md','verification/R25-QUALITY.md','verification/R25-SOURCES.md','contracts/RELEASE-R25-REAL-SAMPLES.md',
 'verification/r25-tests-runtime.json','verification/r25-frontend-tests.json','verification/r25-build.log','verification/r25-worker-runtime.json','verification/r25-worker-tests.log','verification/r25-worker-tests.xml',
 'verification/r25-samples-e2e.json','verification/r25-samples/manifest.json','verification/r25-quality/landmarks.json','verification/r25-quality/reviews.json',
 'verification/r25-oracle-selftest.json','scripts/test-r25-pixel-oracle.py','scripts/fetch-r25-samples.py','scripts/probe-r25-quality.py','scripts/measure-r25-faces.mjs','scripts/verify-r25-samples.mjs','scripts/r25-quality-images.py','scripts/run-r25-worker-tests.py','scripts/record-r25-tests.py','scripts/package-r25-release.py','scripts/verify-r25-package.py','worker/tests/test_jpeg_mpf.py']
 extra+=sorted(k for k in tests['evidenceHashes'] if k.startswith('verification/r25-java-tests/'))
 for sample in samples['samples']:
  assert digest(APP/sample['localPath'])==sample['sha256']
  for key in ('sourceEvidence','metadataEvidence'):
   assert digest(APP/sample[key])==sample[key+'Sha256'];extra.append(sample[key])
 for relative in sorted(set(extra)):
  p=APP/relative;assert p.is_file() and not p.is_symlink();contents['studio-app/'+relative]=p.read_bytes()
 for record in web['records']:
  if 'metrics' not in record:continue
  for key in ('output','reference'):assert digest(Path(record[key]))==record['metrics'][key+'Sha256']
 assert not any('/data/' in n or n.lower().endswith(('.nef','.arw','.cr2')) or ('/r25-' in n and n.lower().endswith(('.png','.jpg'))) for n in contents)
 for relative in ('交付使用说明.md','studio-app/verification/R25-DELIVERY.md','studio-app/verification/R25-QUALITY.md','studio-app/verification/R25-SOURCES.md','studio-app/contracts/RELEASE-R25-REAL-SAMPLES.md'):
  for link in re.findall(r'\]\(([^)]+)\)',contents[relative].decode('utf-8')):
   if '://' in link or link.startswith('#'):continue
   target=posixpath.normpath(posixpath.join(posixpath.dirname(relative),link.split('#')[0].strip('<>')));assert target in contents,(relative,link)
 with zipfile.ZipFile(APP/'backend/target/studio-backend-0.1.0.jar') as jar:
  embedded={n.removeprefix('BOOT-INF/classes/static/') for n in jar.namelist() if n.startswith('BOOT-INF/classes/static/') and not n.endswith('/')}
  dist={p.relative_to(APP/'frontend/dist').as_posix():p for p in (APP/'frontend/dist').rglob('*') if p.is_file()};assert embedded==set(dist)
  for n,p in dist.items():assert jar.read('BOOT-INF/classes/static/'+n)==p.read_bytes()
 manifest={'release':'R25-local-web','createdAt':datetime.now(timezone.utc).isoformat(),'basis':{'release':'R24-local-web','archiveSha256':base['sha256'],'historicalEvidence':'Earlier evidence retained byte-for-byte for its original builds; not recertified against R25'},
 'changesFromR24':changes,'tests':{'frontend':792,'java':1100,'worker':1982,'webChecks':11},'scope':'Local web increment; M2/M3 quality gaps remain, M4 not started. No desktop installer or downloaded portraits included.',
 'currentEvidence':[{'path':'studio-app/verification/'+n,'sha256':digest(APP/'verification'/n)} for n in ('r25-tests-runtime.json','r25-worker-runtime.json','r25-samples-e2e.json')],
 'files':[{'path':n,'size':len(b),'sha256':sha(b)} for n,b in contents.items()]}
 with zipfile.ZipFile(destination,'w',zipfile.ZIP_DEFLATED,compresslevel=6) as out:
  for n,b in contents.items():out.writestr(PREFIX+n,b)
  out.writestr(PREFIX+'release-manifest.json',json.dumps(manifest,ensure_ascii=False,indent=2)+'\n')
 with zipfile.ZipFile(destination) as out:
  assert out.testzip() is None and len(out.namelist())==len(contents)+1
  for f in manifest['files']:
   b=out.read(PREFIX+f['path']);assert sha(b)==f['sha256'] and b==(PROJECT/f['path']).read_bytes()
 assert digest(archive)==base['sha256']
 result={'status':'passed','archive':str(destination),'bytes':destination.stat().st_size,'sha256':digest(destination),'files':len(contents),'contentsVerified':True,'manifest':manifest}
 (APP/'verification/r25-package.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n',encoding='utf-8');print(json.dumps({k:v for k,v in result.items() if k!='manifest'},ensure_ascii=False))
if __name__=='__main__':main()
