"""Independent read-only audit of preview optimization and retained immutable evidence."""
from pathlib import Path
from datetime import datetime,timezone
from urllib.parse import unquote
import hashlib,json,uuid,zipfile,xml.etree.ElementTree as ET,re,sqlite3,os
import psutil
from PIL import Image
ROOT=Path(__file__).resolve().parents[1];RUN=ROOT/'.run'/('r43-preview-audit-'+str(uuid.uuid4()));RUN.mkdir()
(RUN/'audit.py').write_bytes(Path(__file__).read_bytes())
def load(p):return json.loads(p.read_text(encoding='utf8'))
def sha(p):
    assert p.is_file() and not p.is_symlink() and p.name.lower()!='contact.jpg',p
    h=hashlib.sha256()
    with p.open('rb') as f:
        for b in iter(lambda:f.read(1024*1024),b''):h.update(b)
    return h.hexdigest()
report={'status':'running','hashChecks':0,'sourceChecks':0}
def verify(n,h):
    assert sha(ROOT/n)==h,n
    report['hashChecks']+=1
try:
    index_path=ROOT/'verification/R43-EVIDENCE.json';index=load(index_path);report['indexSha256']=sha(index_path)
    for family in ['reports','artifacts','files','protected']:
        for item in index[family]:verify(item['path'],item['sha256'])
    previous=load(ROOT/index['previewPerformanceRound']['previousIndex']['path'])
    for family in ['reports','artifacts','protected']:
        current={x['path']:x['sha256'] for x in index[family]}
        for x in previous[family]:assert current[x['path']]==x['sha256']
    report['allPreviousImmutableRecordsPreserved']=True
    final=[x for x in index['reports'] if x.get('role')=='final'];assert len(final)==4
    build,worker,live,ui,runtime=[load(ROOT/x['path']) for x in index['chromaRound']['reports']]
    benchmark,worker,live,resources=[load(ROOT/x['path']) for x in index['previewPerformanceRound']['reports']]
    for item in final:
        r=load(ROOT/item['path']);assert r['status']=='passed'
        for field in ['frontendInputs','sourceHashes','workerSources','testSources','sources']:
            values=r.get(field,{})
            if isinstance(values,dict):
                for n,h in values.items():verify(n,h);report['sourceChecks']+=1
        for n,ok in r.get('protectedUnchanged',{}).items():assert ok,n
        assert not r.get('pageErrors',[])
    for n,h in build['inputs'].items():
        verify(n,h);actual=n.split('/source/',1)[1]
        if actual=='backend/pom.original.xml':actual='backend/pom.xml'
        elif actual=='backend/pom.xml' or actual.startswith('backend/src/main/resources/static/'):continue
        verify(actual,h);report['sourceChecks']+=1
    assert build['sourceCopyUnchanged'] and build['frontendInputsUnchanged'] and build['officialDataUnchanged'] and build['protectedBuildsUnchanged']
    assert build['inheritedTests']==[] and runtime['sourcesUnchanged'] and runtime['portReleased']
    assert worker['sourcesUnchanged'] and live['workerSourcesUnchanged'] and ui['workerSourcesUnchanged']
    selected=load(ROOT/'releases/current-web-build.json');verify(selected['jar'],selected['sha256'])
    assert runtime['build']['sha256']==selected['sha256'] and runtime['sourceReceipt']['sha256']==sha(ROOT/index['chromaRound']['reports'][0]['path'])
    assert selected['sha256']==index['currentBuild']['sha256']==build['webJar']['sha256']==live['build']['jarSha256']==ui['build']['jarSha256']
    with zipfile.ZipFile(ROOT/selected['jar']) as z:
        names={n for n in z.namelist() if n.startswith('BOOT-INF/classes/static/') and not n.endswith('/')}
        assert names=={x['entry'] for x in index['sourceCorrespondence']['embeddedStatic']}
        for x in index['sourceCorrespondence']['embeddedStatic']:assert hashlib.sha256(z.read(x['entry'])).hexdigest()==x['sha256']
    report['embeddedStaticChecked']=len(names)
    front=load(ROOT/build['runDir']/'frontend-tests.json')
    assert front['numFailedTests']==front['numPendingTests']==front['numTodoTests']==0
    assert front['numPassedTests']==front['numTotalTests']==index['counts']['frontend']['passed']
    totals={k:0 for k in ['tests','failures','errors','skipped']}
    for s in build['suites']:
        verify(s['file'],s['sha256']);suite=ET.parse(ROOT/s['file']).getroot()
        for k in totals:totals[k]+=int(suite.attrib.get(k,'0'))
    assert totals==build['totals'] and totals['failures']==totals['errors']==totals['skipped']==0
    suites=ET.parse(ROOT/worker['junit']['path']).getroot().findall('testsuite')
    wt={k:sum(int(s.get(k,'0')) for s in suites) for k in totals}
    assert wt==worker['totals'] and wt['failures']==wt['errors']==wt['skipped']==0
    report['tests']={'frontend':front['numPassedTests'],'frontendFiles':len(front['testResults']),'backend':totals,'worker':wt}
    for r,count in [(live,7),(ui,9),(runtime,9)]:assert len(r['checks'])==count and all(c['passed'] for c in r['checks'])
    result=[c['result'] for c in live['checks']];metrics=result[2]['actualWorker']['metrics']
    assert metrics['requestedPreviewQuality']==metrics['effectivePreviewQuality']=='EXACT'
    assert (metrics['workingWidth'],metrics['workingHeight'])==(6024,4020)
    pixel_checks=[]
    def pixels(label,a,b,size):
        with Image.open(ROOT/a) as x,Image.open(ROOT/b) as y:
            x.load();y.load();assert x.size==y.size==size and x.mode==y.mode
            assert x.info.get('icc_profile') and y.info.get('icc_profile')
            h=hashlib.sha256(x.tobytes()).hexdigest();assert h==hashlib.sha256(y.tobytes()).hexdigest()
        pixel_checks.append({'name':label,'size':size,'pixelsSha256':h,'equal':True})
    raw=load(ROOT/'.run/r43-raw-detail-e862ad83-5b50-4bee-9180-0de63a5e0486/report.json')
    canon=next(x for x in raw['samples'] if x['id']=='canon-m5');nikon=next(x for x in raw['samples'] if x['id']=='nikon-lights')
    pixels('Canonical neutral vs previous output',result[1]['file'],canon['neutral']['path'],(6024,4020))
    candidate='.run/r43-chroma-candidate-0dcee02c-36bb-48d8-978e-3dd99815dafa'
    pixels('Chroma export vs frozen candidate',result[4]['export']['file'],candidate+'/canon-m5-chroma.png',(6024,4020))
    pixels('Chroma saved version across restart',result[4]['export']['file'],result[5]['after']['file'],(6024,4020))
    pixels('Nikon neutral orientation and pixels',result[6]['file'],nikon['neutral']['path'],(2868,4310))
    with sqlite3.connect((ROOT/live['runDir']/'data/app.db').resolve().as_uri()+'?mode=ro',uri=True) as db:
        actual=db.execute("SELECT metrics_json FROM job_attempt WHERE job_id=? AND state='SUCCEEDED'",(result[2]['actualWorker']['jobId'],)).fetchone()
        assert json.loads(actual[0])==metrics
        assert db.execute('SELECT COUNT(*) FROM edit_revision').fetchone()[0]==3
        recipe=json.loads(db.execute('SELECT recipe_json FROM edit_revision WHERE id=?',(result[5]['revisionId'],)).fetchone()[0])
        assert recipe['detail']['colorDenoise']=={'method':'CHROMA_LOCAL_V1','amount':.75}
    review=load(ROOT/candidate/'visual-review.json');assert review['accepted']['limitedOptInChromaFeature'] and not review['accepted']['stageClosure']
    assert len(review['reviewedArtifacts'])==6
    for x in review['reviewedArtifacts']:verify(x['path'],x['sha256'])
    for x in live['sources']:verify(x['localPath'],x['sha256'])
    report['chroma']={'groups':7,'pixelChecks':pixel_checks,'persistedMetricsVerified':True,'savedRevisions':3,'stageClosure':False}
    assert len(benchmark['comparisons'])==10 and len(resources['comparisons'])==2
    fixture=load(ROOT/'worker/tests/fixtures/r43-chroma-replay.json')
    baseline=load(ROOT/benchmark['baselineProfile']['path'])
    assert fixture['sourceSha256']==baseline['sources']['worker/studio_worker/chroma_denoise.py']
    assert len(fixture['cases'])==45
    assert benchmark['changedProductionFiles']==['worker/studio_worker/chroma_denoise.py']
    assert sha(ROOT/resources['runDir']/'runner.py')==sha(ROOT/'scripts/verify-r43-preview-performance.py')
    scope=load(ROOT/benchmark['runDir']/'measurement-scope.json')
    assert scope['reportSha256']==sha(ROOT/benchmark['runDir']/'report.json')
    assert 'sampledPeakRssBytes' in scope['excluded']
    assert resources['memoryScope']=='sampled child-process tree RSS'
    assert all(100*1024**2 < x['sampledPeakRssBytes'] < 2*1024**3 for x in resources['records'])
    replay_checks=0
    import statistics
    for source in [benchmark,resources]:
        rows={r['label']:r for r in source['records']}
        for r in rows.values():
            verify(r['output']['path'],r['output']['sha256'])
            with Image.open(ROOT/r['output']['path']) as image:
                image.load()
                assert hashlib.sha256(image.tobytes()).hexdigest()==r['pixels']['pixelsSha256']
                assert list(image.size)==r['pixels']['size'] and image.info.get('icc_profile')
            assert r['workerProcessingMs']==sum(r['metrics'][k] for k in ['decodeMs','renderMs','encodeMs'])
            assert r['threads']['OMP_NUM_THREADS']=='4' and r['threads']['OPENBLAS_NUM_THREADS']=='1'
        for pair in source['comparisons']:
            a,b=rows[pair['before']],rows[pair['after']]
            assert a['pixels']['pixelsSha256']==b['pixels']['pixelsSha256'];replay_checks+=1
        for summary in source['summary']:
            for variant in ['before','after']:
                times=[r['workerProcessingMs'] for r in rows.values() if r['sample']==summary['sample'] and r['kind']=='PREVIEW' and r['variant']==variant]
                assert statistics.median(times)==summary['medianProcessingMs'][variant]
    report['previewOptimization']={'pixelPairs':replay_checks,'timingPairs':6,'fullPngPairs':4,'resourcePairs':2,'memoryScope':'process-tree supplementary check; initial launcher RSS excluded','stageClosure':False}
    # Compare protected official files directly with the pre-run manifests.
    for folder,before in worker['protectedBefore'].items():
        actual={p.relative_to(ROOT).as_posix():sha(p) for p in sorted((ROOT/folder).rglob('*')) if p.is_file()}
        assert actual==before,folder
    report['protectedRootsUnchanged']=True
    links=0
    for x in index['files']:
        if not x['path'].endswith('.md'):continue
        p=ROOT/x['path'];text=p.read_text(encoding='utf8')
        if '<!-- R43-CURRENT -->' in text:
            text=text.split('<!-- R43-CURRENT -->',1)[1];parts=text.split('\n## ',2);text='\n## '.join(parts[:2])
        elif p.name not in ['R43-COLOR-DENOISE.md','R43-PREVIEW-PERFORMANCE.md']:continue
        for target in re.findall(r'\]\(([^)]+)\)',text):
            target=unquote(target.split('#',1)[0])
            if not target or '://' in target:continue
            assert (p.parent/target).exists(),(p,target);links+=1
    report['documentationLinksChecked']=links
    identities={};run_dirs=[]
    for item in index['reports']:
        r=load(ROOT/item['path']);run_dirs.append(str((ROOT/item['path']).parent).lower())
        for i in r.get('identities',[]):identities[(i['pid'],i['created'])]=i
    alive=[]
    for pid,created in identities:
        try:
            p=psutil.Process(pid)
            if abs(p.create_time()-created)<.001:alive.append({'pid':pid,'created':created})
        except psutil.NoSuchProcess:pass
    matches=[]
    for p in psutil.process_iter(['pid','cmdline']):
        try:
            cmd=' '.join(p.info['cmdline'] or []).lower().replace('/','\\')
            if p.pid!=os.getpid() and any(d in cmd for d in run_dirs):matches.append(p.pid)
        except (psutil.NoSuchProcess,psutil.AccessDenied):pass
    report.update(recordedIdentitiesChecked=len(identities),remainingRecordedProcesses=alive,remainingRunCommandProcesses=matches)
    assert not alive and not matches
    for k in ['rawLive','canvasTransparency','maskInspection','photoNavigation','cullingSignals','batchBeauty','batchColor','creativeWorkspace','workerRepair','portraitRepair','faceCalibration']:
        assert index['counts'][k]['rerun'] is False,k
    for k in ['frontend','backend']:assert index['counts'][k]['rerun'] is False
    for k in ['worker','chromaLive','previewPerformance']:assert index['counts'][k]['rerun'] is True
    assert index['stage2']==index['stage3']=='open' and index['stage4']=='not-started'
    report['status']='passed'
except BaseException as error:
    report['status']='failed';report['error']=repr(error);raise
finally:
    report['checkedAt']=datetime.now(timezone.utc).isoformat()
    (RUN/'report.json').write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
    print(json.dumps({'report':str((RUN/'report.json').relative_to(ROOT)),**{k:v for k,v in report.items() if k in ['status','error','hashChecks','sourceChecks','tests','recordedIdentitiesChecked','remainingRecordedProcesses']}}))
