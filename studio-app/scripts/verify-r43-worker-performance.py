"""Sequential full Worker regression with immutable receipt and isolated temp/cache."""
from pathlib import Path
import hashlib,json,os,subprocess,sys,time,uuid,xml.etree.ElementTree as ET
ROOT=Path(__file__).resolve().parents[1];RUN=ROOT/'.run'/('r43-worker-performance-'+str(uuid.uuid4()));RUN.mkdir()
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def tree(p):return {str(x.relative_to(ROOT)).replace('\\','/'):sha(x) for x in sorted(p.rglob('*')) if x.is_file()}
inputs={str(p.relative_to(ROOT)).replace('\\','/'):sha(p) for folder in ['worker/studio_worker','worker/tests'] for p in sorted((ROOT/folder).rglob('*')) if p.is_file() and p.suffix in {'.py','.json'} and '__pycache__' not in p.parts}
protected={k:tree(ROOT/k) for k in ['data','backend/target','frontend/dist']}
report={'status':'running','scope':'Full Worker regression for current sources, including recipe compatibility, RGB/RGBA rendering, fine mask refinement and cancellation','runDir':str(RUN.relative_to(ROOT)),'startedAt':time.time(),'sourceHashes':inputs,'protectedBefore':protected}
def save():(RUN/'report.json').write_text(json.dumps(report,indent=2)+'\n',encoding='utf8')
save();print(RUN,flush=True)
env={**os.environ,'PYTHONPATH':str(ROOT/'worker'),'PYTHONDONTWRITEBYTECODE':'1','TEMP':str(RUN),'TMP':str(RUN),'TMPDIR':str(RUN),'OMP_NUM_THREADS':'2','OPENBLAS_NUM_THREADS':'1','MPLCONFIGDIR':str(RUN/'mpl')}
with (RUN/'tests.log').open('w',encoding='utf8') as log:
 result=subprocess.run([sys.executable,'-B','-X','utf8','-m','pytest','-q','-p','no:cacheprovider','--basetemp='+str(RUN/'temp'),'--junitxml='+str(RUN/'results.xml'),str(ROOT/'worker/tests')],cwd=ROOT/'worker',env=env,stdout=log,stderr=subprocess.STDOUT,timeout=1800,creationflags=subprocess.CREATE_NO_WINDOW if os.name=='nt' else 0)
report['exitCode']=result.returncode
if (RUN/'results.xml').exists():
 suites=ET.parse(RUN/'results.xml').getroot().findall('testsuite');report['totals']={k:sum(int(s.get(k,'0')) for s in suites) for k in ['tests','failures','errors','skipped']};report['junit']={'path':str((RUN/'results.xml').relative_to(ROOT)),'sha256':sha(RUN/'results.xml')}
report['sourcesUnchanged']=all(sha(ROOT/p)==h for p,h in inputs.items());report['protectedUnchanged']={k:tree(ROOT/k)==v for k,v in protected.items()};report['finishedAt']=time.time();report['status']='passed' if result.returncode==0 and report['sourcesUnchanged'] and all(report['protectedUnchanged'].values()) else 'failed';save();print(json.dumps({'status':report['status'],'totals':report.get('totals'),'report':str(RUN/'report.json')}));sys.exit(0 if report['status']=='passed' else 1)
