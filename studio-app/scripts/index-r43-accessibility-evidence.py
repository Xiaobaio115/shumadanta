"""Index the keyboard/focus increment; retain old immutable evidence and builds."""
from pathlib import Path
from datetime import datetime,timezone
import hashlib,json,uuid,zipfile
ROOT=Path(__file__).resolve().parents[1]
BUILD='.run/r43-reliability-6f9509f0-611d-4cfc-af58-caa561d652c6/report.json'
LIVE='.run/r43-accessibility-live-2803645a-2da3-44c7-acc8-9d3ac897f111/report.json'
EXPORT='.run/r43-accessibility-export-cec80c2f-5294-468a-8c82-df457838f8ea/report.json'
RUNTIME='.run/r43-runtime-cc0601ac-a2db-47ff-a1c7-3021f34ee41c/report.json'
DOCS='.run/r43-accessibility-docs-9f8b2c3e-1ce9-4914-9bfa-96744d2eb29a'
BASE='.run/r43-accessibility-source-9bc16216-34b6-4488-8529-2478f9e51523'
def load(p):return json.loads(p.read_text('utf8'))
def sha(p):
 assert p.is_file() and not p.is_symlink() and p.name.lower()!='contact.jpg',p
 with p.open('rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()
def rec(p):return {'path':p.relative_to(ROOT).as_posix(),'sha256':sha(p)}
index_path=ROOT/'verification/R43-EVIDENCE.json';before=index_path.read_bytes();index=json.loads(before)
assert 'accessibilityRound' not in index,'Round already indexed'
assert hashlib.sha256(before).hexdigest()=='5053ffc0da805aa2eeeb45bbf8fc359e025b578ea433cf2bd78278a4c753c459'
for family in ['reports','artifacts','protected']:
 for item in index[family]:assert sha(ROOT/item['path'])==item['sha256'],item['path']
build,live,export,runtime=[load(ROOT/p) for p in [BUILD,LIVE,EXPORT,RUNTIME]]
for r in [build,live,export,runtime]:assert r['status']=='passed'
run=ROOT/'.run'/('r43-accessibility-index-'+str(uuid.uuid4()));run.mkdir();(run/'before-index.json').write_bytes(before);(run/'indexer.py').write_bytes(Path(__file__).read_bytes())
for item in index['reports']:
 if item.get('role')=='final':item['role']='historical'
def add(p,family,role=None):
 item=rec(p)
 if family=='reports':item.update(role=role,status=load(p).get('status','recorded'))
 old=next((x for x in index[family] if x['path']==item['path']),None)
 if old:assert old['sha256']==item['sha256']
 else:index[family].append(item)
for name in [BUILD,LIVE,EXPORT,RUNTIME]:add(ROOT/name,'reports','final')
retained=[
 '.run/r43-reliability-37f68f81-7f90-45a0-b0e4-f1596f556c57/report.json',
 '.run/r43-accessibility-live-5aae8bd7-19df-4b02-8652-a104cd6a4a8d/report.json',
 '.run/r43-accessibility-export-79108969-7788-4fc3-ab7e-20b11dcf64c3/report.json',
 '.run/r43-accessibility-export-51289e02-85dc-431b-af61-03756a2e647a/report.json',
 '.run/r43-runtime-4eb016d3-623e-464e-af32-9b6babd7514e/report.json',
 '.run/r43-jpeg-audit-61451c76-1f2d-42e2-8304-f0d11be272d0/report.json']
for name in retained:add(ROOT/name,'reports','retained-attempt-or-previous-audit')
for name in [BUILD,LIVE,EXPORT,RUNTIME]+retained:
 for p in sorted((ROOT/name).parent.iterdir()):
  if p.is_file():add(p,'artifacts')
for directory in [ROOT/DOCS,ROOT/BASE]:
 for p in sorted(directory.rglob('*')):
  if p.is_file():add(p,'artifacts')
for p in [run/'before-index.json',run/'indexer.py']:add(p,'artifacts')
selected=load(ROOT/'releases/current-web-build.json')
assert selected['sha256']==build['webJar']['sha256']==live['build']['jarSha256']==export['build']['jarSha256']
for name in [selected['jar'],build['webJar']['path']]:add(ROOT/name,'artifacts')
changed=list(load(ROOT/BASE/'before.json')['files'])+[
 'frontend/src/domain/keyboard-navigation.ts','frontend/src/domain/focus-navigation.ts','frontend/src/components/KeyboardHelp.vue','frontend/tests/keyboard-navigation.test.ts',
 'scripts/verify-r43-accessibility-live.mjs','scripts/verify-r43-accessibility-export.mjs','scripts/index-r43-accessibility-evidence.py','scripts/audit-r43-accessibility-evidence.py',
 'contracts/R43-KEYBOARD-ACCESSIBILITY.md','README.md','verification/README.md','verification/R43-DELIVERY.md','verification/R43-UI-ACCEPTANCE.md',
 'contracts/M2-M3-EXIT-AUDIT.md','contracts/NEXT-M2-M3-QUALITY-CLOSURE.md','../outputs/project-plan/05-验收与实施计划.md','../outputs/project-plan/07-阶段与交付进度.md','releases/current-web-build.json']
files={x['path']:x for x in index['files']}
for name in changed:files[name]={'path':name,'sha256':sha(ROOT/name)}
for name,item in files.items():assert sha(ROOT/name)==item['sha256'],name
index['files']=sorted(files.values(),key=lambda x:x['path'])
for value in index['counts'].values():
 if isinstance(value,dict):
  if 'rerun' in value:value['rerun']=False
  if 'fullSuiteRerun' in value:value['fullSuiteRerun']=False
front=load(ROOT/build['runDir']/'frontend-tests.json')
assert front['numPassedTests']==front['numTotalTests']==1662 and len(front['testResults'])==72
index['counts']['frontend']={'passed':1662,'total':1662,'files':72,'rerun':True,'report':BUILD}
index['counts']['backend'].update(rerun=False,evidence=build['backendTestEvidence'])
index['counts']['accessibilityUI']={'checks':len(live['checks']),'rerun':True,'report':LIVE,'includesSharedUIStates':9,'newKeyboardGroups':8}
index['counts']['accessibilityExport']={'checks':len(export['checks']),'rerun':True,'report':EXPORT,'visibleChangedPixels':367580,'alphaChangedPixels':0,'restartChangedPixels':0}
index['counts']['launcher']=len(runtime['checks']);index['counts']['uiStates']=9
prior_build=index['currentBuild'];index['currentBuild']={**build['webJar'],'selected':{'path':selected['jar'],'sha256':selected['sha256']}}
embedded=[]
with zipfile.ZipFile(ROOT/selected['jar']) as z:
 for name in sorted(z.namelist()):
  if name.startswith('BOOT-INF/classes/static/') and not name.endswith('/'):
   digest=hashlib.sha256(z.read(name)).hexdigest();snapshot=ROOT/build['runDir']/'source/backend/src/main/resources'/name.removeprefix('BOOT-INF/classes/')
   assert sha(snapshot)==digest;embedded.append({'entry':name,'sha256':digest})
prior_correspondence=index['sourceCorrespondence']
index['sourceCorrespondence']={'verifiedAt':datetime.now(timezone.utc).isoformat(),'frontendAndBackendMatchFinalBuild':True,'isolatedStaticResourcesVerifiedInSnapshot':True,'embeddedStatic':embedded,'workerMatchesFinalBrowserReceipts':True,'workerFullSuiteRerun':False,'currentWorkerReport':prior_correspondence['currentWorkerReport'],'backendTestsInheritedExactInputs':True,'frontendRegressionRerun':True,'frontendTestHashTiming':'test-file hashes below recorded after run; build receipt freezes production src/public before run'}
test_hashes={p.relative_to(ROOT).as_posix():sha(p) for p in sorted((ROOT/'frontend/tests').rglob('*')) if p.is_file()}
index['accessibilityRound']={'previousIndex':rec(run/'before-index.json'),'reports':[rec(ROOT/p) for p in [BUILD,LIVE,EXPORT,RUNTIME]],'reportRoles':['fresh-web-build','keyboard-and-shared-ui','save-export-restart','web-launcher'],'sourceBefore':rec(ROOT/BASE/'before.json'),'docSnapshot':rec(ROOT/DOCS/'before.json'),'visualObservation':rec(ROOT/DOCS/'visual-observation.json'),'previousBuild':prior_build,'previousSourceCorrespondence':prior_correspondence,'testHashesAfterRun':test_hashes,'concurrency':1,'independentHumanAcceptance':False,'qualityStageClosed':False,'retainedAttempts':[rec(ROOT/p) for p in retained]}
index['limitations']=[
 'Stage 2 and 3 remain open; stage 4 has not started. This increment closes keyboard navigation and focus restoration subcases only.',
 'Generated 1200x800 transparent geometry checks UI, saved recipe, PNG alpha and restart consistency; no portrait, RAW or selection quality claim.',
 'Frontend 1662 tests rerun. Backend1253 inherited with exact source/test/migration/POM match; Worker2424 inherited unchanged. Neither full suite rerun in this round.',
 'Live17 includes9 shared UI groups plus8 keyboard groups. Export6 and launcher9 are fresh. Older workflow evidence remains bound to its original build/source.',
 'Headless assertions and agent screenshot observations are not independent human or screen-reader acceptance. Full readout order, system font scaling and all tools/error/DPR combinations remain open.',
 'Broad natural portraits and occlusion, hair/transparency/nonhuman subjects, real high ISO/compression/camera coverage, independent culling, reliability/security/colour acceptance remain open.',
 'JPEG candidates remain unpromoted experiments. No image algorithms, models or default parameters changed in this increment.',
 'No desktop app or visible browser started; services stopped. Official data, build directories and historical evidence preserved.'
]
assert index['stage2']==index['stage3']=='open' and index['stage4']=='not-started'
for family in ['reports','artifacts','protected']:index[family].sort(key=lambda x:x['path'])
index_path.write_text(json.dumps(index,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
receipt={'status':'indexed-awaiting-independent-audit','indexSha256':sha(index_path),'previousIndex':rec(run/'before-index.json'),'counts':{f:len(index[f]) for f in ['reports','artifacts','files','protected']}}
(run/'report.json').write_text(json.dumps(receipt,indent=2)+'\n',encoding='utf8');print(json.dumps({'report':(run/'report.json').relative_to(ROOT).as_posix(),**receipt}))
