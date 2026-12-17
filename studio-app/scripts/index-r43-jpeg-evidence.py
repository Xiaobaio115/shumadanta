"""Append JPEG experiment evidence, preserving prior reports and production build."""
from pathlib import Path
from datetime import datetime,timezone
import hashlib,json,sys,uuid
ROOT=Path(__file__).resolve().parents[1]
def load(p):return json.loads(p.read_text('utf8'))
def sha(p):
 assert p.is_file() and not p.is_symlink() and p.name.lower()!='contact.jpg',p
 with p.open('rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()
def rec(p):return {'path':p.relative_to(ROOT).as_posix(),'sha256':sha(p)}
assert len(sys.argv)==6
paths=[(ROOT/p).resolve() for p in sys.argv[1:]]
experiment,tests,page,ui,obs=map(load,paths)
assert experiment['status']=='evaluated' and tests['status']==ui['status']=='passed'
assert experiment['sourceUnchanged'] and all(experiment['protectedUnchanged'].values()) and experiment['protectedFilesUnchanged']
assert not obs['independentHumanAcceptance'] and not obs['stageClosure']
index_path=ROOT/'verification/R43-EVIDENCE.json';before=index_path.read_bytes();index=json.loads(before)
assert 'jpegRepairRound' not in index,'Already indexed; use a new round'
for family in ['reports','artifacts','protected']:
 for item in index[family]:assert sha(ROOT/item['path'])==item['sha256'],item['path']
assert sha(ROOT/experiment['previousIndex']['path'])==hashlib.sha256(before).hexdigest()
run=ROOT/'.run'/('r43-jpeg-index-'+str(uuid.uuid4()));run.mkdir();(run/'before-index.json').write_bytes(before);(run/'indexer.py').write_bytes(Path(__file__).read_bytes())
def add(p,family,role=None):
 item=rec(p)
 if family=='reports':item.update(role=role,status=load(p).get('status','recorded'))
 old=next((x for x in index[family] if x['path']==item['path']),None)
 if old:assert old['sha256']==item['sha256']
 else:index[family].append(item)
roles=['jpeg-development-experiment','candidate-unit-tests','comparison-page','comparison-page-headless','agent-observation-not-human']
for p,role in zip(paths,roles):add(p,'reports',role)
for d in sorted((ROOT/'.run').iterdir()):
 if not d.is_dir() or not d.name.startswith('r43-jpeg-') or d==run:continue
 for p in sorted(d.rglob('*')):
  if not p.is_file() or '__pycache__' in p.parts:continue
  if d.name.startswith('r43-jpeg-review-check-') and p.parent!=d:continue
  add(p,'artifacts')
  if p.name=='report.json':add(p,'reports','retained-jpeg-experiment')
for p in [run/'before-index.json',run/'indexer.py',ROOT/'.run/r43-detail-audit-6b686977-6d65-484a-9e32-058323aedf11/report.json']:
 add(p,'artifacts')
 if p.name=='report.json':add(p,'reports','previous-round-audit')
files=['scripts/jpeg_repair_candidates.py','scripts/test_jpeg_repair_candidates.py','scripts/verify-r43-jpeg-experiment.py','scripts/build-r43-jpeg-review.py','scripts/verify-r43-jpeg-review.mjs','scripts/update-r43-jpeg-docs.py','scripts/index-r43-jpeg-evidence.py','scripts/audit-r43-jpeg-evidence.py','contracts/R43-JPEG-REPAIR-EXPERIMENT-v1.json','contracts/R43-JPEG-REPAIR-RESULTS.md','README.md','verification/README.md','verification/R43-DELIVERY.md','verification/R43-UI-ACCEPTANCE.md','contracts/M2-M3-EXIT-AUDIT.md','contracts/NEXT-M2-M3-QUALITY-CLOSURE.md','../outputs/project-plan/05-验收与实施计划.md','../outputs/project-plan/07-阶段与交付进度.md']
current={x['path']:x for x in index['files']}
for name in files:current[name]={'path':name,'sha256':sha(ROOT/name)}
for name,item in current.items():assert sha(ROOT/name)==item['sha256'],name
index['files']=sorted(current.values(),key=lambda x:x['path'])
for value in index['counts'].values():
 if isinstance(value,dict):
  if 'rerun' in value:value['rerun']=False
  if 'fullSuiteRerun' in value:value['fullSuiteRerun']=False
index['counts']['jpegRepair']={'candidateVariants':4,'scenes':len(experiment['scenes']),'fullFrameComputations':sum(len(c['variants']) for s in experiment['scenes'] for c in s['cases']),'fixedRegionSheets':page['comparisonCells'],'candidateTests':tests['testCount'],'reviewUIChecks':len(ui['checks']),'allGatePassingCandidates':sum(c['allNumericGatesPassed'] for c in experiment['candidateDecisions']),'rerun':True,'productionIntegrated':False,'productionFullSuitesRerun':False,'productionBrowserRerun':False,'stageClosure':False}
index['jpegRepairRound']={'previousIndex':rec(run/'before-index.json'),'reports':[rec(p) for p in paths],'reportRoles':roles,'protocol':rec(ROOT/'contracts/R43-JPEG-REPAIR-EXPERIMENT-v1.json'),'inheritedBuild':index['currentBuild'],'productionSourceUnchanged':True,'concurrency':1,'qualityStageClosed':False,'sourceScope':'Disclosed Panasonic development sample and synthetic controls. No new held-out sample or high-ISO evidence.'}
index['sourceCorrespondence'].update(workerFullSuiteRerun=False,verifiedAt=datetime.now(timezone.utc).isoformat(),productionSourcesUnchangedForJpegExperiment=True)
index['limitations']=[
 'Stage 2 and 3 remain open; stage 4 not started. Four JPEG repair candidates remain isolated experiments, not product features.',
 'One disclosed Panasonic development photo and five synthetic controls; no new unseen cohort, genuine high-ISO sample or camera coverage.',
 'Full-frame and per-region JPEG error improvements must not hide native-image or low-contrast texture losses. All candidate failures remain visible.',
 'Agent visual observations, numerical gates and offline UI automation are not independent human quality acceptance.',
 'No production sources/defaults/builds changed. Frontend, Java, Worker and production browser checks are inherited, not rerun. New 9 unit tests and review-page checks cover isolated tools only.',
 'CPU/RSS measurements cover individual local computation processes and exclude the controller; no production service throughput claim.',
 'Broad portraits/occlusion, complex hair/transparency, real high-ISO/camera/strong compression, independent culling and full accessibility/reliability/security/colour acceptance remain open.',
 'No desktop app or visible browser was started. No dependency installation or goal mode was used.'
]
assert index['stage2']==index['stage3']=='open' and index['stage4']=='not-started'
for family in ['reports','artifacts','protected']:index[family].sort(key=lambda x:x['path'])
index_path.write_text(json.dumps(index,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
receipt={'status':'indexed-awaiting-independent-audit','indexSha256':sha(index_path),'previousIndex':rec(run/'before-index.json'),'counts':{key:len(index[key]) for key in ['reports','artifacts','files','protected']}}
(run/'report.json').write_text(json.dumps(receipt,indent=2)+'\n',encoding='utf8');print(json.dumps({'receipt':rec(run/'report.json')['path'],**receipt}))
