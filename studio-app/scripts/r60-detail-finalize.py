"""Finalize R60 receipts after actual image review. Never edits production files."""
import ast,json,hashlib
from datetime import datetime
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1];OUT=ROOT/'verification/r60-detail'
def read(p):return json.loads(p.read_text('utf8'))
def write(p,d):p.write_text(json.dumps(d,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
def sha(p):
 with p.open('rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()
def main():
 p=read(OUT/'protocol.json');r=read(OUT/'report.json');o=read(OUT/'objective-review.json');v=read(OUT/'visual-review.json')
 assert len(r['samples'])==7 and len(o['rows'])==17
 assert v['decision']=='reject' and o['failedChecks']
 a=read(OUT/'acceptance-reassessment.json')
 assert a['qualityAccepted'] is False and a['integrationReady'] is False
 assert all(sha(ROOT/f)==h for f,h in a['preservedEvidenceHashes'].items())
 assert all(sha(ROOT/e['path'])==e['sha256'] for e in a['sources'])
 source_changes=[f for f,h in p['workerSources'].items() if sha(ROOT/f)!=h]
 protected_changes=[f for f,h in p['protectedReferences'].items() if sha(ROOT/f)!=h]
 frozen_changes=[f for f,h in p['workerSources'].items() if sha(OUT/'source/studio_worker'/Path(f).name)!=h]
 historical=read(ROOT/'verification/r59-detail/artifacts.json')
 historical_changes=[e['path'] for e in historical['files'] if sha(ROOT/e['path'])!=e['sha256']]
 receipts=[]
 for s in r['samples']:
  for variant,result in s['results'].items():
   spec=OUT/'tasks'/(s['id']+'-'+variant+'.json')
   assert sha(spec)==result['specSha256'] and sha(ROOT/result['output'])==result['image']['sha256']
   assert read(spec)['experimentalCandidateSha256']==p['candidateSha256']
   receipts.append({'sample':s['id'],'variant':variant,'output':result['output'],'sha256':result['image']['sha256'],'seconds':result['measurement']['seconds'],'peakRssBytes':result['measurement']['peakRssBytes']})
 for e in v['viewedImages']:assert sha(ROOT/e['path'])==e['sha256']
 for f in ROOT.glob('scripts/r60-detail-*.py'):ast.parse(f.read_text('utf-8-sig'))
 assert not (source_changes or frozen_changes or historical_changes)
 # A shared contract may be updated independently; report drift, never rewrite it.
 assert sha(OUT/'source/r60-detail-candidate.py')==sha(ROOT/'scripts/r60-detail-candidate.py')==p['candidateSha256']
 validation={'checkedAt':datetime.now().astimezone().isoformat(),'workerChanges':source_changes,'protectedReferenceChanges':protected_changes,'protectedReferenceDriftNote':'Observed against frozen protocol; not edited by this task. Worker/frozen sources and R59 indexed artifacts must remain identical.','frozenSourceChanges':frozen_changes,'historicalR59ArtifactChanges':historical_changes,'historicalR59FilesChecked':len(historical['files']), 'completedExports':len(receipts),'totalExportSeconds':sum(e['seconds'] for e in receipts),'maxSampledRssBytes':max(e['peakRssBytes'] for e in receipts),'syntax':'all new R60 scripts parsed','actualViewedImageCount':len(v['viewedImages']),'writeScope':'new scripts/r60-detail-* and verification/r60-detail/* only; no production worker/tests or release/README/global manifests edited','networkOrBrowserOrDesktopUsed':False,'receipts':receipts}
 write(OUT/'validation.json',validation)
 r.update(status='candidate-rejected',finishedReviewAt=validation['checkedAt'],qualityAccepted=False,productionIntegrated=False,integrationReady=False,decisionReceipt='verification/r60-detail/decision.json',acceptanceReassessment='verification/r60-detail/acceptance-reassessment.json',qualityAcceptedMeaning='Joint candidate not accepted; six proxy direction warnings are not six normative A08 failures.')
 write(OUT/'report.json',r)
 failures=o['failedChecks']
 decision={'status':'JOINT_CANDIDATE_NOT_ACCEPTED','candidateId':p['candidateId'],'candidateCount':1,
  'qualityAccepted':False,'productionIntegrated':False,'integrationReady':False,
  'reason':a['jointDecision'], 'diagnosticWarnings':failures,
  'warningInterpretation':'Frozen diagnostic booleans remain unchanged. These are not six A08 hard failures.',
  'clarityOnly':a['clarityOnly'], 'visualDecision':v['decision'],'independentHumanReceipts':0,
  'recipeVersioning':a['versioning'],
  'releaseCoordination':'R59 selected. No production edits: joint candidate is not accepted and standalone clarity is not integration-ready.',
  'evidence':{'protocol':'verification/r60-detail/protocol.json','exports':'verification/r60-detail/report.json',
   'objective':'verification/r60-detail/objective-review.json','visual':'verification/r60-detail/visual-review.json',
   'reassessment':'verification/r60-detail/acceptance-reassessment.json','nextStep':'verification/r60-detail/next-step.md',
   'integrity':'verification/r60-detail/validation.json'},
  'limits':a['limits']}
 write(OUT/'decision.json',decision)
 files=sorted([x for x in OUT.rglob('*') if x.is_file() and x.name!='artifacts.json']+list(ROOT.glob('scripts/r60-detail-*.py')))
 write(OUT/'artifacts.json',{'scope':'R60 new files only, self excluded','files':[{'path':f.relative_to(ROOT).as_posix(),'sha256':sha(f),'bytes':f.stat().st_size} for f in files]})
 print(json.dumps({'decision':decision['status'],'failures':failures,'exports':len(receipts),'workerChanges':source_changes,'historicalChanges':historical_changes,'artifacts':len(files)},ensure_ascii=False,indent=2))
if __name__=='__main__':main()
