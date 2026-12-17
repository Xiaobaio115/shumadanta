"""Read-only independent evidence, crop, gate and protection audit of JPEG experiments."""
from pathlib import Path
from datetime import datetime,timezone
import hashlib,json,sys,uuid
from PIL import Image,ImageChops
import numpy as np
ROOT=Path(__file__).resolve().parents[1]
RUN=ROOT/'.run'/('r43-jpeg-audit-'+str(uuid.uuid4()));RUN.mkdir();(RUN/'audit.py').write_bytes(Path(__file__).read_bytes())
def load(p):return json.loads(p.read_text('utf8'))
def sha(p):
 assert p.is_file() and not p.is_symlink() and p.name.lower()!='contact.jpg',p
 with p.open('rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()
def tree(p):return {q.relative_to(ROOT).as_posix():sha(q) for q in sorted(p.rglob('*')) if q.is_file() and '__pycache__' not in q.parts}
def independent_metrics(a,b):
 a=np.asarray(a,dtype=float);b=np.asarray(b,dtype=float);d=b-a
 y=.2126*d[...,0]+.7152*d[...,1]+.0722*d[...,2]
 gx=y[:,1:]-y[:,:-1];gy=y[1:]-y[:-1]
 return {'rgbRmse':float(np.sqrt(np.mean(d*d))), 'lumaRmse':float(np.sqrt(np.mean(y*y))),
         'lumaGradientErrorMae':float((np.abs(gx).sum()+np.abs(gy).sum())/(gx.size+gy.size)),
         'lumaMaxAbs':float(np.abs(y).max())}
report={'status':'running','hashChecks':0,'comparisonSheets':0,'verifiedPanels':0,'computeProcesses':0,'stageClosure':False,'startedAt':datetime.now(timezone.utc).isoformat()}
def verify(item):assert sha(ROOT/item['path'])==item['sha256'],item['path'];report['hashChecks']+=1
try:
 index_path=ROOT/'verification/R43-EVIDENCE.json';index=load(index_path);report['indexSha256']=sha(index_path)
 for family in ['reports','artifacts','files','protected']:
  for item in index[family]:verify(item)
 current=index['jpegRepairRound'];verify(current['previousIndex']);old=load(ROOT/current['previousIndex']['path'])
 for family in ['reports','artifacts','protected']:
  values={x['path']:x['sha256'] for x in index[family]}
  for item in old[family]:assert values[item['path']]==item['sha256']
 assert current['inheritedBuild']==old['currentBuild']==index['currentBuild']
 assert index['stage2']==index['stage3']=='open' and index['stage4']=='not-started'
 experiment,tests,page,ui,obs=[load(ROOT/item['path']) for item in current['reports']]
 assert experiment['status']=='evaluated' and experiment['sourceUnchanged'] and experiment['protocolUnchanged'] and experiment['protectedFilesUnchanged']
 for name,h in experiment['sourceHashes'].items():verify({'path':name,'sha256':h})
 for name,expected in experiment['protectedBefore'].items():assert tree(ROOT/name)==expected
 assert all(experiment['protectedUnchanged'].values())
 for item in experiment['frozenCode']:verify(item)
 frozen=ROOT/experiment['runDir']
 assert sha(frozen/'runner.py')==sha(ROOT/'scripts/verify-r43-jpeg-experiment.py')
 for name in ['jpeg_repair_candidates.py','detail_quality_metrics.py']:assert sha(frozen/name)==sha(ROOT/'scripts'/name)
 verify(experiment['protocol']);assert sha(ROOT/current['protocol']['path'])==experiment['protocol']['sha256']
 protocol=load(ROOT/current['protocol']['path']);verify(protocol['baseline']);verify(experiment['frozenInputs'])
 assert not experiment['productionIntegrated'] and not experiment['visibleAppsStarted'] and not experiment['stageClosure'] and experiment['humanAcceptance']=='pending' and experiment['concurrency']==1
 assert len(experiment['scenes'])==6 and len(protocol['candidates'])==4
 all_failures={c['id']:[] for c in protocol['candidates']};measurements=[]
 for scene in experiment['scenes']:
  verify(scene['reference'])
  with Image.open(ROOT/scene['reference']['path']) as opened:opened.load();reference=opened.copy()
  assert reference.mode=='RGB' and reference.width*reference.height<=25000000
  for case in scene['cases']:
   verify(case['input'])
   with Image.open(ROOT/case['input']['path']) as opened:opened.load();source=opened.copy()
   assert source.mode==reference.mode and source.size==reference.size
   assert [v['id'] for v in case['variants']]==[v['id'] for v in protocol['candidates']]
   panels=[reference,source]
   for row in case['variants']:
    verify(row['output'])
    with Image.open(ROOT/row['output']['path']) as opened:opened.load();image=opened.copy()
    assert image.mode==source.mode and image.size==source.size and image.info.get('icc_profile')==source.info.get('icc_profile')
    panels.append(image);measurement=row['measurement'];measurements.append(measurement)
    assert measurement['status']=='passed' and measurement['iccPreserved'] and measurement['inputPixelsUnchanged']
    assert measurement['seconds']<=300 and measurement['sampledPeakRssBytes']<=2*1024**3
    report['computeProcesses']+=1
    before=case['inputMetrics'];after=row['metrics']
    assert len(row['regions'])==9
    region_ok=[]
    for r in row['regions']:
     assert r['noRegression']==(r['output']['lumaRmse']<=1.02*r['input']['lumaRmse'])
     for actual_image,key in [(source,'input'),(image,'output')]:
      actual=independent_metrics(reference.crop(r['region']['box']),actual_image.crop(r['region']['box']))
      for metric,value in actual.items():assert abs(value-r[key][metric])<1e-9,(scene['id'],case['id'],row['id'],r['region']['id'],metric)
     region_ok.append(r['noRegression'])
    if case['id']=='jpeg12x30':
     gates={'fullFrame':after['lumaRmse']<=.9*before['lumaRmse'] and after['lumaGradientErrorMae']<=before['lumaGradientErrorMae'] and after['rgbRmse']<=before['rgbRmse'],'regions':all(region_ok)}
    else:
     retention=row['contrastRetention'];gates={'cleanChange':after['lumaRmse']<=1.2 and after['lumaGradientErrorMae']<=.75,'contrast':retention is None or .9<=retention<=1.1}
    assert gates==row['gates'] and row['allNumericGatesPassed']==all(gates.values())
    if not all(gates.values()):all_failures[row['id']].append({'scene':scene['id'],'case':case['id'],'gates':[k for k,v in gates.items() if not v]})
   assert len(case['comparisonSheets'])==9
   for sheet in case['comparisonSheets']:
    verify(sheet)
    with Image.open(ROOT/sheet['path']) as opened:opened.load();comparison=opened.copy()
    assert comparison.size==(768,568)
    for i,image in enumerate(panels):
     left,top=(i%3)*256,(i//3)*284+28
     actual=comparison.crop((left,top,left+256,top+256));expected=image.crop(sheet['region']['box'])
     assert ImageChops.difference(actual,expected).getbbox() is None,(sheet['path'],i)
     report['verifiedPanels']+=1
    report['comparisonSheets']+=1;comparison.close()
   for image in panels[1:]:image.close()
  reference.close()
 report['regionMetricOracles']=report['computeProcesses']*9*2
 for decision in experiment['candidateDecisions']:
  assert decision['failures']==all_failures[decision['id']]
  assert decision['allNumericGatesPassed']==(not decision['failures']) and not decision['productPromotion']
 assert tests['status']=='passed' and tests['exitCode']==0 and tests['testCount']==9
 for name,h in tests['sourceHashes'].items():verify({'path':name,'sha256':h})
 assert ui['status']=='passed' and ui['browserClosed'] and len(ui['checks'])==4 and all(c['passed'] for c in ui['checks'])
 assert not ui['pageErrors'] and not ui['externalRequests'] and not ui['humanAcceptance']
 assert obs['independentHumanAcceptance'] is False and obs['stageClosure'] is False and obs['productPromotion'] is False
 all_sheets={x['path']:x['sha256'] for s in experiment['scenes'] for c in s['cases'] for x in c['comparisonSheets']}
 for item in obs['viewedImages']:
  verify(item)
  assert item['sha256']==all_sheets[item['path']]
 verify(page['page']);verify(page['sourceReport']);verify(ui['sourceReport'])
 data=load((ROOT/page['page']['path']).parent/'review-data.json')
 assert len(data['items'])==page['comparisonCells']==report['comparisonSheets']==108
 assert data['reportSha256']==sha(ROOT/current['reports'][0]['path']) and data['candidateDecisions']==experiment['candidateDecisions']
 assert report['computeProcesses']==48 and report['verifiedPanels']==648
 report.update(status='passed',maxComputeSeconds=max(m['seconds'] for m in measurements),maxSampledPeakRssBytes=max(m['sampledPeakRssBytes'] for m in measurements),allPassingCandidates=sum(c['allNumericGatesPassed'] for c in experiment['candidateDecisions']),agentViewedSheets=len(obs['viewedImages']),independentHumanAcceptance=False)
except BaseException as exc:
 report.update(status='failed',error={'type':type(exc).__name__,'message':str(exc)});raise
finally:
 report['finishedAt']=datetime.now(timezone.utc).isoformat();(RUN/'report.json').write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n',encoding='utf8');print(json.dumps({'report':(RUN/'report.json').relative_to(ROOT).as_posix(),**report},ensure_ascii=False))
