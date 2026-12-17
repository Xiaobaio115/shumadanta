"""Build R24 from immutable R23; old evidence remains historical."""
from pathlib import Path
from datetime import datetime, timezone
import hashlib,json,posixpath,re,zipfile
APP=Path(__file__).resolve().parents[1]
PROJECT=APP.parent
PREFIX='digitaltart-r24-local-web/'
def sha(data):return hashlib.sha256(data).hexdigest()
def digest(file):return sha(file.read_bytes())
def read(name):return json.loads((APP/name).read_text('utf-8'))
def main():
    base=read('verification/r23-package.json');archive=Path(base['archive'])
    assert digest(archive)==base['sha256'] and archive.stat().st_size==base['bytes'],'R23 archive changed'
    contents={}
    with zipfile.ZipFile(archive) as previous:
        assert previous.testzip() is None
        for record in base['manifest']['files']:
            data=previous.read('digitaltart-r23-local-web/'+record['path'])
            assert sha(data)==record['sha256'] and len(data)==record['size']
            contents[record['path']]=data
    allowed={'studio-app/backend/target/studio-backend-0.1.0.jar','交付使用说明.md'}
    changes=[]
    for relative,original in list(contents.items()):
        file=PROJECT/relative
        assert file.is_file() and not file.is_symlink(),relative
        current=file.read_bytes()
        if current!=original:
            assert relative in allowed,'Unreviewed base change: '+relative
            contents[relative]=current
            changes.append({'path':relative,'beforeSha256':sha(original),'afterSha256':sha(current)})
    assert {r['path'] for r in changes}==allowed
    tests=read('verification/r24-tests-runtime.json')
    assert tests['status']=='passed' and tests['frontend']['tests']==791 and tests['java']['tests']==1100
    for group in ('sourceHashes','evidenceHashes'):
        for relative,value in tests[group].items():assert digest(APP/relative)==value,(group,relative)
    assert digest(APP/'backend/target/studio-backend-0.1.0.jar')==tests['jarSha256']
    worker=read('verification/r23-worker-runtime.json')
    assert digest(APP/'verification/r23-worker-runtime.json')==tests['worker']['recordSha256']
    for relative,value in worker['runtimeFileHashes'].items():assert digest(APP/relative)==value,relative
    evidence=[]
    for name in ('r24-culling-e2e.json','r24-culling-regression.json'):
        report=read('verification/'+name)
        assert report['status']=='passed' and report['ownedServicesStopped'] and report['userDataUnchanged'],name
        assert report['checks'] and all(c['passed'] for c in report['checks']),name
        assert report['pageErrors']==report['unexpectedHttpErrors']==[],name
        for relative,value in report['runtimeFileHashes'].items():assert digest(APP/relative)==value,(name,relative)
        evidence.append({'path':'studio-app/verification/'+name,'sha256':digest(APP/'verification'/name),'checks':len(report['checks'])})
    extra=['verification/R24-DELIVERY.md','verification/R24-QUALITY.md','contracts/RELEASE-R24-CULLING-FACES.md',
           'verification/r24-tests-runtime.json','verification/r24-frontend-tests.json','verification/r24-build.log',
           'verification/r24-culling-e2e.json','verification/r24-culling-regression.json',
           'scripts/verify-r24-culling.mjs','scripts/record-r24-tests.py','scripts/package-r24-release.py','scripts/verify-r24-package.py']
    extra += sorted(k for k in tests['evidenceHashes'] if k.startswith('verification/r24-java-tests/'))
    for relative in extra:
        file=APP/relative;assert file.is_file() and not file.is_symlink(),relative
        contents['studio-app/'+relative]=file.read_bytes()
    assert not any('/data/' in name or name.lower().endswith(('.nef','.arw','.cr2')) or '/r24-culling/' in name for name in contents)
    for relative in ['交付使用说明.md','studio-app/verification/R24-DELIVERY.md','studio-app/verification/R24-QUALITY.md','studio-app/contracts/RELEASE-R24-CULLING-FACES.md']:
        for link in re.findall(r'\]\(([^)]+)\)',contents[relative].decode('utf-8')):
            if '://' in link or link.startswith('#'):continue
            target=link.split('#')[0].strip('<>')
            assert posixpath.normpath(posixpath.join(posixpath.dirname(relative),target)) in contents,(relative,link)
    with zipfile.ZipFile(APP/'backend/target/studio-backend-0.1.0.jar') as jar:
        static={p[18:] for p in jar.namelist() if p.startswith('BOOT-INF/classes/static/') and not p.endswith('/')}
        dist={p.relative_to(APP/'frontend/dist').as_posix():p for p in (APP/'frontend/dist').rglob('*') if p.is_file()}
        # Compare the exact complete embedded static tree, not just index.html.
        embedded={p.removeprefix('BOOT-INF/classes/static/') for p in jar.namelist() if p.startswith('BOOT-INF/classes/static/') and not p.endswith('/')}
        assert embedded==set(dist)
        for name,file in dist.items():assert jar.read('BOOT-INF/classes/static/'+name)==file.read_bytes(),name
    manifest={k:v for k,v in base['manifest'].items() if k not in ('files','basis','changesFromR22','currentEvidence','workerTests')}
    manifest.update({'release':'R24-local-web','createdAt':datetime.now(timezone.utc).isoformat(),
      'basis':{'release':'R23-local-web','archiveSha256':base['sha256'],'historicalEvidence':'R23 RAW and prior UI reports retained byte-for-byte; not recertified against R24 JAR'},
      'changesFromR23':changes,'currentEvidence':evidence,'tests':{'frontend':791,'java':1100,'workerInherited':1963},
      'workerEvidence':'R23 worker sources, requirements, models and evidence hash matched; no full worker rerun',
      'files':[{'path':name,'size':len(data),'sha256':sha(data)} for name,data in contents.items()]})
    destination=APP/'releases/digitaltart-r24-local-web.zip'
    with zipfile.ZipFile(destination,'w',zipfile.ZIP_DEFLATED,compresslevel=6) as bundle:
        for name,data in contents.items():bundle.writestr(PREFIX+name,data)
        bundle.writestr(PREFIX+'release-manifest.json',json.dumps(manifest,ensure_ascii=False,indent=2))
    with zipfile.ZipFile(destination) as bundle:
        assert bundle.testzip() is None and len(bundle.namelist())==len(contents)+1
        for record in manifest['files']:
            data=bundle.read(PREFIX+record['path'])
            assert sha(data)==record['sha256'] and data==(PROJECT/record['path']).read_bytes(),record['path']
    assert digest(archive)==base['sha256'],'R23 modified'
    result={'status':'passed','archive':str(destination),'bytes':destination.stat().st_size,'sha256':digest(destination),'files':len(contents),'contentsVerified':True,'manifest':manifest}
    (APP/'verification/r24-package.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n','utf-8')
    print(json.dumps({k:v for k,v in result.items() if k!='manifest'},ensure_ascii=False))
if __name__=='__main__':main()
