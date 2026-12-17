"""Isolated wall-clock profile of a recorded EXACT RAW preview; never starts an app."""
from pathlib import Path
import functools, hashlib, importlib.metadata, json, os, platform, shutil, subprocess, sys, threading, time, uuid
ROOT = Path(__file__).resolve().parents[1]
THREADS = {'OMP_NUM_THREADS': '4', 'OPENBLAS_NUM_THREADS': '1', 'MKL_NUM_THREADS': '1', 'NUMEXPR_NUM_THREADS': '1'}

def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()

def rel(path):
    return path.relative_to(ROOT).as_posix()

def write(path, value):
    path.write_text(json.dumps(value, indent=2) + '\n', encoding='utf8')

def tree(path):
    return {rel(p): sha(p) for p in sorted(path.rglob('*')) if p.is_file()}

def child(spec_path):
    spec = json.loads(Path(spec_path).read_text('utf8'))
    sys.path.insert(0, spec['source'])
    import psutil
    from studio_worker.config import Limits
    from studio_worker.rendering import execute_task
    run = Path(spec['run']); process = psutil.Process(); peak = [process.memory_info().rss]
    from studio_worker import rendering, imaging, creative, chroma_denoise
    timings = {}
    def instrument(module, name):
        original = getattr(module, name)
        key = module.__name__ + '.' + name
        row = timings.setdefault(key, {'calls': 0, 'seconds': 0.})
        @functools.wraps(original)
        def timed(*args, **kwargs):
            start = time.perf_counter()
            try:
                return original(*args, **kwargs)
            finally:
                row['calls'] += 1; row['seconds'] += time.perf_counter()-start
        setattr(module, name, timed)
    for module, names in [(rendering, ['decode_image','render','resized','encode']),
                          (imaging, ['color_block','linear_to_srgb','local_adjustments','apply_geometry','apply_background']),
                          (creative, ['apply_detail','apply_overlays']), (chroma_denoise, ['apply','_box'])]:
        for name in names: instrument(module, name)
    last_update, last_stage = 0., ''
    events = []
    def progress(stage, value):
        nonlocal last_update, last_stage
        now = time.monotonic()
        if stage != last_stage or now - last_update >= .2:
            events.append({'event': 'progress', 'stage': stage, 'progress': value})
            peak[0] = max(peak[0], process.memory_info().rss)
            last_update, last_stage = now, stage
    start = time.perf_counter()
    result = execute_task(spec['task'], run/'data', Limits(), progress)
    result['wallSeconds'] = time.perf_counter()-start; result['sampledPeakRssBytes'] = peak[0]
    result['timings'] = timings
    result['progressEvents'] = len(events)
    result['versions'] = {p: importlib.metadata.version(p) for p in ['rawpy','numpy','Pillow','psutil']}
    write(run/'measurement.json', result)

if __name__ == '__main__':
    if len(sys.argv) > 1 and sys.argv[1] == '--child':
        child(sys.argv[2]); sys.exit()
    run = ROOT/'.run'/('r43-preview-profile-'+str(uuid.uuid4())); run.mkdir()
    shutil.copyfile(__file__, run/'runner.py')
    sources = {rel(p):sha(p) for p in sorted((ROOT/'worker/studio_worker').glob('*.py'))}
    for p in sources:
        target=run/'before'/p; target.parent.mkdir(parents=True, exist_ok=True); shutil.copyfile(ROOT/p,target)
    protected = {k:tree(ROOT/k) for k in ['data','backend/target','frontend/dist']}
    source_report=ROOT/'.run/r43-chroma-live-e039ba8c-06d6-46a4-a971-44d542c6b329/report.json'
    source=json.loads(source_report.read_text('utf8'))['checks'][2]['result']['actualWorker']['request']
    original=ROOT/'.run/r43-raw-quality-sources-7d4d45c7-5755-4d7b-8e94-82c500e673e4/canon-m5-12800.cr2'
    assert sha(original)==source['recipe']['source']['originalSha256']
    (run/'data/originals').mkdir(parents=True); shutil.copyfile(original,run/'data/originals/input.cr2')
    job,attempt=str(uuid.uuid4()),str(uuid.uuid4())
    task={'job':{'id':job,'type':'PREVIEW','photoId':source['recipe']['source']['photoId'],'request':source},
          'input':{'storageKey':'originals/input.cr2','sha256':sha(original),'size':original.stat().st_size},
          'outputPrefix':'tmp/'+job+'/'+attempt+'/','attemptId':attempt}
    report={'status':'running','scope':'Recorded 24 MP EXACT preview profile; nested wall-clock timings, production OMP=4, no network or queue',
            'runDir':rel(run),'startedAt':time.time(),'sources':sources,'threads':THREADS,'platform':platform.platform(),
            'sourceReceipt':{'path':rel(source_report),'sha256':sha(source_report)},'protectedBefore':protected}
    write(run/'report.json',report)
    write(run/'spec.json',{'task':task,'source':str(ROOT/'worker'),'run':str(run)})
    print(run,flush=True)
    env={**os.environ,**THREADS,'PYTHONDONTWRITEBYTECODE':'1','TEMP':str(run),'TMP':str(run),'TMPDIR':str(run)}
    with (run/'child.log').open('w',encoding='utf8') as log:
        result=subprocess.run([sys.executable,'-B','-X','utf8',__file__,'--child',str(run/'spec.json')],env=env,stdout=log,stderr=subprocess.STDOUT,timeout=300,creationflags=subprocess.CREATE_NO_WINDOW if os.name=='nt' else 0)
    report['exitCode']=result.returncode
    if (run/'measurement.json').exists():report['measurement']=json.loads((run/'measurement.json').read_text('utf8'))
    report['sourcesUnchanged']=all(sha(ROOT/p)==h for p,h in sources.items())
    report['protectedUnchanged']={k:tree(ROOT/k)==v for k,v in protected.items()}
    report['status']='passed' if result.returncode==0 and report['sourcesUnchanged'] and all(report['protectedUnchanged'].values()) else 'failed'
    report['finishedAt']=time.time();write(run/'report.json',report)
    print(json.dumps({'status':report['status'],'metrics':report.get('measurement',{}).get('metrics'),'report':rel(run/'report.json')}))
    sys.exit(0 if report['status']=='passed' else 1)
