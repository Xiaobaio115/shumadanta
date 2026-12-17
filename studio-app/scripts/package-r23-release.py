"""R23 delta release: verify immutable R22, replace only reviewed files, attach new evidence.

Historical R22 reports are retained as historical evidence, never rewritten with
new hashes. Private data and downloaded / derived portrait photos are excluded.
"""
from pathlib import Path
from datetime import datetime, timezone
import hashlib, json, posixpath, re, zipfile
import xml.etree.ElementTree as ET

APP=Path(__file__).resolve().parents[1]
PROJECT=APP.parent
PREFIX='digitaltart-r23-local-web/'

def sha(data): return hashlib.sha256(data).hexdigest()
def read(relative): return json.loads((APP/relative).read_text(encoding='utf-8'))
def digest(file): return sha(file.read_bytes())

def main():
    base=read('verification/r22-package.json')
    archive=Path(base['archive'])
    assert digest(archive)==base['sha256'] and archive.stat().st_size==base['bytes'], 'R22 changed'
    contents={}
    with zipfile.ZipFile(archive) as previous:
        assert previous.testzip() is None
        for record in base['manifest']['files']:
            data=previous.read('digitaltart-r22-local-web/'+record['path'])
            assert sha(data)==record['sha256'] and len(data)==record['size']
            contents[record['path']]=data

    updated={'studio-app/worker/studio_worker/imaging.py','studio-app/worker/studio_worker/config.py',
             'studio-app/worker/README.md','交付使用说明.md'}
    changes=[]
    for relative,original in list(contents.items()):
        file=PROJECT/relative
        assert file.is_file() and not file.is_symlink(),relative
        current=file.read_bytes()
        if current!=original:
            assert relative in updated, 'Unreviewed change from R22: '+relative
            contents[relative]=current
            changes.append({'path':relative,'beforeSha256':sha(original),'afterSha256':sha(current)})
    assert any(item['path'].endswith('/imaging.py') for item in changes)
    assert any(item['path'].endswith('/config.py') for item in changes)

    evidence=[]
    component_paths=[]
    for name in ('r23-raw-acceptance.json','r23-portrait-quality.json'):
        report=read('verification/'+name)
        assert report['status']=='passed' and report['userDataUnchanged'] is True,name
        if 'cleanup' in report:
            assert report['cleanup']['ownedServicesStopped'] and report['cleanup']['port8080Free']
        else: assert report['ownedServicesStopped']
        for relative,value in report['runtimeFileHashes'].items():
            assert digest(APP/relative)==value,(name,relative,'runtime changed after acceptance')
        for component in report.get('componentReports', []):
            relative=component['path']
            assert relative.startswith('verification/r23-') and Path(relative).name==relative.split('/')[-1] and '..' not in Path(relative).parts
            assert digest(APP/relative)==component['sha256'], 'Component report changed: '+relative
            detail=read(relative)
            assert detail['status']=='passed' and detail['runtimeFileHashes']==report['runtimeFileHashes']
            component_paths.append(relative)
        evidence.append({'path':'studio-app/verification/'+name,'sha256':digest(APP/'verification'/name),'checks':len(report['checks'])})
    raw=read('verification/r23-raw-acceptance.json')
    assert len(raw['samples'])>=3 and 'STUDIO_MAX_PIXELS' not in raw['resourceOverrides']
    portrait=read('verification/r23-portrait-quality.json')
    assert portrait['independentSourceCount']>=2 and portrait['syntheticVariantCount']==0
    assert {item['mode'] for item in portrait['records']}=={'studio','creative'}
    for record in portrait['records']:
        assert record['metrics']['outsideMaxChange']==0 and record['metrics']['insideChangedPixels']>0
        assert all(core['maxChange']==0 for core in record['metrics']['protectedCores'].values())

    tree=ET.parse(APP/'verification/r23-worker-tests.xml')
    suites=tree.findall('.//testsuite')
    assert suites and all(int(s.get('failures','0'))==0 and int(s.get('errors','0'))==0 for s in suites)
    test_count=sum(int(s.get('tests','0')) for s in suites)
    assert test_count>=1963
    unit=read('verification/r23-worker-runtime.json')
    assert unit['status']=='passed' and unit['tests']==test_count
    for relative,value in unit['runtimeFileHashes'].items(): assert digest(APP/relative)==value
    for relative,value in unit['evidenceHashes'].items(): assert digest(APP/relative)==value

    extra=[
        'verification/R23-DELIVERY.md','verification/R23-QUALITY.md','verification/R23-SOURCES.md',
        'contracts/RELEASE-R23-RAW.md','verification/r23-raw-acceptance.json',
        'verification/r23-portrait-quality.json','verification/r23-worker-tests.xml',
        'verification/r23-worker-tests.log','verification/r23-worker-runtime.json',
        'verification/r23-samples/manifest.json','verification/r23-sources/selected-sources.json',
        'verification/r23-preflight/report.json',
        'scripts/fetch-r23-samples.py','scripts/probe-r23-samples.py','scripts/run-r23-worker-tests.py',
        'scripts/verify-r23-raw.py','scripts/verify-r23-portrait.mjs','scripts/r23-quality-images.py',
        'scripts/merge-r23-evidence.py','scripts/package-r23-release.py','scripts/verify-r23-package.py',
    ]
    extra.extend(component_paths)
    source_manifest=read('verification/r23-samples/manifest.json')
    for source in source_manifest['samples']:
        if source['status']!='downloaded': continue
        relative='verification/r23-sources/'+source['sourceEvidence']
        assert Path(source['sourceEvidence']).name==source['sourceEvidence']
        assert digest(APP/relative)==source['sourceEvidenceSha256']
        extra.append(relative)
    for relative in dict.fromkeys(extra):
        file=APP/relative
        assert file.is_file() and not file.is_symlink(),relative
        contents['studio-app/'+relative]=file.read_bytes()
    assert not any('/data/' in name or name.endswith(('.nef','.arw','.cr2')) for name in contents)
    for relative in ('交付使用说明.md','studio-app/verification/R23-DELIVERY.md','studio-app/contracts/RELEASE-R23-RAW.md'):
        for link in re.findall(r'\]\(([^)]+)\)',contents[relative].decode('utf-8')):
            if '://' in link or link.startswith('#'):continue
            target=link.split('#')[0].strip('<>')
            assert posixpath.normpath(posixpath.join(posixpath.dirname(relative),target)) in contents,(relative,link)
    manifest={**{k:v for k,v in base['manifest'].items() if k!='files'},
        'release':'R23-local-web','createdAt':datetime.now(timezone.utc).isoformat(),
        'basis':{'release':'R22-local-web','archiveSha256':base['sha256'],
                 'historicalEvidence':'R22 reports retained unchanged; not re-run or re-certified against R23'},
        'changesFromR22':changes,'currentEvidence':evidence,'workerTests':test_count,
        'files':[{'path':name,'size':len(data),'sha256':sha(data)} for name,data in contents.items()]}
    destination=APP/'releases/digitaltart-r23-local-web.zip'
    with zipfile.ZipFile(destination,'w',zipfile.ZIP_DEFLATED,compresslevel=6) as bundle:
        for name,data in contents.items():bundle.writestr(PREFIX+name,data)
        bundle.writestr(PREFIX+'release-manifest.json',json.dumps(manifest,ensure_ascii=False,indent=2))
    with zipfile.ZipFile(destination) as bundle:
        assert bundle.testzip() is None and len(bundle.namelist())==len(contents)+1
        for record in manifest['files']:
            data=bundle.read(PREFIX+record['path'])
            assert sha(data)==record['sha256'] and data==(PROJECT/record['path']).read_bytes(),record['path']
    assert digest(archive)==base['sha256'],'R22 was modified'
    result={'status':'passed','archive':str(destination),'bytes':destination.stat().st_size,
            'sha256':digest(destination),'files':len(contents),'contentsVerified':True,'manifest':manifest}
    (APP/'verification/r23-package.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
    print(json.dumps({k:v for k,v in result.items() if k!='manifest'},ensure_ascii=False))

if __name__=='__main__':main()
