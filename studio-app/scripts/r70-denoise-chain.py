"""Offline R70. Uses real Worker child, guard, storage, recipe validation and codecs."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import sys
import tempfile
import time
from time import perf_counter as clock
from contextlib import ExitStack

import numpy as np
from PIL import Image
import psutil

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT/'verification/r70-denoise'
CHILD = ROOT/'scripts/r70-denoise-child.py'
PHOTO = ROOT/'verification/r25-samples/singer.jpg'
W = ROOT/'worker/studio_worker'
sys.path.insert(0, str(W.parent))
from studio_worker.config import Limits, Settings
from studio_worker.process import ChildProcess
from studio_worker.storage import file_hash
from studio_worker.imaging import resized

MB = 2**20
A = dict(exposureEv=.20, shadows=.12, contrast=.06, saturation=.04)
B = dict(A, exposureEv=-.25, temperatureOffset=.18)
BASE = (.35, A)
SERIES = [BASE, (.12,A), (.50,A), (.85,A), (1,A), (0,A), BASE, (.35,B), (.85,B), (.35,B), BASE]
REFS = [SERIES[i] for i in (0,1,2,3,4,5,7,8)]


def stats(values):
    return {k:round(float(v),2) for k,v in [('n',len(values)), ('min',min(values)),
            ('median', np.median(values)),('p95',np.percentile(values,95)),('max',max(values))]}


def job(tag, mode='direct', seq=None, kind='fast', threads=6):
    return dict(tag=tag,mode=mode,seq=seq or [BASE],kind=kind,threads=threads)


def make_task(item, spec):
    amount, params = item['seq'][0]
    recipe = dict(schemaVersion=2,source=dict(photoId='isolated',originalSha256=spec['sha256'],orientation=1),
                  colorNodes=[dict(id='tone',enabled=True,kind='BASIC_COLOR',version=1,params=params)],
                  detail=dict(denoise=amount,clarity=.10))
    kind = item['kind']
    req = dict(recipe=recipe)
    if kind in ('png','jpeg'):
        req.update(options=dict(format=kind.upper(),quality=95))
    else:
        req.update(previewQuality='FAST' if kind=='fast' else 'EXACT',maxEdge=1600)
        if kind=='crop':
            req.update(maxEdge=256,detailRegion=dict(x=.55,y=.38),basisRevisionId='r70',draftHash='offline')
    return dict(job=dict(type='EXPORT' if 'options' in req else 'PREVIEW',photoId='isolated',request=req),
                input=spec,outputPrefix='tmp/'+item['tag']+'/out/')


class ProbeChild(ChildProcess):
    def __init__(self, item, spec, settings):
        self.item = item
        self.start = clock()
        super().__init__(make_task(item, spec), settings, time.monotonic()+300)

    def command(self):
        if self.item['mode']=='worker':
            return super().command()
        return [sys.executable,'-B','-X','utf8',str(CHILD),self.item['mode'],str(self.item['threads']),
                json.dumps(self.item['seq'],separators=(',',':'))]


def sample(processes):
    rss = private = 0
    for proc in processes:
        try:
            m = proc.memory_info()
        except psutil.NoSuchProcess:
            continue
        rss += m.rss
        private += m.private
    return rss, private


def group(settings, spec, jobs):
    start = clock()
    with ExitStack() as stack:
        children = []
        for item in jobs:
            p = ProbeChild(item, spec, settings)
            stack.callback(p.close)
            children.append(p)
        events = [[] for p in children]
        probes = {p.process.pid:psutil.Process(p.process.pid) for p in children}
        roots = list(probes.values())
        peak_rss = peak_private = samples = 0
        while True:
            done = True
            for p, ev in zip(children,events):
                if p.failure:
                    raise RuntimeError((p.failure,p.item))
                for msg in p.drain():
                    if msg['event']=='error':
                        raise RuntimeError((msg,p.item))
                    if msg['event']=='result':
                        p.reply = clock()
                    ev.append(msg)
                if p.process.poll() is None or p.reader.is_alive():
                    done = False
            if samples % 8 == 0:
                for root in roots:
                    try:
                        for proc in root.children(recursive=True):
                            probes[proc.pid] = proc
                    except psutil.NoSuchProcess:
                        pass
            rss, private = sample(probes.values())
            peak_rss = max(peak_rss,rss)
            peak_private = max(peak_private,private)
            samples += 1
            if done:
                break
            time.sleep(.01)
        wall = clock()-start
        result = dict(peakRssMiB=round(peak_rss/MB,2),peakPrivateMiB=round(peak_private/MB,2),
                      samples=samples,wallMs=round(1000*wall,2),jobs=[])
        for p, ev in zip(children,events):
            ev.extend(p.drain())
            assert p.process.returncode==0 and not p.failure and ev[-1]['event']=='result', (p.item,ev[-2:])
            assert len([e for e in ev if e['event']=='result'])==1
            payload = ev[-1]
            batch = payload.get('batch',[payload])
            assert len(batch)==len(p.item['seq'])
            assert sum(e.get('stage')=='OUTPUT_READY' for e in ev)==len(batch)
            result['jobs'].append(dict(**p.item,replyMs=round(1000*(p.reply-p.start),2),
                            guardPeakMiB=round(p.peak_rss/MB,2),batch=batch))
    print([j['tag'] for j in jobs],result['wallMs'],result['peakRssMiB'],
          [j['replyMs'] for j in result['jobs']],flush=True)
    return result


def pixels(im):
    h = hashlib.sha256()
    for y in range(0,im.height,128):
        h.update(im.crop((0,y,im.width,min(im.height,y+128))).tobytes())
    return h.hexdigest()


def compare(a,b):
    err = np.abs(np.asarray(a,dtype=np.int16)-np.asarray(b))
    return dict(changed=int(np.any(err>0,axis=2).sum()),maxAbs=int(err.max()),
                mae=round(float(err.mean()),6),rmse=round(float(np.sqrt(np.mean(err.astype(float)**2))),6))


def validate(root, groups):
    refs, records, paths = {}, {}, {}
    checks = dict(repeats=0, warm=0, parallel=0, total=0, fileHashChanges=0)
    for event in groups:
        for j in event['jobs']:
            tag = j['tag']
            records[tag] = j
            last = None
            for i, ((amount, params), x) in enumerate(zip(j['seq'],j['batch'])):
                assert len(x['outputs'])==1
                output = x['outputs'][0]
                path = root/output['tempKey']
                assert path.is_relative_to(root) and output['size']==path.stat().st_size and file_hash(path)==output['sha256']
                if not i:
                    paths[tag] = path
                checks['total'] += 1
                kind = j['kind']
                with Image.open(path) as im:
                    assert im.size == dict(fast=(1600,1068),exact=(1600,1068),crop=(256,256),
                                           png=(6073,4053),jpeg=(6073,4053))[kind]
                    assert im.mode=='RGB' and im.info.get('icc_profile') and not im.getexif()
                    x['pixels'] = pixels(im)
                if kind in ('fast','exact','crop'):
                    assert x['metrics']['effectivePreviewQuality']==('FAST' if kind=='fast' else 'EXACT')
                method = 'worker' if j['mode']=='worker' and amount else 'r68'
                key = (method,kind,amount,tuple(sorted(params.items())))
                if key in refs:
                    assert refs[key]['pixels']==x['pixels'], (tag,i)
                    checks['fileHashChanges'] += int(refs[key]['outputs'][0]['sha256']!=output['sha256'])
                    checks['repeats'] += 1
                    checks['warm'] += int(j['mode'] in ('session','fields'))
                    checks['parallel'] += int(len(event['jobs'])>1)
                else:
                    assert len(event['jobs'])==1 and j['mode'] in ('direct','worker')
                    refs[key] = x
                if j['mode'] in ('session','fields'):
                    probe = x['probe']
                    assert probe['decodedHit']==probe['proxyHit']==(i>0 and j['mode']=='session')
                    assert probe['path']==('off' if not amount else ('build' if params!=last else 'hit'))
                    if amount:
                        last = params
    assert len(set(records['ref'+str(i)]['batch'][0]['pixels'] for i in range(len(REFS))))==len(REFS)
    assert records['ref0']['batch'][0]['pixels'] != records['worker']['batch'][0]['pixels']
    with Image.open(paths['export']) as full:
        box = records['crop']['batch'][0]['metrics']['detailRegion']
        l,t = box['left'],box['top']
        with Image.open(paths['crop']) as cut:
            checks['nativeCrop'] = compare(cut,full.crop((l,t,l+256,t+256)))
            assert not checks['nativeCrop']['changed']
        # Independent reference using the same product encoder and final resampling.
        from studio_worker.rendering import encode
        from studio_worker.storage import Storage
        for source,tag in [(resized(full,1600),'exact'),(full,'jpg')]:
            ref = encode(Storage(root),f'tmp/ref-{tag}/out/','PREVIEW',source,'JPEG',95)
            with Image.open(root/ref['tempKey']) as im:
                assert pixels(im)==records[tag]['batch'][0]['pixels']
                checks[tag+'MatchesExport'] = True
    with Image.open(paths['exact']) as exact, Image.open(paths['ref0']) as fast:
        checks['fastVsExact'] = compare(fast,exact)
    with Image.open(paths['ref5']) as off, Image.open(paths['ref0']) as on:
        checks['onVsOff'] = compare(on,off)
    return checks


def run():
    OUT.mkdir(exist_ok=True)
    protocol = ROOT/'verification/r61-denoise/protocol.json'
    frozen = ROOT/'verification/r68-denoise/benchmark.json'
    source = next(s for s in json.loads(protocol.read_text('utf-8-sig'))['samples'] if s['id']=='singer')
    paths = [Path(__file__).resolve(),CHILD,PHOTO,protocol,frozen,ROOT/'scripts/r68_denoise.py',
             ROOT/'verification/r68-denoise/r68.dll', *sorted(W.glob('*.py'))]
    hashes = {p.relative_to(ROOT).as_posix():file_hash(p) for p in paths}
    assert file_hash(PHOTO)==source['provenance']['sha256']
    for k,v in json.loads(frozen.read_text('utf8'))['sha256'].items():
        if k in ('scripts/r68_denoise.py','verification/r68-denoise/r68.dll'):
            assert hashes[k]==v
    limits = Limits()
    groups = []
    report = dict(sha256=hashes,python=sys.version,limits=limits.to_dict(),machine=os.environ.get('PROCESSOR_IDENTIFIER'),
                  logical=psutil.cpu_count(),physical=psutil.cpu_count(False),groups=groups,productionIntegrated=False)
    with tempfile.TemporaryDirectory(dir=OUT,prefix='isolated-') as temp:
        root = Path(temp)
        path = root/'originals/singer.jpg'
        path.parent.mkdir()
        shutil.copyfile(PHOTO,path)
        spec = dict(storageKey='originals/singer.jpg',size=path.stat().st_size,sha256=file_hash(path))
        assert spec['sha256']==source['provenance']['sha256']
        settings = Settings(root,'','','offline',limits)
        def test(*jobs):
            groups.append(group(settings,spec,jobs))
        for i, item in enumerate(REFS):
            test(job(f'ref{i}',seq=[item]))
        test(job('worker','worker'))
        test(job('off','worker',[SERIES[5]]))
        test(job('fields','fields',SERIES))
        test(job('session','session',SERIES*3))
        test(job('dualA',seq=[BASE]),job('dualB',seq=[REFS[7]]))
        test(*(job(f'four{i}',seq=[REFS[k]],threads=3) for i,k in enumerate([0,2,6,7])))
        test(job('export',kind='png'))
        test(job('jpg',kind='jpeg'))
        test(job('crop',kind='crop'))
        test(job('exact',kind='exact'))
        test(job('mixExport',kind='jpeg',threads=4),job('mixPreview','session',SERIES,threads=3))
        test(job('parallelExport1',kind='jpeg',threads=4),job('parallelExport2',kind='jpeg',threads=4))
        report['checks'] = validate(root,groups)
        assert not any(root.rglob('*.part')) and file_hash(path)==spec['sha256']
        report['checks'].update(noPartialOutputs=True,sourceIntact=True)
    assert all(file_hash(ROOT/k)==v for k,v in hashes.items())
    jobs = {j['tag']:j for g in groups for j in g['jobs']}
    report['stats'] = dict(directReply=stats([jobs['ref'+str(i)]['replyMs'] for i in range(len(REFS)) if i!=5]))
    for tag in ('fields','session','mixPreview'):
        for key in ('hit','build'):
            probes = [x['probe'] for x in jobs[tag]['batch'] if x['probe']['path']==key]
            report['stats'][tag+'-'+key] = {k:stats([p[k] for p in probes]) for k in ('taskMs','denoiseMs','rssMiB')}
    (OUT/'results.json').write_text(json.dumps(report,indent=2,allow_nan=False)+'\n','utf8')
    print(report['checks'],report['stats'])


if __name__ == '__main__':
    run()
