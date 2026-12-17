"""Offline final consistency check for R23, without launching services or a GUI."""
from pathlib import Path
import hashlib,json,posixpath,re,socket,zipfile
APP=Path(__file__).resolve().parents[1]
PROJECT=APP.parent
checks=[]
def sha(path):return hashlib.sha256(path.read_bytes()).hexdigest()
def read(path):return json.loads((APP/path).read_text(encoding='utf-8'))
def check(name,**details):checks.append({'name':name,'passed':True,**details})
p=read('verification/r23-package.json');archive=Path(p['archive'])
assert archive.stat().st_size==p['bytes'] and sha(archive)==p['sha256']
with zipfile.ZipFile(archive) as z:
    prefix=archive.stem+'/'
    manifest=json.loads(z.read(prefix+'release-manifest.json'))
    assert z.testzip() is None and manifest==p['manifest']
    assert len(z.namelist())==len(manifest['files'])+1
    for record in manifest['files']:
        data=z.read(prefix+record['path'])
        assert data==(PROJECT/record['path']).read_bytes()
        assert hashlib.sha256(data).hexdigest()==record['sha256']
check('bundleMatchesSource',files=len(manifest['files']),sha256=p['sha256'])
old=read('verification/r22-package.json')
assert sha(Path(old['archive']))==old['sha256']==manifest['basis']['archiveSha256']
oldmap={item['path']:item for item in old['manifest']['files']}
for record in manifest['files']:
    if record['path'] in oldmap and record['path'] not in {item['path'] for item in manifest['changesFromR22']}:
        assert record['sha256']==oldmap[record['path']]['sha256']
check('historicalR22Preserved',changedFiles=[i['path'] for i in manifest['changesFromR22']])

for name in ('r23-raw-acceptance.json','r23-portrait-quality.json','r23-worker-runtime.json'):
    report=read('verification/'+name)
    assert report['status']=='passed' and report['finishedAt']>=report['startedAt'],name
    for relative,value in report['runtimeFileHashes'].items(): assert sha(APP/relative)==value,(name,relative)
    for component in report.get('componentReports', []):
        assert sha(APP/component['path'])==component['sha256']
        detail=read(component['path'])
        assert detail['status']=='passed' and detail['runtimeFileHashes']==report['runtimeFileHashes']
        assert any(item['path']=='studio-app/'+component['path'] and item['sha256']==component['sha256'] for item in manifest['files'])
    if 'evidenceHashes' in report:
        for relative,value in report['evidenceHashes'].items():assert sha(APP/relative)==value
    if 'userDataUnchanged' in report:assert report['userDataUnchanged'] is True
    check('currentEvidenceMatchesRuntime',report=name,tests=report.get('tests'),checks=len(report.get('checks',[])))

raw=read('verification/r23-raw-acceptance.json');portrait=read('verification/r23-portrait-quality.json')
assert raw['cleanup']['ownedServicesStopped'] and raw['cleanup']['port8080Free']
assert portrait['ownedServicesStopped'] and portrait['resources']['peakRssBytes']<=2048*1024**2
assert portrait['syntheticVariantCount']==0
assert 'STUDIO_MAX_PIXELS' not in raw['resourceOverrides'] and 'STUDIO_MAX_PIXELS' not in portrait['resourceOverrides']
for sample in raw['samples']:
    assert sample['oracle']['maxChannelError']<=1
    assert sample['baselineExport']['size']==sample['oracle']['directDecodeSize']
for record in portrait['records']:
    for key in ('comparison','overview','nativeComparison'):
        assert (APP/record['metrics'][key]).is_file()
    assert record['metrics']['outsideMaxChange']==0
    assert record['metrics']['insideChangedPixels']>0
    assert all(s['maxChange']==0 for s in record['metrics']['protectedCores'].values())
check('finiteRawAndPortraitEvidence',cameraFiles=len(raw['samples']),portraitSources=portrait['independentSourceCount'],modeCases=len(portrait['records']))

sources=read('verification/r23-samples/manifest.json')
complete=[s for s in sources['samples'] if s['status']=='downloaded']
for source in complete:
    file=APP/source['localPath']
    assert sha(file)==source['sha256'] and file.stat().st_size==source['bytes']
    assert sha(APP/'verification/r23-sources'/source['sourceEvidence'])==source['sourceEvidenceSha256']
    assert source['license'] and source['sourceUrl']
assert not any('/r23-samples/' in r['path'] and not r['path'].endswith('.json') for r in manifest['files'])
assert not any('/r23-portrait-quality/' in r['path'] and r['path'].endswith(('.jpg','.png')) for r in manifest['files'])
check('sourceIntegrityAndPhotosExcluded',completedSamples=len(complete))

with zipfile.ZipFile(APP/'backend/target/studio-backend-0.1.0.jar') as jar:
    assets=[p for p in (APP/'frontend/dist').rglob('*') if p.is_file()]
    for asset in assets:assert jar.read('BOOT-INF/classes/static/'+asset.relative_to(APP/'frontend/dist').as_posix())==asset.read_bytes()
check('frontendJarMatchesR22',assets=len(assets))
with socket.socket() as sock:sock.bind(('127.0.0.1',8080))
check('ownedServicePortReleased')
result={'status':'passed','checks':checks,'packageSha256':p['sha256'],'scope':'R23 changed runtime and new samples; unchanged R22 suites are historical evidence, not rerun'}
(APP/'verification/r23-final-consistency.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
print(json.dumps(result,ensure_ascii=False))
