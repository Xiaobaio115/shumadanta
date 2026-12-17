"""Offline R26 package/source/evidence consistency; no GUI or services."""
from pathlib import Path
import hashlib,json,socket,zipfile
APP=Path(__file__).resolve().parents[1];PROJECT=APP.parent
checks=[]
def sha(file):return hashlib.sha256(file.read_bytes()).hexdigest()
def read(name):return json.loads((APP/name).read_text('utf-8'))
def check(name,**details):checks.append({'name':name,'passed':True,**details})
p=read('verification/r26-package.json');archive=Path(p['archive'])
assert sha(archive)==p['sha256'] and archive.stat().st_size==p['bytes']
with zipfile.ZipFile(archive) as bundle:
 prefix=archive.stem+'/'
 manifest=json.loads(bundle.read(prefix+'release-manifest.json'));assert manifest==p['manifest']
 assert bundle.testzip() is None and len(bundle.namelist())==len(manifest['files'])+1
 assert len({r['path'] for r in manifest['files']})==len(manifest['files'])
 for record in manifest['files']:
  data=bundle.read(prefix+record['path'])
  assert data==(PROJECT/record['path']).read_bytes() and len(data)==record['size'] and hashlib.sha256(data).hexdigest()==record['sha256'],record['path']
check('bundleMatchesSource',files=len(manifest['files']),sha256=p['sha256'])
old=read('verification/r25-package.json');assert sha(Path(old['archive']))==old['sha256']==manifest['basis']['archiveSha256']
oldmap={r['path']:r for r in old['manifest']['files']};newmap={r['path']:r for r in manifest['files']}
assert set(oldmap)<=set(newmap)
changed={r['path'] for r in manifest['changesFromR25']}
assert changed=={'studio-app/backend/target/studio-backend-0.1.0.jar','交付使用说明.md'}
for name,record in oldmap.items():
 if name not in changed:assert newmap[name]['sha256']==record['sha256'],name
check('historicalR25Preserved',changedFiles=sorted(changed))
tests=read('verification/r26-tests-runtime.json');assert tests['status']=='passed'
for group in ('sourceHashes','evidenceHashes'):
 for file,value in tests[group].items():assert sha(APP/file)==value,(group,file)
assert sha(APP/'backend/target/studio-backend-0.1.0.jar')==tests['jarSha256']
assert tests['frontend']['tests']==825 and tests['java']['tests']==1100
check('currentTestsMatchSource',frontend=825,java=1100)
worker=read('verification/r25-worker-runtime.json');assert worker['status']=='passed' and worker['tests']==1982
assert sha(APP/'verification/r25-worker-runtime.json')==tests['worker']['recordSha256']
for group in ('runtimeFileHashes','testFileHashes','evidenceHashes'):
 for file,value in worker[group].items():assert sha(APP/file)==value,file
check('historicalWorkerSuiteMatchesUnchangedRuntime',tests=worker['tests'],rerun=False)
for evidence in manifest['currentEvidence']:
 report=read(evidence['path'].removeprefix('studio-app/'))
 assert sha(PROJECT/evidence['path'])==evidence['sha256'] and report['status']=='passed'
web=read('verification/r26-beauty-e2e.json')
assert web['status']=='passed' and web['ownedServicesStopped'] and web['userDataUnchanged']
assert web['pageErrors']==web['unexpectedHttpErrors']==[] and len(web['checks'])==11 and all(c['passed'] for c in web['checks'])
for file,value in web['runtimeFileHashes'].items():assert sha(APP/file)==value,file
for record in web['records']:
 if 'metrics' not in record:continue
 for key in ('output','reference'):assert sha(Path(record[key]))==record['metrics'][key+'Sha256']
 for crop in record['metrics']['nativeCrops']:assert sha(APP/crop['path'])==crop['sha256']
assert len(web['samplingResults'])==3
for result in web['samplingResults']:assert result['undoRedoVerified'] and result['presetStateVerified'] and result['fullUndoRedoVerified']
check('productionAcceptanceMatchesRuntime',checks=11)
samples=read('verification/r25-samples/manifest.json');assert len(samples['samples'])==8
for sample in samples['samples']:
 assert sha(APP/sample['localPath'])==sample['sha256']
 for key in ('sourceEvidence','metadataEvidence'):assert sha(APP/sample[key])==sample[key+'Sha256']
probes=read('verification/r25-quality/landmarks.json');assert len(probes['samples'])==8
for file,value in probes['inputs'].items():assert sha(APP/file)==value,file
check('realSamplesAndProvenanceUnchanged',samples=8)
oracle=read('verification/r25-oracle-selftest.json');assert oracle['status']=='passed' and len(oracle['checks'])==12 and all(c['passed'] for c in oracle['checks'])
assert sha(APP/'scripts/r25-quality-images.py')==oracle['oracleSha256']
assert sha(APP/'scripts/test-r25-pixel-oracle.py')==oracle['scriptSha256']
check('independentOracleMutationEvidence',checks=12)
with zipfile.ZipFile(APP/'backend/target/studio-backend-0.1.0.jar') as jar:
 dist={f.relative_to(APP/'frontend/dist').as_posix():f for f in (APP/'frontend/dist').rglob('*') if f.is_file()}
 embedded={name.removeprefix('BOOT-INF/classes/static/') for name in jar.namelist() if name.startswith('BOOT-INF/classes/static/') and not name.endswith('/')}
 assert embedded==set(dist)
 for name,file in dist.items():assert jar.read('BOOT-INF/classes/static/'+name)==file.read_bytes()
check('embeddedFrontendMatchesDist',files=len(dist))
assert not any('/data/' in n or n.lower().endswith(('.arw','.nef','.cr2')) or (('/r26-' in n or '/r25-' in n) and n.lower().endswith(('.png','.jpg'))) for n in newmap)
check('privateDataAndNewPortraitImagesExcluded')
audit=read('verification/r26-beauty/audit.json')
assert audit['status']=='passed' and audit['qualityStatus']=='completed-with-findings'
for file,value in audit['evidenceHashes'].items():assert sha(APP/file)==value,file
assert manifest['qualityStatus']=='completed-with-findings' and manifest['tests']['workerRerun'] is False
check('qualityFindingsExplicitlyRetained',qualityStatus=audit['qualityStatus'])
with socket.socket() as sock:sock.bind(('127.0.0.1',8080))
check('verificationPortReleased')
result={'status':'passed','packageSha256':p['sha256'],'checks':checks}
(APP/'verification/r26-final-consistency.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n','utf-8')
print(json.dumps(result,ensure_ascii=False,indent=2))
