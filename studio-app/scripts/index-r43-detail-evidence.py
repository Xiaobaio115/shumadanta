"""Append baseline records while keeping old bytes and the production build unchanged."""
from pathlib import Path
from datetime import datetime,timezone
import hashlib,json,sys,uuid
ROOT=Path(__file__).resolve().parents[1]
def load(p):return json.loads(p.read_text('utf8'))
def sha(p):
    assert p.is_file() and not p.is_symlink() and p.name.lower()!='contact.jpg',p
    with p.open('rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()
def rec(p):return {'path':p.relative_to(ROOT).as_posix(),'sha256':sha(p)}
assert len(sys.argv)==8,'eligibility, preparation, baseline, review-build, review-check, agent-observation, metric-test receipts'
paths=[(ROOT/n).resolve() for n in sys.argv[1:]]
eligibility,prep,baseline,page,ui,obs,metric=map(load,paths)
assert eligibility['status']=='passed' and prep['status']=='prepared-awaiting-safety-review'
assert baseline['status']=='baseline-computed-awaiting-review' and baseline['technicalChecksPassed']
assert page['status']=='built-awaiting-headless-check' and ui['status']=='passed' and metric['status']=='passed'
assert obs['independentHumanAcceptance'] is False and obs['stageClosure'] is False
for r in [prep,baseline]:
    assert r['sourcesUnchanged'] and all(r['protectedUnchanged'].values())
    for n,h in r['sourceHashes'].items():assert sha(ROOT/n)==h
assert len(ui['checks'])==7 and all(c['passed'] for c in ui['checks']) and not ui['pageErrors'] and not ui['externalRequests']
index_path=ROOT/'verification/R43-EVIDENCE.json';before=index_path.read_bytes();index=json.loads(before)
assert 'detailHoldoutRound' not in index,'Already indexed; create a new round instead of overwriting evidence'
for family in ['reports','artifacts','protected']:
    for x in index[family]:assert sha(ROOT/x['path'])==x['sha256'],x['path']
run=ROOT/'.run'/('r43-detail-index-'+str(uuid.uuid4()));run.mkdir();(run/'before-index.json').write_bytes(before);(run/'indexer.py').write_bytes(Path(__file__).read_bytes())
def add(p,family,role=None):
    record=rec(p)
    if family=='reports':record.update(role=role,status=load(p).get('status','recorded'))
    old=next((x for x in index[family] if x['path']==record['path']),None)
    if old:assert old['sha256']==record['sha256']
    else:index[family].append(record)
for p,role in zip(paths,['eligibility-and-rejection','frozen-preparation','detail-quality-baseline','review-page-build','review-page-automation','agent-observation-not-human','metric-test']):add(p,'reports',role)
for d in sorted((ROOT/'.run').iterdir()):
    if not d.is_dir() or not d.name.startswith('r43-detail-') or d==run:continue
    for p in sorted(d.rglob('*')):
        if not p.is_file() or '__pycache__' in p.parts:continue
        # Browser temp profiles are ephemeral. Keep only the direct fixtures,
        # screenshots, scripts and report from this isolated UI-check run.
        if d.name.startswith('r43-detail-review-check-') and p.parent!=d:continue
        add(p,'artifacts')
        if p.name=='report.json':add(p,'reports','retained-detail-diagnostic')
for p in [run/'before-index.json',run/'indexer.py',ROOT/'.run/r43-preview-audit-35d73e21-61d8-493d-920d-1ef1312466d7/report.json']:
    add(p,'artifacts')
    if p.name=='report.json':add(p,'reports','previous-round-audit')
files=['scripts/fetch-r43-detail-holdout.py','scripts/detail_quality_metrics.py','scripts/test_detail_quality_metrics.py','scripts/prepare-r43-detail-scope.py','scripts/verify-r43-detail-holdout.py','scripts/build-r43-detail-review.py','scripts/verify-r43-detail-review.mjs','scripts/update-r43-detail-docs.py','scripts/index-r43-detail-evidence.py','scripts/audit-r43-detail-evidence.py',
'contracts/R43-DETAIL-HOLDOUT-v1.json','contracts/R43-DETAIL-HOLDOUT-v2.json','contracts/R43-DETAIL-HOLDOUT-v3.json','contracts/R43-DETAIL-QUALITY-BASELINE.md',
'README.md','verification/README.md','verification/R43-DELIVERY.md','verification/R43-UI-ACCEPTANCE.md','contracts/M2-M3-EXIT-AUDIT.md','contracts/NEXT-M2-M3-QUALITY-CLOSURE.md','../outputs/project-plan/05-验收与实施计划.md','../outputs/project-plan/07-阶段与交付进度.md']
current={x['path']:x for x in index['files']}
for n in files:current[n]={'path':n,'sha256':sha(ROOT/n)}
for n,x in current.items():assert sha(ROOT/n)==x['sha256'],n
index['files']=sorted(current.values(),key=lambda x:x['path'])
for v in index['counts'].values():
    if isinstance(v,dict):
        if 'rerun' in v:v['rerun']=False
        if 'fullSuiteRerun' in v:v['fullSuiteRerun']=False
index['counts']['detailHoldout']={'positiveSamples':len(baseline['samples']),'negativeSamples':1,'fixedRegionCells':page['comparisonCells'],'metricTests':16,'reviewUIChecks':7,'rerun':True,'productionBrowserRerun':False,'productionFullSuitesRerun':False,'report':rec(paths[2])['path'],'controlledSignals':baseline['controlledSignalCells'],'stageClosure':False}
index['detailHoldoutRound']={'previousIndex':rec(run/'before-index.json'),'reports':[rec(p) for p in paths],'reportRoles':['eligibility','preparation','baseline','reviewPage','reviewUICheck','agentObservation','metricTest'],'protocol':rec(ROOT/'contracts/R43-DETAIL-HOLDOUT-v3.json'),'inheritedBuild':index['currentBuild'],'productionSourceUnchanged':True,'inheritedTests':['frontend','backend','worker','chromaLive','uiStates','launcher'],'desktopStarted':False,'concurrency':1,'qualityStageClosed':False,'sourceConsumption':'Panasonic becomes disclosed baseline after this evaluation; do not call it unseen for future tuning.'}
index['sourceCorrespondence'].update(workerFullSuiteRerun=False,verifiedAt=datetime.now(timezone.utc).isoformat(),productionSourcesUnchangedForDetailBaseline=True)
index['limitations']=[
'Stage 2 and 3 remain open; stage 4 not started. No production feature/default/parameter/build changes in this round.',
'One Panasonic RAW positive baseline only. Sony has 32,947,264 usable pixels and was correctly rejected under unchanged 25MP limit; it contributes no high-ISO quality conclusion.',
'Panasonic optional Pillow EXIF parser cannot read RW2 header; camera model and ISO unverified. Production RAW dimensions/orientation/ingest/exports passed.',
'Synthetic noise/compression use a RAW-derived sRGB8 reference that itself contains sensor noise. Numerical gates alone are not perceptual acceptance; per-cell failures retained.',
'Native exports call production execute_task; controlled degradation is an isolated full-frame operator diagnostic, not a fresh product browser test.',
'Automated review-page fixtures and agent observations are not independent human acceptance. Independent review remains pending.',
'All production full suites and product browser/build results are inherited, not rerun this round. New metric 16 and offline review UI 7 are separate checks.',
'Broad portraits/occlusion, complex hair/transparency, high-ISO/camera/strong compression, independent culling and full accessibility/reliability/security/colour acceptance remain open.',
'No desktop application started or packaged.'
]
assert index['stage2']==index['stage3']=='open' and index['stage4']=='not-started'
for family in ['reports','artifacts','protected']:index[family].sort(key=lambda x:x['path'])
index_path.write_text(json.dumps(index,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
receipt={'status':'indexed-awaiting-independent-audit','indexSha256':sha(index_path),'previousIndex':rec(run/'before-index.json'),'counts':{k:len(index[k]) for k in ['reports','artifacts','files','protected']}}
(run/'report.json').write_text(json.dumps(receipt,indent=2)+'\n',encoding='utf8');print(json.dumps({'receipt':rec(run/'report.json')['path'],**receipt}))
