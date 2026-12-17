"""Publish the verified display/selection receipts into the existing R43 evidence index."""
from pathlib import Path
from datetime import datetime, timezone
import hashlib
import json
import os
import uuid
import zipfile

ROOT = Path(__file__).resolve().parents[1]
RUN = ROOT / '.run'
INDEX = ROOT / 'verification/R43-EVIDENCE.json'
BUILD = 'r43-reliability-dce2ff49-82ae-46b7-89e5-0c1fc92521f0'
DISPLAY = 'r43-display-accessibility-6e565d79-57b8-489e-a7a4-957a2844faca'
SELECTION = 'r43-coffee-selection-1d7cd1ba-6376-4f61-b1ac-e4982b40efc9'
RUNTIME = 'r43-runtime-e1b2ba11-fa54-4dd6-8369-1cb7cd8d179d'
BALLOT = 'r43-eye-ballot-64943ec4-7acc-45f2-adf6-83d3d60cff3b'
SMOKE = 'r43-eye-ballot-smoke-f89312df-4948-4768-9cd6-e93ea4214fa3'
PRIOR = ['r43-display-accessibility-f3925cb3-0358-47f1-9670-e056f93f53df', 'r43-display-accessibility-f17dccfb-80b6-45ec-a1ac-8a982867dec4', 'r43-display-accessibility-29544066-d70d-42dc-886d-962132043d70']

def sha(p):
    assert p.is_file() and not p.is_symlink() and p.name.lower()!='contact.jpg',p
    with p.open('rb') as f:
        return hashlib.file_digest(f,'sha256').hexdigest()

def record(p):
    return {'path':os.path.relpath(p,ROOT).replace('\\','/'),'sha256':sha(p)}

def load(p):
    return json.loads(p.read_bytes())

def receipt(name):
    return RUN/name/'report.json'

if __name__ == '__main__':
    index = load(INDEX)
    assert sha(INDEX) == '06c559ca5b44c6afb3560c00c814cf061dcba865dc0d15ba9c086e84342b43ff', 'Previous evidence snapshot required'
    run = RUN/('r43-display-index-'+str(uuid.uuid4()))
    run.mkdir()
    snapshot = run/'previous-index.json'
    snapshot.write_bytes(INDEX.read_bytes())
    build,live,coffee,runtime,ballot,smoke = [load(receipt(n)) for n in (BUILD,DISPLAY,SELECTION,RUNTIME,BALLOT,SMOKE)]
    selected=load(ROOT/'releases/current-web-build.json')
    digest=sha(ROOT/selected['jar'])
    assert digest == selected['sha256'] == build['webJar']['sha256'] == runtime['build']['sha256']
    assert build['officialDataUnchanged'] and build['protectedBuildsUnchanged'] and runtime['portReleased']
    for r,n in ((live,22),(coffee,4),(runtime,9)):
        assert len(r['checks'])==n and all(c['passed'] for c in r['checks']) and r['status']=='passed' and all(r['protectedUnchanged'].values())
    for r in (live,coffee):
        assert not r['pageErrors'] and r['workerSourcesUnchanged'] and r['workerBytecodeUnchanged'] and r['frontendSourcesUnchanged'] and r['build']['jarSha256']==digest
        for f,h in r['workerSources'].items(): assert sha(ROOT/f)==h,f
    assert smoke['status']=='passed' and not smoke['humanReviewReceived'] and not ballot['humanReviewReceived']
    assert sha(RUN/BALLOT/'阅片.html')==ballot['pageSha256']
    for file,h in build['frontendInputs'].items(): assert sha(ROOT/file)==h,file
    for f,h in build['inputs'].items():
        assert sha(ROOT/f)==h,f
        source=f.removeprefix(build['runDir']+'/source/')
        if source=='backend/pom.original.xml': source='backend/pom.xml'
        elif source=='backend/pom.xml' or source.startswith('backend/src/main/resources/static/'): continue
        assert sha(ROOT/source)==h,source
    embedded=[]
    with zipfile.ZipFile(ROOT/selected['jar']) as jar:
        for f in sorted(jar.namelist()):
            if f.startswith('BOOT-INF/classes/static/') and not f.endswith('/'):
                h=hashlib.sha256(jar.read(f)).hexdigest()
                assert h==sha(RUN/BUILD/'source/backend/src/main/resources'/f.removeprefix('BOOT-INF/classes/'))
                embedded.append({'entry':f,'sha256':h})
    for family in ('reports','artifacts','protected'):
        for entry in index[family]: assert sha(ROOT/entry['path'])==entry['sha256'],entry['path']
    def add(family,p,**extra):
        row={**record(p),**extra}
        old=next((item for item in index[family] if item['path']==row['path']),None)
        if old: assert old['sha256']==row['sha256']
        else: index[family].append(row)
    for r in index['reports']:
        if r.get('role')=='final':r['role']='historical'
    for directory in [BUILD,DISPLAY,SELECTION,RUNTIME,BALLOT,SMOKE,*PRIOR]:
        p=receipt(directory)
        role='retained-attempt' if directory in PRIOR else 'final' if directory in (BUILD,DISPLAY,SELECTION,RUNTIME) else 'review-preparation'
        add('reports',p,role=role,status=load(p)['status'])
        for f in p.parent.iterdir():
            if f.is_file():add('artifacts',f)
    add('artifacts',snapshot)
    add('artifacts',ROOT/selected['jar'])
    add('artifacts',ROOT/build['webJar']['path'])
    add('protected',ROOT/index['currentBuild']['selected']['path'])
    index['displaySelectionRound']={'previousIndex':record(snapshot),'previousBuild':index['currentBuild'],'previousSourceCorrespondence':index['sourceCorrespondence'],'humanReviewReceived':False,'stageClosure':False,'reports':[record(receipt(n)) for n in (BUILD,DISPLAY,SELECTION,RUNTIME,BALLOT,SMOKE)]}
    index['sourceCorrespondence']={**index['sourceCorrespondence'],'verifiedAt':datetime.now(timezone.utc).isoformat(),'embeddedStatic':embedded,'frontendTestHashTiming':'test execution recorded by isolated build; older individual test hashes remain scoped to their round'}
    index['currentBuild']={**build['webJar'],'selected':record(ROOT/selected['jar'])}
    for c in index['counts'].values():
        if isinstance(c,dict):
            for flag in ('rerun','fullSuiteRerun'):
                if flag in c:c[flag]=False
    front=load(RUN/BUILD/'frontend-tests.json')
    assert front['numTotalTests']==front['numPassedTests']==1662
    index['counts']['frontend']={'passed':1662,'total':1662,'files':len(front['testResults']),'rerun':True,'report':record(receipt(BUILD))['path']}
    index['counts']['backend']['evidence']=build['backendTestEvidence']
    for name,n,directory in [('displayUI',22,DISPLAY),('coffeeSelection',4,SELECTION)]:
        index['counts'][name]={'checks':n,'rerun':True,'report':record(receipt(directory))['path']}
    files={f['path']:f for f in index['files']}
    updated=['../outputs/project-plan/05-验收与实施计划.md','../outputs/project-plan/07-阶段与交付进度.md','../蒙版与智能圈选使用指南.md','README.md','verification/README.md','verification/R43-DELIVERY.md','verification/R43-UI-ACCEPTANCE.md','contracts/M2-M3-EXIT-AUDIT.md','contracts/NEXT-M2-M3-QUALITY-CLOSURE.md','contracts/R43-DISPLAY-AND-SELECTION.md','frontend/src/components/Filmstrip.vue','frontend/src/components/AppHeader.vue','frontend/src/views/EditorView.vue','frontend/src/style.css','releases/current-web-build.json','scripts/verify-r43-display-accessibility.mjs','scripts/r43-coffee-selection.mjs','scripts/r43-coffee-selection-pixels.py','scripts/r43-eye-ballot.py','scripts/r43-eye-ballot-template.html','scripts/verify-r43-eye-ballot.mjs','scripts/index-r43-display-selection.py']
    for f in updated: files[f]=record(ROOT/f)
    for entry in files.values():assert sha(ROOT/entry['path'])==entry['sha256'],entry['path']
    index['files']=sorted(files.values(),key=lambda x:x['path'])
    for family in ('reports','protected','artifacts'):index[family].sort(key=lambda x:x['path'])
    index['date']='2026-12-02'
    index['limitations']=['Stages 2 and 3 remain open. Stage 4 awaits acceptance.','Display tests use headless CSS viewports and DPR. Human screen reader review, native OS scale and calibrated displays remain open.','Single real coffee photograph and approximate reference silhouette. Hair and transparency quality require separate validation.','Eleven face crops from ten development photos prepared for independent human review. Synthetic ballot smoke only; no human responses.','Full Java and Worker test runs inherited; frontend regression and the linked live scenarios rerun. Prior workflow evidence is scoped to its original build.','Natural portrait/occlusion quality, true high ISO and compression breadth, culling, and remaining stability and colour criteria are open.']
    assert index['stage2']==index['stage3']=='open' and index['stage4']=='not-started'
    temp=INDEX.with_name('R43-EVIDENCE-'+str(uuid.uuid4())+'.tmp')
    temp.write_text(json.dumps(index,ensure_ascii=False,indent=2)+'\n','utf8')
    temp.replace(INDEX)
    (run/'report.json').write_text(json.dumps({'status':'passed','index':record(INDEX),'prior':record(snapshot),'current':index['currentBuild'],'entriesVerified':{k:len(index[k]) for k in ('files','artifacts','protected','reports')}},indent=2),'utf8')
    print(run/'report.json')
