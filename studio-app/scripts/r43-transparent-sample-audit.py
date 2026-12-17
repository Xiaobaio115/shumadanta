"""Offline audit of mixed-translucent glass selection, without rerunning old studies.

PowerShell:
  $env:PYTHONDONTWRITEBYTECODE='1'
  ./.venv/Scripts/python.exe -B -X utf8 scripts/r43-transparent-sample-audit.py --label baseline

Each label creates a new directory below the sole owned evidence root. Existing
runs are never overwritten. No service, model inference, download or pytest is
used. The original JPEG has NO ground-truth alpha. Its stored experimental matte
is used as supplied PNG alpha, not claimed as a physically correct glass matte.
"""
from __future__ import annotations

import argparse
from contextlib import ExitStack
from copy import deepcopy
import hashlib
import inspect
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time
import uuid

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parents[1]
OWNED = ROOT / '.run/r43-transparent-audit-agent-01'
PHOTO = '.run/r43-glass-photo-ccd0f589-d7c5-4e22-a943-0d99d1e56e64'
OLD = '.run/r43-glass-review-be2a2aba-2cd6-403c-8072-7027716051ac'
MATTE = '.run/r43-glass-candidate-77d6ae66-8d91-45ca-8d6c-921f1ffcdd70'
PINS = {
    PHOTO+'/source.jpg': 'ed46a4b28854925114392fd754cac643f8eef646587722a1bf27d481a5d6c350',
    MATTE+'/alpha.png': '125b6f93c3757c9e27ac942e11db9b66494dbe722ceba3e19f23d73a473ba8c5',
    OLD+'/report.json': 'd4556d4a957c9a8e60d4d3be6be03ab8856d937ddde7fbcc7eb123087cbf890b',
    MATTE+'/report.json': '0e0d4b1ee30394ae61bdce00fca5d8f55f04df1540fe443602ac652b4dd7b542',
    'scripts/verify-r43-glass-selection.py': 'e02e9244e6fedc805c9ee7f1b2d0844605f54acc6297eba6f1c46794dfabab83',
    'scripts/evaluate-r43-glass-transmission.py': '14a32014cdde07e29a0eb79f6fb05801294da644001d4064afaf10645d453cf5',
}
READS = list(PINS) + [PHOTO+'/attribution.json', 'contracts/R43-GLASS-TRANSMISSION.md',
    'contracts/R43-ALPHA-SELECTION-DELIVERY.md', '.run/r43-object-alpha-agent-01/report.md',
    'worker/models/MEDIAPIPE-NOTICES.md', 'worker/models/MEDIAPIPE-LICENSE.txt',
    'worker/models/mediapipe-manifest.json', 'worker/tests/test_r43_object_alpha.py',
    'worker/tests/test_segment.py']
ROUGH = [[124,82],[150,21],[215,8],[286,26],[318,65],[324,147],[296,202],[259,247],
         [247,276],[248,365],[260,389],[307,414],[314,447],[265,456],[140,455],
         [124,438],[121,416],[176,392],[186,372],[194,271],[174,234],[140,196],[126,150]]
REGIONS = {'clear':[161,113,179,148], 'highlight':[204,111,214,140],
           'stem':[218,308,226,336], 'right_glass':[415,152,435,178], 'outside':[67,118,95,151]}
PIXEL = [208,120]
VARIANTS = ('estimated-alpha', 'cap254', 'single-pixel255')
FILES: list[Path] = []


def sha(path):
    with Path(path).open('rb') as handle:
        return hashlib.file_digest(handle, 'sha256').hexdigest()


def info(path):
    s = path.stat()
    return {'sha256':sha(path), 'bytes':s.st_size, 'mtimeNs':s.st_mtime_ns}


def relative(path):
    return Path(path).relative_to(ROOT).as_posix()


def write_json(path, value):
    with path.open('x', encoding='utf8', newline='\n') as handle:
        json.dump(value, handle, indent=2, ensure_ascii=False)
        handle.write('\n')
    FILES.append(path)


def save_image(image, path):
    with path.open('xb') as handle:
        image.save(handle, format='PNG')
    FILES.append(path)


def snapshot():
    # Explicit known files and two flat directories; never walk .run or data.
    paths = {ROOT / p for p in READS}
    paths.update((ROOT/'worker/studio_worker').glob('*.py'))
    paths.add(Path(__file__).resolve())
    for folder in ('worker/studio_worker/__pycache__', 'worker/tests/__pycache__'):
        paths.update((ROOT/folder).glob('*.pyc'))
    return {relative(p):info(p) for p in sorted(paths)}


def protocol():
    return {'schemaVersion':1, 'sourcePins':PINS, 'imageSize':[640,480],
        'roughPixels':ROUGH, 'normalizedPoints':[[x/640,y/480] for x,y in ROUGH],
        'coordinateConvention':'Top-left origin; ROIs x0,y0,x1,y1 are half-open. Lasso uses legacy x/640,y/480 exactly.',
        'regions':REGIONS, 'perturbedPixelXY':PIXEL,
        'variants':{
            'estimated-alpha':'RGB = EXIF-upright JPEG resized LANCZOS to 640x480; A = stored experimental alpha.png.',
            'cap254':'Identical RGB; A = min(stored A,254).',
            'single-pixel255':'Identical to cap254 except A[120,208]=255 (one code value at one pixel).'},
        'groundTruth':'Known supplied PNG alpha/support only; neither physical transmission truth nor new independent photography.',
        'metricDefinitions':{
            'supportRecall':'Fraction of provided alpha>0 pixels inside PIL diagnostic polygon raster at round(point*(width-1,height-1)).',
            'alphaMassRecall':'Sum of supplied alpha inside diagnostic polygon / total supplied alpha.',
            'selectionIoU':'Intersection/union of cap254 and single-pixel255 diagnostic polygon rasters.',
            'exportAlphaMaxError':'Max abs(decoded PNG output alpha - corresponding PNG input alpha), all pixels.',
            'changedFraction':'Fraction of pixels in fixed ROI whose exported RGB differs from the neutral export of the SAME source.',
            'diagnosticVsRenderer':'PIL polygon raster is a metric convention. Product uses 2x2 sample coverage at normalized point*(width,height). Far-interior ROI export checks independently confirm impact.'},
        'extensionTargets':{'selectionIoUMin':.95, 'supportRecallMin':.95,
            'roiSelectionMin':.95, 'exportAlphaMaxError':0,
            'note':'Proposed stability/known-support targets for extension; not existing contractual glass-matting acceptance.'},
        'bounds':{'variants':3,'analysisCalls':3,'exportCalls':6,'childTimeoutSeconds':90,
            'opencvThreads':1,'opencvOpenCL':False,'rngSeed':0,'maxSourcePixels':4000000,
            'maxFileBytes':10000000,'workerMemoryBudgetBytes':536870912,
            'note':'Worker budget is a decode guard, not an OS-enforced process RSS ceiling.'}}


def child(run):
    import cv2
    import numpy as np
    import PIL
    from PIL import Image, ImageDraw, ImageOps
    from unittest.mock import patch
    sys.path.insert(0, str(ROOT/'worker'))
    from studio_worker import object_refine, rendering, segment
    from studio_worker.config import Limits
    from studio_worker.recipe import DEFAULTS

    cv2.setNumThreads(1)
    cv2.ocl.setUseOpenCL(False)
    limits = Limits(max_pixels=4000000, max_file_bytes=10000000,
                    memory_bytes=536870912, max_seconds=60)
    fixed = json.loads((run/'protocol.json').read_text('utf8'))
    for path, digest in PINS.items():
        assert sha(ROOT/path) == digest, f'Frozen input changed: {path}'
    old = json.loads((ROOT/OLD/'report.json').read_text('utf8'))
    prior_matte = json.loads((ROOT/MATTE/'report.json').read_text('utf8'))
    license_record = json.loads((ROOT/PHOTO/'attribution.json').read_text('utf8'))
    assert old['rough'] == ROUGH and old['sourceSha256'] == PINS[PHOTO+'/source.jpg']
    assert license_record['imageinfo'][0]['extmetadata']['LicenseShortName']['value'] == 'CC BY-SA 4.0'
    with Image.open(ROOT/PHOTO/'source.jpg') as source:
        assert source.mode == 'RGB' and source.size == (2048,1536)
        rgb_image = ImageOps.exif_transpose(source).convert('RGB').resize((640,480),Image.Resampling.LANCZOS)
    rgb = np.asarray(rgb_image).copy()
    with Image.open(ROOT/MATTE/'alpha.png') as source:
        assert source.mode == 'L' and source.size == (640,480)
        alpha = np.asarray(source).copy()
    assert int(alpha[PIXEL[1],PIXEL[0]]) == 255
    capped = np.minimum(alpha,254).astype(np.uint8)
    single = capped.copy()
    single[PIXEL[1],PIXEL[0]] = 255
    alphas = dict(zip(VARIANTS,(alpha,capped,single)))
    write_json(run/'ATTRIBUTION.json', {
        'title':'Bent drinking glass - 2.jpg', 'creator':'Almanta',
        'sourceRecord':relative(ROOT/PHOTO/'attribution.json'),
        'sourcePage':license_record['imageinfo'][0]['descriptionurl'],
        'license':'CC BY-SA 4.0',
        'licenseUrl':license_record['imageinfo'][0]['extmetadata']['LicenseUrl']['value'],
        'modifications':'JPEG resized; previously estimated alpha attached; alpha capped or one pixel changed; selection overlays and exposure/compositing diagnostics generated.',
        'derivativeImageLicense':'CC BY-SA 4.0',
        'limitation':'Licensing record inspected offline; no new legal verification, download or independent capture.',
        'sourceRecordCopy':license_record})
    # Capture the loaded implementation, rather than describing every future
    # run as the old any(255) policy. Do not execute or modify archived sources.
    source_path = Path(object_refine.__file__).resolve()
    function_text = inspect.getsource(object_refine._refine_work)
    with (run/'object_refine.py.txt').open('xb') as handle:
        handle.write(source_path.read_bytes())
    FILES.append(run/'object_refine.py.txt')
    implementation = {
        'modulePath':relative(source_path), 'moduleSHA256':sha(source_path),
        'sourceSnapshot':relative(run/'object_refine.py.txt'),
        'refineWorkSourceSHA256':hashlib.sha256(function_text.encode('utf8')).hexdigest(),
        'functionHashConvention':'inspect.getsource(_refine_work), UTF-8 with LF newlines',
        'refineWorkSource':function_text,
        'historicalSourceSHA256':'5251888897cd0e259764bc7eac669ad6eb8bca0f21e7e49c4635f054933a8f55',
        'historicalEvidence':'.run/r43-transparent-audit-agent-01/final-01/report.json'}
    originals = run/'originals'
    originals.mkdir()
    report = {'schemaVersion':1, 'status':'running', 'scope':fixed['groundTruth'],
        'runtime':{'python':sys.version,'executable':sys.executable,'numpy':np.__version__,
                   'pillow':PIL.__version__,'opencv':cv2.__version__,
                   'dontWriteBytecode':sys.dont_write_bytecode,'bounds':fixed['bounds']},
        'priorEvidenceReadOnly':{'selectionReport':relative(ROOT/OLD/'report.json'),
            'selectionResults':old['results'], 'transmissionReport':relative(ROOT/MATTE/'report.json'),
            'transmissionResults':prior_matte,
            'reranOldEvaluation':False},
        'contract':{'objectVersion':object_refine.VERSION,'maxEdge':object_refine.MAX_EDGE,
            'historicalAlphaGate':'Original final-01 implementation: any alpha==255 inside, plus all lasso-boundary alpha==0; threshold alpha>=128; largest external contour.',
            'currentImplementation':implementation,
            'output':'Normalized polygon only; no alpha output, no holes or separated islands.',
            'segmentClasses':segment.CLASSES,'segmentRamp':[segment.FLOOR,segment.CEILING],
            'segmentInput':'RGBA composited on white, capped at 1024; no glass/transmission class.',
            'segmentationInferenceExecuted':False}, 'cases':{},'checks':{}}
    masks, outputs, preprocessing, fixture_paths = {}, {}, {}, {}
    rough_mask = np.zeros((480,640),np.uint8)
    rough_points = np.rint(np.asarray(fixed['normalizedPoints'])*[639,479]).astype(np.int32)
    cv2.fillPoly(rough_mask,[rough_points],1)
    rough_inside = rough_mask>0
    rough_boundary = rough_mask != cv2.erode(rough_mask,np.ones((3,3),np.uint8),borderType=cv2.BORDER_CONSTANT,borderValue=0)
    for name in VARIANTS:
        pixels = np.dstack((rgb,alphas[name]))
        path = originals/(name+'.png')
        with Image.fromarray(pixels) as image:
            save_image(image,path)
            preprocessing[name] = segment._inference_pixels(image).copy()
        fixture_paths[name] = path
        src_before = info(path)
        spec = {'storageKey':'originals/'+path.name, 'sha256':src_before['sha256'],
                'size':src_before['bytes'], 'mime':'image/png','displayName':name}
        photo_id = str(uuid.uuid5(uuid.NAMESPACE_URL,'r43-transparent-audit/'+name))
        def task(kind, label, request):
            job_id = str(uuid.uuid5(uuid.NAMESPACE_URL,'r43-transparent-audit/'+name+'/'+label))
            attempt = str(uuid.uuid5(uuid.NAMESPACE_URL,job_id+'/attempt'))
            return {'job':{'id':job_id,'type':kind,'photoId':photo_id,
                           'revisionId':str(uuid.uuid5(uuid.NAMESPACE_URL,job_id+'/revision')),'request':request},
                    'input':spec,'outputPrefix':f'tmp/{job_id}/{attempt}/','attemptId':attempt}
        analysis_task = task('ANALYZE','analyze',{
            'analysisVersion':object_refine.VERSION,'points':fixed['normalizedPoints']})
        write_json(run/(name+'-analysis-request.json'),analysis_task)
        cv2.setRNGSeed(0)
        stages = []
        with patch.object(object_refine, 'refine_polygon', wraps=object_refine.refine_polygon) as colour_calls:
            selected = rendering.execute_task(analysis_task,run,limits,lambda s,v:stages.append([s,v]))
        colour_call_count = colour_calls.call_count
        assert selected['outputs'] == []
        selection = selected['metrics']['objectSelection']
        assert selection['sourceSha256'] == spec['sha256']
        assert [selection['width'],selection['height']] == [640,480]
        assert 3 <= len(selection['points']) <= 256
        write_json(run/(name+'-analysis-result.json'),{'result':selected,'progress':stages})
        mask_image = Image.new('L',(640,480))
        ImageDraw.Draw(mask_image).polygon([(round(x*639),round(y*479)) for x,y in selection['points']],fill=255)
        save_image(mask_image,run/(name+'-selection.png'))
        masks[name] = np.asarray(mask_image)>0
        a = alphas[name]
        case = {'fixture':relative(path), 'fixtureSha256':spec['sha256'],
            'decodedRgbaSha256':hashlib.sha256(pixels.tobytes()).hexdigest(),
            'alpha255Count':int((a==255).sum()), 'alphaNonzeroCount':int((a>0).sum()),
            'gateFacts':{'insideOpaquePixels':int(np.count_nonzero(a[rough_inside]==255)),
                         'boundaryNonzeroAlphaPixels':int(np.count_nonzero(a[rough_boundary])),
                         'insideSubthresholdVisiblePixels':int(np.count_nonzero((a[rough_inside]>0)&(a[rough_inside]<128)))},
            'observedRefinePolygonCalls':colour_call_count,
            'observedSelectionRoute':'white-composited-colour' if colour_call_count else 'alpha-silhouette',
            'pointCount':len(selection['points']),'points':selection['points'],
            'areaRatio':selection['areaRatio'],
            'supportRecall':float(masks[name][a>0].mean()),
            'alphaMassRecall':float(a[masks[name]].sum()/a.sum()),
            'regions':{},'exports':{}}
        # Neutral-vs-selected exposure isolates visible selection impact from
        # unrelated decode/color behavior. Replay must never re-run selection.
        for label in ('neutral','exposure'):
            recipe = deepcopy(DEFAULTS)
            recipe['source'] = {'photoId':photo_id,'originalSha256':spec['sha256'],'orientation':1}
            if label == 'exposure':
                recipe['localAdjustments'] = [{'id':'glass-selection','kind':'LOCAL_EXPOSURE',
                    'version':1,'enabled':True,'exposureEv':-1,
                    'mask':{'kind':'POLYGON','version':1,'inverted':False,'feather':0,
                            'points':selection['points']}}]
            export_task = task('EXPORT',label,{'recipe':recipe,'options':{'format':'PNG','quality':100}})
            write_json(run/(name+'-'+label+'-request.json'),export_task)
            with ExitStack() as stack:
                for module,attr in ((rendering,'execute_object_refine'),(object_refine,'refine_polygon'),
                                    (object_refine,'_refine_work'),(segment,'alpha_table')):
                    stack.enter_context(patch.object(module,attr,side_effect=AssertionError('Stored polygon replay called analysis')))
                exported = rendering.execute_task(export_task,run,limits)
            assert len(exported['outputs']) == 1
            output_path = run/exported['outputs'][0]['tempKey']
            FILES.append(output_path)
            with Image.open(output_path) as image:
                assert image.mode == 'RGBA' and image.size == (640,480)
                rendered = np.asarray(image).copy()
            outputs[name,label] = rendered
            case['exports'][label] = {'path':relative(output_path),
                'result':exported,'rgbaSha256':hashlib.sha256(rendered.tobytes()).hexdigest(),
                'alphaMaxError':int(np.abs(rendered[...,3].astype(np.int16)-a).max()),
                'alphaChangedPixels':int(np.count_nonzero(rendered[...,3]!=a))}
        changed = np.any(outputs[name,'exposure'][...,:3] != outputs[name,'neutral'][...,:3],axis=2)
        case['rgbChangedPixels'] = int(changed.sum())
        for key,(x,y,r,b) in REGIONS.items():
            case['regions'][key] = {'selectedFraction':float(masks[name][y:b,x:r].mean()),
                'rgbChangedFraction':float(changed[y:b,x:r].mean()),
                'sourceAlphaMean':float(a[y:b,x:r].mean())}
        assert info(path) == src_before
        case['sourceHashSizeMtimePreserved'] = True
        report['cases'][name] = case
    with Image.open(fixture_paths['cap254']) as p0, Image.open(fixture_paths['single-pixel255']) as p1:
        decoded0,decoded1 = np.asarray(p0).copy(),np.asarray(p1).copy()
    diff = np.abs(decoded0[...,3].astype(np.int16)-decoded1[...,3].astype(np.int16))
    union = masks['cap254'] | masks['single-pixel255']
    intersection = masks['cap254'] & masks['single-pixel255']
    pair = {'changedSourceRgbPixels':int(np.count_nonzero(np.any(decoded0[...,:3]!=decoded1[...,:3],axis=2))),'changedSourceAlphaPixels':int(np.count_nonzero(diff)),
        'maxSourceAlphaDelta':int(diff.max()),'changedXY':PIXEL,
        'compositedWhiteRgbChangedPixels':int(np.count_nonzero(np.any(preprocessing['cap254']!=preprocessing['single-pixel255'],axis=2))),
        'compositedWhiteMaxChannelDelta':int(np.abs(preprocessing['cap254'].astype(np.int16)-preprocessing['single-pixel255'].astype(np.int16)).max()),
        'selectionChangedPixels':int(np.count_nonzero(masks['cap254']!=masks['single-pixel255'])),
        'selectionIoU':float(intersection.sum()/union.sum()),
        'supportRecallDrop':report['cases']['cap254']['supportRecall']-report['cases']['single-pixel255']['supportRecall'],
        'estimatedVsSinglePointsIdentical':report['cases']['estimated-alpha']['points']==report['cases']['single-pixel255']['points']}
    report['singlePixelPair'] = pair
    targets = fixed['extensionTargets']
    checks = report['checks']
    checks['onePixelOneCodeAlphaChangeOnly'] = pair['changedSourceRgbPixels']==0 and pair['changedSourceAlphaPixels']==1 and pair['maxSourceAlphaDelta']==1 and int(diff[120,208])==1
    checks['allSixExportsPreserveSourceAlphaExactly'] = all(c['exports'][e]['alphaMaxError']==0 for c in report['cases'].values() for e in ('neutral','exposure'))
    checks['allThreeSourceFilesPreserved'] = all(c['sourceHashSizeMtimePreserved'] for c in report['cases'].values())
    checks['savedPolygonExportsAvoidAnalysis'] = True
    checks['outsideAndRightGlassUnchangedByExposure'] = all(c['regions'][r]['rgbChangedFraction']==0 for c in report['cases'].values() for r in ('outside','right_glass'))
    report['proposedExtensionGates'] = {
        'singlePixelSelectionStability':pair['selectionIoU']>=targets['selectionIoUMin'],
        'allVariantsRetainProvidedSupport':all(c['supportRecall']>=targets['supportRecallMin'] for c in report['cases'].values()),
        'sourceAlphaPreservation':checks['allSixExportsPreserveSourceAlphaExactly'],
        'clearAndStemExposureFull':all(c['regions'][r]['rgbChangedFraction']==1.0
            for c in report['cases'].values() for r in ('clear','stem'))}
    report['selectionGapReproduced'] = checks['onePixelOneCodeAlphaChangeOnly'] and pair['selectionIoU']<.5 and pair['supportRecallDrop']>.5
    report['status'] = 'complete' if all(checks.values()) else 'control-failure'
    # Readable visual evidence; original RGB and authored alpha remain distinct.
    sheet = Image.new('RGB',(960,840),(28,32,38))
    draw = ImageDraw.Draw(sheet)
    for col,name in enumerate(VARIANTS):
        draw.text((col*320+8,8),name,fill='white')
        for row in range(3):
            rgba = np.dstack((rgb,alphas[name])) if row<2 else outputs[name,'exposure']
            with Image.fromarray(rgba) as im:
                bg = Image.new('RGB',(640,480),'#204468' if row==2 else '#e6e6e6')
                bg.paste(im,mask=im.getchannel('A'))
            if row==1:
                overlay = ImageDraw.Draw(bg)
                pts = [(round(x*639),round(y*479)) for x,y in report['cases'][name]['points']]
                overlay.line(pts+[pts[0]],fill='#ff4040',width=3)
                for key,(x,y,r,b) in REGIONS.items():
                    overlay.rectangle((x,y,r-1,b-1),outline='#20ff80',width=2)
            bg.thumbnail((320,240))
            top = 38+row*267
            sheet.paste(bg,(col*320,top))
            label = ('supplied RGBA / gray','selection red / frozen ROIs green','saved polygon exposure -1 / blue')[row]
            draw.text((col*320+5,top+244),label,fill='white')
    save_image(sheet,run/'overview.png')
    stable = {'cases':{name:{k:v for k,v in case.items() if k in ('decodedRgbaSha256','points','areaRatio','supportRecall','alphaMassRecall','regions')} for name,case in report['cases'].items()},
              'singlePixelPair':pair,'exportPixels':{name:{key:value['rgbaSha256'] for key,value in case['exports'].items()} for name,case in report['cases'].items()}}
    report['deterministicSignature'] = hashlib.sha256(json.dumps(stable,sort_keys=True).encode()).hexdigest()
    write_json(run/'report.json',report)
    write_json(run/'child-files.json',[relative(p) for p in FILES])
    print(json.dumps({'status':report['status'],'gapReproduced':report['selectionGapReproduced'],
        'singlePixelPair':pair,'checks':checks,'deterministicSignature':report['deterministicSignature']},indent=2))
    return 0 if report['status']=='complete' else 2


def parent(label):
    assert sys.dont_write_bytecode
    OWNED.mkdir(exist_ok=True)
    run = OWNED/label
    run.mkdir()  # Deliberately fail for an existing label; preserve receipts.
    temp = run/'scratch'
    temp.mkdir()
    before = snapshot()
    write_json(run/'inputs-before.json',before)
    write_json(run/'protocol.json',protocol())
    command = [sys.executable,'-B','-X','utf8',str(Path(__file__).resolve()),'--child',label]
    env = dict(os.environ,PYTHONDONTWRITEBYTECODE='1',PYTHONHASHSEED='0',
        OMP_NUM_THREADS='1',OPENBLAS_NUM_THREADS='1',MKL_NUM_THREADS='1',
        TEMP=str(temp),TMP=str(temp),MPLCONFIGDIR=str(temp/'mpl'))
    start = time.monotonic()
    timed_out = False
    try:
        result = subprocess.run(command,cwd=ROOT,env=env,capture_output=True,text=True,
            encoding='utf8',timeout=90,
            creationflags=subprocess.CREATE_NO_WINDOW if os.name=='nt' else 0)
        code,stdout,stderr = result.returncode,result.stdout,result.stderr
    except subprocess.TimeoutExpired as error:
        timed_out = True
        code = 124
        stdout = error.stdout or ''
        stderr = error.stderr or ''
        if isinstance(stdout,bytes): stdout=stdout.decode('utf8','replace')
        if isinstance(stderr,bytes): stderr=stderr.decode('utf8','replace')
    for name,text in (('stdout.log',stdout),('stderr.log',stderr)):
        with (run/name).open('x',encoding='utf8') as handle: handle.write(text)
        FILES.append(run/name)
    after = snapshot()
    write_json(run/'inputs-after.json',after)
    changed = [p for p in sorted(set(before)|set(after)) if before.get(p)!=after.get(p)]
    command_record = {'command':command,'cwd':str(ROOT),'exitCode':code,'timedOut':timed_out,
        'elapsedSeconds':round(time.monotonic()-start,3),
        'environmentOverrides':{k:env[k] for k in ('PYTHONDONTWRITEBYTECODE','PYTHONHASHSEED','OMP_NUM_THREADS','OPENBLAS_NUM_THREADS','MKL_NUM_THREADS','TEMP','TMP','MPLCONFIGDIR')},
        'trackedExistingFiles':len(before),'trackedExistingPyc':sum(p.endswith('.pyc') for p in before),
        'existingFilesChanged':changed,
        'preservationLimit':'Exact read inputs, flat Worker Python sources and two flat pyc directories checked. data, backend/target, frontend/dist were never opened or written; no tree-wide integrity claim.'}
    write_json(run/'command.json',command_record)
    if code==0:
        report = json.loads((run/'report.json').read_text('utf8'))
        pair = report['singlePixelPair']
        lines = ['# Transparent glass / supplied RGBA audit', '',
            f"Single-pixel selection gap reproduced in this run: {report['selectionGapReproduced']}. See the frozen metrics below; an improved implementation may change that result.", '',
            'The existing photograph is Almanta, *Bent drinking glass - 2.jpg*, CC BY-SA 4.0. Derived images retain that attribution/license in ATTRIBUTION.json. The original is RGB JPEG, 2048x1536, with no true glass alpha. These 640x480 RGBA fixtures attach the already stored experimental alpha; RGB retains the photographed backing. They test supplied-alpha selection stability, not physically correct extraction or refraction.', '',
            '## Reproduction', '',
            'Run from studio-app in PowerShell (choose a fresh label):', '',
            '```powershell', "$env:PYTHONDONTWRITEBYTECODE='1'", './.venv/Scripts/python.exe -B -X utf8 scripts/r43-transparent-sample-audit.py --label independent-01', '```', '',
            'protocol.json freezes source hashes, the 23-point legacy lasso, all half-open ROI boxes, metrics and extension thresholds before the isolated Worker executes. Existing old reports are read and pinned; neither old evaluation script nor segmentation inference is run.', '',
            '| Supplied alpha | Points | Support recall | Alpha-mass recall | Clear selected | Stem selected |',
            '| --- | ---: | ---: | ---: | ---: | ---: |']
        for name,case in report['cases'].items():
            lines.append(f"| {name} | {case['pointCount']} | {case['supportRecall']:.6f} | {case['alphaMassRecall']:.6f} | {case['regions']['clear']['selectedFraction']:.3f} | {case['regions']['stem']['selectedFraction']:.3f} |")
        lines += ['',f"cap254 versus single-pixel255 changes only alpha at (208,120), 254 -> 255. RGB is identical. Selection IoU = {pair['selectionIoU']:.6f}; {pair['selectionChangedPixels']} selection pixels change. White-composited RGB changes at {pair['compositedWhiteRgbChangedPixels']} pixels (max channel delta {pair['compositedWhiteMaxChannelDelta']}).", '',
            '## Mechanism and user-visible effect', '',
            'Historical mechanism (original final-01 only): _refine_work tested whether any interior pixel was alpha=255 with transparent lasso edges. The mixed-alpha source then used alpha>=128 thresholding; cap254 used white-composited colour refinement. This describes the archived defect, not an unconditional statement about the implementation loaded in this run.', '',
            f"Current loaded module SHA256: {report['contract']['currentImplementation']['moduleSHA256']}. Current _refine_work source SHA256 (UTF-8/LF): {report['contract']['currentImplementation']['refineWorkSourceSHA256']}. Exact source is captured in object_refine.py.txt and contract.currentImplementation.refineWorkSource in report.json. The historical module SHA256 is {report['contract']['currentImplementation']['historicalSourceSHA256']}.", '',
            'Observed routes in this run: ' + '; '.join(name + ': ' + case['observedSelectionRoute'] + ' (refine_polygon calls=' + str(case['observedRefinePolygonCalls']) + ')' for name,case in report['cases'].items()) + '. The observer wraps the original callable; it does not replace selection results. gateFacts records input alpha counts, not an assertion about current routing policy.', '',
            f"Estimated-matte and single-pixel polygon points identical in this run: {pair['estimatedVsSinglePointsIdentical']}.", '',
            'Each fixture is submitted through rendering.execute_task ANALYZE using the real source verification and decoder. Its returned polygon is persisted verbatim in a LOCAL_EXPOSURE -1 recipe and exported as PNG; a neutral PNG of that same source is the color control. Relevant object/subject analysis entry points are disabled during replay. See per-variant request/result JSON and actual tmp/.../export.png outputs.', '',
            'Frozen clear-bowl/stem exposure response (fraction of ROI pixels whose RGB changed):']
        for name,case in report['cases'].items():
            lines.append(f"- {name}: clear {case['regions']['clear']['rgbChangedFraction']:.6f}; stem {case['regions']['stem']['rgbChangedFraction']:.6f}; highlight {case['regions']['highlight']['rgbChangedFraction']:.6f}.")
        lines += ['', f"All six PNG alpha planes preserved exactly: {report['checks']['allSixExportsPreserveSourceAlphaExactly']}. Selection gap reproduced: {report['selectionGapReproduced']}. Right-glass/outside RGB unchanged: {report['checks']['outsideAndRightGlassUnchangedByExposure']}. Alpha preservation and selection quality are separate results.", '',
            '## Bounded product direction', '',
            'Before treating a source as an opaque silhouette, distinguish mixed translucency from an opaque subject using more than the existence of one saturated alpha pixel. Preserve the current opaque-white-on-transparent success and noise/area guards. This audit measures the loaded implementation and does not edit product code or implement a soft-matte feature. Selection-IoU/support-recall >=0.95 and full clear/stem exposure response are frozen extension targets; see proposedExtensionGates. HTTP/restart acceptance is separate.', '',
            'The two independently reusable extension fixtures are cap254.png and single-pixel255.png; estimated-alpha.png links them to the pre-existing glass experiment. Their exact encoded hashes, decoded RGBA hashes, recipes and all ROI metrics are in report.json. They are a paired perturbation of one scene, not two independent captures.', '',
            '## Existing scope and limitations', '',
            '- object_refine returns one coarse outer polygon, with no holes, disjoint islands or transmissive matte. It uses bounded work (1280 long edge); these fixtures are 640x480 and do not establish native-resolution behavior.',
            '- segment is the pinned selfie multiclass model (background/hair/body-skin/face-skin/clothes/accessory), white-composited input, 0.30-0.70 ramp. Its Apache-2.0 notices/manifest were inspected. No glass semantic or transmission output is promised; old glass model results remain old evidence.',
            '- The stored alpha is an estimate, not real-scene alpha truth. Support recall measures the supplied PNG alpha only. Original backing removal, new-background refraction, independent photos, user observation, HTTP/UI lifecycle and physical display acceptance remain untested.',
            '- Diagnostic polygons use PIL at point*(width-1,height-1), while the renderer uses normalized dimensions with 2x2 sampling. Interior ROI export checks confirm the effect independently of this edge convention.',
            '- This audit execution performs no dependency installation, network, UI, services, product edits or old-receipt edits. Product-fix validation is recorded separately; main-agent HTTP/restart work and phase closure are outside this run.', '',
            f"Execution: {command_record['elapsedSeconds']} seconds; child exit {code}; {len(before)} existing files including {command_record['trackedExistingPyc']} pyc snapshotted; changes: {changed}.",
            'Only explicitly tracked sources/receipts/bytecode are checked. No recursive .run enumeration or protected-tree traversal is performed.', '',
            'Deterministic signature (fixtures, polygons, metrics, decoded exports; excludes time/path metadata): `'+report['deterministicSignature']+'`.', '',
            'Artifacts: report.json, protocol.json, ATTRIBUTION.json, overview.png, originals/*.png, per-variant request/result JSON, actual Worker tmp outputs, command.json, input snapshots, logs, files.json.']
        with (run/'REPORT.md').open('x',encoding='utf8',newline='\n') as handle: handle.write('\n'.join(lines)+'\n')
        FILES.append(run/'REPORT.md')
        FILES.extend(ROOT/p for p in json.loads((run/'child-files.json').read_text('utf8')))
        FILES.append(run/'child-files.json')
    write_json(run/'files.json',{'files':[{'path':relative(p),'sha256':sha(p),'bytes':p.stat().st_size} for p in sorted(set(FILES))],
        'exclusion':'This files.json itself; directories contain no unlisted intended outputs.'})
    print(stdout)
    if stderr: print(stderr,file=sys.stderr)
    print(relative(run/'REPORT.md') if code==0 else relative(run/'command.json'))
    return code if code else (3 if changed else 0)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--label',default='baseline')
    parser.add_argument('--child',help=argparse.SUPPRESS)
    args = parser.parse_args()
    label = args.child or args.label
    if not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_-]{0,47}',label):
        parser.error('label must be a simple ASCII name, at most 48 characters')
    if args.child:
        run = OWNED/label
        assert run.is_dir() and (run/'protocol.json').is_file()
        return child(run)
    return parent(label)


if __name__ == '__main__':
    raise SystemExit(main())
