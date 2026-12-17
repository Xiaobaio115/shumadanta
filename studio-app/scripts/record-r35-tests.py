"""Bind R35 final tests and unchanged R33 worker evidence to the production build."""
from pathlib import Path
from datetime import datetime,timezone
import hashlib,json,sys,xml.etree.ElementTree as ET
APP=Path(__file__).resolve().parents[1]
if sys.flags.optimize:raise RuntimeError('Evidence recording requires assertions; do not use Python -O')
def digest(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def read(p):return json.loads((APP/p).read_text('utf-8-sig'))
front=read('verification/r35-frontend-tests.json');assert front['success'] and front['numTotalTests']==1051 and front['numFailedTests']==0
browser=read('verification/r35-browser-results.json');assert browser['stats']['expected']==8 and browser['stats']['unexpected']==0 and browser['stats']['skipped']==0 and browser['stats']['flaky']==0
old=read('verification/r33-tests-runtime.json');assert old['status']=='passed'
# Worker code, models and tests must be exactly the implementation actually tested at R33.
worker_hashes={p:h for p,h in old['sourceHashes'].items() if p.startswith('worker/')}
assert worker_hashes
worker_files={p.relative_to(APP).as_posix() for folder in ('worker/studio_worker','worker/tests','worker/models') for p in (APP/folder).rglob('*') if p.is_file() and '__pycache__' not in str(p) and p.suffix!='.pyc'}
assert set(worker_hashes)==worker_files,{'added':sorted(worker_files-set(worker_hashes)),'removed':sorted(set(worker_hashes)-worker_files)}
for p,h in worker_hashes.items():assert digest(APP/p)==h,p
counts=lambda ss:{k:sum(int(s.get(k,'0')) for s in ss) for k in ('tests','failures','errors','skipped')}
java_files=sorted((APP/'backend/target/surefire-reports').glob('TEST-*.xml'));java=counts([ET.parse(p).getroot() for p in java_files]);assert java==dict(tests=1163,failures=0,errors=0,skipped=0),java
for p in ('verification/r33-worker-tests.xml',):assert digest(APP/p)==old['evidenceHashes'][p],p
evidence=[APP/'verification/r35-frontend-tests.json',APP/'verification/r35-build.log',APP/'verification/r33-worker-tests.xml',APP/'verification/r33-tests-runtime.json']
evidence.append(APP/'verification/r35-browser-results.json')
for p in java_files:
 target=APP/'verification/r35-java-tests'/p.name;target.parent.mkdir(parents=True,exist_ok=True);target.write_bytes(p.read_bytes());evidence.append(target)
raw=evidence[1].read_bytes();log=raw.decode('utf-16') if raw.startswith((b'\xff\xfe',b'\xfe\xff')) else raw.decode('utf-8-sig');assert 'BUILD SUCCESS' in log and 'vue-tsc --noEmit' in log and 'vite build' in log
sources=[]
for folder in ('frontend/src','frontend/tests','backend/src','worker/studio_worker','worker/tests','worker/models'):
 sources.extend(p for p in (APP/folder).rglob('*') if p.is_file() and '__pycache__' not in str(p) and p.suffix!='.pyc')
sources.extend(APP/f for f in ['frontend/package.json','frontend/package-lock.json','backend/pom.xml','scripts/build.mjs'])
record={'status':'passed','recordedAt':datetime.now(timezone.utc).isoformat(),'frontend':{'tests':front['numTotalTests'],'failed':0},'java':java,'browserInteractions':{'passed':8,'failed':0},'worker':{**old['worker'],'evidenceMode':'inherited-identical-R33-source-models-tests','notRerunThisIncrement':True},'jarSha256':digest(APP/'backend/target/studio-backend-0.1.0.jar'),'sourceHashes':{p.relative_to(APP).as_posix():digest(p) for p in sorted(sources)},'evidenceHashes':{p.relative_to(APP).as_posix():digest(p) for p in evidence}}
(APP/'verification/r35-tests-runtime.json').write_text(json.dumps(record,ensure_ascii=False,indent=2)+'\n','utf-8');print(json.dumps({k:v for k,v in record.items() if k not in ('sourceHashes','evidenceHashes')}))
