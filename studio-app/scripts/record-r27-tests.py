"""Bind completed R27 test evidence to this source tree; no tests are fabricated."""
from pathlib import Path
import hashlib,json,xml.etree.ElementTree as ET
from datetime import datetime,timezone
APP=Path(__file__).resolve().parents[1]
def digest(path):return hashlib.sha256(path.read_bytes()).hexdigest()
def read(name):return json.loads((APP/name).read_text('utf-8'))
front=read('verification/r27-frontend-tests.json')
assert front['success'] and front['numTotalTests']==836 and front['numPassedTests']==836
assert front['numFailedTests']==0 and front['numPendingTests']==0
assert len(front['testResults'])==41
assert all(suite['status']=='passed' for suite in front['testResults'])
java_files=sorted((APP/'backend/target/surefire-reports').glob('TEST-*.xml'))
assert java_files
java={'tests':0,'failures':0,'errors':0,'skipped':0}
java_evidence=[]
for source in java_files:
    suite=ET.parse(source).getroot()
    for key in java:java[key]+=int(suite.get(key,'0'))
    target=APP/'verification/r27-java-tests'/source.name
    target.parent.mkdir(parents=True,exist_ok=True)
    target.write_bytes(source.read_bytes())
    java_evidence.append(target)
assert java=={'tests':1104,'failures':0,'errors':0,'skipped':0},java
raw=(APP/'verification/r27-build.log').read_bytes()
log=raw.decode('utf-16') if raw.startswith((b'\xff\xfe',b'\xfe\xff')) else raw.decode('utf-8-sig')
assert 'BUILD SUCCESS' in log and 'vue-tsc --noEmit' in log and 'vite build' in log
worker=read('verification/r27-worker-runtime.json')
assert worker['status']=='passed' and worker['tests']==2008
for file,value in worker['runtimeFileHashes'].items():assert digest(APP/file)==value,file
for group in ('testFileHashes','evidenceHashes'):
    for file,value in worker[group].items():assert digest(APP/file)==value,file
sources=[]
for folder in ('frontend/src','frontend/tests','backend/src','worker/studio_worker'):
    sources.extend(p for p in (APP/folder).rglob('*') if p.is_file() and p.suffix in ('.ts','.vue','.java','.py','.sql','.properties','.yml'))
sources.extend(APP/file for file in ['frontend/package.json','frontend/package-lock.json','frontend/vitest.config.ts','frontend/vite.config.ts','backend/pom.xml','scripts/build.mjs'])
source_hashes={p.relative_to(APP).as_posix():digest(p) for p in sorted(sources)}
evidence=[APP/'verification/r27-build.log',APP/'verification/r27-frontend-tests.json',*java_evidence]
record={'status':'passed','recordedAt':datetime.now(timezone.utc).isoformat(),'frontend':{'tests':836,'files':41,'failed':0},'java':java,
 'worker':{'tests':2008,'mode':'R27 complete CPU suite rerun serially; runtime, tests, models and evidence hashes verified','recordSha256':digest(APP/'verification/r27-worker-runtime.json')},
 'jarSha256':digest(APP/'backend/target/studio-backend-0.1.0.jar'),'sourceHashes':source_hashes,
 'evidenceHashes':{p.relative_to(APP).as_posix():digest(p) for p in evidence}}
(APP/'verification/r27-tests-runtime.json').write_text(json.dumps(record,ensure_ascii=False,indent=2)+'\n','utf-8')
print(json.dumps({k:v for k,v in record.items() if k not in ('sourceHashes','evidenceHashes')},ensure_ascii=False))
