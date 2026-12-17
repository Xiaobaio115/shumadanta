"""Freeze R35 without replacing any prior archive or acceptance evidence."""
from pathlib import Path, PurePosixPath
import hashlib,json,zipfile,re,sys,xml.etree.ElementTree as ET
from datetime import datetime,timezone
APP=Path(__file__).resolve().parents[1];PROJECT=APP.parent
sha=lambda b:hashlib.sha256(b).hexdigest()
def digest(p):
 with p.open('rb') as stream:return hashlib.file_digest(stream,'sha256').hexdigest()
READ_HASHES={}
def local_path(p):
 # Evidence paths must be workspace-relative, canonical and free of links/junctions.
 assert isinstance(p,str) and p and '\\' not in p and ':' not in p,p
 relative=PurePosixPath(p)
 assert not relative.is_absolute() and '..' not in relative.parts and relative.as_posix()==p,p
 current=APP
 for part in relative.parts:
  current=current/part
  assert not current.is_symlink() and not current.is_junction(),'Linked evidence path: '+p
 assert current.resolve().is_relative_to(APP.resolve()),p
 return current

def bind(p,h):
 assert re.fullmatch(r'[0-9a-f]{64}',h),'Invalid SHA256: '+p
 assert p not in READ_HASHES or READ_HASHES[p]==h,'Evidence changed while reading: '+p
 READ_HASHES[p]=h

def bind_file(p,expected=None):
 actual=digest(local_path(p))
 assert expected is None or actual==expected,'Evidence hash mismatch: '+p
 bind(p,actual)
 return actual

def read(p):
 raw=local_path(p).read_bytes();bind(p,sha(raw))
 return json.loads(raw.decode('utf-8-sig'))

def fingerprint(folder,python_only=False):
 root=local_path(folder);assert root.is_dir(),'Missing runtime directory: '+folder
 result={}
 for p in sorted(root.rglob('*')):
  assert not p.is_symlink() and not p.is_junction(),'Linked runtime path: '+str(p)
  if p.is_file() and (not python_only or p.name.endswith('.py')):
   result[p.relative_to(root).as_posix()]=digest(p)
 assert result,'Empty runtime directory: '+folder
 return result
SOURCE_FOLDERS=('frontend/src','frontend/tests','backend/src','worker/studio_worker','worker/tests','worker/models')
SOURCE_FILES=('frontend/package.json','frontend/package-lock.json','backend/pom.xml','scripts/build.mjs')
def source_inventory():
 return {p.relative_to(APP).as_posix() for folder in SOURCE_FOLDERS for p in (APP/folder).rglob('*')
         if p.is_file() and '__pycache__' not in str(p) and p.suffix!='.pyc'} | set(SOURCE_FILES)
WEB_SHOTS={'professional-empty.png','professional-painted.png','professional-real.png',
           'professional-narrow.png','easy-shared-result.png','guard-rejected.png'}
WEB_CROPS={f'{mode}-{detail}-native.png' for mode in ('real','synthetic') for detail in ('teeth','eyes','blush')}
def web_image(p,expected=None):
 # Only the explicitly reviewed R35 evidence directory; never collect old sample images.
 relative=Path(p)
 assert relative.as_posix()==p and relative.parent.as_posix()=='verification/r35-web',p
 assert relative.name in WEB_SHOTS | WEB_CROPS,p
 raw=(APP/relative).read_bytes()
 if expected is not None:assert sha(raw)==expected,p
 bind(p,sha(raw))
 return raw
def verify_hashes(d):
 assert isinstance(d,dict),'Expected path/SHA256 map'
 for p,h in d.items():
  assert isinstance(h,str) and re.fullmatch(r'[0-9a-f]{64}',h),'Invalid SHA256: '+p
  assert digest(local_path(p))==h,'Hash mismatch: '+p

def verify_test_provenance(tests,inherited):
 assert tests['frontend']['failed']==0,'Frontend failures in test record'
 for suite in ('java','worker'):
  assert all(tests[suite][key]==0 for key in ('failures','errors','skipped')),'Non-passing '+suite+' record'
 assert tests['worker']['notRerunThisIncrement'] is True
 front=read('verification/r35-frontend-tests.json')
 assert front['success'] is True and front['numTotalTests']==front['numPassedTests']==1051
 assert all(front[key]==0 for key in ('numFailedTests','numPendingTests','numTodoTests'))
 browser=read('verification/r35-browser-results.json')['stats']
 assert browser['expected']==8 and all(browser[key]==0 for key in ('unexpected','skipped','flaky'))
 java_paths={p for p in tests['evidenceHashes'] if p.startswith('verification/r35-java-tests/')}
 actual_java={p.relative_to(APP).as_posix() for p in (APP/'verification/r35-java-tests').glob('TEST-*.xml')}
 assert java_paths==actual_java and java_paths,'Incomplete recorded Java XML inventory'
 counts={key:0 for key in ('tests','failures','errors','skipped')}
 for name in java_paths:
  suite=ET.fromstring(local_path(name).read_bytes())
  for key in counts:counts[key]+=int(suite.get(key,'0'))
 assert counts==tests['java'],'Java XML counts differ from test record'
 worker_xml='verification/r33-worker-tests.xml'
 assert tests['evidenceHashes'][worker_xml]==inherited['evidenceHashes'][worker_xml],'Inherited worker test evidence differs'
 assert all(tests['worker'][key]==inherited['worker'][key] for key in counts),'Inherited worker counts differ'
 raw=local_path('verification/r35-build.log').read_bytes()
 log=raw.decode('utf-16') if raw.startswith((b'\xff\xfe',b'\xfe\xff')) else raw.decode('utf-8-sig')
 assert all(marker in log for marker in ('BUILD SUCCESS','vue-tsc --noEmit','vite build')),'Incomplete build log'

WORKFLOW_DIR='verification/r35-workflow/'
WORKFLOW_SCRIPT='scripts/verify-r35-workflow.mjs'
WORKFLOW_SOURCES=('verification/r23-samples/nikon-d90.nef','assets/samples/astronaut.png','assets/samples/coffee.png')
WORKFLOW_RUNTIME_FILES={WORKFLOW_SCRIPT,'verification/r23-samples/manifest.json',
 'assets/samples/README.md','assets/samples/source-metadata.py','backend/target/studio-backend-0.1.0.jar',
 'frontend/dist/index.html','scripts/start.mjs','scripts/dev.mjs','scripts/environment.mjs',
 'scripts/doctor.mjs','scripts/verify-r23-raw.py','scripts/verify-export-zip.py','worker/requirements.txt'}
WORKFLOW_CHECKS=(
 'A01 单张导入与坏 RAW 的明确失败（独立辅助项目）',
 'A01/A14 UI 非法、空文件、21图拒绝；20图含重复文件真实导入',
 'A02 真 RAW 全分辨率独立核对；普通 JPEG EXIF6 方向',
 'A04/A18 预设即时草稿、连续调色、切图隔离、最后精确预览身份',
 'A18 20图批量调色、保留每图source/构图、导出时统一保存',
 'A11/A12 队列无worker时编辑B；重启执行冻结A的20图导出',
 'A03 历史A→B→撤销A→C，保留分支并显式恢复B/C',
 'A13 20项隔离缺图故障：19成功可ZIP，仅重试失败项',
 'A03/A17 当前v3数据重启一致、双模式共用版本、最终像素一致')
WORKFLOW_COUNTS={'total':20,'raw':1,'builtinPng':2,'derivedJpeg':8,'derivedPng':8,
 'duplicatePng':1,'independentPhotographs':3}
WORKFLOW_LIMITATIONS=[
 'Bounded F01/F02 regression only; exact coverage/exclusions are in verification/r35-workflow/REVIEW.md.',
 '20 inputs contain only 3 independent source photographs, including 1 Nikon D90 RAW camera sample.',
 'RAW oracle shares LibRaw; it is not external color ground truth. EXIF6 checks dimensions, not independently rotated pixels.',
 'Restart checks explicitly reopen the webpage. The prior live-tab NONCE_REQUIRED failure remains known; automatic live-tab nonce recovery is not covered. The navigation change is a verifier change, not a product fix.',
 'No forced out-of-order preview/cancellation races, full job failure/cancellation matrix, v1 migration, full security acceptance, external-resource freeze, or portrait batch isolation claim.',
 'Current-v3 persistence, queued restart, one missing-source retry and basic-color batch are the bounded cases tested; M2/M3 quality exits remain open.',
 'Runtime equality and recorded source hashes are checked separately; they do not independently prove a reproducible build from those sources.',
 'Fixture license statements rely on existing local provenance; no new online license review.']

def verify_workflow_current(workflow,tests):
 runtime=workflow['isolation']['runtimeBefore']
 assert set(runtime)=={'files','worker','web'},'Incomplete workflow runtime fingerprint'
 assert set(runtime['files'])==WORKFLOW_RUNTIME_FILES,'Workflow runtime file inventory changed'
 verify_hashes(runtime['files'])
 assert runtime['worker']==fingerprint('worker/studio_worker',python_only=True),'Workflow worker .py inventory/content changed'
 assert runtime['web']==fingerprint('frontend/dist'),'Workflow full web inventory/content changed'
 expected_worker={p.removeprefix('worker/studio_worker/'):h for p,h in tests['sourceHashes'].items()
                  if p.startswith('worker/studio_worker/') and p.endswith('.py')}
 assert runtime['worker']==expected_worker,'Workflow worker differs from tested source inventory'
 assert runtime['files']['backend/target/studio-backend-0.1.0.jar']==tests['jarSha256'],'Workflow and tests ran different JARs'
 assert runtime['files']['frontend/dist/index.html']==runtime['web']['index.html'],'Workflow index fingerprint disagrees'


def verify_workflow(tests):
 result_path=WORKFLOW_DIR+'results.json'
 assert local_path(result_path).is_file(),'Required workflow results.json is missing; wait for the real completed run'
 workflow=read(result_path)
 assert workflow['status']=='passed','Workflow has not passed'
 checks=workflow['checks']
 assert isinstance(checks,list) and tuple(c['name'] for c in checks)==WORKFLOW_CHECKS,'Expected all nine distinct workflow groups in order'
 assert all(c.get('passed') is True and not c.get('error') for c in checks),'A workflow group did not pass'
 assert workflow['pageErrors']==[],'Workflow page errors remain'
 for key in ('error','launchError','cleanupError','browserCleanupError','serviceCleanupError','integrityErrors'):
  assert not workflow.get(key),'Unresolved workflow failure: '+key
 for key in ('productionDataUnchanged','sourcesUnchanged','runtimeUnchanged','generatedFixturesUnchanged'):
  assert workflow.get(key) is True,'Workflow integrity flag missing/false: '+key
 lifecycle=workflow['lifecycle']
 assert isinstance(lifecycle,list) and len(lifecycle)>=8 and len(lifecycle)%2==0,'Incomplete workflow service lifecycle'
 for started,stopped in zip(lifecycle[::2],lifecycle[1::2]):
  assert started['event']=='started' and stopped['event']=='stopped','Unpaired workflow lifecycle'
  assert stopped['remaining']==[] and stopped['port8080Free'] is True,'Workflow service cleanup incomplete'
  assert any(p['ProcessId']==stopped['launcherPid'] for p in started['processes']),'Stopped launcher is not the recorded owner'
  assert all(r['status'] in (0,128) and not r.get('error') for r in stopped['results']),'Workflow process termination failed'
 assert any(e.get('noWorker') is True for e in lifecycle[::2]),'No queued-without-worker lifecycle evidence'
 verify_workflow_current(workflow,tests)

 # A staging manifest is provenance, never proof that the live workflow passed.
 plan=read(WORKFLOW_DIR+'manifest.json');execution=read(WORKFLOW_DIR+'execution-input.json')
 assert execution['executionScript']==WORKFLOW_SCRIPT,'Wrong pre-run script identity'
 assert execution['executionSha256']==workflow['isolation']['runtimeBefore']['files'][WORKFLOW_SCRIPT],'Run differs from pre-run execution input'
 bind_file(WORKFLOW_SCRIPT,execution['executionSha256'])
 stamp=lambda text:datetime.fromisoformat(text.replace('Z','+00:00'))
 assert stamp(execution['recordedBeforeRun'])<=stamp(workflow['startedAt'])<=stamp(workflow['finishedAt']),'Execution input must precede a finished run'
 script_entries=[f for f in plan['files'] if f['targetPath']==WORKFLOW_SCRIPT]
 assert len(script_entries)==1 and script_entries[0]['patchSha256']==execution['stagedSha256'],'Staged/execution provenance differs'
 bind_file(script_entries[0]['stagedPath'],execution['stagedSha256'])
 for item in plan['artifacts']:bind_file(item['path'],item['sha256'])
 references={r['path']:r['sha256'] for r in plan['dependencyAndReferenceFiles']}
 assert len(references)==len(plan['dependencyAndReferenceFiles']),'Duplicate provenance references'
 assert {'scripts/verify-r23-raw.py','scripts/verify-export-zip.py','assets/samples/README.md','assets/samples/source-metadata.py'}<=set(references),'Missing oracle/license provenance'
 for name,h in references.items():bind_file(name,h)
 for name in ('scripts/verify-r23-raw.py','scripts/verify-export-zip.py'):
  assert references[name]==workflow['isolation']['runtimeBefore']['files'][name],'Oracle differs from executed version: '+name
 bind_file(WORKFLOW_DIR+'REVIEW.md')
 known_failures={}
 for stem in ('restart-navigation-failure','history-selector-failure'):
  name=WORKFLOW_DIR+stem+'.json'
  assert read(name)['status']=='failed','Prior failure must remain recorded as failure: '+name
  known_failures[name]=READ_HASHES[name]
  log=WORKFLOW_DIR+stem+'.log';known_failures[log]=bind_file(log)

 run=Path(workflow['runDir'])
 assert run.is_absolute(),'Expected absolute workflow run directory'
 run_relative=run.relative_to(APP).as_posix()
 assert PurePosixPath(run_relative).parent.as_posix()=='.run' and run.name.startswith('r35-workflow-'),'Unexpected workflow run directory'
 run=local_path(run_relative)
 assert read(run_relative+'/report.json')==workflow,'Published workflow result differs from original run report'
 assert workflow['inputCounts']==WORKFLOW_COUNTS,'Expected 20 inputs from exactly three independent photographs'
 sources=workflow['isolation']['sourceBefore']
 assert set(sources)==set(WORKFLOW_SOURCES) and len(set(sources.values()))==3,'Incomplete independent source evidence'
 fixtures={f['path']:f for f in plan['fixtures']}
 assert len(plan['fixtures'])==3 and set(fixtures)==set(WORKFLOW_SOURCES),'Fixture provenance is not the three allowed sources'
 for name,h in sources.items():
  assert fixtures[name]['sha256']==h,'Fixture/source provenance differs: '+name
  bind_file(name,h)
 raw_manifest=read('verification/r23-samples/manifest.json')
 raw_entries=[r for r in raw_manifest['samples'] if r.get('localPath')==WORKFLOW_SOURCES[0]]
 assert len(raw_entries)==1 and workflow['fixtures']['raw']==raw_entries[0],'RAW fixture metadata differs'
 raw=raw_entries[0]
 assert raw['status']=='downloaded' and raw['license']=='CC0 1.0' and raw['sha256']==raw['expectedSha256']==sources[WORKFLOW_SOURCES[0]],'RAW provenance mismatch'
 assert workflow['fixtures']['licenseEvidence']=='assets/samples/README.md'
 ordinary=workflow['fixtures']['ordinary']
 assert len(ordinary)==2 and {f['path'] for f in ordinary}==set(WORKFLOW_SOURCES[1:]),'Ordinary fixture metadata incomplete'
 for item in ordinary:
  assert item['license']==fixtures[item['path']]['license'] and item['author']==fixtures[item['path']]['attribution'],'Ordinary fixture provenance differs'
 inputs=workflow['inputs']
 expected_files=list(WORKFLOW_SOURCES)+[run_relative+'/fixtures/derived-%02d'%i+('.jpg' if i%2 else '.png') for i in range(16)]+[run_relative+'/fixtures/duplicate/coffee.png']
 assert len(inputs)==20 and [i['index'] for i in inputs]==list(range(20)) and [i['file'] for i in inputs]==expected_files,'Unexpected input composition or order'
 for item in inputs:bind_file(item['file'],item['sha256'])
 assert inputs[-1]['sha256']==sources[WORKFLOW_SOURCES[2]],'Duplicate input is not the original coffee content'
 details=[c['details'] for c in checks]
 assert details[1]['count']==20 and details[2]['cameraCount']==1 and details[4]['saved']==20
 assert details[3]['forcedOutOfOrderResponses'] is False and details[8]['databaseMigrationTested'] is False,'Workflow scope was widened without review'
 assert details[8]['persistedPhotos']==20 and details[8]['pixelsIdentical'] is True and details[8]['frozenBatchRecovered'] is True
 assert len(details[5]['queuedEvidence'])==20 and all(i['state']=='QUEUED' for i in details[5]['queuedEvidence'])
 assert details[5]['frozenPixelEqualsReferenceA'] is True and details[5]['currentBHasDifferentPixels'] is True
 assert details[7]['retainedSuccessfulJobs']==19
 archives=[(details[4]['archive'],20),(details[5]['archive'],20),(details[7]['partial'],19),(details[7]['complete'],20)]
 for archive,count in archives:
  name=archive['file']
  assert PurePosixPath(name).parent.as_posix()==run_relative and name.endswith('.zip'),'Export evidence outside the workflow run'
  assert len(archive['images'])==count,'Export image evidence count differs'
  bind_file(name,archive['sha256'])
 return workflow,{'resultPath':result_path,'resultSha256':READ_HASHES[result_path],
  'runReportPath':run_relative+'/report.json','runReportSha256':READ_HASHES[run_relative+'/report.json'],
  'executionInputPath':WORKFLOW_DIR+'execution-input.json','executionInputSha256':READ_HASHES[WORKFLOW_DIR+'execution-input.json'],
  'executionScriptSha256':execution['executionSha256'],'stagedScriptSha256':execution['stagedSha256'],
  'reviewPath':WORKFLOW_DIR+'REVIEW.md','reviewSha256':READ_HASHES[WORKFLOW_DIR+'REVIEW.md'],
  'fixtureManifestSha256':READ_HASHES[WORKFLOW_DIR+'manifest.json'],'checks':list(WORKFLOW_CHECKS),
  'inputCounts':workflow['inputCounts'],'sourceHashes':sources,'runtimeBefore':workflow['isolation']['runtimeBefore'],
  'knownFailedAttempts':known_failures,
  'oracleHashes':{p:references[p] for p in ('scripts/verify-r23-raw.py','scripts/verify-export-zip.py')},
  'externalExportHashes':{a['file']:a['sha256'] for a,_ in archives},
  'restartNavigation':'Explicit full webpage reopen; automatic live-tab nonce recovery not tested',
  'limitations':WORKFLOW_LIMITATIONS}

def main():
 if sys.flags.optimize:raise RuntimeError('Release validation requires assertions; do not use Python -O')
 base=read('verification/r34-package.json');old=Path(base['archive']);assert digest(old)==base['sha256']
 dest=APP/'releases/digitaltart-r35-local-web.zip';assert not dest.exists(),'Releases are immutable'
 assert not (APP/'verification/r35-package.json').exists(),'Package evidence is immutable'
 bind_file('scripts/package-r35-release.py')
 bind_file('verification/r35-package-gate-review.md')
 tests=read('verification/r35-tests-runtime.json');assert tests['status']=='passed'
 assert tests['frontend']['tests']==1051 and tests['java']['tests']==1163 and tests['worker']['tests']==2236
 assert tests['browserInteractions']=={'passed':8,'failed':0}
 assert tests['worker']['notRerunThisIncrement'] and tests['worker']['evidenceMode']=='inherited-identical-R33-source-models-tests'
 assert set(tests['sourceHashes'])==source_inventory(),'Source inventory changed after recording'
 inherited=read('verification/r33-tests-runtime.json');assert inherited['status']=='passed'
 assert {p:h for p,h in tests['sourceHashes'].items() if p.startswith('worker/')} == {p:h for p,h in inherited['sourceHashes'].items() if p.startswith('worker/')},'R33 worker inventory/content changed'
 required_evidence={'verification/r35-frontend-tests.json','verification/r35-build.log',
                    'verification/r35-browser-results.json','verification/r33-tests-runtime.json','verification/r33-worker-tests.xml'}
 assert required_evidence <= set(tests['evidenceHashes']),'Missing test evidence bindings'
 for k in ('sourceHashes','evidenceHashes'):verify_hashes(tests[k])
 verify_test_provenance(tests,inherited)
 workflow,workflow_binding=verify_workflow(tests)
 web=read('verification/r35-portrait-e2e.json');assert web['status']=='passed' and web['ownedServicesStopped'] and web['userDataUnchanged']
 assert len(web['checks'])==8 and all(c['passed'] for c in web['checks']) and web['pageErrors']==web['unexpectedHttpErrors']==[]
 assert not web.get('error') and not web.get('cleanupError'),'Unresolved web failure'
 expected_runtime={'backend/target/studio-backend-0.1.0.jar'} | {p for p in tests['sourceHashes'] if p.startswith('worker/studio_worker/') and p.endswith('.py')}
 assert set(web['runtimeFileHashes'])==expected_runtime,'Incomplete web runtime fingerprint'
 assert web['runtimeFileHashes']['backend/target/studio-backend-0.1.0.jar']==tests['jarSha256'],'Web and tests ran different JARs'
 verify_hashes(web['runtimeFileHashes'])
 assert tests['jarSha256']==digest(APP/'backend/target/studio-backend-0.1.0.jar')
 evidence_images={}
 for mode in ('synthetic','real'):
  pixels=web[mode+'Pixels']
  assert pixels==read('verification/r35-web/'+mode+'-pixels.json'),'Pixel sidecar differs from web run'
  assert pixels['status']=='passed' and pixels['mode']==mode and pixels['outsideBrushSupportChangedPixels']==0
  samples=pixels['sampleValues'];assert len(samples)==3 and {s['detail'] for s in samples}=={'teeth','eyes','blush'}
  assert all(s['exclusiveChangedPixels']>0 for s in samples),'A detail layer has no independent effect'
  assert {image['file'] for image in pixels['images']}=={f'{mode}-{d}-native.png' for d in ('teeth','eyes','blush')}
  for image in pixels['images']:
   p='verification/r35-web/'+image['file'];evidence_images[p]=web_image(p,image['sha256'])
 for record in ('verification/r35-web-review.json',):
  view=read(record);assert view['status'] in ('reviewed','reviewed-with-limitations')
  assert view['portraitEvidenceSha256']==READ_HASHES['verification/r35-portrait-e2e.json'],'Visual review belongs to another web report'
  assert view['jarSha256']==tests['jarSha256'],'Visual review belongs to another build'
  images=view.get('images',view.get('viewedImages',[]));assert images
  assert {'verification/r35-web/real-'+d+'-native.png' for d in ('teeth','eyes','blush')} <= {image['path'] for image in images},'All three real detail crops need visual review'
  for image in images:evidence_images[image['path']]=web_image(image['path'],image['sha256'])
 for name in sorted(WEB_SHOTS):
  p='verification/r35-web/'+name;evidence_images[p]=web_image(p)
 contents={};changes=[]
 allowed={'交付使用说明.md','studio-app/backend/target/studio-backend-0.1.0.jar','studio-app/contracts/M2-M3-EXIT-AUDIT.md'}

 with zipfile.ZipFile(old) as bundle:
  assert bundle.testzip() is None
  for f in base['manifest']['files']:
   p=f['path'];b=bundle.read(old.stem+'/'+p);assert sha(b)==f['sha256'];current=(PROJECT/p).read_bytes()
   if b!=current:
    assert p in allowed,'Unexpected change: '+p
    changes.append({'path':p,'beforeSha256':sha(b),'afterSha256':sha(current)});b=current
   contents[p]=b
 extras=[p for p in (APP/'verification').rglob('*') if p.is_file() and 'r35' in str(p.relative_to(APP)).lower() and p.suffix.lower() in ('.json','.xml','.log','.md')]
 extras += [p for p in (APP/'scripts').glob('*r35*') if p.suffix in ('.py','.mjs')]
 extras += [APP/p for p in ('contracts/NEXT-M3-PORTRAIT-DETAILS.md','contracts/NEXT-M2-M3-QUALITY-CLOSURE.md',
                          'scripts/verify-export-zip.py','assets/samples/README.md','assets/samples/source-metadata.py')]
 for p in extras:assert p.is_file(),'Missing release input: '+str(p)
 for p in extras:
  rel=p.relative_to(APP).as_posix();raw=local_path(rel).read_bytes();bind(rel,sha(raw))
  contents['studio-app/'+rel]=raw
 assert not any('/data/' in p or p.endswith(('.db','.arw','.nef')) or re.search(r'/r2[56789]-.*\.(png|jpe?g)$',p,re.I) for p in contents)
 with zipfile.ZipFile(APP/'backend/target/studio-backend-0.1.0.jar') as jar:
  dist={p.relative_to(APP/'frontend/dist').as_posix():p for p in (APP/'frontend/dist').rglob('*') if p.is_file()}
  embedded={n.removeprefix('BOOT-INF/classes/static/') for n in jar.namelist() if n.startswith('BOOT-INF/classes/static/') and not n.endswith('/')}
  assert embedded==set(dist)
  for n,p in dist.items():assert jar.read('BOOT-INF/classes/static/'+n)==p.read_bytes()
  migrations=fingerprint('database/migrations')
  embedded_migrations={n.removeprefix('BOOT-INF/classes/db/migrations/'):sha(jar.read(n)) for n in jar.namelist()
                       if n.startswith('BOOT-INF/classes/db/migrations/') and not n.endswith('/')}
  assert embedded_migrations==migrations,'JAR migration inventory/content differs from current SQL'
  for rel,h in migrations.items():bind('database/migrations/'+rel,h)
  public=fingerprint('frontend/public')
  for rel,h in public.items():
   assert workflow['isolation']['runtimeBefore']['web'].get(rel)==h,'Public asset differs from tested web: '+rel
   bind('frontend/public/'+rel,h)
 manifest={'release':'R35-local-web','createdAt':datetime.now(timezone.utc).isoformat(),'basis':{'release':'R34-local-web','archiveSha256':base['sha256']},'changesFromR34':changes,'tests':{'frontend':tests['frontend']['tests'],'java':1163,'worker':2236,'workerEvidence':'R33 identical code/models/tests, not rerun','webChecks':8,'portraitChecks':8,'workflowChecks':9,'browserInteractions':8},'scope':'Professional manual teeth/eyes/blush details, immediate drafts and empty brush safety, shared recipes with distinct easy interface, conservative detected-neighbor guard. Portrait8 worker/export/restart and native pixel scope checks; separate workflow9 bounded F01/F02 regression with 20 inputs / 3 independent photographs. Restart explicitly reopens the webpage; automatic live-tab nonce recovery is not tested. Exact workflow exclusions: verification/r35-workflow/REVIEW.md. M2/M3 quality exits remain open. No desktop update or user data.', 'files':[{'path':n,'size':len(b),'sha256':sha(b)} for n,b in contents.items()]}
 manifest['evidenceBindings']={'workflow9':workflow_binding,
  'portrait8':{'resultPath':'verification/r35-portrait-e2e.json','resultSha256':READ_HASHES['verification/r35-portrait-e2e.json'],'checks':8},
  'sourceProvenance':{'testRecordPath':'verification/r35-tests-runtime.json','testRecordSha256':READ_HASHES['verification/r35-tests-runtime.json'],
   'sourceFileCount':len(tests['sourceHashes']),'sourceHashes':tests['sourceHashes'],'workerInheritedFrom':'R33 identical code/models/tests, not rerun',
   'buildCheck':'Current JAR SHA equals test/portrait/workflow records; embedded static inventory and bytes equal full frontend/dist. Public assets and all migration SQL equal embedded resources.',
   'migrationHashes':migrations,'publicAssetHashes':public,
   'limitation':'The inherited 374-file source record omits frontend root build/test config and HTML. Resource comparisons bind current SQL/public assets to the JAR. No rebuild or independent build-time source attestation is performed; this is not reproducible-build proof.'},
  'recordHashes':dict(READ_HASHES),'jarSha256':tests['jarSha256'],'externalLocalEvidenceImages':sorted(evidence_images),'imageDistribution':'New R35 reviewed image evidence stays in the source workspace; no R35 portraits or crops added to the runtime bundle'}
 # Recheck everything before publishing: other agents may still be writing inputs.
 assert set(tests['sourceHashes'])==source_inventory(),'Source inventory changed before packaging'
 verify_workflow_current(workflow,tests)
 for group in (tests['sourceHashes'],tests['evidenceHashes'],web['runtimeFileHashes'],READ_HASHES):verify_hashes(group)
 for name,b in contents.items():
  if name.startswith('studio-app/'):
   rel=name.removeprefix('studio-app/')
   if rel in READ_HASHES:assert sha(b)==READ_HASHES[rel],'Bundled evidence differs from validated evidence: '+rel
 for rel,h in tests['sourceHashes'].items():
  if rel.startswith(('worker/studio_worker/','worker/models/')):
   assert sha(contents['studio-app/'+rel])==h,'Bundled worker/model differs from tested source: '+rel
 for rel,h in workflow['isolation']['runtimeBefore']['files'].items():
  name='studio-app/'+rel
  if name in contents:assert sha(contents[name])==h,'Bundled runtime differs from workflow: '+rel
 with zipfile.ZipFile(dest,'x',zipfile.ZIP_DEFLATED,compresslevel=6) as bundle:
  for n,b in contents.items():bundle.writestr(dest.stem+'/'+n,b)
  bundle.writestr(dest.stem+'/release-manifest.json',json.dumps(manifest,ensure_ascii=False,indent=2)+'\n')
 with zipfile.ZipFile(dest) as bundle:
  assert bundle.testzip() is None and len(bundle.namelist())==len(contents)+1
  for f in manifest['files']:
   b=bundle.read(dest.stem+'/'+f['path']);assert sha(b)==f['sha256'] and b==(PROJECT/f['path']).read_bytes()
 assert digest(old)==base['sha256']
 verify_workflow_current(workflow,tests)
 assert fingerprint('database/migrations')==migrations and fingerprint('frontend/public')==public,'Build resource inventory changed during packaging'
 assert set(tests['sourceHashes'])==source_inventory(),'Source inventory changed during packaging'
 for group in (tests['sourceHashes'],tests['evidenceHashes'],web['runtimeFileHashes'],READ_HASHES):verify_hashes(group)
 result={'status':'passed','archive':str(dest),'bytes':dest.stat().st_size,'sha256':digest(dest),'files':len(contents),'contentsVerified':True,'manifest':manifest}
 with (APP/'verification/r35-package.json').open('x',encoding='utf-8') as stream:
  stream.write(json.dumps(result,ensure_ascii=False,indent=2)+'\n')
 print(json.dumps({k:v for k,v in result.items() if k!='manifest'},ensure_ascii=False))
if __name__=='__main__':main()
