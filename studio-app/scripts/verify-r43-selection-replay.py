"""Replay frozen pre/post-fix selection recipes in fresh local Worker children.

This is offline process-isolation and PNG compatibility evidence, not HTTP,
database persistence, queue recovery, a browser workflow or physical matting.
"""
from pathlib import Path
import argparse, copy, hashlib, json, os, subprocess, sys, time, uuid
import psutil
from PIL import Image

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'worker'))
from studio_worker.config import Limits
from studio_worker.process import child_environment

def sha(p):
    with Path(p).open('rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()
def relative(p):return Path(p).relative_to(ROOT).as_posix()
def read(p):return json.loads(Path(p).read_text('utf-8-sig'))
def write(p,v):Path(p).write_text(json.dumps(v,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
parser=argparse.ArgumentParser()
parser.add_argument('--before',required=True)
parser.add_argument('--after',required=True)
args=parser.parse_args()
folders={label:(ROOT/value).resolve() for label,value in [('before',args.before),('after',args.after)]}
for folder in folders.values():assert folder.is_relative_to(ROOT/'.run') and folder.is_dir()
run=ROOT/'.run'/('r43-selection-replay-'+str(uuid.uuid4()));run.mkdir()
data=run/'data';(data/'originals').mkdir(parents=True)
(run/'runner.py').write_bytes(Path(__file__).read_bytes())
source={relative(p):sha(p) for p in (ROOT/'worker/studio_worker').glob('*.py')}
report={'status':'running','scope':'Offline fresh child PNG replay of frozen old and new selection recipes; no HTTP/database/queue/browser acceptance','sourceHashes':source,'cases':[],'processes':[],'startedAt':time.time()}
def save():write(run/'report.json',report)
def pixels(p):
    with Image.open(p) as im:return im.mode,im.size,im.tobytes()
def child(task,label):
    task=copy.deepcopy(task);job_id=str(uuid.uuid4());attempt=str(uuid.uuid4())
    task['job']['id']=job_id;task['outputPrefix']=f'tmp/{job_id}/{attempt}/'
    payload={'task':{key:task[key] for key in ('job','input','outputPrefix')},'dataDir':str(data),'limits':Limits().to_dict()}
    write(run/(label+'-payload.json'),payload)
    env=child_environment(False);env.update(TEMP=str(run),TMP=str(run),TMPDIR=str(run),MPLCONFIGDIR=str(run/'mpl'),OMP_NUM_THREADS='1')
    proc=subprocess.Popen([sys.executable,'-B','-X','utf8','-m','studio_worker.child'],cwd=ROOT/'worker',env=env,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,encoding='utf-8',creationflags=subprocess.CREATE_NO_WINDOW if os.name=='nt' else 0)
    identity={'pid':proc.pid,'created':psutil.Process(proc.pid).create_time(),'label':label};report['processes'].append(identity);save()
    try:stdout,stderr=proc.communicate(json.dumps(payload)+'\n',timeout=60)
    except subprocess.TimeoutExpired:
        if abs(psutil.Process(proc.pid).create_time()-identity['created'])<.001:proc.kill()
        stdout,stderr=proc.communicate();raise
    finally:identity['exited']=proc.poll() is not None
    (run/(label+'-stdout.jsonl')).write_text(stdout,encoding='utf-8');(run/(label+'-stderr.txt')).write_text(stderr,encoding='utf-8')
    assert proc.returncode==0,(label,proc.returncode,stderr)
    result=[json.loads(line) for line in stdout.splitlines() if line.startswith('{')][-1]
    assert result['event']=='result',result
    output=result['outputs'][0];file=data/output['tempKey'];assert sha(file)==output['sha256']
    return {'path':relative(file),'sha256':sha(file),'decodedSha256':hashlib.sha256(pixels(file)[2]).hexdigest(),'result':result}
print(run,flush=True);save()
try:
    original_hashes={}
    for name in ['estimated-alpha','cap254','single-pixel255']:
        original=folders['before']/'originals'/(name+'.png')
        assert sha(original)==sha(folders['after']/'originals'/(name+'.png'))
        destination=data/'originals'/(name+'.png');destination.write_bytes(original.read_bytes())
        original_hashes[relative(destination)]=sha(destination)
        item={'name':name,'versions':{}}
        for label,folder in folders.items():
            task=read(folder/(name+'-exposure-request.json'));recipe_before=copy.deepcopy(task['job']['request']['recipe'])
            record=read(folder/'report.json')['cases'][name]['exports']['exposure']
            reference=ROOT/record['path'];expected=pixels(reference)
            outputs=[child(task,name+'-'+label+'-'+str(n)) for n in [1,2]]
            for output in outputs:
                actual=pixels(ROOT/output['path']);assert actual==expected,(name,label,'old/frozen pixels changed')
                with Image.open(destination) as a,Image.open(ROOT/output['path']) as b:
                    assert a.getchannel('A').tobytes()==b.getchannel('A').tobytes()
            assert task['job']['request']['recipe']==recipe_before
            item['versions'][label]={'frozenRequest':{'path':relative(folder/(name+'-exposure-request.json')),'sha256':sha(folder/(name+'-exposure-request.json'))},'reference':{'path':relative(reference),'sha256':sha(reference)},'outputs':outputs,'pixelExactToFrozenResult':True,'alphaPreserved':True}
        report['cases'].append(item);save()
    assert all(sha(ROOT/p)==h for p,h in source.items())
    assert all(sha(ROOT/p)==h for p,h in original_hashes.items())
    assert all(p['exited'] for p in report['processes'])
    report.update(status='passed',sourceUnchanged=True,originalsUnchanged=True,childProcessesExited=True,casesPassed=3,recipeVersions=6,freshChildExports=12)
except Exception as exc:
    report.update(status='failed',error=repr(exc));raise
finally:
    report['finishedAt']=time.time();save()
print(json.dumps({'status':report['status'],'report':relative(run/'report.json'),'cases':len(report['cases']),'exports':len(report['processes'])}))
