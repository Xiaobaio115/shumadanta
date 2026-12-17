"""Append opt-in chroma evidence; never rewrite original reports or build artifacts."""
from pathlib import Path
from datetime import datetime, timezone
import hashlib,json,sys,uuid,zipfile
ROOT=Path(__file__).resolve().parents[1]
def sha(p):
    assert p.is_file() and not p.is_symlink() and p.name.lower()!='contact.jpg',p
    h=hashlib.sha256()
    with p.open('rb') as f:
        for b in iter(lambda:f.read(1024*1024),b''):h.update(b)
    return h.hexdigest()
def rel(p):return p.relative_to(ROOT).as_posix()
def load(p):return json.loads(p.read_text(encoding='utf8'))
def rec(p):return {'path':rel(p),'sha256':sha(p)}
paths=[(ROOT/a).resolve() for a in sys.argv[1:]]
assert len(paths)==5,'build worker chroma-live shared-ui runtime report paths required'
assert all(p.is_relative_to(ROOT/'.run') for p in paths)
build,worker,live,ui,runtime=map(load,paths)
assert all(r['status']=='passed' for r in [build,worker,live,ui,runtime])
assert len(live['checks'])==7 and len(ui['checks'])==9 and len(runtime['checks'])==9
for r in [live,ui,runtime]:
    assert all(c['passed'] for c in r['checks'])
    assert all(r['protectedUnchanged'].values())
    assert not r.get('pageErrors',[])
assert live['workerSourcesUnchanged'] and ui['workerSourcesUnchanged'] and runtime['sourcesUnchanged'] and runtime['portReleased']
assert worker['sourcesUnchanged'] and all(worker['protectedUnchanged'].values())
assert worker['totals']['failures']==worker['totals']['errors']==worker['totals']['skipped']==0
assert build['frontendInputsUnchanged'] and build['sourceCopyUnchanged'] and build['officialDataUnchanged'] and build['protectedBuildsUnchanged']
assert not build.get('backendTestEvidence') and build['inheritedTests']==[]
assert build['totals']['failures']==build['totals']['errors']==build['totals']['skipped']==0
for r in [build,worker,live,ui,runtime]:
    for field in ['frontendInputs','sourceHashes','workerSources']:
        for n,h in r.get(field,{}).items():assert sha(ROOT/n)==h,n
selected=load(ROOT/'releases/current-web-build.json')
assert runtime['build']['sha256']==selected['sha256'] and runtime['sourceReceipt']['sha256']==sha(paths[0])
assert selected['sha256']==sha(ROOT/selected['jar'])==build['webJar']['sha256']==live['build']['jarSha256']==ui['build']['jarSha256']
for n,h in build['inputs'].items():
    assert sha(ROOT/n)==h,n
    actual=n.split('/source/',1)[1]
    if actual=='backend/pom.original.xml':actual='backend/pom.xml'
    elif actual=='backend/pom.xml' or actual.startswith('backend/src/main/resources/static/'):continue
    assert sha(ROOT/actual)==h,actual
front=load(paths[0].with_name('frontend-tests.json'))
assert front['numFailedTests']==front['numPendingTests']==front['numTodoTests']==0
index_path=ROOT/'verification/R43-EVIDENCE.json';old_bytes=index_path.read_bytes();index=json.loads(old_bytes)
assert 'chromaRound' not in index,'Round already indexed'
for family in ['reports','artifacts','protected']:
    for item in index[family]:assert sha(ROOT/item['path'])==item['sha256'],item['path']
run=ROOT/'.run'/('r43-chroma-index-'+str(uuid.uuid4()));run.mkdir();(run/'before-index.json').write_bytes(old_bytes)
for item in index['reports']:
    if item.get('role')=='final':item.update(role='retained-previous-round',rerun=False)
def add(p,family,role=None):
    item=rec(p)
    if family=='reports':
        r=load(p);item.update(role=role,status=r.get('status','recorded'))
        if 'checks' in r:item['checks']=len(r['checks'])
    existing=next((x for x in index[family] if x['path']==item['path']),None)
    if existing:assert existing['sha256']==item['sha256'],item['path']
    else:index[family].append(item)
for p in paths:
    add(p,'reports','final')
    for q in p.parent.iterdir():
        if q.is_file():add(q,'artifacts')
    review=p.with_name('visual-review.json')
    if review.exists():add(review,'reports','visual-review')
# Include all immutable candidate, failure, diagnostic and pre-edit snapshots.
prefixes=['r43-chroma-docs-before-','r43-chroma-candidate-','r43-chroma-targeted-','r43-chroma-before-','r43-face-padding-before-','r43-face-small-probe-','r43-face-padding-probe-','r43-face-padding-targeted-','r43-worker-chroma-','r43-chroma-live-']
failed_builds=['r43-reliability-bc4e9a6d-27ca-4161-b48e-9c60cb329ae3','r43-reliability-1239281f-1d1c-4d96-a58b-be920d329205','r43-reliability-ba9430ff-0b59-4ccc-915d-b8ab4cb02d9b','r43-ui-states-88829e2d-c159-4f0c-a07a-8c2386219ea9','r43-runtime-5f710969-bf93-4386-9198-6846ec1e4be1']
for d in sorted((ROOT/'.run').iterdir()):
    if not d.is_dir() or not (any(d.name.startswith(x) for x in prefixes) or d.name in failed_builds):continue
    for name in ['report.json','manifest.json','visual-review.json']:
        p=d/name
        if p.exists():
            state=load(p).get('status','recorded')
            add(p,'reports','failed-attempt' if state=='failed' else 'development-evidence')
    for p in d.iterdir():
        if p.is_file():add(p,'artifacts')
    if 'before-' in d.name:
        for p in d.rglob('*'):
            if p.is_file():add(p,'artifacts')
add(run/'before-index.json','artifacts')
add(ROOT/selected['jar'],'protected')
previous_selection=load(paths[4].with_name('previous-web-build.json'))
assert sha(ROOT/previous_selection['jar'])==previous_selection['sha256']
add(ROOT/previous_selection['jar'],'protected')
# Current mutable files may advance; old report snapshots remain immutable.
files='worker/studio_worker/chroma_denoise.py\nworker/studio_worker/creative.py\nworker/studio_worker/creative_validation.py\nworker/studio_worker/rendering.py\nworker/studio_worker/supervisor.py\nworker/studio_worker/face.py\nworker/tests/test_r43_chroma_denoise.py\nworker/tests/test_face_protocol.py\nworker/tests/test_analysis_protocol.py\nworker/tests/test_face.py\nworker/tests/test_landmarks.py\nfrontend/src/api/types.ts\nfrontend/src/domain/creative.ts\nfrontend/src/stores/editor.ts\nfrontend/src/components/DetailControls.vue\nfrontend/src/components/PhotoCanvas.vue\nfrontend/tests/r43-color-denoise.test.ts\nfrontend/tests/creative-store.test.ts\nbackend/src/main/java/cn/digitaltart/studio/Recipe.java\nbackend/src/main/java/cn/digitaltart/studio/WorkerRegistry.java\nbackend/src/main/java/cn/digitaltart/studio/Catalog.java\nbackend/src/main/java/cn/digitaltart/studio/Jobs.java\nbackend/src/test/java/cn/digitaltart/studio/R43ColorDenoiseTest.java\nbackend/src/test/java/cn/digitaltart/studio/R43ColorDenoiseIntegrationTest.java\nscripts/verify-r43-chroma-candidate.py\nscripts/verify-r43-worker-chroma.py\nscripts/verify-r43-chroma-live.mjs\nscripts/index-r43-chroma-evidence.py\nscripts/audit-r43-chroma-evidence.py\ncontracts/R43-COLOR-DENOISE.md\nREADME.md\nverification/README.md\nverification/R43-DELIVERY.md\nverification/R43-UI-ACCEPTANCE.md\ncontracts/M2-M3-EXIT-AUDIT.md\ncontracts/NEXT-M2-M3-QUALITY-CLOSURE.md\n../outputs/project-plan/05-验收与实施计划.md\n../outputs/project-plan/07-阶段与交付进度.md\nreleases/current-web-build.json'.splitlines()
current={x['path']:x for x in index['files']}
for n in files:current[n]={'path':n,'sha256':sha(ROOT/n)}
for n,item in current.items():assert sha(ROOT/n)==item['sha256'],n
index['files']=sorted(current.values(),key=lambda x:x['path'])
index['retainedCountsBeforeChroma']=index['counts']
index['counts']=json.loads(json.dumps(index['counts']))
for v in index['counts'].values():
    if isinstance(v,dict) and 'rerun' in v:v['rerun']=False
index['counts'].update(frontend={'passed':front['numPassedTests'],'total':front['numTotalTests'],'files':len(front['testResults']),'rerun':True},backend={**build['totals'],'rerun':True,'report':rel(paths[0])},worker={**worker['totals'],'scope':'full-suite','rerun':True,'fullSuiteRerun':True,'report':rel(paths[1])},chromaLive={'checks':7,'rerun':True,'report':rel(paths[2]),'buildSha256':selected['sha256']},uiStates=9,launcher=9)
candidate=ROOT/'.run/r43-chroma-candidate-0dcee02c-36bb-48d8-978e-3dd99815dafa'
assert load(candidate/'visual-review.json')['accepted']['stageClosure'] is False
assert sha(candidate/'chroma_denoise.py')==sha(ROOT/'worker/studio_worker/chroma_denoise.py')
index['counts']['colorDenoiseQuality']={'developmentRaws':2,'cameraModels':2,'nativeRegions':5,'syntheticComparisons':1,'report':rel(candidate/'report.json'),'review':rec(candidate/'visual-review.json'),'independentAcceptance':False,'stageClosure':False}
embedded=[]
with zipfile.ZipFile(ROOT/selected['jar']) as z:
    for name in sorted(n for n in z.namelist() if n.startswith('BOOT-INF/classes/static/') and not n.endswith('/')):
        h=hashlib.sha256(z.read(name)).hexdigest()
        frozen=paths[0].parent/'source/backend/src/main/resources/static'/name.split('BOOT-INF/classes/static/',1)[1]
        assert sha(frozen)==h
        embedded.append({'entry':name,'sha256':h})
index['currentBuild']={**build['webJar'],'selected':rec(ROOT/selected['jar'])}
index['sourceCorrespondence']={'verifiedAt':datetime.now(timezone.utc).isoformat(),'frontendAndBackendMatchFinalBuild':True,'isolatedStaticResourcesVerifiedInSnapshot':True,'embeddedStatic':embedded,'workerMatchesFinalBrowserReceipts':True,'workerFullSuiteRerun':True,'workerTestSourceHashesRecordedAfterRun':False,'workerTestHashTiming':{'currentFullSuite':'recorded-before-run-and-rechecked-after-run'},'currentWorkerReport':rec(paths[1]),'currentChromaBrowserReport':rec(paths[2])}
index['date']='2026-12-01';index['status']='verified-increment-stages-open'
index['chromaRound']={'previousIndex':rec(run/'before-index.json'),'reports':[rec(p) for p in paths],'preservedOldReportsAndArtifacts':True,'desktopStarted':False,'concurrency':1,'qualityStageClosed':False}
# Retain historical limitations inside the saved previous index; current wording is explicit.
index['limitations']=['Stage 2 and 3 remain open; stage 4 not started.','Only colour noise is addressed; luminance noise, severe compression and broad RAW/portrait quality remain open.','Two tuned development RAWs, not an independent held-out set or human acceptance.','Current frontend, backend and full Worker suites rerun; current live workflows cover chroma RAW, shared UI and web launcher.','Older portrait, batch, mask and culling browser receipts retain their original build and Worker hashes; no rerun is implied.','Small-input detector padding is regression tested; no new broad face-detection accuracy study.','Output is ICC-tagged sRGB 8-bit; no wide-gamut, 16-bit or display-calibration acceptance.','UI checks cover subsets only, not screen-reader or ordinary-user acceptance.','No desktop application started or desktop package delivered.']
assert index['stage2']==index['stage3']=='open' and index['stage4']=='not-started'
for family in ['reports','artifacts','protected']:index[family].sort(key=lambda x:x['path'])
index_path.write_text(json.dumps(index,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
receipt={'status':'indexed-awaiting-independent-audit','indexSha256':sha(index_path),'previousIndex':rec(run/'before-index.json'),'counts':{k:len(index[k]) for k in ['reports','artifacts','files','protected']}}
(run/'report.json').write_text(json.dumps(receipt,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
print(json.dumps({'receipt':rel(run/'report.json'),**receipt}))
