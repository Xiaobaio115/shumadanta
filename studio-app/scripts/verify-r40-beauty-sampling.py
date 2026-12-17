"""R40 licensed-photo sampling comparison; isolated CPU runs, no services.
Run prepare, generate recipes with the matching .mjs, then render.
"""
from pathlib import Path
import argparse, copy, hashlib, json, math, os, sys, time
from datetime import datetime, timezone
os.environ.update(OMP_NUM_THREADS='2', OPENBLAS_NUM_THREADS='1', MPLBACKEND='Agg')
sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'worker'))
import numpy as np
from PIL import Image, ImageDraw
from studio_worker.imaging import decode_image, local_adjustments
from studio_worker.config import Limits
from studio_worker.recipe import DEFAULTS, validate_recipe
SAFE = ('closed-eyes-hat.jpg', 'closed-eyes-event.jpg', 'closed-eyes-color.jpg', 'group-four.jpg', 'singer.jpg')

def sha(path):
    with Path(path).open('rb') as f: return hashlib.file_digest(f, 'sha256').hexdigest()

def stamp(): return datetime.now(timezone.utc).isoformat()
def write(path, value): path.write_text(json.dumps(value, ensure_ascii=False, indent=2)+'\n', encoding='utf-8')
def rel(path): return Path(path).relative_to(ROOT).as_posix()

def checked_run(value):
    path = Path(value).resolve()
    if not path.is_relative_to(ROOT / '.run') or not path.name.startswith('r40-'):
        raise ValueError('Use a unique studio-app/.run/r40-* directory')
    return path

def prepare(run):
    run.mkdir(parents=True, exist_ok=False)
    manifest_path = ROOT / 'verification/r25-samples/manifest.json'
    landmark_path = ROOT / 'verification/r25-quality/landmarks.json'
    manifest = json.loads(manifest_path.read_text('utf-8'))['samples']
    detections = json.loads(landmark_path.read_text('utf-8'))['samples']
    report = {'startedAt': stamp(), 'scope': 'Five licensed originals; frozen real detections; PIL sRGB proxy, not browser sampling acceptance.',
              'manifestSha256': sha(manifest_path), 'landmarksSha256': sha(landmark_path), 'samples': []}
    for name in SAFE:
        source = next(s for s in manifest if s['filename'] == name)
        path = ROOT / source['localPath']
        assert path.parent == ROOT/'verification/r25-samples' and source['status'] == 'downloaded' and not source.get('excluded')
        assert sha(path) == source['sha256']
        decoded = decode_image(path, Limits())
        assert not decoded.raw_linear
        with decoded.image as original:
            image = original.convert('RGB')
        width, height = image.size
        reference = run / (path.stem + '-source.png'); image.save(reference)
        image.thumbnail((1600, 1600), Image.Resampling.LANCZOS)
        proxy = run / (path.stem + '.rgba'); proxy.write_bytes(image.convert('RGBA').tobytes())
        detection = next(s['metrics']['faceDetection'] for s in detections if s['file'] == name)
        assert [width,height] == [detection['width'],detection['height']] and detection['sourceSha256'] == source['sha256']
        report['samples'].append({'file': name, 'source': source, 'width': width, 'height': height,
            'reference': rel(reference), 'referenceSha256': sha(reference), 'proxy': rel(proxy), 'proxySha256': sha(proxy),
            'proxyWidth': image.width, 'proxyHeight': image.height, 'detection': detection})
        image.close()
    report['finishedAt'] = stamp(); write(run/'input.json', report)
    print(json.dumps({'status': 'prepared', 'run': rel(run), 'samples': len(report['samples'])}), flush=True)

def safety(original, image, layers):
    # Independent ellipse/core geometry; never calls the product mask rasterizer.
    w,h = original.size; x = (np.arange(w)[None,:]+.5)/w
    changed = maximum = outside = protected = total = 0
    for top in range(0,h,64):
        bottom = min(h,top+64); y = (np.arange(top,bottom)[:,None]+.5)/h
        diff = np.abs(np.asarray(image.crop((0,top,w,bottom)),dtype=np.int16) - np.asarray(original.crop((0,top,w,bottom)),dtype=np.int16)).max(2)
        union = np.zeros(diff.shape, dtype=bool); cores = np.zeros_like(union)
        for layer in layers:
            m=layer['mask']; assert m['kind']=='PROTECTED_RADIAL' and not m['inverted'] and m['protection']==1
            u=(x-m['x1'])/(m['x2']-m['x1']); v=(y-m['y1'])/(m['y2']-m['y1'])
            union |= np.hypot(2*u-1,2*v-1)<=1.00001
            for f in m['features']:
                if not f['enabled']: continue
                c,s=math.cos(math.radians(f['angle'])),math.sin(math.radians(f['angle'])); dx=u-f['x']; dy=v-f['y']
                cores |= np.hypot((c*dx+s*dy)/f['rx'],(-s*dx+c*dy)/f['ry'])<=.65
        if (~union).any(): outside=max(outside,int(diff[~union].max()))
        if cores.any(): protected=max(protected,int(diff[cores].max()))
        changed+=int(np.count_nonzero(diff)); maximum=max(maximum,int(diff.max())); total+=int(diff.sum())
    return dict(changedPixels=changed,maxChannelDifference=maximum,meanMaxChannelDifference=total/(w*h),outsideMaxChange=outside,protectedCoreMaxChange=protected)

def delta(before, after):
    changed=maximum=0
    for top in range(0,before.height,128):
        box=(0,top,before.width,min(before.height,top+128))
        d=np.abs(np.asarray(before.crop(box),dtype=np.int16)-np.asarray(after.crop(box),dtype=np.int16)).max(2)
        changed+=int(np.count_nonzero(d)); maximum=max(maximum,int(d.max()))
    return dict(changedPixels=changed,maxChannelDifference=maximum)

def render(run):
    source=run/'recipes.json'; data=json.loads(source.read_text('utf-8'))
    inputs={rel(p):sha(p) for p in (ROOT/'worker/studio_worker').glob('*.py')}
    inputs.update(data['productHashes']); inputs[rel(source)]=sha(source)
    report={'status':'running','startedAt':stamp(),'scope':'Current production TypeScript sampling + unchanged full-size CPU worker. Old branch reconstructed explicitly. Single-face equal recipes rendered once and shared as an identity control. No semantic skin/occlusion or population-quality claim.',
            'inputs':inputs,'samples':[]}
    assert [s['file'] for s in data['samples']]==list(SAFE)
    for sample in data['samples']:
        assert sha(ROOT/sample['source']['localPath'])==sample['source']['sha256']
        assert sha(ROOT/sample['reference'])==sample['referenceSha256']
        original=Image.open(ROOT/sample['reference']).convert('RGB'); images={'Original':original}
        entry={'file':sample['file'],'sourceSha256':sample['source']['sha256'],'dimensions':list(original.size),
               'sampling':sample['sampling'],'variants':[],'crops':[]}
        for level in ('NATURAL','BALANCED','POLISHED'):
            pair={}; old_layers=None
            for variant in ('before','after'):
                layers=sample[variant][level]
                recipe=copy.deepcopy(DEFAULTS); recipe['source']={'photoId':'00000000-0000-4000-8000-000000000040','originalSha256':sample['source']['sha256'],'orientation':1};recipe['localAdjustments']=layers
                validate_recipe(recipe,recipe['source']['photoId'],recipe['source']['originalSha256'])
                started=time.monotonic(); identical=variant=='after' and layers==old_layers
                image=pair['before'] if identical else local_adjustments(original.copy(),layers,lambda *args:None)
                metrics=safety(original,image,layers)
                assert metrics['outsideMaxChange']==0 and metrics['protectedCoreMaxChange']==0, (sample['file'],level,variant,metrics)
                assert metrics['changedPixels']>0, (sample['file'],level,variant,'unexpected no-op')
                output=run/(Path(sample['file']).stem+'-'+level+'-'+('before' if identical else variant)+'.png')
                if not identical: image.save(output)
                recipe_file=run/(Path(sample['file']).stem+'-'+level+'-'+variant+'-recipe.json');write(recipe_file,recipe)
                entry['variants'].append(dict(level=level,variant=variant,**metrics,rendered=not identical,identicalRecipeControl=identical,
                    output=rel(output),outputSha256=sha(output),recipe=rel(recipe_file),recipeSha256=sha(recipe_file),seconds=round(time.monotonic()-started,3)))
                pair[variant]=image; images[level+'-'+variant]=image
                if variant=='before': old_layers=layers
                print(sample['file'],level,variant,json.dumps(metrics),flush=True)
            entry['variants'][-1]['beforeAfter']=delta(pair['before'],pair['after'])
        for index,layer in enumerate(sample['after']['NATURAL']):
            cfg=layer['params']['skinRange']; w,h=original.size; cx=int(cfg['sampleX']*w); cy=int(cfg['sampleY']*h)
            left=max(0,min(w-320,cx-160)); top=max(0,min(h-320,cy-160)); box=(left,top,min(w,left+320),min(h,top+320))
            cw,ch=box[2]-left,box[3]-top; labels=['Original','NATURAL-before','NATURAL-after','BALANCED-after','POLISHED-after']
            sheet=Image.new('RGB',(cw*len(labels),ch+30),'#202020'); draw=ImageDraw.Draw(sheet)
            for j,label in enumerate(labels):
                sheet.paste(images[label].crop(box),(j*cw,30));draw.text((j*cw+4,8),label,fill='white')
            output=run/(Path(sample['file']).stem+'-face-'+str(index+1)+'-comparison.png'); sheet.save(output);sheet.close()
            entry['crops'].append({'file':rel(output),'sha256':sha(output),'nativeBox':list(box)})
        report['samples'].append(entry);write(run/'results.json',report)
        for image in {id(im):im for im in images.values()}.values(): image.close()
    assert all(sha(ROOT/p)==h for p,h in inputs.items())
    report.update(status='passed-pixel-checks-awaiting-visual-review',finishedAt=stamp(),scriptSha256=sha(__file__))
    write(run/'results.json',report);print(json.dumps({'status':report['status'],'report':rel(run/'results.json')}),flush=True)

if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('action',choices=['prepare','render']);parser.add_argument('run')
    args=parser.parse_args();{'prepare':prepare,'render':render}[args.action](checked_run(args.run))
