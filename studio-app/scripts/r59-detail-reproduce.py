"""R59 bounded detail reproduction. Offline; writes only verification/r59-detail.
Run: .venv/Scripts/python.exe -B -X utf8 scripts/r59-detail-reproduce.py
Existing frozen tasks are hash-validated and reused, never silently rerun.
"""
from __future__ import annotations
import os
for key, value in {'OMP_NUM_THREADS':'2','OPENBLAS_NUM_THREADS':'1','MKL_NUM_THREADS':'1','NUMEXPR_NUM_THREADS':'1','PYTHONDONTWRITEBYTECODE':'1'}.items():
    os.environ[key] = value
import ast, copy, hashlib, importlib.metadata, json, math, socket, subprocess, sys, threading, time, uuid
from datetime import datetime
from pathlib import Path
ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / 'verification/r59-detail'
R43 = '.run/r43-raw-detail-e862ad83-5b50-4bee-9180-0de63a5e0486'
PAIR = '.run/r43-canon-iso-pair-web-b6f38129-4ee6-4e8c-90be-0de925c8f4fc'

def sha(path):
    with Path(path).open('rb') as f: return hashlib.file_digest(f, 'sha256').hexdigest()
def rel(path): return Path(path).resolve().relative_to(ROOT).as_posix()
def read(path): return json.loads(Path(path).read_text('utf8'))
def write(path, data): Path(path).write_text(json.dumps(data, ensure_ascii=False, indent=2)+'\n', encoding='utf8')
def now(): return datetime.now().astimezone().isoformat()
def deny(*a, **kw): raise RuntimeError('R59 computation has network disabled')
def pixels(path):
    from PIL import Image
    with Image.open(path) as im:
        return {'sha256':sha(path), 'pixelsSha256':hashlib.sha256(im.tobytes()).hexdigest(),
                'size':list(im.size), 'mode':im.mode, 'iccPresent':bool(im.info.get('icc_profile'))}
def functions(path):
    tree = ast.parse(Path(path).read_text('utf8'))
    return {n.name:hashlib.sha256(ast.dump(n, include_attributes=False).encode()).hexdigest()
            for n in tree.body if isinstance(n, ast.FunctionDef)}

def child(spec_path):
    spec = read(spec_path)
    sys.path.insert(0, str(OUT/'source'))
    socket.create_connection = socket.socket.connect = socket.socket.connect_ex = deny
    import psutil
    from studio_worker.config import Limits
    from studio_worker.rendering import execute_task
    limits = Limits()
    start = time.monotonic(); peak = [psutil.Process().memory_info().rss]
    done = threading.Event(); stages = []
    def monitor():
        while not done.wait(.05):
            peak[0] = max(peak[0], psutil.Process().memory_info().rss)
            if peak[0] > limits.memory_bytes or time.monotonic()-start > limits.max_seconds:
                write(spec['result']+'.abort.json', {'peakRssBytes':peak[0], 'seconds':time.monotonic()-start})
                os._exit(3)
    threading.Thread(target=monitor, daemon=True).start()
    def progress(stage, amount):
        if not stages or stages[-1]['stage'] != stage:
            stages.append({'stage':stage, 'seconds':time.monotonic()-start})
    result = execute_task(spec['task'], OUT/'data', limits, progress)
    duration = time.monotonic()-start
    peak[0] = max(peak[0], psutil.Process().memory_info().rss); done.set()
    output = OUT/'data'/result['outputs'][0]['tempKey']
    result.update(measurement={'seconds':duration, 'peakRssBytes':peak[0], 'rssSamplingSeconds':.05,
                              'scope':'fresh worker process; execute_task including decode/render/PNG encode'},
                  stages=stages, image=pixels(output), output=rel(output), specSha256=sha(spec_path),
                  effectiveQuality={'value':'EXACT', 'basis':'EXPORT uses complete decoded image; FAST reduction is PREVIEW-only',
                                    'workerEmitsEffectivePreviewQuality':False},
                  finishedAt=now())
    assert result['image']['sha256'] == result['outputs'][0]['sha256']
    write(spec['result'], result)


def freeze():
    if (OUT/'protocol.json').exists(): return read(OUT/'protocol.json')
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT/'source/studio_worker').mkdir(parents=True)
    (OUT/'data/originals').mkdir(parents=True)
    (OUT/'tasks').mkdir(); (OUT/'crops').mkdir()
    r34 = read(ROOT/'verification/r34-detail/quality.json')
    r43 = read(ROOT/R43/'report.json'); pair = read(ROOT/PAIR/'protocol.json')
    samples = []
    for row in r34['samples']:
        s = row['sourceManifestEntry']
        samples.append({'id':Path(s['filename']).stem, 'path':s['localPath'], 'sha256':s['sha256'],
                        'orientation':row['decodeMetadata']['orientation'], 'size':row['decodedSize'],
                        'crops':row['cropBoxes'], 'provenance':s, 'historicalGroup':'R34'})
    boxes = read(ROOT/R43/'crops.frozen.json')
    for row in r43['samples']:
        samples.append({'id':row['id'], 'path':Path(row['localPath']).as_posix(), 'sha256':row['sha256'],
                        'orientation':row['orientation'], 'size':row['neutral']['size'],
                        'crops':boxes[row['id']], 'provenance':{k:row[k] for k in ['author','license','sourceUrl','exif']},
                        'historicalGroup':'R43-RAW'})
    selected = {'r1c2':[2689,622,2945,878], 'r2c2':[2689,1748,2945,2004], 'r3c2':[2689,2874,2945,3130]}
    for iso in [6400,100]:
        p = pair if iso == 6400 else pair['reference']
        samples.append({'id':f'canon-pair-{iso}', 'path':p['file'], 'sha256':p['sha256'],
                        'orientation':1, 'size':pair['dimensions'], 'crops':selected,
                        'provenance':pair, 'historicalGroup':'R43-PAIR', 'iso':iso})
    protected = {}
    refs = ['contracts/R59-EXIT-AUDIT.md','contracts/R43-RAW-COMPATIBILITY-QUALITY.md',
            'contracts/R43-DETAIL-QUALITY-BASELINE.md','contracts/R43-JPEG-REPAIR-RESULTS.md',
            'scripts/r34-detail-quality.py','scripts/verify-r43-raw-detail.py','scripts/r43-iso-pair-crops.py',
            'scripts/jpeg_repair_candidates.py','scripts/verify-r43-jpeg-nlm.py',
            R43+'/report.json',R43+'/visual-review.json',R43+'/crops.frozen.json',
            PAIR+'/report.json',PAIR+'/protocol.json']
    refs += [rel(p) for p in (ROOT/'verification/r34-detail').iterdir() if p.is_file()]
    for p in refs: protected[p] = sha(ROOT/p)
    sources = {}
    for p in sorted((ROOT/'worker/studio_worker').glob('*.py')):
        sources[rel(p)] = sha(p)
        (OUT/'source/studio_worker'/p.name).write_bytes(p.read_bytes())
    for s in samples:
        p = ROOT/s['path']; assert sha(p) == s['sha256'], s['id']
        protected[s['path']] = s['sha256']
        dest = OUT/'data/originals'/(s['id']+p.suffix.lower())
        dest.write_bytes(p.read_bytes()); s['storageKey'] = 'originals/'+dest.name
        s['photoId'] = str(uuid.uuid5(uuid.NAMESPACE_URL, 'r59-detail/'+s['id']))
    old_functions = functions(ROOT/R43/'source/studio_worker/creative.py')
    current_functions = functions(ROOT/'worker/studio_worker/creative.py')
    reuse = {'R34':{'wholeWorkerSame':False, 'reason':'Historical detail is direct apply_detail after neutral render; full current EXPORT chain missing'},
             'R43-RAW':{'changedWorkerFiles':[p for p,h in r43['workerSources'].items() if p in sources and sources[p]!=h],
                        'functionAstEquality':{k:old_functions.get(k)==current_functions.get(k) for k in ['_box','_smooth','_filtered','apply_detail']},
                        'reason':'Keep historic failure evidence; current full export and process-replay receipts absent'},
             'R43-PAIR':{'reason':'Existing .75 colorDenoise export/registration retained as provenance; does not test denoise .35 or clarity .30'}}
    protocol = {'schema':1, 'frozenAt':now(), 'runnerSha256':sha(__file__), 'workerSources':sources,
                'protectedInputs':protected, 'reuseAssessment':reuse, 'samples':samples,
                'variants':{'neutral':None, 'zero':{'denoise':0,'clarity':0},
                            'denoise':{'denoise':.35,'clarity':0}, 'clarity':{'denoise':0,'clarity':.30}},
                'processReplay':[{'sample':'closed-eyes-hat','variant':'denoise'}, {'sample':'canon-m5','variant':'denoise'}],
                'pipeline':'fresh process -> execute_task EXPORT -> validated recipe -> original decode -> full render -> PNG -> fixed ROI',
                'noCandidate':True, 'qualityThresholdsAddedOrChanged':False,
                'metrics':'descriptive encoded-luma adjacent difference and RMS Laplacian; contain texture AND noise; never acceptance gates',
                'limits':{'max_pixels':25000000,'memory_bytes':2147483648,'max_seconds':300},
                'versions':{k:importlib.metadata.version(k) for k in ['numpy','Pillow','rawpy','psutil']},
                'scopeLimits':['No new material, recompression, SR, services, browser or desktop',
                               'Worker disk recipe replay is not application save/backend restart acceptance',
                               'ISO pair comprises different exposures, not clean ground truth']}
    write(OUT/'protocol.json', protocol)
    return protocol


def task(s, variant, protocol, replay=False):
    label = s['id']+'-'+variant+('-replay' if replay else '')
    spec_path = OUT/'tasks'/(label+'.json'); result_path = OUT/'tasks'/(label+'-result.json')
    if not spec_path.exists():
        if replay:
            original = read(OUT/'tasks'/(s['id']+'-'+variant+'.json'))
            request = copy.deepcopy(original['task'])
        else:
            from studio_worker.recipe import DEFAULTS
            recipe = copy.deepcopy(DEFAULTS)
            recipe['source'] = {'photoId':s['photoId'],'originalSha256':s['sha256'],'orientation':s['orientation']}
            detail = protocol['variants'][variant]
            if detail is None: recipe.pop('detail',None)
            else: recipe['detail'].update(detail)
            request = {'job':{'id':str(uuid.uuid4()),'type':'EXPORT','photoId':s['photoId'],
                              'revisionId':str(uuid.uuid4()), 'request':{'recipe':recipe,'options':{'format':'PNG','quality':95}}},
                       'input':{'storageKey':s['storageKey'],'size':(ROOT/s['path']).stat().st_size,'sha256':s['sha256']}}
        attempt = str(uuid.uuid4()); request['job']['id'] = str(uuid.uuid4())
        request.update(outputPrefix=f"tmp/{request['job']['id']}/{attempt}/", attemptId=attempt, leaseToken=str(uuid.uuid4()))
        write(spec_path, {'task':request,'result':str(result_path)})
    if result_path.exists():
        result = read(result_path)
        assert result['specSha256']==sha(spec_path) and sha(ROOT/result['output'])==result['image']['sha256']
        print('reuse completed',label,flush=True); return result
    print('start',label,flush=True)
    completed = subprocess.run([sys.executable,'-B','-X','utf8',str(Path(__file__).resolve()),'--task',str(spec_path)],
                               capture_output=True,text=True,encoding='utf8',timeout=320,
                               creationflags=subprocess.CREATE_NO_WINDOW if os.name=='nt' else 0)
    (OUT/'tasks'/(label+'.log')).write_text(completed.stdout+'\n'+completed.stderr,encoding='utf8')
    if completed.returncode: raise RuntimeError(label+': '+completed.stderr[-2000:])
    result = read(result_path)
    assert result['image']['size']==s['size'] and result['image']['iccPresent']
    print('done',label,round(result['measurement']['seconds'],2),'seconds',flush=True)
    return result


def sheet(path, images, labels):
    from PIL import Image, ImageDraw
    w,h = images[0].size
    canvas = Image.new('RGB',(w*len(images)+12*(len(images)-1),h+32),'#202225')
    draw = ImageDraw.Draw(canvas)
    for i,(im,label) in enumerate(zip(images,labels)):
        canvas.paste(im,(i*(w+12),32)); draw.text((i*(w+12)+5,9),label,fill='white')
    canvas.save(path);canvas.close()

def metrics(a,b):
    import numpy as np
    a=np.asarray(a,dtype=np.float64);b=np.asarray(b,dtype=np.float64)
    y=b@np.array([.2126,.7152,.0722])
    lap=4*y[1:-1,1:-1]-y[:-2,1:-1]-y[2:,1:-1]-y[1:-1,:-2]-y[1:-1,2:]
    return {'rgbMaeToNeutral':float(np.abs(a-b).mean()),
            'lumaAdjacentAbsMean':float((np.abs(np.diff(y,axis=0)).mean()+np.abs(np.diff(y,axis=1)).mean())/2),
            'lumaLaplacianRms':float(np.sqrt(np.mean(lap**2))),
            'changedPixelFraction':float(np.any(a!=b,axis=2).mean())}

def summarize_sample(s,results):
    from PIL import Image
    row={'id':s['id'],'results':results,'rois':[],
         'zeroEqualsNeutralPixels':results['zero']['image']['pixelsSha256']==results['neutral']['image']['pixelsSha256'],
         'clarityRadius':min(16,max(1,math.floor(min(s['size'])*.003+.5))), 'denoiseKernel':[3,3]}
    assert row['zeroEqualsNeutralPixels']
    images = {v:Image.open(ROOT/r['output']) for v,r in results.items() if v!='zero'}
    for name,box in s['crops'].items():
        crops={v:im.crop(box).convert('RGB') for v,im in images.items()}
        prefix=s['id']+'-'+name
        for v,im in crops.items():im.save(OUT/'crops'/(prefix+'-'+v+'.png'))
        target=OUT/'crops'/(prefix+'-compare.png')
        sheet(target,list(crops.values()),['neutral / 100%','denoise .35 / 100%','clarity .30 / 100%'])
        obs={'name':name,'box':box,'sheet':rel(target),'metrics':{v:metrics(crops['neutral'],im) for v,im in crops.items()}}
        if s['historicalGroup']=='R34':
            obs['historicalPixelComparison']={}
            for v,im in crops.items():
                old=ROOT/'verification/r34-detail'/(prefix+('-original.png' if v=='neutral' else '-'+v+'.png'))
                with Image.open(old) as previous:
                    obs['historicalPixelComparison'][v]={'path':rel(old),'equal':previous.convert('RGB').tobytes()==im.tobytes()}
        row['rois'].append(obs)
        for im in crops.values():im.close()
    for im in images.values():im.close()
    return row


def main():
    protocol=freeze()
    assert sha(__file__)==protocol['runnerSha256'], 'Frozen runner changed; do not overwrite prior experiment'
    for p,h in protocol['workerSources'].items():
        assert sha(OUT/'source/studio_worker'/Path(p).name)==h
    sys.path.insert(0,str(OUT/'source'))
    socket.create_connection = socket.socket.connect = socket.socket.connect_ex = deny
    report={'status':'running','startedAt':now(),'protocolSha256':sha(OUT/'protocol.json'),
            'qualityAccepted':False,'productionIntegrated':False,'candidateExperiments':0,'samples':[], 'replay':[]}
    try:
        for s in protocol['samples']:
            results={v:task(s,v,protocol) for v in protocol['variants']}
            report['samples'].append(summarize_sample(s,results));write(OUT/'report.json',report)
        for replay in protocol['processReplay']:
            s=next(s for s in protocol['samples'] if s['id']==replay['sample'])
            result=task(s,replay['variant'],protocol,True)
            first=next(r for r in report['samples'] if r['id']==s['id'])['results'][replay['variant']]
            equal=result['image']['pixelsSha256']==first['image']['pixelsSha256']
            assert equal
            report['replay'].append({**replay,'pixelsEqual':equal,'pngBytesEqual':result['image']['sha256']==first['image']['sha256'],
                                     'result':result, 'scope':'same saved task recipe, fresh worker process; no backend/database/UI save assertion'})
        report['status']='computed-awaiting-visual-review'
    except Exception as error:
        report['status']='failed';report['error']=repr(error);raise
    finally:
        report['protectedInputsChanged']=[p for p,h in protocol['protectedInputs'].items() if sha(ROOT/p)!=h]
        report['currentWorkerChangesDuringRun']=[p for p,h in protocol['workerSources'].items() if sha(ROOT/p)!=h]
        report['frozenWorkerIntact']=all(sha(OUT/'source/studio_worker'/Path(p).name)==h for p,h in protocol['workerSources'].items())
        report['finishedAt']=now(); write(OUT/'report.json',report)
    print(json.dumps({'status':report['status'],'report':rel(OUT/'report.json')},ensure_ascii=False),flush=True)

if __name__=='__main__':
    if len(sys.argv)>1 and sys.argv[1]=='--task':child(Path(sys.argv[2]))
    else:main()
