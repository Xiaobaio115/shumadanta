"""R34 offline comparison on the frozen R33 ARW; writes only verification/r34-edge.
Run: .venv/Scripts/python.exe -B -X utf8 scripts/r34-edge-audit.py
No GUI, server, database, source edits or network. Reuses a validated local cache.
"""
from __future__ import annotations
import copy
import hashlib
import json
import os
from pathlib import Path
import sys
import time
from unittest.mock import patch

sys.dont_write_bytecode = True
os.environ.setdefault('OMP_NUM_THREADS', '2')
os.environ.setdefault('OPENBLAS_NUM_THREADS', '2')
ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / 'verification/r34-edge'
RUN = ROOT / '.run/r33-background-1795847935985'
sys.path.insert(0, str(ROOT / 'worker'))
import numpy as np
from PIL import Image, ImageDraw
from studio_worker import imaging, segment
from studio_worker.config import Limits
from studio_worker.masks import image_tiles


def sha(path):
    with Path(path).open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()


def rel(path):
    return Path(path).relative_to(ROOT).as_posix()


def write_json(name, value):
    (OUT / name).write_text(json.dumps(value, ensure_ascii=False, indent=2) + '\n', 'utf-8')


def log(message):
    print(message, flush=True)


def flatten(image, color='#dedede'):
    if image.mode != 'RGBA':
        return image.convert('RGB')
    result = Image.new('RGBA', image.size, color)
    result.alpha_composite(image)
    return result.convert('RGB')


def sheet(name, images, labels, max_size=None):
    views = [flatten(x) for x in images]
    if max_size:
        for view in views:
            view.thumbnail(max_size, Image.Resampling.LANCZOS)
    w, h = views[0].size
    canvas = Image.new('RGB', (len(views)*w+(len(views)-1)*12, h+36), '#202225')
    draw = ImageDraw.Draw(canvas)
    for i, (view, label) in enumerate(zip(views, labels)):
        canvas.paste(view, (i*(w+12), 36))
        draw.text((i*(w+12)+8, 11), label, fill='white')
        view.close()
    canvas.save(OUT / name)
    canvas.close()


def pixel_diff(actual, expected):
    assert actual.size == expected.size and actual.mode == expected.mode
    total, changed, maximum = 0, 0, 0
    count = actual.width*actual.height*len(actual.getbands())
    for box in image_tiles(*actual.size):
        a = np.asarray(actual.crop(box)).astype(np.int16)
        b = np.asarray(expected.crop(box)).astype(np.int16)
        diff = np.abs(a-b)
        total += int(diff.sum())
        changed += int(np.count_nonzero(np.any(diff != 0, axis=-1)))
        maximum = max(maximum, int(diff.max()))
    return {'maxChannelError': maximum, 'meanChannelError': total/count, 'changedPixels': changed,
            'pixelExact': maximum == 0}


def alpha_image(mask, size):
    image = Image.new('L', size)
    for left, top, right, bottom in image_tiles(*size):
        a = imaging.mask_weights(mask, *size, top, bottom, left, right)
        image.paste(Image.fromarray(np.rint(a*255).astype(np.uint8)), (left, top))
    return image


def mask_stats(image):
    a = np.asarray(image)
    return {'partialPixels_1_254': int(np.count_nonzero((a>0)&(a<255))),
            'transitionPixels_26_229': int(np.count_nonzero((a>=26)&(a<=229))),
            'opaquePixels': int(np.count_nonzero(a==255)), 'nonzeroPixels': int(np.count_nonzero(a)),
            'meanAlpha': float(a.mean()/255)}


def crossings(row, threshold):
    diff = row-threshold
    ids = np.flatnonzero((diff[:-1]*diff[1:] < 0) | ((diff[:-1]==0)&(diff[1:]!=0)))
    return [{'x': float(i+(threshold-row[i])/(row[i+1]-row[i])),
             'direction': 'rising' if row[i+1]>row[i] else 'falling'} for i in ids]


def edge_profiles(masks, size):
    # Coordinates fixed before inspecting differences; all are horizontal native-pixel slices.
    profiles = {}
    for name, y in [('hair', 2390), ('shoulder', 3220), ('thigh', 4450), ('lower_leg', 5200)]:
        data = {}
        for label, mask in masks.items():
            row = imaging.mask_weights(mask, *size, y, y+1)[0]
            edges = []
            for middle in crossings(row, .5):
                lo = [x for x in crossings(row, .1) if x['direction']==middle['direction']]
                hi = [x for x in crossings(row, .9) if x['direction']==middle['direction']]
                if not lo or not hi:
                    continue
                lo = min(lo, key=lambda x: abs(x['x']-middle['x']))
                hi = min(hi, key=lambda x: abs(x['x']-middle['x']))
                if max(abs(lo['x']-middle['x']), abs(hi['x']-middle['x']))>200:
                    continue
                edges.append({'direction':middle['direction'], 'x50':middle['x'],
                              'x10':lo['x'], 'x90':hi['x'], 'width10to90':abs(hi['x']-lo['x'])})
            data[label] = edges
        profiles[name] = {'y':y, 'edges':data}
    return profiles


def main():
    started = time.time()
    OUT.mkdir(parents=True, exist_ok=True)
    evidence_path = ROOT/'verification/r33-background-e2e.json'
    evidence = json.loads(evidence_path.read_text('utf-8'))
    assert evidence['status']=='passed'
    recipes = [x['recipe'] for x in evidence['records']]
    raw = RUN/'data/originals/f250d877-f18e-4ab2-81b5-d729cac85646.arw'
    source_sha = sha(raw)
    assert all(x['source']['originalSha256']==source_sha for x in recipes)
    protected = [evidence_path, ROOT/'scripts/r33-quality-images.py', raw]
    protected += sorted(p for p in RUN.iterdir() if p.is_file())
    protected += sorted((ROOT/'verification/r33-quality').glob('*'))
    protected += sorted((ROOT/'worker/studio_worker').glob('*.py'))
    protected += [ROOT/'frontend/src/stores/masks.ts', ROOT/'frontend/tests/subject-mask.test.ts']
    before = {rel(p):sha(p) for p in protected if p.is_file()}
    write_json('protected-before.json', before)
    source_key = {'sourceSha256':source_sha, 'modelSha256':sha(segment.MODEL_PATH),
                  'imagingSha256':sha(ROOT/'worker/studio_worker/imaging.py'),
                  'segmentSha256':sha(ROOT/'worker/studio_worker/segment.py'),
                  'decode':recipes[0]['decode'], 'python':sys.version,
                  'numpyVersion':np.__version__, 'pillowVersion':Image.__version__}
    cache_meta = OUT/'source-cache.json'
    confidence_path = OUT/'source-confidence.npz'
    original_path = OUT/'original-decoded.png'
    cached = None
    if cache_meta.exists() and confidence_path.exists() and original_path.exists():
        cached = json.loads(cache_meta.read_text('utf-8'))
        if cached['key']!=source_key or cached['confidenceSha256']!=sha(confidence_path) or cached['originalSha256']!=sha(original_path):
            raise RuntimeError('Existing R34 cache does not match frozen inputs; do not silently overwrite it.')
    inference_calls = 0
    if cached:
        log('Reusing validated R34 source pixels and confidence cache.')
        confidences = np.load(confidence_path, allow_pickle=False)['confidence']
        original = Image.open(original_path).convert('RGB')
        metadata = cached['metadata']
    else:
        log('No matching persistent R33 confidence cache: decoding same ARW and running one local CPU inference.')
        decoded = imaging.decode_image(raw, Limits())
        metadata = decoded.metadata
        source = imaging._segment_source(decoded)
        confidences = segment._confidence(source)
        inference_calls = 1
        source.close()
        plain = copy.deepcopy(recipes[0])
        plain['background'] = {'mode':'KEEP','foregroundMaskId':None,'backgroundBlobId':None}
        plain['localAdjustments'] = []
        original = imaging.render(decoded, plain)
        del decoded
        original.save(original_path)
        np.savez_compressed(confidence_path, confidence=confidences)
        write_json('source-cache.json', {'key':source_key, 'metadata':metadata,
                   'confidenceSha256':sha(confidence_path), 'originalSha256':sha(original_path)})
    size = original.size
    assert size==(4024,6024)
    assert all(all(v==0 for v in r['colorNodes'][0]['params'].values()) and
               not r['geometry']['targets'] and not r['geometry']['manualControlPoints'] and
               not r['overlays'] and r['detail']['clarity']==0 and r['detail']['denoise']==0 and
               not r['detail']['superResolution']['enabled'] and len(r['localAdjustments'])==1 and
               r['localAdjustments'][0]['exposureEv']==0 and r['localAdjustments'][0]['mask']['version']==1 and
               r['framing']=={'crop':{'height':1,'width':1,'x':0,'y':0},'flipX':False,'flipY':False,'rotateQuarterTurns':0}
               for r in recipes), 'Fast shared base is valid only for this identity R33 recipe.'
    masks, alphas, tables = {}, {}, {}
    segment.reset_cache()
    with patch.object(segment, '_confidence', return_value=confidences) as cached_confidence:
        for label, feather in [('f001',.01), ('f000',0.)]:
            table = segment.alpha_table(source_sha, original, [], feather)
            assert segment.alpha_table(source_sha, original, [], feather) is table
            mask = copy.deepcopy(recipes[0]['localAdjustments'][0]['mask'])
            mask.update(feather=feather, alphaTable=table)
            masks[label], tables[label] = mask, table
            np.save(OUT/f'model-table-{label}.npy', table, allow_pickle=False)
            alphas[label] = alpha_image(mask, size)
            alphas[label].save(OUT/f'alpha-native-{label}.png')
        assert cached_confidence.call_count==2
    # R33 boxes retained for direct comparison; extra crown crop includes the hair/background boundary.
    boxes = {'hair':(int(size[0]*.47)-260,int(size[1]*.44)-260,int(size[0]*.47)+260,int(size[1]*.44)+260),
             'body':(int(size[0]*.55)-260,int(size[1]*.76)-260,int(size[0]*.55)+260,int(size[1]*.76)+260),
             'hair-crown':(1390,2150,2110,2550)}
    rendered = {}
    comparisons = {}
    for index, bg_name in enumerate(['wide','alpha-background']):
        backdrop = Image.open(RUN/('wide.jpg' if index==0 else 'transparent.png')).convert('RGB' if index==0 else 'RGBA')
        for label in masks:
            log(f'Compositing {bg_name} {label} at {size[0]}x{size[1]} with unchanged worker.')
            recipe = copy.deepcopy(recipes[index])
            recipe['localAdjustments'][0]['mask'] = masks[label]
            output = imaging.apply_background(original, recipe['background'], recipe['localAdjustments'], lambda *x:None, backdrop)
            name = f'portrait-{bg_name}-{label}.png'
            output.save(OUT/name)
            rendered[(bg_name,label)] = output
            if label=='f001':
                with Image.open(ROOT/evidence['records'][index]['output']) as old:
                    comparisons[bg_name] = pixel_diff(output, old.convert('RGBA'))
                assert comparisons[bg_name]['pixelExact'], f'{bg_name} baseline differs from frozen R33 output'
        backdrop.close()
        a, b = rendered[(bg_name,'f001')], rendered[(bg_name,'f000')]
        sheet(f'overview-{bg_name}.png',[original,a,b],['ORIGINAL RAW decode','feather 0.01 / R33','feather 0 / model alpha'],(400,600))
        for name, box in boxes.items():
            sheet(f'{name}-{bg_name}-native.png',[original.crop(box),a.crop(box),b.crop(box)],
                  ['ORIGINAL / native pixels','feather 0.01 / native','feather 0 / native'])
    # Solid white and dark backgrounds are diagnostic controls and use the same worker compositor.
    for color_name, color in [('white','#ffffff'),('dark','#202020')]:
        for label, mask in masks.items():
            layer = {**recipes[0]['localAdjustments'][0], 'mask':mask}
            solid = imaging.apply_background(original, {'mode':'SOLID','color':color,'foregroundMaskId':layer['id']}, [layer], lambda *x:None)
            for name, box in boxes.items():
                solid.crop(box).save(OUT/f'{name}-{color_name}-{label}-native.png')
            solid.close()
        for name, box in boxes.items():
            views = [Image.open(OUT/f'{name}-{color_name}-{label}-native.png') for label in masks]
            sheet(f'{name}-{color_name}-native.png',views,['feather 0.01 / native','feather 0 / native'])
            for view in views: view.close()
    stats = {label:mask_stats(a) for label,a in alphas.items()}
    roi = {}
    for name, box in boxes.items():
        roi[name] = {label:mask_stats(a.crop(box)) for label,a in alphas.items()}
        a0, a1 = [np.asarray(alphas[k].crop(box),dtype=np.float32)/255 for k in ['f000','f001']]
        roi[name]['extraFeatherOnly'] = {
            'alphaIncreaseOver005WhereZeroUnder005':int(np.count_nonzero((a0<=.05)&(a1>.05))),
            'alphaDropsBelow095WhereZeroAtLeast095':int(np.count_nonzero((a0>=.95)&(a1<.95))),
            'meanAbsAlphaDifference':float(np.abs(a1-a0).mean())}
        sheet(f'{name}-mask-native.png',[a.crop(box).convert('RGB') for a in alphas.values()],
              ['ALPHA 0.01 / native','ALPHA 0 / native'])
    after = {rel(p):sha(p) for p in protected if p.is_file()}
    changed = [p for p,v in before.items() if after.get(p)!=v]
    write_json('protected-after.json', after)
    summary = {'status':'computed-awaiting-visual-review','source':rel(raw),'sourceSha256':source_sha,
               'dimensions':list(size),'decodeMetadata':metadata,'cacheReused':bool(cached),
               'realInferenceCallsThisRun':inference_calls,'confidenceShape':list(confidences.shape),
               'modelPath':rel(segment.MODEL_PATH),'modelSha256':sha(segment.MODEL_PATH),
               'alphaPolicy':'1-background confidence, ramp [0.30,0.70], optional Gaussian, uint8, worker bilinear sampling; feather=0 does not mean binary alpha or true matting.',
               'feather001':{'tableGaussianRadius':.01*confidences.shape[1],
                             'nativeEquivalentRadiusX':.01*size[0],
                             'nativeEquivalentRadiusY':.01*confidences.shape[1]*size[1]/confidences.shape[0]},
               'frozenR33PixelComparisons':comparisons,'alphaStats':stats,'nativeCropBoxes':boxes,
               'roiStats':roi,'nativeScanlines':edge_profiles(masks,size),
               'protectedInputsChanged':changed,'elapsedSeconds':round(time.time()-started,3),
               'limits':['One real RAW; no ground-truth matte. Transition width is not segmentation accuracy.',
                         'Transparent PNG background has its own partial alpha; use standalone mask metrics.',
                         'No service, GUI, production database, full regression or live source edits.']}
    write_json('metrics.json',summary)
    write_json('artifacts.json',[{'path':rel(p),'bytes':p.stat().st_size,'sha256':sha(p)} for p in sorted(OUT.iterdir()) if p.is_file() and p.name!='artifacts.json'])
    assert not changed, f'Protected inputs changed during audit: {changed}'
    log(json.dumps({k:summary[k] for k in ['dimensions','confidenceShape','feather001','frozenR33PixelComparisons','alphaStats','elapsedSeconds']},ensure_ascii=False))

if __name__=='__main__':
    main()
