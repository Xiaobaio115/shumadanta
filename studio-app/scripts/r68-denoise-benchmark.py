"""R68 timing harness. Run in separate processes, never launches a service."""
import os
os.environ['OPENBLAS_NUM_THREADS']='1'
import gc, hashlib, json, runpy, subprocess, sys, threading, time
from pathlib import Path
from time import perf_counter as now
import numpy as np
import psutil
from PIL import Image

S=Path(__file__).resolve().parent
ROOT=S.parent
V=ROOT/'verification'
OUT=V/'r68-denoise'
PROTO=V/'r61-denoise/protocol.json'
P=psutil.Process()
MB=2**20

def sha(path):
    with path.open('rb') as f:
        return hashlib.file_digest(f,'sha256').hexdigest()

def stats(t):
    return dict(raw=t,median=float(np.median(t)),p95=float(np.percentile(t,95)),maximum=max(t))

def child(mode,w,h,n):
    im=Image.frombytes('RGB',(w,h),sys.stdin.buffer.read())
    gc.collect()
    event=threading.Event()
    start=now()
    if mode in ('worker','r67'):
        bench=runpy.run_path(str(S/'r67-denoise-benchmark.py'))
        fn=bench['load_candidate']() if mode=='r67' else None
        def apply():
            return bench['render'](im,fn)
    else:
        from r68_denoise import denoise
        assert 'cv2' not in sys.modules
        workers=int(mode[3:])
        def apply():
            return Image.fromarray(denoise(np.asarray(im),workers=workers,cancel=event))
    load=(now()-start)*1000
    gc.collect()
    base=P.memory_info()
    times=[]
    hashes=[]
    for _ in range(n):
        t=now()
        result=apply()
        times.append(now()-t)
        peak=P.memory_info().peak_wset/MB
        hashes.append(hashlib.sha256(result.tobytes()).hexdigest())
        del result
    assert len(set(hashes))==1
    print(json.dumps(dict(seconds=times,mean=float(np.mean(times)),median=float(np.median(times)),
                          sha256=hashes[0],loadMs=load,baseMiB=base.rss/MB,priorPeakMiB=base.peak_wset/MB,
                          peakMiB=peak,peakOverBaseMiB=peak-base.rss/MB)))

def measure(im,modes):
    row=dict(size=im.size)
    data=im.tobytes()
    for mode,n in modes:
        cmd=[sys.executable,'-B','-X','utf8',str(Path(__file__).resolve()),mode,*map(str,im.size),str(n)]
        p=subprocess.run(cmd,input=data,stdout=subprocess.PIPE,timeout=90,check=True,
                         creationflags=subprocess.CREATE_NO_WINDOW)
        row[mode]=json.loads(p.stdout)
        print(im.size,mode,round(row[mode]['mean'],4),round(row[mode]['peakMiB'],1),flush=True)
    return row

def preview(a):
    from r68_denoise import denoise,Preview
    data={}
    for tag,src in [('512',a[:512,:512]),('1600',a)]:
        delays=[]
        event=threading.Event()
        init=[]
        for _ in range(3):
            start=now()
            m=Preview(src,workers=6,cancel=event)
            init.append((now()-start)*1000)
        for amt in (0,.01,.35,.49,.5,.51,.85,1):
            assert np.array_equal(m.render(amt),denoise(src,amt,workers=6,offset=(37,53)))
        for i in range(61):
            start=now()
            m.render(((i*11)%99+1)/100,cancel=event)
            delays.append((now()-start)*1000)
        data[tag]=dict(initMs=stats(init),sliderMs=stats(delays),MiB=m.nbytes/MB,cacheEquality=8)
    return data

def cancellation(a):
    from r68_denoise import denoise,Preview
    original=hashlib.sha256(a).hexdigest()
    delays=[]
    for k in range(25):
        event=threading.Event()
        requested=[]
        def fire():
            requested.append(now())
            event.set()
        timer=threading.Timer([.002,.011,.023,.045,.07][k%5],fire)
        timer.start()
        try:
            if k%2:
                Preview(a,workers=6,cancel=event)
            else:
                denoise(a,workers=6,cancel=event)
        except InterruptedError:
            delays.append(1000*(now()-requested[0]))
        else:
            raise AssertionError('Job completed without cancellation')
        finally:
            timer.join()
    for func in (denoise,Preview,Preview(a[:1,:1]).render):
        try: func(.35 if hasattr(func,'__self__') else a,cancel=event)
        except InterruptedError: pass
        else: raise AssertionError('pre-cancel failed')
    assert hashlib.sha256(a).hexdigest()==original
    assert np.array_equal(denoise(a,workers=6,cancel=threading.Event()),denoise(a,workers=4,tile=256,offset=(37,53)))
    return dict(preCancelled=3,inFlightMs=stats(delays),sourceUnchanged=True,retryMatches=True)

def main():
    start=now()
    sys.path.insert(0,str(ROOT/'worker'))
    from studio_worker.imaging import resized
    samples={s['id']:s for s in json.loads(PROTO.read_text('utf-8-sig'))['samples']}
    paths=[ROOT/samples[k]['neutral'] for k in ('singer','canon-pair-6400')]
    assert all(sha(p)==samples[k]['neutralSha256'] for p,k in zip(paths,('singer','canon-pair-6400')))
    files=[Path(__file__).resolve(),S/'r68_denoise.c',S/'r68_denoise.py',S/'r68-denoise-build.py',OUT/'r68.dll',
           S/'r67-denoise-benchmark.py',S/'r67-denoise-cpu.py',S/'r65-denoise-cpu.py',PROTO,*paths,
           ROOT/'worker/studio_worker/creative.py',ROOT/'worker/studio_worker/imaging.py']
    hashes={p.relative_to(ROOT).as_posix():sha(p) for p in files}
    data=dict(sha256=hashes,cpu=os.environ.get('PROCESSOR_IDENTIFIER'),logical=psutil.cpu_count(),physical=psutil.cpu_count(False),
              amount=.35,numpy=np.__version__,python=sys.version,tile=192,halo=11,productionIntegrated=False)
    sets=[('worker',2),('r67',2),('r681',2),('r684',3),('r686',3),('r688',3)]
    with Image.open(paths[0]) as im,Image.open(paths[1]) as other:
        fast=resized(im,1600)
        for tag,src in [('native1MP',im.crop((3072,1024,4096,2048))),('canon1MP',other.crop((2304,1280,3328,2304))),('fast1600',fast)]:
            row=data[tag]=measure(src,sets)
            assert len({row[k]['sha256'] for k,_ in sets[2:]})==1
            row['sameAsR67']=row['r67']['sha256']==row['r686']['sha256']
        data['native12MP']=measure(im.crop((1024,512,5024,3512)),[('r686',2)])
        data['full']=measure(im,[('r686',2),('r688',1)])
        assert data['full']['r686']['sha256']==data['full']['r688']['sha256']
        data['preview']=preview(np.asarray(fast))
        data['cancel']=cancellation(np.asarray(fast))
    assert all(sha(ROOT/k)==v for k,v in hashes.items())
    data['wallSeconds']=now()-start
    (OUT/'benchmark.json').write_text(json.dumps(data,indent=2)+'\n',encoding='utf8')
    print('Finished',data['wallSeconds'])

if __name__=='__main__':
    if len(sys.argv)>1: child(sys.argv[1],*map(int,sys.argv[2:]))
    else: main()
