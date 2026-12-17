"""Bounded R59 attribution. Whole-frame inference; immutable R58 probes; no candidate tuning.
Run: .venv/Scripts/python.exe -B scripts/r59-alpha-audit.py
All durable outputs live in verification/r59-alpha. No product changes or downloads.
"""
import os
import sys
sys.dont_write_bytecode = True
from pathlib import Path
ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / 'verification/r59-alpha'
OUT.mkdir(exist_ok=True)
for key in ('TEMP', 'TMP', 'TMPDIR', 'MPLCONFIGDIR'):
    os.environ[key] = str(OUT)
os.environ['PYTHONDONTWRITEBYTECODE'] = '1'
import hashlib
import json
import time
import importlib.metadata
from datetime import datetime
import numpy as np
from PIL import Image, ImageDraw
sys.path.insert(0, str(ROOT / 'worker'))
from studio_worker import segment
from studio_worker.imaging import _sample_alpha, prepared_mask, mask_weights, srgb_to_linear, linear_to_srgb

RUN = '.run/r58-hair-repair-ui-4515fcf4-4d22-4b1f-8db5-735add542b2f'
SOURCE = 'verification/r34-edge/original-decoded.png'
PROTOCOL = 'verification/r43-hair-guides/protocol.json'
PLAN = 'verification/r58-hair-repair/candidate-03-strokes.json'

def read(path):
    return json.loads((ROOT / path).read_text(encoding='utf8'))

def sha(path):
    h = hashlib.sha256()
    with (ROOT / path).open('rb') as f:
        for chunk in iter(lambda: f.read(1024*1024), b''):
            h.update(chunk)
    return h.hexdigest()

def dump(name, data):
    (OUT / name).write_text(json.dumps(data, ensure_ascii=False, indent=2) + '\n', encoding='utf8')

def distribution(a):
    return {name: float(value) for name, value in zip(
        ('min', 'p05', 'p50', 'p95', 'max'), np.percentile(a, [0, 5, 50, 95, 100]))}

def main():
    start = time.perf_counter()
    historical = read(RUN + '/report.json')
    inputs = [
        'verification/R58-VALIDATION.md', 'verification/R58-EVIDENCE.json',
        'verification/r58-hair-repair/diagnosis.json', PLAN,
        'verification/r58-hair-repair/README.md', 'contracts/R59-EXIT-AUDIT.md',
        'verification/r23-samples/manifest.json', PROTOCOL, SOURCE,
        'verification/r43-hair-guides/manual-trace.json',
        'scripts/verify-r58-hair-pixels.py', 'scripts/verify-r58-hair-repair-ui.mjs',
        'scripts/prepare-r58-head-only-plan.py', 'scripts/environment.mjs',
        'worker/studio_worker/segment.py', 'worker/studio_worker/imaging.py',
        'worker/studio_worker/masks.py', 'worker/studio_worker/alpha_affine.py',
        'worker/models/selfie_multiclass_256x256.tflite',
        'worker/models/mediapipe-manifest.json', 'worker/models/MEDIAPIPE-NOTICES.md',
        'frontend/src/stores/masks.ts', 'frontend/src/components/MaskControls.vue',
        'worker/tests/test_segment.py', 'worker/tests/test_alpha_affine.py',
        'scripts/r59-alpha-audit.py',
    ] + [RUN + '/' + name for name in (
        'report.json', 'pixel-report.json', 'visual-review.json',
        'baseline-recipe.json', 'repaired-recipe.json', 'baseline.png', 'repaired.png', 'probe-protocol.json')]
    # Explicit receipt paths only; no directory traversal of .run.
    inputs = sorted(set(inputs + list(historical['workerSources']) + list(historical['workerBytecodeBefore'])))
    before = {p: sha(p) for p in inputs}
    expected = {x['file']: x['sha256'] for x in historical['inputs']}
    evidence = read('verification/R58-EVIDENCE.json')
    expected.update({x['path']: x['sha256'] for x in evidence['files'] if x['path'] in before})
    expected.update(historical['workerSources'])
    expected.update(historical['workerBytecodeBefore'])
    identity = {p: before[p] == h for p, h in expected.items() if p in before}
    assert all(identity.values()), 'Referenced input differs from frozen receipt'
    source = Image.open(ROOT / SOURCE).convert('RGB')
    baseline_rgba = Image.open(ROOT / RUN / 'baseline.png').convert('RGBA')
    repaired_rgba = Image.open(ROOT / RUN / 'repaired.png').convert('RGBA')
    w, h = source.size
    assert (w, h) == (4024, 6024) == baseline_rgba.size == repaired_rgba.size
    initial = read(RUN + '/baseline-recipe.json')
    recipe = read(RUN + '/repaired-recipe.json')
    base_mask = next(l['mask'] for l in initial['localAdjustments'] if l['mask']['kind'] == 'ALPHA')
    repair_mask = next(l['mask'] for l in recipe['localAdjustments'] if l['mask']['kind'] == 'ALPHA')
    assert base_mask == dict(kind='ALPHA', version=1, inverted=False, feather=0, classes=[])
    assert repair_mask['version'] == 2 and repair_mask['feather'] == 0 and not repair_mask['inverted'] and not repair_mask['classes']
    plan = read(PLAN)
    assert len(repair_mask['strokes']) == len(plan['operations']) == 9
    # One whole-image model invocation. A second deterministic table build uses the
    # same captured confidences, so no crop inference or alternative model is run.
    confidences = segment._confidence(source)
    raw_keep = 1 - confidences[..., 0]
    original_confidence = segment._confidence
    segment.reset_cache()
    try:
        segment._confidence = lambda image: confidences
        table = segment.alpha_table(sha(SOURCE), source, [], 0)
    finally:
        segment._confidence = original_confidence
    # Raw confidence is a diagnostic stage, NEVER a proposed matte/candidate.
    raw_alpha = np.empty((h,w), dtype=np.uint8)
    model_alpha = np.empty((h,w), dtype=np.uint8)
    replay_alpha = np.empty((h,w), dtype=np.uint8)
    mask = prepared_mask({**repair_mask, 'alphaTable':table}, w, h)
    counts = dict(modelVsR58Changed=0, modelVsR58MaxDelta=0,
                  replayVsR58Changed=0, replayVsR58MaxDelta=0, replayVsR58BeyondOne=0,
                  baselineSourceRgbChanged=0, repairedSourceRgbChanged=0,
                  replayChangedAlpha=0, outsideRepairRegionChanged=0, shoulderChanged=0, legsChanged=0)
    region = plan['repairRegionXYXY']
    xs = np.arange(w)[None,:]
    for top in range(0,h,128):
        bottom = min(top+128,h)
        model = np.rint(_sample_alpha(table,w,h,top,bottom,0,w)*255).astype(np.uint8)
        replay = np.rint(mask_weights(mask,w,h,top,bottom)*255).astype(np.uint8)
        raw_alpha[top:bottom] = np.rint(_sample_alpha(raw_keep*255,w,h,top,bottom,0,w)*255).astype(np.uint8)
        model_alpha[top:bottom] = model
        replay_alpha[top:bottom] = replay
        box=(0,top,w,bottom)
        old=np.asarray(baseline_rgba.crop(box)); repaired=np.asarray(repaired_rgba.crop(box)); rgb=np.asarray(source.crop(box))
        for label, a, b in [('model',model,old[...,3]),('replay',replay,repaired[...,3])]:
            delta=np.abs(a.astype(np.int16)-b.astype(np.int16))
            counts[label+'VsR58Changed'] += int(np.count_nonzero(delta))
            counts[label+'VsR58MaxDelta'] = max(counts[label+'VsR58MaxDelta'],int(delta.max()))
            if label=='replay': counts['replayVsR58BeyondOne'] += int(np.count_nonzero(delta>1))
        counts['baselineSourceRgbChanged'] += int(np.count_nonzero(np.any(old[...,:3]!=rgb,axis=2)))
        counts['repairedSourceRgbChanged'] += int(np.count_nonzero(np.any(repaired[...,:3]!=rgb,axis=2)))
        changed=replay!=model
        counts['replayChangedAlpha'] += int(changed.sum())
        ys=np.arange(top,bottom)[:,None]
        allowed=(xs>=region[0])&(xs<region[2])&(ys>=region[1])&(ys<region[3])
        counts['outsideRepairRegionChanged'] += int(np.count_nonzero(changed&~allowed))
        for name,(x0,y0,x1,y1) in [('shoulder',(1350,2810,2190,3270)),('legs',(1170,4070,2410,5350))]:
            counts[name+'Changed'] += int(np.count_nonzero(changed&(xs>=x0)&(xs<x1)&(ys>=y0)&(ys<y1)))
    assert counts['modelVsR58Changed']==0
    assert counts['replayVsR58BeyondOne']==0
    assert all(counts[k]==0 for k in ('outsideRepairRegionChanged','shoulderChanged','legsChanged','baselineSourceRgbChanged','repairedSourceRgbChanged'))
    Image.fromarray(raw_alpha).save(OUT/'raw-subject-confidence-DIAGNOSTIC.png')
    Image.fromarray(model_alpha).save(OUT/'current-model-alpha.png')
    Image.fromarray(replay_alpha).save(OUT/'r58-stroke-replay-alpha.png')
    np.savez_compressed(OUT/'model-confidence.npz', confidence=confidences, alpha_table=table)
    print('Whole-frame stages complete; reading frozen probes for evaluation.',flush=True)
    protocol=read(PROTOCOL)
    assert protocol==read(RUN+'/probe-protocol.json')
    assert before[SOURCE]==protocol['rgbSha256']
    cx,cy,rx,ry=protocol['cropXYXY']
    baseline=np.asarray(baseline_rgba.getchannel('A')); repaired=np.asarray(repaired_rgba.getchannel('A'))
    stages={'rawSubjectConfidenceDiagnostic':raw_alpha,'currentModel':model_alpha,'r58Repaired':repaired,'replayedR58Strokes':replay_alpha}
    yy,xx=np.ogrid[cy:ry,cx:rx]
    classes=['background','hair','body_skin','face_skin','clothes','accessory']
    # Read-only class diagnostics use the identical pixel-centre sampler.
    class_roi=np.stack([_sample_alpha(confidences[...,i]*255,w,h,cy,ry,cx,rx) for i in range(6)],axis=-1)
    groups={};disks=[]
    for name, refs in protocol['referenceDisks'].items():
        use=np.zeros((ry-cy,rx-cx),dtype=bool)
        for number,(x,y,radius) in enumerate(refs):
            disk=(xx-(cx+x))**2+(yy-(cy+y))**2<=radius**2
            use |= disk
            disks.append({'group':name,'index':number,'nativeXYRadius':[cx+x,cy+y,radius],
                          'rawSubjectProbability':distribution(1-class_roi[...,0][disk]),
                          'meanClassProbabilities':dict(zip(classes,map(float,class_roi[disk].mean(axis=0)))),
                          'r58Alpha':distribution(repaired[cy:ry,cx:rx][disk])})
        bg='Background' in name; percentile=95 if bg else 5
        values={key:float(np.percentile(a[cy:ry,cx:rx][use],percentile)) for key,a in stages.items()}
        limit=protocol['limits']['eachBackgroundP95Max' if bg else 'eachForegroundP05Min']
        groups[name]={'pixels':int(use.sum()),'percentile':percentile,'limit':limit,'stages':values,
                      'rawSubjectProbability':distribution(1-class_roi[...,0][use]),
                      'meanClassProbabilities':dict(zip(classes,map(float,class_roi[use].mean(axis=0)))),
                      'currentPassed':bool(values['currentModel']<=limit if bg else values['currentModel']>=limit),
                      'r58Passed':bool(values['r58Repaired']<=limit if bg else values['r58Repaired']>=limit)}
    # Independent analytic point-distance oracle for every fixed measurement pixel.
    selected=np.zeros((ry-cy,rx-cx),dtype=bool)
    for refs in protocol['referenceDisks'].values():
        for x,y,r in refs: selected |= (xx-(cx+x))**2+(yy-(cy+y))**2<=r*r
    py,px=np.nonzero(selected); px=px+cx+.5; py=py+cy+.5
    oracle=_sample_alpha(table,w,h,cy,ry,cx,rx)[selected].astype(np.float64)
    trace=[]
    for i,stroke in enumerate(repair_mask['strokes']):
        points=np.asarray(stroke['points'])*[w,h]; radius=stroke['radius']*min(w,h)
        pairs=list(zip(points[:-1],points[1:])) or [(points[0],points[0])]
        distance=np.full(px.shape,np.inf)
        for a,b in pairs:
            dx,dy=b-a; denom=dx*dx+dy*dy
            t=np.clip(((px-a[0])*dx+(py-a[1])*dy)/denom,0,1) if denom else np.zeros_like(px)
            distance=np.minimum(distance,np.hypot(px-a[0]-t*dx,py-a[1]-t*dy))
        coverage=((distance<=radius).astype(float) if stroke['hardness']==1 else np.clip((1-distance/radius)/(1-stroke['hardness']),0,1))*stroke['opacity']
        oracle=oracle+(1-oracle)*coverage if stroke['mode']=='ADD' else oracle*(1-coverage)
        trace.append({'stroke':i,'mode':stroke['mode'],'radiusPixels':radius,'hardness':stroke['hardness'],
                      'storedPoints':len(points),'measurementPixelsTouched':int(np.count_nonzero(coverage))})
    error=np.abs(np.rint(oracle*255)-replay_alpha[cy:ry,cx:rx][selected])
    assert error.max()<=1
    # Display ROIs only after all full-frame outputs have been computed.
    def composite(rgb,a,value):
        weight=a.astype(np.float32)[...,None]/255
        linear=srgb_to_linear(rgb.astype(np.float32)/255)*weight+srgb_to_linear(np.asarray(value/255,dtype=np.float32))*(1-weight)
        return Image.fromarray(np.rint(linear_to_srgb(linear)*255).clip(0,255).astype(np.uint8))
    for name,box in {'head':(1470,2180,2070,2830),'crown':(1598,2238,2003,2485),'ear':(1607,2572,1819,2820)}.items():
        x0,y0,x1,y1=box; rgb=np.asarray(source.crop(box)); tw,th=x1-x0,y1-y0
        for value in (255,128,0):
            sheet=Image.new('RGB',(tw*4,th+26),'#252525'); draw=ImageDraw.Draw(sheet)
            views=[('Source',Image.fromarray(rgb)),('Raw confidence DIAGNOSTIC',composite(rgb,raw_alpha[y0:y1,x0:x1],value)),
                   ('Current model',composite(rgb,model_alpha[y0:y1,x0:x1],value)),('R58 strokes replay',composite(rgb,replay_alpha[y0:y1,x0:x1],value))]
            for col,(label,view) in enumerate(views):
                draw.text((col*tw+3,5),label,fill='white'); sheet.paste(view,(col*tw,26))
            sheet.save(OUT/f'{name}-{value}.png')
    after={p:sha(p) for p in inputs}
    assert before==after,'Inputs changed during audit'
    metadata=read('worker/models/mediapipe-manifest.json')
    sample=next(x for x in read('verification/r23-samples/manifest.json')['samples'] if x['filename']=='golden-hour.arw')
    report={
        'kind':'bounded attribution only; no repair candidate established',
        'date':datetime.now().astimezone().isoformat(), 'elapsedSeconds':time.perf_counter()-start,
        'qualityAccepted':False,'independentHumanReceipts':0,'productModified':False,
        'fullFrameInferenceCalls':1,'preInferenceCrop':False,'sourceSize':[w,h],
        'inferenceInputShape':list(segment._inference_pixels(source).shape),'returnedConfidenceShape':list(confidences.shape),
        'confidenceRange':[float(confidences.min()),float(confidences.max())],
        'classSumRange':[float(confidences.sum(-1).min()),float(confidences.sum(-1).max())],
        'postprocessing':{'floor':segment.FLOOR,'ceiling':segment.CEILING,'feather':0,'classes':[],
                          'note':'Existing constants unchanged. Raw confidence diagnostic is not a candidate.'},
        'runtime':{k:importlib.metadata.version(k) for k in ('mediapipe','numpy','pillow')},
        'modelSha256':sha('worker/models/selfie_multiclass_256x256.tflite'),
        'sourceAttribution':{k:sample[k] for k in ('title','author','license','sourceUrl','licenseUrls')},
        'fullFrameChecks':counts,'fixedProbeGroups':groups,'fixedProbeDisks':disks,
        'brushOracle':{'measurementPixels':int(selected.sum()),'maxAlphaError':float(error.max()),'strokes':trace},
        'verifiedHistoricalIdentities':identity,'readInputsUnchanged':before==after,
        'inputHashes':before,'productFixCandidates':[],
        'decision':'No deterministic P0 code defect demonstrated by current model/renderer/brush replay. Keep F05/A07 open.',
        'limits':['One licensed sample, no full alpha truth','Point probes cannot accept fine-hair appearance',
                  'Agent visual inspection is not independent human acceptance','No threshold tuning or new brush proposal']}
    dump('audit.json',report)
    outputs={p.name:hashlib.sha256(p.read_bytes()).hexdigest() for p in OUT.iterdir() if p.is_file() and p.name!='outputs.json'}
    dump('outputs.json',outputs)
    print(json.dumps({'fullFrameChecks':counts,'probes':groups,'brushOracleMaxError':float(error.max()),'elapsedSeconds':report['elapsedSeconds']},ensure_ascii=False,indent=2))

if __name__=='__main__':
    main()
