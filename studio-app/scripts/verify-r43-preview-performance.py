"""Sequential before/after native RAW comparison using frozen source, no app or network."""
from pathlib import Path
from copy import deepcopy
import hashlib, importlib.metadata, json, os, platform, shutil, statistics, subprocess, sys, time, uuid
ROOT=Path(__file__).resolve().parents[1]
PROFILE=ROOT/'.run/r43-preview-profile-a86c6be8-3bbb-4df5-81f0-99139322e53a'
SOURCE=ROOT/'.run/r43-raw-quality-sources-7d4d45c7-5755-4d7b-8e94-82c500e673e4'

def sha(p): return hashlib.sha256(p.read_bytes()).hexdigest()
def rel(p): return p.relative_to(ROOT).as_posix()
def write(p,x): p.write_text(json.dumps(x,indent=2)+'\n',encoding='utf8')
def load(p): return json.loads(p.read_text('utf8'))
def tree(p): return {rel(f):sha(f) for f in sorted(p.rglob('*')) if f.is_file()}
def record(p): return {'path':rel(p),'sha256':sha(p)}

if len(sys.argv)>1 and sys.argv[1]=='--task':
    spec=load(Path(sys.argv[2]));sys.path.insert(0,spec['source'])
    from studio_worker.config import Limits
    from studio_worker.rendering import execute_task
    last_update,last_stage=0.,'';events=[]
    def progress(stage,value):
        global last_update,last_stage
        now=time.monotonic()
        if stage!=last_stage or now-last_update>=.2:
            events.append({'event':'progress','stage':stage,'progress':value});last_update,last_stage=now,stage
    start=time.perf_counter();r=execute_task(spec['task'],Path(spec['data']),Limits(),progress)
    r.update(callSeconds=time.perf_counter()-start,progressEvents=len(events),threads={k:os.environ.get(k) for k in ['OMP_NUM_THREADS','OPENBLAS_NUM_THREADS','MKL_NUM_THREADS']})
    write(Path(spec['result']),r);sys.exit()

import psutil
from PIL import Image
sys.path.insert(0,str(ROOT/'worker'))
from studio_worker.process import child_environment
run=ROOT/'.run'/('r43-preview-benchmark-'+str(uuid.uuid4()));run.mkdir();(run/'data/originals').mkdir(parents=True)
shutil.copyfile(__file__,run/'runner.py')
old=load(PROFILE/'report.json');assert old['status']=='passed'
for name,h in old['sources'].items():assert sha(PROFILE/'before'/name)==h
current={rel(p):sha(p) for p in sorted((ROOT/'worker/studio_worker').glob('*.py'))}
changed=[p for p,h in current.items() if old['sources'].get(p)!=h];assert changed==['worker/studio_worker/chroma_denoise.py'],changed
protected={k:tree(ROOT/k) for k in ['data','backend/target','frontend/dist']}
recipe=load(PROFILE/'spec.json')['task']['job']['request']['recipe']
samples=load(SOURCE/'manifest.json')['samples']
for sample in samples:
    original=ROOT/sample['localPath'];assert sha(original)==sample['sha256']
    shutil.copyfile(original,run/'data/originals'/sample['filename'])
report={'status':'running','scope':'Resource cross-check with one native preview pair per RAW' if '--resources-only' in sys.argv else 'Paired fresh-process full native EXACT preview and PNG replay, no queue/network/browser; 3 alternating pairs per RAW',
 'runDir':rel(run),'startedAt':time.time(),'baselineProfile':record(PROFILE/'report.json'),'sources':current,'changedProductionFiles':changed,
 'sourceManifest':record(SOURCE/'manifest.json'),'protectedBefore':protected,'versions':{k:importlib.metadata.version(k) for k in ['numpy','Pillow','rawpy','psutil']},
 'platform':platform.platform(),'memoryScope':'sampled child-process tree RSS','records':[],'comparisons':[],'stageClosure':False}
write(run/'report.json',report);print(run,flush=True)

def measure(sample,variant,kind,amount,repeat):
    label=f"{sample['id']}-{kind.lower()}-{amount}-{repeat}-{variant}"
    r=deepcopy(recipe);r['source'].update(orientation=8 if sample['id']=='nikon-lights' else 1,originalSha256=sample['sha256'])
    if amount:r['detail']['colorDenoise']['amount']=amount
    else:r['detail'].pop('colorDenoise',None)
    job,attempt=str(uuid.uuid4()),str(uuid.uuid4())
    request={'recipe':r,'previewQuality':'EXACT','maxEdge':1600} if kind=='PREVIEW' else {'recipe':r,'options':{'format':'PNG','quality':95}}
    task={'job':{'id':job,'type':kind,'photoId':r['source']['photoId'],'request':request},'input':{'storageKey':'originals/'+sample['filename'],'sha256':sample['sha256'],'size':sample['bytes']},'outputPrefix':f'tmp/{job}/{attempt}/'}
    spec=run/(label+'-spec.json');result=run/(label+'-result.json')
    write(spec,{'task':task,'data':str(run/'data'),'source':str(PROFILE/'before/worker' if variant=='before' else ROOT/'worker'),'result':str(result)})
    env=child_environment(False);env.update(TEMP=str(run),TMP=str(run),TMPDIR=str(run),MPLCONFIGDIR=str(run/'mpl'))
    start=time.perf_counter();peak=0
    with (run/(label+'.log')).open('w',encoding='utf8') as log:
        child=subprocess.Popen([sys.executable,'-B','-X','utf8',__file__,'--task',str(spec)],env=env,cwd=ROOT,stdout=log,stderr=subprocess.STDOUT,creationflags=subprocess.CREATE_NO_WINDOW if os.name=='nt' else 0)
        process=psutil.Process(child.pid)
        try:
            while child.poll() is None:
                rss = 0
                try: descendants = [process, *process.children(recursive=True)]
                except psutil.NoSuchProcess: descendants = []
                for descendant in descendants:
                    try: rss += descendant.memory_info().rss
                    except psutil.NoSuchProcess: pass
                peak = max(peak, rss)
                if time.perf_counter()-start>300:
                    child.kill();raise TimeoutError(label)
                time.sleep(.05)
        finally:
            if child.poll() is None:child.kill()
            child.wait(timeout=10)
    assert child.returncode==0,(label,child.returncode)
    result_data=load(result);out=run/'data'/result_data['outputs'][0]['tempKey'];assert sha(out)==result_data['outputs'][0]['sha256']
    with Image.open(out) as image:
        image.load();pixels={'size':list(image.size),'mode':image.mode,'pixelsSha256':hashlib.sha256(image.tobytes()).hexdigest(),'iccSha256':hashlib.sha256(image.info['icc_profile']).hexdigest()}
    row={'label':label,'sample':sample['id'],'variant':variant,'kind':kind,'amount':amount,'repeat':repeat,'metrics':result_data['metrics'],
         'workerProcessingMs':sum(result_data['metrics'][k] for k in ['decodeMs','renderMs','encodeMs']),
         'processSeconds':time.perf_counter()-start,'sampledPeakRssBytes':peak,'result':record(result),'spec':record(spec),'output':record(out),'pixels':pixels,'threads':result_data['threads']}
    if kind=='PREVIEW':
        assert row['metrics']['effectivePreviewQuality']=='EXACT'
        assert [row['metrics']['workingWidth'],row['metrics']['workingHeight']]==([2868,4310] if sample['id']=='nikon-lights' else [6024,4020])
    assert peak<2*1024**3
    report['records'].append(row);write(run/'report.json',report)
    print(label,row['workerProcessingMs'],peak,flush=True);return row

def compare(a,b):
    # Same pixels and profile; PNG/JPEG byte hashes may contain ICC creation times.
    assert a['pixels']['size']==b['pixels']['size'] and a['pixels']['mode']==b['pixels']['mode']
    assert a['pixels']['pixelsSha256']==b['pixels']['pixelsSha256'],(a['label'],b['label'])
    from PIL import ImageCms
    from io import BytesIO
    for row in [a,b]:
        with Image.open(ROOT/row['output']['path']) as image:
            assert 'sRGB' in ImageCms.getProfileDescription(ImageCms.ImageCmsProfile(BytesIO(image.info['icc_profile'])))
    report['comparisons'].append({'before':a['label'],'after':b['label'],'pixelsEqual':True,'srgbTagged':True})

try:
    for sample in samples:
        for repeat in range(1 if '--resources-only' in sys.argv else 3):
            pair={variant:measure(sample,variant,'PREVIEW',.75,repeat) for variant in (['before','after'] if repeat%2==0 else ['after','before'])}
            compare(pair['before'],pair['after'])
        for amount in ([] if '--resources-only' in sys.argv else [0,.75]):
            pair={variant:measure(sample,variant,'EXPORT',amount,0) for variant in ['before','after']}
            compare(pair['before'],pair['after'])
    report['summary']=[]
    for sample in samples:
        rows=[r for r in report['records'] if r['sample']==sample['id'] and r['kind']=='PREVIEW']
        medians={v:statistics.median(r['workerProcessingMs'] for r in rows if r['variant']==v) for v in ['before','after']}
        report['summary'].append({'sample':sample['id'],'medianProcessingMs':medians,'improvementPercent':100*(1-medians['after']/medians['before']),
                                  'individualMs':{v:[r['workerProcessingMs'] for r in rows if r['variant']==v] for v in medians},
                                  'maxSampledRssBytes':{v:max(r['sampledPeakRssBytes'] for r in rows if r['variant']==v) for v in medians}})
    report['status']='passed'
except Exception as error:
    report['status']='failed';report['error']=repr(error);raise
finally:
    report['sourcesUnchanged']=all(sha(ROOT/p)==h for p,h in current.items())
    report['protectedUnchanged']={k:tree(ROOT/k)==v for k,v in protected.items()}
    if not report['sourcesUnchanged'] or not all(report['protectedUnchanged'].values()):report['status']='failed'
    report['finishedAt']=time.time();write(run/'report.json',report)
    print(json.dumps({'status':report['status'],'summary':report.get('summary'),'report':rel(run/'report.json')}),flush=True)
