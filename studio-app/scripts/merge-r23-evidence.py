"""Aggregate successful sequential R23 runs without representing them as one run."""
from pathlib import Path
import argparse,hashlib,json
from datetime import datetime,timezone
APP=Path(__file__).resolve().parents[1]
parser=argparse.ArgumentParser();parser.add_argument('kind',choices=['raw','portrait']);parser.add_argument('reports',nargs='+');args=parser.parse_args()
reports=[];sources=[]
for name in args.reports:
    assert Path(name).name==name and name.startswith('r23-') and name.endswith('.json')
    file=APP/'verification'/name
    report=json.loads(file.read_text(encoding='utf-8'))
    assert report['status']=='passed' and report['userDataUnchanged']
    sources.append({'path':'verification/'+name,'sha256':hashlib.sha256(file.read_bytes()).hexdigest(),
                    'startedAt':report['startedAt'],'finishedAt':report['finishedAt'],'runDirectory':report['runDirectory']})
    reports.append(report)
for a,b in zip(reports,reports[1:]):
    assert datetime.fromisoformat(a['finishedAt'])<=datetime.fromisoformat(b['startedAt']),'Component runs overlap or are out of order'
    assert a['runtimeFileHashes']==b['runtimeFileHashes'],'Components used different runtimes'
result={'status':'passed','scope':'Aggregate of separate, sequential, actual component runs; not a single continuous run or stage signoff',
        'startedAt':reports[0]['startedAt'],'finishedAt':reports[-1]['finishedAt'],'aggregatedAt':datetime.now(timezone.utc).isoformat(),
        'componentReports':sources,'runtimeFileHashes':reports[0]['runtimeFileHashes'],
        'resourceOverrides':reports[0]['resourceOverrides'],'userDataUnchanged':True,
        'checks':[c for r in reports for c in r['checks']]}
assert all(r['resourceOverrides']==result['resourceOverrides'] for r in reports)
if args.kind=='raw':
    result.update(samples=[s for r in reports for s in r['samples']],jobs=[j for r in reports for j in r['jobs']],
                  mixedBatches=[r['mixedBatch'] for r in reports],cleanup={'ownedServicesStopped':True,'port8080Free':True})
    assert all(r['cleanup']['ownedServicesStopped'] and r['cleanup']['port8080Free'] for r in reports)
    assert len(result['samples'])==len({s['source']['sha256'] for s in result['samples']})
    name='r23-raw-acceptance.json'
else:
    result.update(records=[s for r in reports for s in r['records']],ownedServicesStopped=True,runtimeFilesUnchanged=True,
                  pageErrors=[],unexpectedHttpErrors=[],syntheticVariantCount=0,
                  resources={'peakRssBytes':max(r['resources']['peakRssBytes'] for r in reports),'attemptCount':sum(r['resources']['attemptCount'] for r in reports)})
    assert all(r['ownedServicesStopped'] and r['runtimeFilesUnchanged'] and not r['pageErrors'] and not r['unexpectedHttpErrors'] and r['syntheticVariantCount']==0 for r in reports)
    result['independentSourceCount']=len({r['fixture']['sourceId'] for r in result['records']})
    assert len(result['records'])==len({(r['fixture']['sourceId'],r['mode']) for r in result['records']})
    name='r23-portrait-quality.json'
for relative,value in result['runtimeFileHashes'].items():assert hashlib.sha256((APP/relative).read_bytes()).hexdigest()==value
assert name not in args.reports,'Preserve component reports under separate names before aggregation'
(APP/'verification'/name).write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
print(json.dumps({'status':'passed','output':name,'components':len(reports),'checks':len(result['checks'])}))
