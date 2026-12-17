"""Bind R37 regression results and the unchanged worker inventory to the current web build."""
from pathlib import Path
from datetime import datetime, timezone
import hashlib, json, sys, zipfile, xml.etree.ElementTree as ET
APP=Path(__file__).resolve().parents[1]
if sys.flags.optimize: raise RuntimeError('Evidence recording requires assertions')
def digest(path): return hashlib.sha256(path.read_bytes()).hexdigest()
def read(name): return json.loads((APP/name).read_text('utf-8-sig'))
def inventory(folder):
    return {p.relative_to(APP).as_posix():digest(p) for p in (APP/folder).rglob('*') if p.is_file() and '__pycache__' not in p.parts and p.suffix!='.pyc'}
old=read('verification/r36-tests-runtime.json'); assert old['status']=='passed'
front=read('verification/r37-frontend-tests.json')
assert front['success'] and front['numFailedTests']==0 and front['numPassedTests']==front['numTotalTests']
assert front['numTotalTests']>1117
before=read('verification/r37-store-before.json')
assert not before['success'] and before['numTotalTests']==12 and before['numFailedTests']==8 and before['numPassedTests']==4
roots=('frontend/src','frontend/tests','backend/src','worker/studio_worker','worker/tests','worker/models','frontend/public','database/migrations')
sources={key:digest(APP/key) for key in old['sourceHashes'] if not any(key.startswith(folder+'/') for folder in roots)}
for folder in roots: sources.update(inventory(folder))
worker={p:h for p,h in sources.items() if p.startswith('worker/')}
assert worker=={p:h for p,h in old['sourceHashes'].items() if p.startswith('worker/')}, 'Worker inventory changed; cannot inherit tests'
assert digest(APP/'verification/r33-worker-tests.xml')==old['evidenceHashes']['verification/r33-worker-tests.xml']
java_files=sorted((APP/'backend/target/surefire-reports').glob('TEST-*.xml')); assert java_files
suites=[ET.parse(p).getroot() for p in java_files]
java={key:sum(int(s.get(key,'0')) for s in suites) for key in ('tests','failures','errors','skipped')}
assert java==dict(tests=1170,failures=0,errors=0,skipped=0),java
build=(APP/'verification/r37-build.log').read_bytes()
log=build.decode('utf-16') if build.startswith((b'\xff\xfe',b'\xfe\xff')) else build.decode('utf-8-sig')
assert 'BUILD SUCCESS' in log and 'vite build' in log and 'vue-tsc --noEmit' in log
jar=APP/'backend/target/studio-backend-0.1.0.jar'
dist=inventory('frontend/dist'); assert dist
migrations=inventory('database/migrations')
with zipfile.ZipFile(jar) as z:
    embedded={n[len('BOOT-INF/classes/static/'):]:hashlib.sha256(z.read(n)).hexdigest() for n in z.namelist() if n.startswith('BOOT-INF/classes/static/') and not n.endswith('/')}
    assert embedded=={p[len('frontend/dist/'):]:h for p,h in dist.items()},'JAR contains a different frontend'
    for p,h in migrations.items(): assert hashlib.sha256(z.read('BOOT-INF/classes/db/migrations/'+p[len('database/migrations/'):])).hexdigest()==h
binding={'status':'passed','jarSha256':digest(jar),'distHashes':dist,'migrationHashes':migrations,'productChangedSinceR36':{p:h for p,h in sources.items() if old['sourceHashes'].get(p)!=h}}
(APP/'verification/r37-build-binding.json').write_text(json.dumps(binding,ensure_ascii=False,indent=2)+'\n','utf-8')
evidence=['verification/r37-frontend-tests.json','verification/r37-frontend-tests.log','verification/r37-typecheck-final.log','verification/r37-store-before.json','verification/r37-store-after.json','verification/r37-build.log','verification/r37-build-binding.json','verification/r33-worker-tests.xml','verification/r36-tests-runtime.json','scripts/record-r37-tests.py']
for p in java_files:
    target=APP/'verification/r37-java-tests'/p.name; target.parent.mkdir(parents=True,exist_ok=True);target.write_bytes(p.read_bytes());evidence.append(target.relative_to(APP).as_posix())
after=read('verification/r37-store-after.json');assert after['success'] and after['numTotalTests']==12 and after['numPassedTests']==12
record={'status':'passed','recordedAt':datetime.now(timezone.utc).isoformat(),'frontend':{'tests':front['numTotalTests'],'passed':front['numPassedTests'],'failed':0},'java':java,'worker':{**old['worker'],'evidenceMode':'inherited-identical-R33-source-models-tests','notRerunThisIncrement':True,'currentInventoryMatchesR36':True},'jarSha256':digest(jar),'sourceHashes':sources,'evidenceHashes':{p:digest(APP/p) for p in evidence},'limitations':['Worker full test suite inherited, not rerun','Test counts do not certify aesthetic quality or all stage 2-3 requirements','Build binding verifies artifact identity, not reproducible builds','Live browser acceptance is recorded independently']}
(APP/'verification/r37-tests-runtime.json').write_text(json.dumps(record,ensure_ascii=False,indent=2)+'\n','utf-8')
print(json.dumps({k:v for k,v in record.items() if k not in ('sourceHashes','evidenceHashes')},ensure_ascii=False))
