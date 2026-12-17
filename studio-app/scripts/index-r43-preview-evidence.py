"""Append native-preview optimization evidence, preserving all immutable receipts."""
from pathlib import Path
from datetime import datetime,timezone
import hashlib,json,sys,uuid
ROOT=Path(__file__).resolve().parents[1]
def load(p):return json.loads(p.read_text('utf8'))
def rel(p):return p.relative_to(ROOT).as_posix()
def sha(p):
    assert p.is_file() and not p.is_symlink() and p.name.lower()!='contact.jpg',p
    h=hashlib.sha256()
    with p.open('rb') as f:
        for b in iter(lambda:f.read(1024*1024),b''):h.update(b)
    return h.hexdigest()
def rec(p):return {'path':rel(p),'sha256':sha(p)}
assert len(sys.argv)==5,'benchmark, full Worker, chroma browser, resource reports required'
paths=[(ROOT/x).resolve() for x in sys.argv[1:]];benchmark,worker,live,resources=map(load,paths)
assert all(p.is_relative_to(ROOT/'.run') for p in paths)
for r in [benchmark,worker,live,resources]:
    assert r['status']=='passed' and all(r['protectedUnchanged'].values())
assert resources['sourcesUnchanged'] and resources['memoryScope']=='sampled child-process tree RSS'
assert len(resources['comparisons'])==2 and all(x['pixelsEqual'] for x in resources['comparisons'])
assert all(100*1024**2 < x['sampledPeakRssBytes'] < 2*1024**3 for x in resources['records'])
assert benchmark['sourcesUnchanged'] and worker['sourcesUnchanged'] and live['workerSourcesUnchanged']
assert len(benchmark['comparisons'])==10 and all(x['pixelsEqual'] for x in benchmark['comparisons'])
assert len(live['checks'])==7 and all(x['passed'] for x in live['checks']) and not live['pageErrors']
assert worker['totals']['failures']==worker['totals']['errors']==worker['totals']['skipped']==0
for r,field in [(benchmark,'sources'),(worker,'sourceHashes'),(live,'workerSources'),(resources,'sources')]:
    for n,h in r[field].items():assert sha(ROOT/n)==h,n
index_path=ROOT/'verification/R43-EVIDENCE.json';old_bytes=index_path.read_bytes();index=json.loads(old_bytes)
assert 'previewPerformanceRound' not in index,'Round already indexed'
for family in ['reports','artifacts','protected']:
    for x in index[family]:assert sha(ROOT/x['path'])==x['sha256'],x['path']
run=ROOT/'.run'/('r43-preview-index-'+str(uuid.uuid4()));run.mkdir();(run/'before-index.json').write_bytes(old_bytes)
(run/'indexer.py').write_bytes(Path(__file__).read_bytes())
for x in index['reports']:
    if x.get('role')=='final':x.update(role='retained-previous-round',rerun=False)
def add(p,family,role=None):
    item=rec(p)
    if family=='reports':item.update(role=role,status=load(p).get('status','recorded'))
    old=next((x for x in index[family] if x['path']==item['path']),None)
    if old:assert old['sha256']==item['sha256'],item['path']
    else:index[family].append(item)
for p in paths:add(p,'reports','final')
prefixes=['r43-preview-profile-','r43-preview-benchmark-','r43-preview-docs-before-','r43-chroma-fast-targeted-','r43-worker-performance-','r43-chroma-live-']
for d in sorted((ROOT/'.run').iterdir()):
    if not d.is_dir() or not (any(d.name.startswith(x) for x in prefixes) or d in [p.parent for p in paths]):continue
    for p in sorted(d.rglob('*')):
        if not p.is_file() or '__pycache__' in p.parts or 'temp' in p.relative_to(d).parts or 'mpl' in p.relative_to(d).parts:continue
        # Snapshot originals and outputs are recorded through task specs and measurements;
        # keep API SQLite copies immutable but do not enumerate their managed blob trees.
        if 'data' in p.relative_to(d).parts:continue
        add(p,'artifacts')
        if p.name=='report.json':add(p,'reports','retained-diagnostic')
for p in [ROOT/'.run/r43-chroma-audit-04c7c397-abe6-4595-9885-81f474bc3a95/report.json',run/'before-index.json',run/'indexer.py']:
    add(p,'artifacts')
    if p.name=='report.json':add(p,'reports','previous-round-audit')
files=['worker/studio_worker/chroma_denoise.py','worker/tests/test_r43_chroma_replay.py','worker/tests/fixtures/r43-chroma-replay.json',
       'scripts/profile-r43-preview.py','scripts/verify-r43-preview-performance.py','scripts/verify-r43-worker-performance.py','scripts/index-r43-preview-evidence.py','scripts/audit-r43-preview-evidence.py','scripts/update-r43-preview-docs.py',
       'contracts/R43-PREVIEW-PERFORMANCE.md','contracts/R43-COLOR-DENOISE.md','README.md','verification/README.md','verification/R43-DELIVERY.md','verification/R43-UI-ACCEPTANCE.md','contracts/M2-M3-EXIT-AUDIT.md','contracts/NEXT-M2-M3-QUALITY-CLOSURE.md','../outputs/project-plan/05-验收与实施计划.md','../outputs/project-plan/07-阶段与交付进度.md']
current={x['path']:x for x in index['files']}
for n in files:current[n]={'path':n,'sha256':sha(ROOT/n)}
for n,x in current.items():assert sha(ROOT/n)==x['sha256'],n
index['files']=sorted(current.values(),key=lambda x:x['path'])
for v in index['counts'].values():
    if isinstance(v,dict) and 'rerun' in v:v['rerun']=False
index['counts']['worker']={**worker['totals'],'scope':'full-suite','rerun':True,'fullSuiteRerun':True,'report':rel(paths[1])}
index['counts']['chromaLive']={'checks':7,'rerun':True,'report':rel(paths[2]),'buildSha256':live['build']['jarSha256']}
index['counts']['previewPerformance']={'pairedSamples':2,'previewPairs':6,'fullPngPairs':4,'rerun':True,'report':rel(paths[0]),'stageClosure':False}
index['previewPerformanceRound']={'previousIndex':rec(run/'before-index.json'),'reports':[rec(p) for p in paths],
 'resourceReport':rec(paths[3]),'inheritedBuild':live['build'],'inheritedTests':['frontend','backend','uiStates','launcher'],'fullWorkerRerun':True,'browserChecksRerun':7,
 'benchmarkMemoryNotAccepted':'Initial benchmark measured the venv launcher RSS only; see measurement-scope.json. The separate resource rerun and live Worker process-tree guard are the resource evidence.',
 'preservedOldReportsAndArtifacts':True,'desktopStarted':False,'concurrency':1,'qualityStageClosed':False}
index['sourceCorrespondence'].update(workerMatchesFinalBrowserReceipts=True,workerFullSuiteRerun=True,currentWorkerReport=rec(paths[1]),currentChromaBrowserReport=rec(paths[2]),verifiedAt=datetime.now(timezone.utc).isoformat(),frontendAndBackendInheritedWithoutSourceChanges=True)
index['limitations']=[
 'Stage 2 and 3 remain open; stage 4 not started.',
 'Only opaque chroma processing overhead changed; full native pixels, output quality and optional recipe semantics remain identical on tested inputs.',
 'Timing medians use three alternating same-condition pairs per RAW, local machine only. Worker times exclude queue/network/display; the earlier 34.781 s single observation is not an optimization baseline.',
 'Initial benchmark launcher-only RSS is excluded from resource conclusions. The separate resource rerun samples the process tree, and live Worker reports use the production process-tree guard.',
 'Frontend/backend/build/shared UI/launcher results are inherited with unchanged relevant sources, not rerun this round. Full Worker and chroma browser flows rerun.',
 'Two tuned development RAWs are not independent image-quality or broad camera acceptance.',
 'Luminance noise, compression, complex hair/alpha, broad portrait/culling and complete accessibility/colour acceptance remain open.',
 'No desktop application started or desktop package delivered.'
]
assert index['stage2']==index['stage3']=='open' and index['stage4']=='not-started'
for family in ['reports','artifacts','protected']:index[family].sort(key=lambda x:x['path'])
index_path.write_text(json.dumps(index,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
r={'status':'indexed-awaiting-independent-audit','indexSha256':sha(index_path),'previousIndex':rec(run/'before-index.json'),'counts':{k:len(index[k]) for k in ['reports','artifacts','files','protected']}}
(run/'report.json').write_text(json.dumps(r,indent=2)+'\n',encoding='utf8');print(json.dumps({'receipt':rel(run/'report.json'),**r}))
