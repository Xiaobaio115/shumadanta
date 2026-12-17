"""Bind completed R33 tests to source and executable hashes."""
from pathlib import Path
import hashlib,json,xml.etree.ElementTree as ET
from datetime import datetime,timezone
APP=Path(__file__).resolve().parents[1]
def digest(p): return hashlib.sha256(p.read_bytes()).hexdigest()
def read(p): return json.loads((APP/p).read_text('utf-8-sig'))
front=read('verification/r33-frontend-tests.json')
assert front['success'] and front['numTotalTests']==995 and front['numFailedTests']==0, front.get('numTotalTests')
xml=APP/'verification/r33-worker-tests.xml'
worker=ET.parse(xml).getroot()
suites=[worker] if worker.tag=='testsuite' else list(worker.iter('testsuite'))
counts=lambda ss:{k:sum(int(s.get(k,'0')) for s in ss) for k in ('tests','failures','errors','skipped')}
w=counts(suites);assert w==dict(tests=2236,failures=0,errors=0,skipped=0),w
java_files=sorted((APP/'backend/target/surefire-reports').glob('TEST-*.xml'))
j=counts([ET.parse(p).getroot() for p in java_files]);assert j==dict(tests=1163,failures=0,errors=0,skipped=0),j
evidence=[xml,APP/'verification/r33-frontend-tests.json',APP/'verification/r33-build-final.log']
for p in java_files:
 target=APP/'verification/r33-java-tests'/p.name;target.parent.mkdir(parents=True,exist_ok=True);target.write_bytes(p.read_bytes());evidence.append(target)
raw=evidence[2].read_bytes();log=raw.decode('utf-16') if raw.startswith((b'\xff\xfe',b'\xfe\xff')) else raw.decode('utf-8-sig')
assert 'BUILD SUCCESS' in log and 'vue-tsc --noEmit' in log and 'vite build' in log
sources=[]
for folder in ('frontend/src','frontend/tests','backend/src','worker/studio_worker','worker/tests','worker/models'):
 sources.extend(p for p in (APP/folder).rglob('*') if p.is_file() and '__pycache__' not in str(p) and p.suffix not in ('.pyc',))
sources.extend(APP/f for f in ['frontend/package.json','frontend/package-lock.json','backend/pom.xml','scripts/build.mjs'])
record={'status':'passed','recordedAt':datetime.now(timezone.utc).isoformat(),'frontend':{'tests':995,'failed':0},'worker':w,'java':j,'jarSha256':digest(APP/'backend/target/studio-backend-0.1.0.jar'),'sourceHashes':{p.relative_to(APP).as_posix():digest(p) for p in sorted(sources)},'evidenceHashes':{p.relative_to(APP).as_posix():digest(p) for p in evidence}}
(APP/'verification/r33-tests-runtime.json').write_text(json.dumps(record,ensure_ascii=False,indent=2)+'\n','utf-8')
print(json.dumps({k:v for k,v in record.items() if k not in ('sourceHashes','evidenceHashes')}))
