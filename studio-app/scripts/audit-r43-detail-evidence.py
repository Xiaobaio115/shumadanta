"""Read-only verification of detail baseline provenance, pixels, scope and retained evidence."""
from pathlib import Path
from datetime import datetime,timezone
from urllib.parse import unquote
import hashlib,json,sys,uuid,xml.etree.ElementTree as ET,zipfile,re
from PIL import Image,ImageChops
ROOT=Path(__file__).resolve().parents[1]
RUN=ROOT/'.run'/('r43-detail-audit-'+str(uuid.uuid4()));RUN.mkdir();(RUN/'audit.py').write_bytes(Path(__file__).read_bytes())
def load(p):return json.loads(p.read_text('utf8'))
def sha(p):
    assert p.is_file() and not p.is_symlink() and p.name.lower()!='contact.jpg',p
    with p.open('rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()
def tree(p):return {q.relative_to(ROOT).as_posix():sha(q) for q in sorted(p.rglob('*')) if q.is_file() and q.suffix!='.pyc'}
report={'status':'running','hashChecks':0,'stageClosure':False,'startedAt':datetime.now(timezone.utc).isoformat()}
def verify(record):
    assert sha(ROOT/record['path'])==record['sha256'],record['path'];report['hashChecks']+=1
try:
    index_path=ROOT/'verification/R43-EVIDENCE.json';index=load(index_path);report['indexSha256']=sha(index_path)
    for family in ['reports','artifacts','files','protected']:
        for item in index[family]:verify(item)
    current=index['detailHoldoutRound'];verify(current['previousIndex']);old=load(ROOT/current['previousIndex']['path'])
    for family in ['reports','artifacts','protected']:
        items={x['path']:x['sha256'] for x in index[family]}
        for item in old[family]:assert items[item['path']]==item['sha256']
    assert current['inheritedBuild']==old['currentBuild']==index['currentBuild']
    assert index['stage2']==index['stage3']=='open' and index['stage4']=='not-started'
    paths=[ROOT/x['path'] for x in current['reports']]
    eligibility,prep,baseline,page,ui,obs,metric=map(load,paths)
    assert eligibility['status']=='passed' and all(eligibility['protectedUnchanged'].values())
    sony=next(s for s in eligibility['samples'] if s['id']=='sony-indoor')
    assert sony['usablePixels']==7028*4688 and sony['productionIngestRejected']=='IMAGE_TOO_LARGE' and sony['noOutputWritten']
    assert eligibility['limits']['max_pixels']==25000000
    assert len(prep['samples'])==len(baseline['samples'])==1
    assert prep['status']=='prepared-awaiting-safety-review' and baseline['status']=='baseline-computed-awaiting-review'
    for r in [prep,baseline]:
        assert r['sourcesUnchanged'] and all(r['protectedUnchanged'].values()) and r['humanReview']=='pending' and not r['stageClosure']
        for n,h in r['sourceHashes'].items():verify({'path':n,'sha256':h})
        for n,values in r['protectedBefore'].items():assert tree(ROOT/n)==values
        assert r['concurrency']==1 and not r['desktopStarted'] and not r['networkDuringCompute']
    for n,h in eligibility['protectedBefore'].items():assert tree(ROOT/n)==h
    for file in (paths[1].parent/'source/studio_worker').rglob('*'):
        if file.is_file():assert sha(file)==prep['sourceHashes']['worker/studio_worker/'+file.relative_to(paths[1].parent/'source/studio_worker').as_posix()]
    for run in [paths[1].parent,paths[2].parent]:
        assert sha(run/'runner.py')==sha(ROOT/'scripts/verify-r43-detail-holdout.py')
        assert sha(run/'detail_quality_metrics.py')==sha(ROOT/'scripts/detail_quality_metrics.py')
    assert prep['sourceHashes']==baseline['sourceHashes']
    protocol=load(ROOT/current['protocol']['path']);v2=load(ROOT/'contracts/R43-DETAIL-HOLDOUT-v2.json')
    assert sha(ROOT/baseline['protocol']['path'])==sha(ROOT/current['protocol']['path'])
    for field in ['variants','degradations','regions','eligibility','controlledSignals','automatedChecks','review','threadEnvironment','processing']:assert protocol[field]==v2[field],field
    assert protocol['sources']==[s for s in v2['sources'] if s['id']=='panasonic-rowan']
    safety=load(ROOT/baseline['safetyReview']['path']);assert safety['allEligible'] and safety['preparationReportSha256']==sha(paths[1]) and not safety['independentHumanAcceptance']
    assert baseline['preparation']['sha256']==sha(paths[1])
    def pixel_record(record):
        verify(record)
        with Image.open(ROOT/record['path']) as im:
            im.load();assert list(im.size)==record['size'] and im.mode==record['mode']
            assert hashlib.sha256(im.tobytes()).hexdigest()==record['pixelsSha256']
            assert im.info.get('icc_profile') and hashlib.sha256(im.info['icc_profile']).hexdigest()==record['iccSha256']
    p=prep['samples'][0];verify(p['raw'])
    assert p['optionalExifStatus']=='unavailable' and p['exif']=={} and p['orientation']==8
    assert p['notInPreviousIndexedCorpus'] and p['repeatedPixelsEqual']
    assert p['raw']['sha256'] not in {x['sha256'] for f in ['reports','artifacts'] for x in old[f]}
    a,b=p['neutral']['outputs'][0],p['repeat']['outputs'][0];pixel_record(a);pixel_record(b)
    assert a['pixelsSha256']==b['pixelsSha256'] and a['size']==[3568,4752]
    assert [p['ingest']['metrics']['metadata'][k] for k in ['width','height']]==a['size']
    from detail_quality_metrics import regions,signal_gate
    assert p['regions']==regions(3568,4752)
    cells=[];sheet_count=0;measurements=[p[k]['measurement'] for k in ['ingest','neutral','repeat']]
    for case in baseline['samples'][0]['cases']:
        assert case['reference']==a
        pixel_record(case['input'])
        if case['id']=='native':assert case['input']==a and case['degradedMetrics']['lumaRmse']==0
        else:
            measurements.append(case['degradation']['measurement'])
            assert case['degradation']['inputPixelsUnchanged']
            assert case['input']['iccSha256']==a['iccSha256']
        inputs=[case['input']]+[v['output'] for v in case['variants']]
        if case['id']!='native':inputs=[a]+inputs
        assert len(case['variants'])==2 and len(case['comparisonSheets'])==9
        for variant in case['variants']:
            pixel_record(variant['output']);assert variant['output']['size']==a['size'] and variant['output']['mode']==a['mode']
            assert variant['metricsToReference']['alphaChangedPixels']==0 and variant['metricsToReference']['pixels']==3568*4752
            assert variant['metricsToReference']['gradientPairs']==(3568-1)*4752+3568*(4752-1)
            measurements.append(variant['measurement'])
            if variant['id']=='chroma75':assert variant['metricsToInput']['lumaMaxAbs']<=1.01
            if case['id']=='native':assert variant['controlledSignalPass'] is None
            else:
                assert variant['output']['iccSha256']==a['iccSha256']
                passed=signal_gate(case['degradedMetrics'],variant['metricsToReference']);assert passed==variant['controlledSignalPass']
                cells.append({'sample':p['id'],'case':case['id'],'variant':variant['id'],'passed':passed})
        # Every displayed crop must equal the corresponding full-frame output,
        # including the failed cells. A short independent check of all 27 sheets.
        images=[Image.open(ROOT/x['path']) for x in inputs]
        try:
            for im in images:im.load()
            for sheet in case['comparisonSheets']:
                assert sheet['region'] in p['regions'];verify(sheet)
                with Image.open(ROOT/sheet['path']) as shown:
                    assert shown.size==(len(inputs)*256+(len(inputs)-1)*12,286)
                    for i,im in enumerate(images):
                        expected=im.crop(sheet['region']['box']).convert('RGB');actual=shown.crop((i*268,30,i*268+256,286)).convert('RGB')
                        assert ImageChops.difference(expected,actual).getbbox() is None
                sheet_count+=1
        finally:
            for im in images:im.close()
    assert cells==baseline['controlledSignalCells']==index['counts']['detailHoldout']['controlledSignals']
    assert [c['passed'] for c in cells]==[True,False,False,False]
    for m in measurements:
        assert 0<m['seconds']<300 and 0<m['sampledPeakRssBytes']<2*1024**3
        assert m['scope']=='actual compute child process RSS; excludes orchestrator'
    report['resourceMeasurements']={'count':len(measurements),'maxComputeSeconds':max(m['seconds'] for m in measurements),'maxSampledChildRssBytes':max(m['sampledPeakRssBytes'] for m in measurements),'scope':'compute child only, excludes orchestrator; not production process-tree or end-to-end service benchmark'}
    assert len(obs['reviewedArtifacts'])==9 and len(obs['pageScreenshots'])==2 and not obs['all27VisuallyReviewed'] and not obs['independentHumanAcceptance']
    for item in obs['reviewedArtifacts']+obs['pageScreenshots']:verify(item)
    assert page['comparisonCells']==sheet_count==27 and not page['humanAcceptance']
    assert ui['status']=='passed' and len(ui['checks'])==7 and all(x['passed'] for x in ui['checks']) and ui['browserClosed']
    assert not ui['pageErrors'] and not ui['externalRequests'] and not ui['humanAcceptance'] and not ui['stageClosure']
    page_dir=(ROOT/page['page']['path']).parent;data=load(page_dir/'review-data.json')
    assert data['reportSha256']==sha(paths[2]) and data['protocolSha256']==baseline['protocol']['sha256'] and len(data['items'])==27
    for item in data['items']:assert sha((page_dir/unquote(item['image'])).resolve())==item['sha256']
    assert 'connect-src \'none\'' in (page_dir/'index.html').read_text('utf8')
    for f in ['incomplete-fixture.json','corrupt-storage-fixture.json','complete-nonhuman-fixture.json','no-storage-fixture.json']:
        fixture=load(paths[4].parent/f);assert fixture['status']=='draft' and not fixture['stageClosure'] and not fixture['independentDeclaration']
    suites=ET.parse(paths[6].parent/'junit.xml').getroot().iter('testsuite');totals={k:0 for k in ['tests','failures','errors','skipped']}
    for suite in suites:
        for k in totals:totals[k]+=int(suite.attrib.get(k,0))
    assert totals=={'tests':16,'failures':0,'errors':0,'skipped':0}
    for n,h in metric['sources'].items():assert sha(ROOT/n)==h
    # Inherited production results stay tied to unchanged source/test snapshots.
    inherited=[]
    for record in [old['previewPerformanceRound']['reports'][1],old['previewPerformanceRound']['reports'][2],old['chromaRound']['reports'][0]]:
        source=load(ROOT/record['path']);assert source['status']=='passed'
        for field in ['sourceHashes','testSources','workerSources','frontendInputs']:
            values=source.get(field,{})
            if isinstance(values,dict):
                for n,h in values.items():verify({'path':n,'sha256':h})
        inherited.append(record['path'])
    for key in ['frontend','backend','worker','chromaLive','previewPerformance']:assert not index['counts'][key]['rerun']
    build=load(ROOT/old['chromaRound']['reports'][0]['path'])
    for n,h in build['inputs'].items():
        verify({'path':n,'sha256':h});actual=n.split('/source/',1)[1]
        if actual=='backend/pom.original.xml':actual='backend/pom.xml'
        elif actual=='backend/pom.xml' or actual.startswith('backend/src/main/resources/static/'):continue
        verify({'path':actual,'sha256':h})
    selected=load(ROOT/'releases/current-web-build.json');assert selected['sha256']==index['currentBuild']['sha256'];assert sha(ROOT/selected['jar'])==selected['sha256']
    with zipfile.ZipFile(ROOT/selected['jar']) as z:
        for item in index['sourceCorrespondence']['embeddedStatic']:assert hashlib.sha256(z.read(item['entry'])).hexdigest()==item['sha256']
    docs=['README.md','verification/README.md','verification/R43-DELIVERY.md','verification/R43-UI-ACCEPTANCE.md','contracts/M2-M3-EXIT-AUDIT.md','contracts/NEXT-M2-M3-QUALITY-CLOSURE.md','../outputs/project-plan/05-验收与实施计划.md','../outputs/project-plan/07-阶段与交付进度.md']
    for n in docs:
        text=(ROOT/n).read_text('utf8');assert text.count('<!-- R43-CURRENT -->')==1 and '## 当前进度 R43：新 RAW 细节与重压缩基线' in text and '## 历史进度 R43：原尺寸彩色降噪开销优化' in text
        current_section=text.split('<!-- R43-CURRENT -->',1)[1].split('<!-- R43-HISTORY-',1)[0]
        for link in re.findall(r'\]\(([^)]+)\)',current_section):assert ((ROOT/n).parent/link).resolve().exists(),link
    assert sha(index_path)==report['indexSha256']
    report.update(status='passed',oldImmutableRecordsPreserved=True,productionSourcesAndBuildUnchanged=True,protectedDirectoriesUnchanged=True,checkedSheets=sheet_count,controlledSignals=cells,metricTests=totals,offlineReviewUIChecks=7,inheritedProductionReports=len(inherited),humanAcceptance=False)
except Exception as e:report.update(status='failed',error=repr(e));raise
finally:
    report['finishedAt']=datetime.now(timezone.utc).isoformat();(RUN/'report.json').write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
print(json.dumps({'report':(RUN/'report.json').relative_to(ROOT).as_posix(),**report},ensure_ascii=False))
