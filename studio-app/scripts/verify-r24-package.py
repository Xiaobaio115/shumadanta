"""Offline final R24 package/source/evidence consistency; no GUI or services."""
from pathlib import Path
import hashlib,json,socket,zipfile
APP=Path(__file__).resolve().parents[1];PROJECT=APP.parent
checks=[]
def sha(file):return hashlib.sha256(file.read_bytes()).hexdigest()
def read(name):return json.loads((APP/name).read_text('utf-8'))
def check(name,**details):checks.append({'name':name,'passed':True,**details})
p=read('verification/r24-package.json');archive=Path(p['archive'])
assert sha(archive)==p['sha256'] and archive.stat().st_size==p['bytes']
with zipfile.ZipFile(archive) as bundle:
    prefix=archive.stem+'/'
    manifest=json.loads(bundle.read(prefix+'release-manifest.json'));assert manifest==p['manifest']
    assert bundle.testzip() is None and len(bundle.namelist())==len(manifest['files'])+1
    for record in manifest['files']:
        data=bundle.read(prefix+record['path'])
        assert data==(PROJECT/record['path']).read_bytes() and hashlib.sha256(data).hexdigest()==record['sha256'],record['path']
check('bundleMatchesSource',files=len(manifest['files']),sha256=p['sha256'])
old=read('verification/r23-package.json');assert sha(Path(old['archive']))==old['sha256']==manifest['basis']['archiveSha256']
oldmap={item['path']:item for item in old['manifest']['files']}
changed={item['path'] for item in manifest['changesFromR23']}
assert changed=={'studio-app/backend/target/studio-backend-0.1.0.jar','交付使用说明.md'}
for record in manifest['files']:
    if record['path'] in oldmap and record['path'] not in changed:assert record['sha256']==oldmap[record['path']]['sha256']
check('historicalR23Preserved',changedFiles=sorted(changed))
tests=read('verification/r24-tests-runtime.json')
for group in ('sourceHashes','evidenceHashes'):
    for file,value in tests[group].items():assert sha(APP/file)==value,(group,file)
assert sha(APP/'backend/target/studio-backend-0.1.0.jar')==tests['jarSha256']
check('currentTestsMatchSource',frontend=tests['frontend']['tests'],java=tests['java']['tests'])
worker=read('verification/r23-worker-runtime.json');assert sha(APP/'verification/r23-worker-runtime.json')==tests['worker']['recordSha256']
for group in ('runtimeFileHashes','evidenceHashes'):
    for file,value in worker[group].items():assert sha(APP/file)==value,file
check('workerEvidenceInheritedExactly',tests=worker['tests'])
for evidence in manifest['currentEvidence']:
    report=read(evidence['path'].removeprefix('studio-app/'))
    assert sha(PROJECT/evidence['path'])==evidence['sha256']
    assert report['status']=='passed' and report['ownedServicesStopped'] and report['userDataUnchanged']
    assert report['pageErrors']==report['unexpectedHttpErrors']==[]
    for file,value in report['runtimeFileHashes'].items():assert sha(APP/file)==value,file
    check('productionAcceptanceMatchesRuntime',report=evidence['path'],checks=len(report['checks']))
with zipfile.ZipFile(APP/'backend/target/studio-backend-0.1.0.jar') as jar:
    dist={f.relative_to(APP/'frontend/dist').as_posix():f for f in (APP/'frontend/dist').rglob('*') if f.is_file()}
    embedded={name.removeprefix('BOOT-INF/classes/static/') for name in jar.namelist() if name.startswith('BOOT-INF/classes/static/') and not name.endswith('/')}
    assert embedded==set(dist)
    for name,file in dist.items():assert jar.read('BOOT-INF/classes/static/'+name)==file.read_bytes()
check('embeddedFrontendMatchesDist',files=len(dist))
assert not any('/data/' in r['path'] or r['path'].lower().endswith(('.arw','.nef','.cr2')) or '/r24-culling/' in r['path'] for r in manifest['files'])
check('privateDataAndNewPortraitImagesExcluded')
with socket.socket() as sock:sock.bind(('127.0.0.1',8080))
check('verificationPortReleased')
result={'status':'passed','packageSha256':p['sha256'],'checks':checks}
(APP/'verification/r24-final-consistency.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n','utf-8')
print(json.dumps(result,ensure_ascii=False,indent=2))
