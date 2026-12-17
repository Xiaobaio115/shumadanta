"""R77 offline A09. Real Worker EXPORT, default budgets, isolated original copies."""
from copy import deepcopy
from pathlib import Path
import hashlib, json, sys, shutil, time, uuid, threading
import psutil
import cv2
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'worker'))
from studio_worker.recipe import DEFAULTS, PARAMS
from studio_worker.config import Limits
from studio_worker.rendering import execute_task
from studio_worker.errors import WorkerError
from studio_worker import super_resolution as sr


def sha(file):
    with open(file,'rb') as f:
        return hashlib.file_digest(f,'sha256').hexdigest()


def read(path):
    return json.loads((ROOT/path).read_bytes())


def uid():
    return str(uuid.uuid4())


def run_case(folder, source, photo, enabled, crop, expected):
    limits=Limits()
    image=folder/'originals'/source['filename']
    recipe=deepcopy(DEFAULTS)
    recipe['source']=dict(photoId=photo,originalSha256=source['sha256'],orientation=1)
    recipe['colorNodes']=[dict(id='color-1',kind='BASIC_COLOR',version=1,enabled=True,params=dict(PARAMS))]
    if enabled:
        recipe['detail']['superResolution']=dict(enabled=True,scale=2,modelId=sr.MODEL_ID)
    if crop:
        recipe['framing']['crop']=dict(x=.25,y=.25,width=.5,height=.5)
    job, attempt=uid(),uid()
    task=dict(job=dict(id=job,photoId=photo,revisionId=uid(),type='EXPORT',request=dict(recipe=recipe,options=dict(format='PNG',quality=100))),
              input=dict(storageKey='originals/'+image.name,sha256=source['sha256'],size=image.stat().st_size,mime='image/jpeg',displayName=image.name),
              outputPrefix=f'tmp/{job}/{attempt}/',attemptId=attempt,leaseToken=uid())
    proc=psutil.Process()
    stop=threading.Event()
    peak=proc.memory_info().rss
    def sample():
        nonlocal peak
        while not stop.wait(.02):
            peak=max(peak,proc.memory_info().rss)
    monitor=threading.Thread(target=sample)
    monitor.start()
    stages=set()
    start=time.perf_counter()
    result=None
    try:
        result=execute_task(task,folder,limits,lambda stage,value: stages.add(stage))
    except WorkerError as exc:
        if expected!=exc.code:raise
    finally:
        seconds=time.perf_counter()-start
        stop.set();monitor.join()
    record=dict(original=source['localPath'],originalSha256=source['sha256'],input=[source['width'],source['height']],
                enabled=enabled,centerHalfCrop=crop,seconds=round(seconds,3),sampledPeakRss=peak,stages=sorted(stages))
    assert sha(image)==sha(ROOT/source['localPath'])==source['sha256']
    assert peak<limits.memory_bytes and seconds<limits.max_seconds
    if result is None:
        assert expected=='SUPER_RESOLUTION_TOO_LARGE' and 'SUPER_RESOLUTION' not in stages
        assert not any((folder/task['outputPrefix']).glob('**/*'))
        return dict(record,rejected=expected,partialFiles=0)
    assert isinstance(expected,tuple) and len(result['outputs'])==1
    assert ('SUPER_RESOLUTION' in stages)==enabled
    assert result['metrics'].get('superResolutionModel')==(sr.MODEL_ID if enabled else None)
    path=folder/result['outputs'][0]['tempKey']
    with Image.open(path) as png:
        png.load()
        assert png.size==expected and png.info.get('icc_profile') and png.format=='PNG'
        return dict(record,outputSize=png.size,icc=True,file=path.relative_to(ROOT).as_posix(),sha256=sha(path),metrics=result['metrics'])


def main():
    cv2.setNumThreads(2)
    p=read('releases/current-web-build.json')
    proof=read('verification/R77-EVIDENCE.json')
    assert p['sourceReceipt']==proof['report']['file'] and sha(ROOT/p['sourceReceipt'])==proof['report']['sha256']
    audit=read(p['sourceReceipt'])
    refs=audit['references']
    sources={f.relative_to(ROOT).as_posix():sha(f) for f in (ROOT/'worker/studio_worker').rglob('*.py')}
    assert all(refs[k]==v for k,v in sources.items())
    assert sha(sr.MODEL_PATH)==refs['worker/models/FSRCNN_x2.pb']==sr.MODEL_SHA256
    samples={s['filename']:s for s in read('verification/r25-samples/manifest.json')['samples']}
    out=ROOT/'.run'/('r77-sr-budget-'+uid());(out/'originals').mkdir(parents=True)
    print(out,flush=True)
    report=dict(scope='Isolated production Worker EXPORT only. No visual rating. RSS sampled every 20 ms per task in one process.',
                scriptSha256=sha(__file__),workerSources=sources,model=sr.MODEL_SHA256,limits=vars(Limits()),opencvThreads=cv2.getNumThreads(),checks=[])
    for name, cases in [('closed-eyes-event.jpg',[(True,False,(3104,5058))]),
                        ('group-four.jpg',[(True,False,'SUPER_RESOLUTION_TOO_LARGE'),(False,False,(3088,2316)),(True,True,(3088,2316))])]:
        src=samples[name];photo=uid();file=ROOT/src['localPath']
        assert sha(file)==src['sha256']
        shutil.copyfile(file,out/'originals'/name)
        for args in cases:
            row=run_case(out,src,photo,*args)
            report['checks'].append(row)
            print(name,row['seconds'],row['sampledPeakRss'],row.get('outputSize',row.get('rejected')),flush=True)
    assert report['checks'][2]['sha256']!=report['checks'][3]['sha256']
    assert all(sha(ROOT/k)==v for k,v in sources.items()) and sha(sr.MODEL_PATH)==sr.MODEL_SHA256
    report.update(status='passed',visualAcceptance='REQUIRES_REVIEW')
    (out/'report.json').write_bytes((json.dumps(report,indent=2)+'\n').encode())


if __name__=='__main__':
    main()
