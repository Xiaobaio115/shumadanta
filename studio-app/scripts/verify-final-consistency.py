"""Final read-only consistency checks for an accepted local release."""
from pathlib import Path
import argparse,hashlib,json,re,urllib.request,zipfile
from datetime import datetime,timezone
app=Path(__file__).resolve().parents[1]
p=argparse.ArgumentParser();p.add_argument('--release',choices=['r6','r7','r8','r9','r10','r11','r12','r13'],required=True);r=p.parse_args().release
sha=lambda b:hashlib.sha256(b).hexdigest()
output_report=app/f'verification/{r}-final-consistency.json'
report={'checkedAt':datetime.now(timezone.utc).isoformat(),'status':'running','checks':[]}
a=json.loads((app/('verification/r11-release-e2e.json' if r in ('r12','r13') else f'verification/{r}-release-e2e.json')).read_text(encoding='utf-8'))
assert a['status']=='passed' and a['runtimeFilesUnchanged']
for name,digest in a['runtimeFileHashes'].items():assert sha((app/name).read_bytes())==digest,name
report['checks'].append({'kind':'acceptedRuntime','files':len(a['runtimeFileHashes']),'passed':True})
b=json.loads((app/f'verification/{r}-package.json').read_text(encoding='utf-8'))
archive=Path(b['archive']);assert archive.stat().st_size==b['bytes'] and sha(archive.read_bytes())==b['sha256']
with zipfile.ZipFile(archive) as z:
    assert z.testzip() is None
    prefix=archive.stem+'/'
    for entry in b['manifest']['files']:
        current=(app.parent/entry['path']).read_bytes();stored=z.read(prefix+entry['path'])
        assert sha(current)==entry['sha256'] and stored==current,entry['path']
report['checks'].append({'kind':'package','files':len(b['manifest']['files']),'passed':True})
documents=[app.parent/'交付使用说明.md',app.parent/'AI摄影后期桌面软件项目方案.md',app/'README.md',app/'verification/README.md',app/f'verification/{r.upper()}-DELIVERY.md',app.parent/'outputs/project-plan/07-阶段与交付进度.md',app.parent/'outputs/project-plan/README.md']
if r in ('r8','r9','r10','r11'):
    documents.extend([app.parent/'outputs/project-plan/01-项目实施方案.md',app.parent/'outputs/project-plan/03-模型与推理服务.md',app/'contracts/RELEASE-R8-FACE-DETECTION.md',app/'worker/FACE-DETECTION.md',app.parent/'outputs/project-plan/02-数据库与接口.md',app/'backend/API.md',app/'worker/README.md',app/'verification/R8-RESOURCE.md'])
if r in ('r9','r10','r11'):
    documents.append(app/'contracts/RELEASE-R9-FACE-PROTECTION.md')
if r in ('r10','r11'):
    documents.extend([app/'contracts/RELEASE-R10-SKIN-RANGE.md', app/'verification/R10-QUALITY.md', app.parent/'outputs/project-plan/06-UI重新设计方案.md'])
if r=='r11':
    documents.extend([app/'contracts/RELEASE-R11-FACE-LANDMARKS.md', app/'worker/FACE-LANDMARKS.md'])
if r=='r12':
    documents.extend([app/'contracts/RELEASE-R11-FACE-LANDMARKS.md', app/'worker/FACE-LANDMARKS.md', app/'contracts/RELEASE-R12-SMART-SELECTION.md'])
if r=='r13':
    documents.extend([app/'contracts/RELEASE-R11-FACE-LANDMARKS.md', app/'worker/FACE-LANDMARKS.md', app/'contracts/RELEASE-R12-SMART-SELECTION.md', app/'contracts/RELEASE-R13-NATURAL-BEAUTY.md'])
links=0
for doc in documents:
    for raw in re.findall(r'\]\(([^)]+)\)',doc.read_text(encoding='utf-8')):
        if '://' in raw or raw.startswith('#'):continue
        target=raw.split('#')[0].strip('<>')
        if not target:continue
        # This report is created only after all checks pass; do not require it to preexist.
        if (doc.parent/target).resolve()==output_report.resolve():continue
        assert (doc.parent/target).exists(),str(doc)+': '+target
        links+=1
report['checks'].append({'kind':'documentLinks','documents':len(documents),'checked':links,'passed':True})
def get(route):
    with urllib.request.urlopen('http://127.0.0.1:8080/api/v1'+route,timeout=10) as response:return json.load(response)['data']
health=get('/system/health');assert health['status']=='UP' and health['workerOnline'] and health['databaseVersion']==3
caps=get('/system/capabilities');tools={t['toolId']:t for t in caps['tools']}
for kind in ['LOCAL_TINT','LOCAL_BLUR','LOCAL_HEAL','DETAIL_ENHANCE','OVERLAYS']:assert tools[kind]['availability']=='READY'
assert tools['AI_BEAUTIFY']['implementationState']=='PLANNED'
if r in ('r8','r9','r10','r11'):
    assert tools['FACE_DETECT']['availability']=='READY'
    report['checks'].append({'kind':'faceDetection','capability':tools['FACE_DETECT'],'passed':True})
if r in ('r9','r10','r11'):
    assert tools['FACE_PROTECTION']['availability']=='READY'
if r in ('r10','r11'):
    assert tools['SKIN_RANGE']['availability']=='READY'
if r in ('r11','r12','r13'):
    assert tools['FACE_LANDMARKS']['availability']=='READY'
if r in ('r7','r8','r9','r10','r11','r12','r13'):
    served=[]
    for frontend_file in sorted((app/'frontend/dist').rglob('*')):
        if not frontend_file.is_file():continue
        relative=frontend_file.relative_to(app/'frontend/dist').as_posix()
        with urllib.request.urlopen('http://127.0.0.1:8080/'+relative,timeout=10) as response:
            content=response.read()
        assert content==frontend_file.read_bytes(),'Running frontend differs: '+relative
        served.append(relative)
    report['checks'].append({'kind':'servedFrontend','files':served,'passed':True})
report['checks'].append({'kind':'runningService','health':health,'newTools':{k:tools[k] for k in ['LOCAL_TINT','LOCAL_BLUR','LOCAL_HEAL','DETAIL_ENHANCE','OVERLAYS']},'passed':True})
data=json.loads((app/f'verification/{r}-user-data-after.json').read_text(encoding='utf-8'))
assert data['userCatalogUnchanged'] and data['originalsUnchanged'] and data['integrity']=='ok' and data['foreignKeyErrors']==0
report['checks'].append({'kind':'defaultUserData','tables':len(data['tables']),'originals':len(data['originals']),'passed':True})
report['status']='passed'
output_report.write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
print(json.dumps(report,ensure_ascii=True))
