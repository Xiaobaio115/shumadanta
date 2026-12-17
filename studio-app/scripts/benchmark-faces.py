"""Finite R8 24MP resource probe; enlarged public fixture, not image-quality evidence."""
from pathlib import Path
from datetime import datetime, timezone
import hashlib, json, sys, tempfile, time, uuid
from PIL import Image
app = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(app / 'worker'))
from studio_worker.config import Limits, Settings
from studio_worker.process import ChildProcess
sha = lambda p: hashlib.sha256(p.read_bytes()).hexdigest()
run = Path(tempfile.mkdtemp(prefix='r8-face-resource-', dir=app / '.run'))
originals = run / 'originals'
originals.mkdir()
report = {'status':'running', 'createdAt':datetime.now(timezone.utc).isoformat(), 'runDirectory':str(run.relative_to(app)), 'scope':'24MP enlarged public NASA fixture; one run per format; production child process without HTTP; not real camera or portrait-quality acceptance', 'limits':{'memoryBytes':1024**3,'maxSeconds':300}, 'samples':[]}
try:
    with Image.open(app / 'verification/r8-model/astronaut.png') as source:
        with source.convert('RGB').resize((4000,4000), Image.Resampling.LANCZOS) as portrait:
            with Image.new('RGB',(6000,4000),(210,210,210)) as canvas:
                canvas.paste(portrait,(1000,0))
                canvas.save(originals/'portrait-24mp.jpg', quality=90)
                with canvas.convert('RGBA') as rgba:
                    rgba.save(originals/'portrait-24mp.png')
    for name,mime in [('portrait-24mp.jpg','image/jpeg'),('portrait-24mp.png','image/png')]:
        source = originals / name
        before = sha(source)
        task = {'job':{'id':str(uuid.uuid4()),'photoId':str(uuid.uuid4()),'revisionId':None,'type':'ANALYZE','request':{'analysisVersion':'yunet-face-v1'}},'input':{'storageKey':'originals/'+name,'sha256':before,'size':source.stat().st_size,'mime':mime,'displayName':name},'outputPrefix':'tmp/'+str(uuid.uuid4())+'/'+str(uuid.uuid4())+'/'}
        task['outputPrefix']='tmp/'+task['job']['id']+'/'+str(uuid.uuid4())+'/'
        settings = Settings(run,'http://127.0.0.1:1','unused-no-http','offline-face-resource', Limits(memory_bytes=1024**3,max_seconds=300))
        start = time.perf_counter()
        child = ChildProcess(task,settings,time.monotonic()+310)
        try:
            child.process.wait(timeout=305)
            child.reader.join(timeout=2)
            events = child.drain()
            record = {'name':name,'sourceSha256':before,'processWallMs':round((time.perf_counter()-start)*1000,3),'sampledProcessTreePeakRssBytes':child.peak_rss,'exitCode':child.process.returncode,'guardFailure':child.failure,'events':events}
            report['samples'].append(record)
            assert child.process.returncode==0 and child.failure is None, record
            assert not any(e['event']=='error' for e in events),record
            results = [e for e in events if e['event']=='result']
            assert len(results)==1 and results[0]['outputs']==[]
            result=results[0]['metrics']['faceDetection']
            assert (result['width'],result['height'])==(6000,4000)
            assert result['detectorWidth']==1280 and result['detectorHeight']<=1280
            assert len(result['faces'])==1 and result['sourceSha256']==before
            assert sha(source)==before
            record.update(sourceUnchanged=True,faceCount=len(result['faces']),analysisMs=results[0]['metrics']['analysisMs'])
        finally:
            child.close()
    report['status']='passed'
except BaseException as error:
    report['error']=str(error)
    report['status']='failed'
    raise
finally:
    report['limitations']=['n=1 per format; JPEG then PNG; cache and concurrent background load uncontrolled','RSS is 50ms sampled process-tree working set; may miss peaks; parent fixture generation is excluded','Process wall includes interpreter startup/imports, task, process protection and exit; analysisMs excludes startup','Upsampled public fixture is for input size/resource verification, not natural 24MP quality or performance guarantees']
    text=json.dumps(report,ensure_ascii=False,indent=2)+'\n'
    (run/'report.json').write_text(text,encoding='utf-8')
    (app/'verification/r8-face-resource.json').write_text(text,encoding='utf-8')
    print(json.dumps({'status':report['status'],'report':str(run/'report.json'),'samples':[{'name':s['name'],'wallMs':s['processWallMs'],'peakMiB':round(s['sampledProcessTreePeakRssBytes']/1024**2,2)} for s in report['samples']]},ensure_ascii=True))
