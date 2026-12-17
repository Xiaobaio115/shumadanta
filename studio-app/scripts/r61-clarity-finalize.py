"""Verify frozen experiment and historical evidence, then index R61 only."""
import ast,json,hashlib
from datetime import datetime
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1];OUT=ROOT/'verification/r61-clarity'
def load(p):return json.loads(p.read_text('utf8'))
def sha(p):
 with p.open('rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()
def write(p,d):p.write_text(json.dumps(d,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
def main():
 p=load(OUT/'protocol.json');r=load(OUT/'report.json');o=load(OUT/'objective-review.json');v=load(OUT/'visual-review.json');d=load(OUT/'decision.json')
 assert len(r['samples'])==7 and len(o['rows'])==len(v['rows'])==17
 assert {x['id'] for x in o['rows']}=={x['id'] for x in v['rows']}
 for f,h in p['experimentScripts'].items():assert sha(ROOT/f)==h
 drift=[f for f,h in p['workerSources'].items() if sha(ROOT/f)!=h]
 frozen=[f for f,h in p['workerSources'].items() if sha(ROOT/'verification/r60-detail/source/studio_worker'/Path(f).name)!=h]
 refs=[f for f,h in p['protectedReferences'].items() if sha(ROOT/f)!=h]
 history={}
 for group in ['r59-detail','r60-detail']:
  index=load(ROOT/'verification'/group/'artifacts.json')
  changed=[e['path'] for e in index['files'] if sha(ROOT/e['path'])!=e['sha256']]
  history[group]={'filesChecked':len(index['files']),'changed':changed}
  assert not changed
 assert not (drift or frozen or refs)
 for row in o['rows']:assert sha(ROOT/row['sheet'])==row['sheetSha256']
 for row in v['rows']:assert row['viewed'] and sha(ROOT/row['sheet'])==row['sheetSha256']
 receipts=[s['results']['clarity'] for s in r['samples']]
 for result in receipts:assert sha(ROOT/result['output'])==result['image']['sha256']
 for f in ROOT.glob('scripts/r61-clarity-*.py'):ast.parse(f.read_text('utf8'))
 validation={'checkedAt':datetime.now().astimezone().isoformat(),'frozenScriptsUnchanged':True,'workerChanges':drift,'frozenWorkerChanges':frozen,'referenceChanges':refs,'historicalEvidence':history,
 'fullExports':7,'denoiseExports':0,'actualViewedRoiSheets':len(v['rows']),'independentHumanReceipts':0,'protectionPassed':load(OUT/'protection.json')['passed'],
 'sumExportSeconds':sum(x['measurement']['seconds'] for x in receipts),'maxSampledRssBytes':max(x['measurement']['peakRssBytes'] for x in receipts),
 'writeScope':'scripts/r61-clarity-* and verification/r61-clarity only; no product src/tests, release or earlier evidence writes',
 'dataReuse':'Originals and prior baseline/candidate PNGs referenced read-only; no duplicate input copies. RAW still decoded in full export; no decoded RAW cache falsely claimed.',
 'browserDesktopNetworkUsed':False,'productionIntegrated':False}
 write(OUT/'validation.json',validation)
 r.update(status=d['status'],qualityAccepted=d['qualityAccepted'],integrationReady=d['integrationReady'],decisionReceipt='verification/r61-clarity/decision.json');write(OUT/'report.json',r)
 files=sorted([f for f in OUT.rglob('*') if f.is_file() and f.name!='artifacts.json']+list(ROOT.glob('scripts/r61-clarity-*.py')))
 write(OUT/'artifacts.json',{'scope':'R61 only; self excluded','files':[{'path':f.relative_to(ROOT).as_posix(),'sha256':sha(f),'bytes':f.stat().st_size} for f in files]})
 print(json.dumps(validation,ensure_ascii=False,indent=2))
if __name__=='__main__':main()
