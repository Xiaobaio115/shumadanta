"""Run the complete CPU worker suite serially and bind the result to file hashes."""
from pathlib import Path
from datetime import datetime, timezone
import hashlib,json,subprocess,sys,uuid,xml.etree.ElementTree as ET
APP=Path(__file__).resolve().parents[1]
RUN=APP/'.run'/('r44-worker-'+str(uuid.uuid4()))
RUN.mkdir(parents=True)
REPORT=RUN/'report.json'
LOG=RUN/'tests.log'
XML=RUN/'tests.xml'
def hashes(files):
    return {file.relative_to(APP).as_posix():hashlib.sha256(file.read_bytes()).hexdigest() for file in files}
files=sorted((APP/'worker/studio_worker').glob('*.py'))+sorted((APP/'worker').glob('requirements*.txt'))+sorted(p for p in (APP/'worker/models').iterdir() if p.is_file())
tests=sorted((APP/'worker/tests').rglob('*.py'))
print(str(REPORT),flush=True)
report={'runDir':RUN.relative_to(APP).as_posix(),'startedAt':datetime.now(timezone.utc).isoformat(),'status':'running','runtimeFileHashes':hashes(files),'testFileHashes':hashes(tests)}
REPORT.write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
with LOG.open('w',encoding='utf-8') as output:
    result=subprocess.run([sys.executable,'-B','-X','utf8','-m','pytest','tests','-q','--basetemp='+str(RUN/'tmp'),'--junitxml='+str(XML),'--tb=short','-p','no:cacheprovider'],cwd=APP/'worker',stdout=output,stderr=subprocess.STDOUT,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
report.update(exitCode=result.returncode,finishedAt=datetime.now(timezone.utc).isoformat(),runtimeFilesUnchanged=hashes(files)==report['runtimeFileHashes'],testFilesUnchanged=hashes(tests)==report['testFileHashes'])
if XML.exists():
    suites=ET.parse(XML).findall('.//testsuite')
    report.update({key:sum(int(s.get(key,'0')) for s in suites) for key in ('tests','failures','errors','skipped')})
report['status']='passed' if result.returncode==0 and report['runtimeFilesUnchanged'] and report['testFilesUnchanged'] and not report.get('failures') and not report.get('errors') else 'failed'
report['evidenceHashes']=hashes([LOG,XML])
REPORT.write_text(json.dumps(report,indent=2)+'\n',encoding='utf-8')
print(json.dumps({k:v for k,v in report.items() if not k.endswith('Hashes')},ensure_ascii=False))
raise SystemExit(0 if report['status']=='passed' else 1)
