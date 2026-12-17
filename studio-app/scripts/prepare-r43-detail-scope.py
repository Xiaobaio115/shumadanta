"""Narrow v2 before quality evaluation; preserve rejected sample as production-limit evidence."""
from pathlib import Path
from datetime import datetime, timezone
import copy,hashlib,json,os,shutil,socket,sys,time,uuid
ROOT=Path(__file__).resolve().parents[1]
os.environ['OMP_NUM_THREADS']='4';os.environ['OPENBLAS_NUM_THREADS']='1'
def sha(p):
    with Path(p).open('rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()
def rec(p):return {'path':Path(p).relative_to(ROOT).as_posix(),'sha256':sha(p)}
def save(p,x):p.write_text(json.dumps(x,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
def tree(p):return {str(q.relative_to(ROOT)).replace('\\','/'):sha(q) for q in sorted(p.rglob('*')) if q.is_file() and q.suffix!='.pyc'}
manifest=ROOT/'.run/r43-detail-sources-9bec9a4e-fdc7-4289-928a-17d87bd8e2e2/report.json'
old=json.loads(manifest.read_text('utf8'));assert old['status']=='downloaded'
run=ROOT/'.run'/('r43-detail-eligibility-'+str(uuid.uuid4()));run.mkdir();(run/'data/originals').mkdir(parents=True)
shutil.copyfile(__file__,run/'runner.py')
protected={n:tree(ROOT/n) for n in ['data','backend/target','frontend/dist']}
source=run/'source';shutil.copytree(ROOT/'worker/studio_worker',source/'studio_worker',ignore=shutil.ignore_patterns('__pycache__','*.pyc'));sys.path.insert(0,str(source))
def offline(*args,**kwargs):raise RuntimeError('Network disabled during computation')
socket.create_connection=socket.socket.connect=socket.socket.connect_ex=offline
import rawpy
from studio_worker.config import Limits
from studio_worker.errors import WorkerError
from studio_worker.rendering import execute_task
r={'status':'running','startedAt':datetime.now(timezone.utc).isoformat(),'sourceManifest':rec(manifest),'limits':Limits().to_dict(),'protectedBefore':protected,'stageClosure':False,'concurrency':1,'desktopStarted':False,'samples':[]}
try:
    for item in old['samples']:
        path=ROOT/item['raw']['path'];assert sha(path)==item['raw']['sha256']
        with rawpy.RawPy() as raw:raw.open_file(str(path));sizes=raw.sizes
        row={'id':item['id'],'raw':item['raw'],'sensor':sizes._asdict(),'usablePixels':sizes.width*sizes.height};r['samples'].append(row)
        try:Limits().check_raw_dimensions(sizes.raw_width,sizes.raw_height,sizes.width,sizes.height);row['headerEligible']=True
        except WorkerError as e:row.update(headerEligible=False,errorCode=e.code)
        if item['id']=='sony-indoor':
            assert row.get('errorCode')=='IMAGE_TOO_LARGE'
            key='originals/'+path.name;shutil.copyfile(path,run/'data'/key)
            job,attempt=str(uuid.uuid4()),str(uuid.uuid4());task={'job':{'id':job,'type':'INGEST','photoId':str(uuid.uuid4()),'request':{'pipelineVersion':'dual-v2'}},'input':{'storageKey':key,'sha256':item['raw']['sha256'],'size':path.stat().st_size},'outputPrefix':f'tmp/{job}/{attempt}/','attemptId':attempt,'leaseToken':str(uuid.uuid4())}
            save(run/'rejection-task.json',task);started=time.monotonic()
            try:execute_task(task,run/'data',Limits())
            except WorkerError as e:assert e.code=='IMAGE_TOO_LARGE';row['productionIngestRejected']=e.code
            else:raise AssertionError('Expected production rejection')
            row['seconds']=time.monotonic()-started;row['noOutputWritten']=not any((run/'data/tmp').rglob('*.*'));assert row['noOutputWritten']
            assert sha(run/'data'/key)==item['raw']['sha256']
        else:assert item['id']=='panasonic-rowan' and row['headerEligible']
        assert sha(path)==item['raw']['sha256']
    v2=ROOT/'contracts/R43-DETAIL-HOLDOUT-v2.json';protocol=json.loads(v2.read_text('utf8'));protocol['id']='r43-detail-holdout-v3'
    protocol['purpose']='Freeze narrowed, still untuned evaluation before any successful neutral RAW export or candidate outputs. One positive texture/compression sample; Sony retained only as negative production-limit evidence.'
    protocol['supersedes']={**rec(v2),'reason':'Sony RAW usable pixels exceed existing 25MP limit. Remove from positive cohort before successful prepare/evaluation. Scoring, strengths, limits and fixed regions unchanged. New high-ISO positive sample remains missing.'}
    protocol['sources']=[x for x in protocol['sources'] if x['id']=='panasonic-rowan']
    protocol['excludedBeforeEvaluation']=[{'id':'sony-indoor','reason':'IMAGE_TOO_LARGE','evidence':str((run/'report.json').relative_to(ROOT)).replace('\\','/'),'correctedScene':'Architecture/lawn with clothed visitors according to source text; no image review performed.'}]
    v3=ROOT/'contracts/R43-DETAIL-HOLDOUT-v3.json';assert not v3.exists();save(v3,protocol)
    selection={'status':'reviewed-for-scoped-evaluation','protocolPath':rec(v3)['path'],'protocolSha256':sha(v3),'derivedFrom':old['reviewedManifest'],'sourceReport':rec(manifest),'includedIds':['panasonic-rowan'],'reason':protocol['supersedes']['reason']};save(run/'selection.json',selection)
    narrowed=copy.deepcopy(old);narrowed['samples']=[x for x in narrowed['samples'] if x['id']=='panasonic-rowan'];narrowed['reviewedManifest']=rec(run/'selection.json');narrowed['derivedFrom']=rec(manifest);narrowed['scope']='Existing downloaded bytes, no new fetch; narrowed v3 evaluation only';save(run/'evaluation-sources.json',narrowed)
    r.update(status='passed',protocol=rec(v3),evaluationSources=rec(run/'evaluation-sources.json'))
except Exception as e:r.update(status='failed',error=repr(e));raise
finally:
    r['protectedUnchanged']={n:tree(ROOT/n)==x for n,x in protected.items()};assert all(r['protectedUnchanged'].values())
    r['finishedAt']=datetime.now(timezone.utc).isoformat();save(run/'report.json',r)
print(json.dumps({'report':rec(run/'report.json'),'evaluationSources':r['evaluationSources'],'samples':r['samples']},ensure_ascii=False))
