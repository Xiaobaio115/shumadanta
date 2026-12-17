r"""Offline real-photo GrabCut diagnostics; writes only to a fresh r45 run directory.

Run from studio-app (no service, desktop, browser, download, or test fixture import):
  .\.venv\Scripts\python.exe -B -X utf8 scripts\verify-r45-real-object-selection.py
Exit 0 means evidence was collected without harness/integrity errors. It does NOT
mean photographic quality passed. Expected WorkerError failures remain in report.
"""
from __future__ import annotations

import sys
sys.dont_write_bytecode = True

import argparse
from copy import deepcopy
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import platform
import stat
import time
import traceback
import uuid

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / 'assets/samples/coffee.png'
SOURCE_SHA = 'cc02f8ca188b167c775a7101b5d767d1e71792cf762c33d6fa15a4599b5a8de7'
LICENSE_FILES = ['assets/samples/README.md', 'assets/samples/README-source.txt',
                 'assets/samples/source-metadata.py']
# Fixed on the unmodified original, before inference; never adjusted to its output.
CASES = [
    {'id': 'place-setting', 'target': 'Cup, spoon and saucer as one place setting',
     'roughOrigin': 'scripts/r43-coffee-selection.mjs roughOutline; exact x/600,y/400 convention retained',
     'divisor': [600, 400],
     'roughPixels': [[42,147],[95,66],[179,29],[242,4],[346,4],[435,41],[457,100],
                     [502,162],[509,263],[470,340],[410,385],[330,398],[195,398],
                     [118,367],[60,307],[36,222]],
     'expectation': 'Saucer seen through a handle gap belongs to this target; a handle hole is not required.'},
    {'id': 'cup-with-handle', 'target': 'Cup and complete handle, excluding spoon and saucer',
     'roughOrigin': 'Manual coarse lasso fixed on original source before inference',
     'divisor': [599, 399],
     'roughPixels': [[153,84],[178,35],[241,5],[330,5],[389,34],[425,89],
                     [424,166],[403,221],[356,259],[310,293],[268,313],
                     [218,330],[184,311],[178,262],[189,217],[162,161]],
     'expectation': 'Include the handle and its small dark gap. Gap visibility is ambiguous; no alpha truth supplied.'},
    {'id': 'handle-detail', 'target': 'Handle and adjoining cup attachment; inspect enclosed gap',
     'roughOrigin': 'Manual local lasso fixed on original source before inference',
     'divisor': [599, 399],
     'roughPixels': [[191,218],[217,212],[250,222],[276,242],[274,284],
                     [250,317],[218,326],[189,310],[182,275]],
     'expectation': 'Local stress case: handle is attached to a larger body, dark opening has low contrast.'},
]
# These are small observations, NOT dense masks, quality thresholds, or alpha truth.
REGIONS = {
    'cup_white_rim': {'box': [275,23,305,29], 'meaning': 'Visible cup rim'},
    'coffee_surface': {'box': [255,130,285,155], 'meaning': 'Cup interior belongs to cup silhouette'},
    'handle_material': {'box': [210,261,226,280], 'meaning': 'Visible red/brown handle material'},
    'handle_gap_candidate': {'box': [241,263,245,273], 'meaning': 'Tiny dark candidate gap; uncertain visual label, NOT ground truth'},
    'saucer': {'box': [125,210,145,230], 'meaning': 'Saucer belongs only to place-setting target'},
    'spoon': {'box': [346,273,367,296], 'meaning': 'Spoon belongs only to place-setting target'},
    'wood_background': {'box': [520,120,550,150], 'meaning': 'Wood outside all coarse lassos'},
}


def now():
    return datetime.now(timezone.utc).isoformat()


def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def rel(path):
    return Path(path).relative_to(ROOT).as_posix()


def dump(path, value):
    Path(path).write_text(json.dumps(value, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')


def no_links(path):
    for item in [*reversed(path.parents), path]:
        if item.exists():
            info = item.lstat()
            if stat.S_ISLNK(info.st_mode) or getattr(info, 'st_file_attributes', 0) & 0x400:
                raise RuntimeError(f'Refusing symlink/reparse path: {item}')


def restrict_writes(run):
    """Audit Python filesystem mutations; native renderer outputs use guarded Storage.

    This is a script-level guard, not an OS sandbox claim. C extensions can bypass
    Python audit events; all their explicit destination paths remain inside run.
    """
    observed = set()
    def check(path):
        if isinstance(path, int):
            return
        resolved = Path(os.fsdecode(path)).absolute().resolve()
        if not resolved.is_relative_to(run):
            raise PermissionError(f'Write outside isolated run rejected: {resolved}')
        no_links(resolved)
        observed.add(resolved.relative_to(run).as_posix())
    def audit(event, args):
        if event == 'open':
            path, mode, flags = args
            if (mode and any(c in mode for c in 'wax+')) or (flags and flags & (os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_TRUNC | os.O_APPEND)):
                check(path)
        elif event in {'os.mkdir', 'os.remove', 'os.rmdir', 'os.chmod', 'os.utime', 'os.truncate'}:
            check(args[0])
        elif event in {'os.rename', 'os.link', 'os.symlink'}:
            check(args[0]); check(args[1])
        elif event in {'subprocess.Popen', 'os.system', 'os.startfile', 'socket.connect', 'socket.bind'}:
            raise PermissionError(f'Offline runner disallows {event}')
    sys.addaudithook(audit)
    return observed


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--prepare-only', action='store_true', help='Save fixed source/protocol images without inference, in its own fresh directory')
    parser.add_argument('--compare-run', type=Path, help='Read-only comparison against an earlier r45-real-object run')
    args = parser.parse_args()
    parent = ROOT / '.run'
    no_links(parent)
    if not parent.is_dir():
        raise RuntimeError('Existing .run directory required')
    run = parent / ('r45-real-object-' + datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ') + '-' + uuid.uuid4().hex[:8])
    run.mkdir(exist_ok=False)
    run = run.resolve()
    if run.parent != parent.resolve() or not run.name.startswith('r45-real-object-'):
        raise RuntimeError('Unsafe output root')
    os.chdir(run)
    observed = restrict_writes(run)
    cache = run / 'temp'; cache.mkdir()
    for key in ('TEMP', 'TMP', 'TMPDIR', 'MPLCONFIGDIR', 'XDG_CACHE_HOME'):
        os.environ[key] = str(cache)
    os.environ['PYTHONDONTWRITEBYTECODE'] = '1'
    os.environ['OMP_NUM_THREADS'] = '1'
    os.environ['OPENBLAS_NUM_THREADS'] = '1'
    import tempfile
    tempfile.tempdir = str(cache)
    sys.path.insert(0, str(ROOT / 'worker'))
    report = {'startedAt': now(), 'runDir': rel(run), 'status': 'running', 'groundTruthAlpha': False,
              'qualityPassed': None, 'qualityVerdict': 'NOT_ESTABLISHED_NO_ALPHA_GROUND_TRUTH',
              'scope': 'Offline real opaque RGB photo; production ANALYZE and transparent EXPORT on CPU',
              'limits': ['One 600x400 photograph; sparse annotated regions are observations, not ground truth.',
                         'Polygon silhouette with holes is not alpha matting; antialias alpha comes from polygon coverage.',
                         'No UI, HTTP, persistence/restart, or keyboard integration acceptance is claimed.',
                         'R43 approximate silhouette IoU is historical context, not an alpha quality benchmark.',
                         'Python audit hook restricts Python writes, not uninstrumented native extension IO.'],
              'cases': [], 'harnessErrors': []}
    before = {}
    started = time.perf_counter()
    try:
        import cv2
        import numpy as np
        import PIL
        from PIL import Image, ImageDraw, ImageFont
        from studio_worker.config import Limits
        from studio_worker.errors import WorkerError
        from studio_worker import object_refine as refine
        from studio_worker.polygon import PolygonMask
        from studio_worker.polygon_geometry import valid_topology
        from studio_worker.recipe import DEFAULTS, validate_mask
        from studio_worker.rendering import execute_task

        tracked = sorted((ROOT / 'worker/studio_worker').glob('*.py')) + [SOURCE] + [ROOT / p for p in LICENSE_FILES]
        before = {rel(p): sha(p) for p in tracked}
        if sha(SOURCE) != SOURCE_SHA:
            raise RuntimeError('Existing coffee asset SHA256 does not match pinned fixture')
        (run / 'runner.py').write_bytes(Path(__file__).read_bytes())
        evidence = run / 'evidence'; evidence.mkdir()
        references = LICENSE_FILES + ['scripts/r43-coffee-selection.mjs', 'scripts/r43-coffee-selection-pixels.py']
        report['referenceFiles'] = []
        for name in references:
            source = ROOT / name
            copied = evidence / source.name
            copied.write_bytes(source.read_bytes())
            report['referenceFiles'].append({'path': name, 'sha256': sha(source), 'snapshot': rel(copied)})
        history = []
        for directory in sorted(parent.glob('r43-coffee-selection-*')):
            receipt = directory / 'report.json'
            if not receipt.is_file():
                continue
            old = json.loads(receipt.read_text(encoding='utf-8-sig'))
            item = {'path': rel(receipt), 'sha256': sha(receipt), 'status': old.get('status'),
                    'scope': old.get('scope'), 'limits': old.get('limits')}
            pixels = directory / 'pixel-results.json'
            if pixels.is_file():
                item['historicalMetrics'] = json.loads(pixels.read_text(encoding='utf-8-sig'))
                item['pixelReceiptSha256'] = sha(pixels)
            history.append(item)
        report['historicalCoffeeReceipts'] = history
        report['source'] = {'path': rel(SOURCE), 'sha256': SOURCE_SHA, 'sizeBytes': SOURCE.stat().st_size,
                            'author': 'Rachel Michetti', 'courtesy': 'Pikolo Espresso Bar', 'license': 'CC0',
                            'upstream': 'https://github.com/scikit-image/scikit-image/tree/v0.24.0/skimage/data',
                            'licenseIndex': 'assets/samples/README.md:8',
                            'licenseDeclaration': 'assets/samples/source-metadata.py:912-928',
                            'provenanceBasis': 'Existing local license records, copied and hashed; no network lookup or download'}
        (run / 'CREDIT.txt').write_text('Coffee photograph: Rachel Michetti / Pikolo Espresso Bar. CC0.\n'
            'Existing scikit-image v0.24.0 sample. See evidence/README.md and evidence/source-metadata.py coffee().\n'
            'Original source bytes retained. Derived views: lassos, contours, crops, polygon alpha and diagnostic composites.\n', encoding='utf-8')
        data = run / 'data'; data.mkdir()
        originals = data / 'originals'; originals.mkdir()
        stored = originals / 'coffee.png'; stored.write_bytes(SOURCE.read_bytes())
        (run / 'source.png').write_bytes(SOURCE.read_bytes())
        spec = {'storageKey': 'originals/coffee.png', 'sha256': SOURCE_SHA,
                'size': SOURCE.stat().st_size, 'mime': 'image/png', 'displayName': 'CC0 coffee photograph'}
        with Image.open(stored) as image:
            image.load()
            report['source'].update(mode=image.mode, width=image.width, height=image.height,
                                    embeddedAlpha='A' in image.getbands())
            if image.mode != 'RGB' or image.size != (600, 400):
                raise RuntimeError('Pinned photographic fixture changed mode or size')
            photo = image.copy()
        width, height = photo.size
        font = ImageFont.truetype('C:/Windows/Fonts/arial.ttf', 17)
        small = ImageFont.truetype('C:/Windows/Fonts/arial.ttf', 14)
        crop_box = (170, 200, 285, 330)
        rough_color, result_color, hole_color = '#00D9FF', '#FFDA45', '#FF49CC'
        def label_panel(image, text):
            panel = Image.new('RGB', (image.width, image.height+30), '#18212C')
            panel.paste(image, (0,30))
            ImageDraw.Draw(panel).text((9,6), text, font=small, fill='white')
            return panel
        def strip(images):
            canvas = Image.new('RGB', (sum(i.width for i in images), max(i.height for i in images)), '#18212C')
            left = 0
            for image in images:
                canvas.paste(image, (left,0)); left += image.width
            return canvas
        def ring(draw, points, color, line_width=2):
            xy = [(round(x*(width-1)), round(y*(height-1))) for x,y in points]
            draw.line(xy+[xy[0]], fill=color, width=line_width)
        def polygon_mask(points, holes=(), version=2):
            return {'kind': 'POLYGON', 'version': version, 'inverted': False, 'feather': 0,
                    'points': points, **({'holes': list(holes)} if version == 2 else {})}
        def coverage(mask):
            return PolygonMask(mask, width, height).weights(width,height,0,height)
        protocol = {'frozenBeforeInference': now(), 'cases': CASES, 'regions': REGIONS,
                    'rngSeed': 0, 'v2Repeats': 2, 'v1Baseline': True,
                    'parameterOverrides': {'opencvThreads': 1, 'openclEnabled': False},
                    'trace': 'First v2 call observes production locals; second untraced call checks identical result',
                    'productThresholdOverrides': {}, 'manualResultCorrections': False,
                    'alphaQualityThresholds': None, 'diagnosticCropPixels': list(crop_box)}
        dump(run / 'protocol.json', protocol)
        focus = photo.crop(crop_box).resize((460,520), Image.Resampling.NEAREST)
        focus.save(run / 'source-handle-detail.png')
        prepared = []
        for case in CASES:
            folder = run / case['id']; folder.mkdir()
            dx, dy = case['divisor']
            points = [[x/dx,y/dy] for x,y in case['roughPixels']]
            overlay = photo.copy(); draw = ImageDraw.Draw(overlay); ring(draw, points, rough_color)
            overlay.save(folder / 'rough-outline.png')
            Image.fromarray(np.rint(coverage(polygon_mask(points))*255).astype(np.uint8)).save(folder / 'rough-mask.png')
            prepared.append((case,folder,points,overlay))
        if args.prepare_only:
            report['status'] = 'prepared_no_inference'
            return 0
        cv2.setNumThreads(1)
        cv2.ocl.setUseOpenCL(False)
        constants = {name: getattr(refine,name) for name in ('VERSION','VERSION_V2','MAX_EDGE','ITERATIONS',
                     'MIN_POLYGON_AREA','SMALL_RESULT_RATIO','MIN_SMALL_CONTOUR_PIXELS','MIN_CONTRAST')}
        report['runtime'] = {'python': sys.version, 'executable': sys.executable, 'platform': platform.platform(),
                             'numpy': np.__version__, 'pillow': PIL.__version__, 'opencv': cv2.__version__,
                             'opencvThreads': cv2.getNumThreads(), 'openclEnabled': cv2.ocl.useOpenCL(),
                             'cpuOnly': True, 'rngSeedResetBeforeEachInference': 0, 'productConstants': constants,
                             'thresholdOverrides': {}, 'limits': Limits().to_dict(),
                             'entryPoint': 'studio_worker.rendering.execute_task -> execute_object_refine -> _refine_photo -> GrabCut',
                             'geometryRaster': 'Production PolygonMask: feather=0, fixed 2x2 coverage supersampling',
                             'timingCaveat': 'First v2 wall time includes read-only diagnostic tracing and one PNG write; use untraced repeat for latency.'}
        (run / 'opencv-build.txt').write_text(cv2.getBuildInformation(), encoding='utf-8')
        photo_id = str(uuid.uuid4())
        def make_task(kind, request):
            job, attempt = str(uuid.uuid4()), str(uuid.uuid4())
            return {'job': {'id':job, 'type':kind, 'photoId':photo_id, 'revisionId':str(uuid.uuid4()), 'request':request},
                    'input':deepcopy(spec), 'outputPrefix':f'tmp/{job}/{attempt}/',
                    'attemptId':attempt, 'leaseToken':str(uuid.uuid4())}
        overview = []
        for case, folder, points, rough in prepared:
            entry = {'id':case['id'], 'target':case['target'], 'expectation':case['expectation'],
                     'requestPoints':points, 'analysisBox':refine._analysis_box(photo.size,points), 'analyses':[]}
            report['cases'].append(entry)
            for version, repetition in [(refine.VERSION_V2,1),(refine.VERSION_V2,2),(refine.VERSION,1)]:
                suffix = f'{version}-repeat-{repetition}'
                task = make_task('ANALYZE', {'analysisVersion':version, 'points':points})
                dump(folder / (suffix+'-task.json'), task)
                cv2.setRNGSeed(0)
                tick = time.perf_counter()
                events = []
                def progress(stage, value):
                    events.append({'stage':stage,'value':value,'elapsedMs':round((time.perf_counter()-tick)*1000,3)})
                record = {'version':version,'repetition':repetition,'rngSeed':0}
                diagnostic = {'readOnlyTrace':True, 'productFunctionsPatched':False, 'events':[]}
                # Observe real production locals without changing arguments, results or constants.
                # The first v2 call is traced; its untraced repeat must return the same result.
                def trace(frame, event, arg):
                    if frame.f_code.co_filename != refine.__file__:
                        return None
                    name = frame.f_code.co_name
                    if name not in {'refine_polygon','_contour_polygon','_contour_with_holes'}:
                        return None
                    frame.f_trace_lines = False
                    local = frame.f_locals
                    if event == 'call' and name == '_contour_polygon':
                        fg = local['foreground']
                        diagnostic['rawGrabCutForegroundPixels'] = int(np.count_nonzero(fg))
                        diagnostic['rawGrabCutForegroundPixelsByRegion'] = {
                            key:int(np.count_nonzero(fg[r['box'][1]:r['box'][3],r['box'][0]:r['box'][2]]))
                            for key,r in REGIONS.items()}
                        Image.fromarray(fg.copy()).save(folder/'diagnostic-raw-grabcut-foreground.png')
                    if event == 'exception' and isinstance(arg[1],WorkerError):
                        detail = {'function':name,'sourceLine':frame.f_lineno,'errorCode':arg[1].code,
                                  'sourcePath':'worker/studio_worker/object_refine.py'}
                        for key in ('area','polygon_area','ratio','foreground_samples','background_samples','fraction'):
                            if key in local:
                                detail[key] = float(local[key])
                        if 'foreground' in local:
                            detail['foregroundNonzeroPixels'] = int(np.count_nonzero(local['foreground']))
                        if 'contours' in local:
                            detail['contoursFound'] = len(local['contours'])
                        if 'holes' in local:
                            detail['retainedHoleCount'] = len(local['holes'])
                            detail['holeContourAreas'] = [float(cv2.contourArea(h)) for h in local['holes']]
                        if 'normalized' in local:
                            detail['lastApproximationRingPointCounts'] = [len(r) for r in local['normalized']]
                        diagnostic['events'].append(detail)
                    return trace
                traced = version == refine.VERSION_V2 and repetition == 1
                previous_trace = sys.gettrace()
                try:
                    if traced:
                        sys.settrace(trace)
                    result = execute_task(task,data,Limits(),progress)
                    record.update(status='succeeded', result=result)
                except WorkerError as exc:
                    record.update(status='worker_error',errorCode=exc.code, retryable=exc.retryable,
                                  interpretation='Real input rejected by unchanged product logic; no fallback contour or alpha fabricated.')
                finally:
                    if traced:
                        sys.settrace(previous_trace)
                record['wallMs'] = round((time.perf_counter()-tick)*1000,3)
                record['readOnlyTraceEnabled'] = traced
                if traced:
                    record['diagnostic'] = diagnostic
                    dump(folder/'failure-or-foreground-diagnostic.json',diagnostic)
                record['progress'] = events
                dump(folder / (suffix+'-result.json'), record)
                entry['analyses'].append(record)
            first, repeat, baseline = entry['analyses']
            entry['sameSeedRepeatIdentical'] = (first['status'] == repeat['status'] and
                (first.get('errorCode') == repeat.get('errorCode')) and
                first.get('result',{}).get('metrics',{}).get('objectSelection') == repeat.get('result',{}).get('metrics',{}).get('objectSelection'))
            if not entry['sameSeedRepeatIdentical']:
                report['harnessErrors'].append(case['id']+': same seed repeat differs')
            emitted = {}
            for name, record in [('v2',first),('v1',baseline)]:
                if record['status'] != 'succeeded':
                    continue
                selection = record['result']['metrics']['objectSelection']
                holes = selection.get('holes',[])
                mask = polygon_mask(selection['points'],holes,2 if name=='v2' else 1)
                validate_mask(mask)
                if not valid_topology(selection['points'],holes):
                    raise RuntimeError('Returned contour has invalid topology')
                if selection['iterations'] != constants['ITERATIONS'] or selection['sourceSha256'] != SOURCE_SHA:
                    raise RuntimeError('Inference provenance or parameters differ')
                recipe = deepcopy(DEFAULTS)
                recipe['source'] = {'photoId':photo_id,'originalSha256':SOURCE_SHA,'orientation':1}
                recipe['localAdjustments'] = [{'id':'real-object','kind':'LOCAL_EXPOSURE','version':1,
                                               'enabled':True,'exposureEv':0,'mask':mask}]
                recipe['background'] = {'mode':'TRANSPARENT','foregroundMaskId':'real-object','backgroundBlobId':None}
                export_task = make_task('EXPORT', {'recipe':recipe,'options':{'format':'PNG','quality':100}})
                dump(folder / (name+'-export-task.json'), export_task)
                tick = time.perf_counter()
                export = execute_task(export_task,data,Limits())
                export_ms = round((time.perf_counter()-tick)*1000,3)
                dump(folder / (name+'-export-result.json'), export)
                artifact = next(a for a in export['outputs'] if a['role']=='EXPORT')
                output = data / artifact['tempKey']
                if sha(output) != artifact['sha256']:
                    raise RuntimeError('Export artifact hash differs')
                (folder / (name+'-transparent.png')).write_bytes(output.read_bytes())
                with Image.open(output) as image:
                    if image.mode != 'RGBA' or image.size != photo.size:
                        raise RuntimeError('Expected full-size transparent RGBA export')
                    rgba = image.copy()
                alpha = np.asarray(rgba.getchannel('A')).copy()
                expected = np.rint(coverage(mask)*255).astype(np.uint8)
                alpha_error = int(np.max(np.abs(alpha.astype(np.int16)-expected.astype(np.int16))))
                if alpha_error != 0:
                    raise RuntimeError(f'Actual exported alpha differs from product polygon coverage by {alpha_error}')
                Image.fromarray(alpha).save(folder / (name+'-alpha.png'))
                overlay = rough.copy(); draw = ImageDraw.Draw(overlay)
                ring(draw,selection['points'],result_color)
                for hole in holes:
                    ring(draw,hole,hole_color)
                overlay.save(folder / (name+'-result-outline.png'))
                values = {}
                for key, region in REGIONS.items():
                    l,t,r,b = region['box']; roi=alpha[t:b,l:r]
                    values[key] = {'box':region['box'],'meaning':region['meaning'],'meanAlpha':float(roi.mean()),
                                   'zeroAlphaPixels':int(np.count_nonzero(roi==0)),
                                   'opaquePixels':int(np.count_nonzero(roi==255)),'pixels':int(roi.size)}
                hole_info=[]
                outer_weights=coverage(polygon_mask(selection['points'],[]))
                for hole in holes:
                    weights=coverage(polygon_mask(hole,[]))
                    interior=weights==1
                    hole_info.append({'pointCount':len(hole),
                                      'boundsSourcePixels':[min(x for x,y in hole)*(width-1),min(y for x,y in hole)*(height-1),
                                                            max(x for x,y in hole)*(width-1),max(y for x,y in hole)*(height-1)],
                                      'fullyInteriorPixels':int(interior.sum()),
                                      'actualExportNonzeroAlphaInside':int(np.count_nonzero(alpha[interior])),
                                      'opaquePixelsIfHolesOmitted':int(np.count_nonzero(outer_weights[interior]==1))})
                comparison=[]
                composites={}
                for background,value in [('white',255),('gray',128),('black',0)]:
                    flat=Image.new('RGBA',photo.size,(value,value,value,255))
                    composite=Image.alpha_composite(flat,rgba).convert('RGB')
                    composite.save(folder / (name+'-on-'+background+'.png'))
                    composites[background]=composite
                    comparison.append(label_panel(composite,name+' on '+background))
                strip(comparison).save(folder / (name+'-backgrounds.png'))
                entry[name]={'holeCount':len(holes),'outerPointCount':len(selection['points']),
                             'areaRatio':selection['areaRatio'],'analysisMs':record['result']['metrics']['analysisMs'],
                             'inferenceWallMs':record['wallMs'],'exportWallMs':export_ms,'validTopology':True,
                             'exportAlphaMatchesProductionMask':True,'maxAlphaError':alpha_error,
                             'alphaValues':np.unique(alpha).tolist(),'nonzeroAlphaPixels':int(np.count_nonzero(alpha)),
                             'regions':values,'holes':hole_info,'transparentPath':rel(folder/(name+'-transparent.png'))}
                emitted[name]=(rgba,overlay,alpha,composites)
            if 'v2' in emitted:
                rgba,overlay,alpha,composites=emitted['v2']
                entry['holeObservation'] = ('Returned interior contours; inspect location before assigning them to handle gap.'
                    if entry['v2']['holeCount'] else 'No interior contour returned. Real handle-hole success is not established.')
                handle = entry['v2']['regions']['handle_material']
                if case['id'] != 'place-setting' and handle['zeroAlphaPixels'] == handle['pixels']:
                    entry['targetObservation'] = 'All pixels in the visible handle-material probe were removed. Target loss, not successful hole extraction.'
                entry['reviewImagePaths'] = [rel(folder/'v2-result-outline.png'),rel(folder/'v2-backgrounds.png'),rel(folder/'handle-detail.png')]
                detail_images=[]
                for image,title in [(photo,'Source 4x nearest'),(overlay,'Cyan rough / yellow result / pink holes'),
                                    (Image.fromarray(alpha).convert('RGB'),'Actual exported alpha'),(composites['white'],'Actual export on white')]:
                    detail_images.append(label_panel(image.crop(crop_box).resize((460,520),Image.Resampling.NEAREST),title))
                strip(detail_images).save(folder/'handle-detail.png')
                if 'v1' in emitted:
                    delta=np.abs(alpha.astype(np.int16)-emitted['v1'][2].astype(np.int16))
                    entry['v2VersusV1']={'differentAlphaPixels':int(np.count_nonzero(delta)),
                                        'meanAbsoluteAlphaDifference':float(delta.mean()),
                                        'interpretation':'Version difference only; neither is ground truth.'}
                overview.append(strip([label_panel(rough,case['id']+' rough'),label_panel(overlay,'v2 outline: '+str(entry['v2']['holeCount'])+' holes'),
                                       label_panel(composites['white'],'v2 on white; no alpha truth')]))
            else:
                failure = Image.new('RGB',photo.size,'#252B35')
                ImageDraw.Draw(failure).text((20,170),first.get('errorCode','Inference error'),font=font,fill='#FFB38C')
                if 'v1' in emitted:
                    right = label_panel(emitted['v1'][3]['white'],'v1 baseline only (not a v2 fallback)')
                else:
                    right = label_panel(photo,'Original retained')
                overview.append(strip([label_panel(rough,case['id']+' rough'),label_panel(failure,'No generated v2 contour'),right]))
            dump(run/'report.json',report)
        sheet=Image.new('RGB',(1800,sum(row.height for row in overview)+48),'#18212C')
        ImageDraw.Draw(sheet).text((12,13),'REAL CC0 COFFEE / CPU defaults / no ground-truth alpha / visual quality NOT passed',font=font,fill='white')
        y=48
        for row in overview:
            sheet.paste(row,(0,y));y+=row.height
        sheet.save(run/'review-overview.png')
        errors=sum(a['status']=='worker_error' for c in report['cases'] for a in c['analyses'])
        report['summary']={'analysisCalls':sum(len(c['analyses']) for c in report['cases']),
                           'workerRejections':errors,'successfulV2Cases':sum('v2' in c for c in report['cases']),
                           'v2HoleCounts':{c['id']:c.get('v2',{}).get('holeCount') for c in report['cases']},
                           'sameSeedRepeatsIdentical':all(c['sameSeedRepeatIdentical'] for c in report['cases']),
                           'qualityPassed':None,'requiresVisualReview':True}
        for case in report['cases']:
            diagnostic=case['analyses'][0].get('diagnostic',{})
            events=diagnostic.get('events',[])
            if events:
                first_event=events[0]
                if first_event.get('retainedHoleCount',0)>16:
                    cause='Production rejects more than 16 retained holes; actual count='+str(first_event['retainedHoleCount'])
                elif first_event.get('errorCode')=='OBJECT_SELECTION_TOO_COMPLEX':
                    cause='Production contour approximation could not satisfy point/area/topology constraints. See rejection line and retained contour metadata.'
                elif first_event.get('contoursFound')==0:
                    cause='No contour remains after the unchanged 3x3 opening; no fallback generated.'
                elif first_event.get('errorCode')=='OBJECT_NOT_FOUND' and 'area' in first_event:
                    cause=('GrabCut retained '+str(diagnostic.get('rawGrabCutForegroundPixels'))+
                           ' raw pixels; unchanged 3x3 opening retained '+str(first_event.get('foregroundNonzeroPixels'))+
                           ' pixels; contour area='+str(first_event['area'])+', rough area='+str(first_event.get('polygon_area'))+
                           ', area ratio='+str(first_event.get('ratio'))+'. Original minimum-area/support guards reject this result.')
                else:
                    cause='Production rejected segmentation at the recorded line; inspect numeric area/contrast evidence.'
                case['failureCause']=cause
        report['summary']['untracedV2WallMs']={c['id']:c['analyses'][1]['wallMs'] for c in report['cases']}
        report['reviewImages']=[rel(run/'review-overview.png'),
                               rel(run/'cup-with-handle/v2-backgrounds.png'),
                               rel(run/'cup-with-handle/handle-detail.png')]
        def signature(receipt):
            return {c['id']:{'results':[{'version':a['version'],'status':a['status'],'errorCode':a.get('errorCode'),
                                        'selection':a.get('result',{}).get('metrics',{}).get('objectSelection')}
                                       for a in c['analyses']],
                              'alphaArtifactHashes':{name:sha(ROOT/c[name]['transparentPath']) for name in ('v1','v2') if name in c}}
                    for c in receipt['cases']}
        report['reproducibilitySignature']=signature(report)
        if args.compare_run:
            compared=args.compare_run if args.compare_run.is_absolute() else ROOT/args.compare_run
            compared=compared.resolve()
            if compared.parent != parent.resolve() or not compared.name.startswith('r45-real-object-') or compared == run:
                raise ValueError('--compare-run must be a prior direct .run/r45-real-object-* directory')
            prior_path=compared/'report.json'
            prior=json.loads(prior_path.read_text(encoding='utf-8-sig'))
            same=prior.get('reproducibilitySignature')==report['reproducibilitySignature']
            same_inputs=prior.get('protectedInputHashesBefore')==before
            same_script=prior.get('scriptSha256')==sha(Path(__file__))
            report['priorRunComparison']={'report':rel(prior_path),'sha256':sha(prior_path),'sameResultsAndExportBytes':same,
                                          'sameProtectedInputs':same_inputs,'sameScript':same_script}
            if not all((same,same_inputs,same_script)):
                report['harnessErrors'].append('Prior-run result, script or input identity differs')
        report['status']='completed_with_worker_rejections' if errors else 'completed_diagnostics'
        observations=['# Real non-human object selection diagnostic', '',
                      'No alpha ground truth is available. Quality is NOT marked passed.',
                      'One existing CC0 photograph: Rachel Michetti / Pikolo Espresso Bar; 600x400 RGB.',
                      'Product parameters were unchanged; CPU OpenCV uses one thread and seed 0 for repeatability.',
                      'v2 uses 5 default GrabCut iterations. No manual correction or fallback is used.', '',
                      '| Fixed coarse lasso | v2 result | Untraced repeat wall time |',
                      '|---|---|---|']
        for case in report['cases']:
            record=case['analyses'][1]
            description=record.get('errorCode','Returned '+str(case.get('v2',{}).get('holeCount'))+' holes')
            observations.append('| '+case['id']+' | '+description+' | '+str(record['wallMs'])+' ms |')
        observations += ['', '## Observations, not a quality pass', '']
        for case in report['cases']:
            observations.append('- '+case['id']+': '+case.get('failureCause',case.get('targetObservation',case.get('holeObservation','Review required'))))
            if 'v2' in case:
                observations.append('  Returned contour is valid and actual exported alpha equals the product polygon raster pixel-for-pixel; this verifies transport/rendering only.')
        observations += ['', 'White/gray/black composites use the actual production transparent PNG.',
                         'Diagnostic raw foreground is explicitly separate from accepted selection/export output.',
                         'The handle-gap candidate probe is uncertain; zero alpha there does not count as a recovered hole when handle material is missing.',
                         'Original source, rough masks, contours, requests, timings, errors, license snapshots and hashes are in this directory.',
                         'No UI, browser, HTTP, persistence or keyboard integration was exercised.', '',
                         '## Repeatability', '', json.dumps(report.get('priorRunComparison',{'sameSeedRepeatIdentical':report['summary']['sameSeedRepeatsIdentical']}),ensure_ascii=False), '',
                         r'Rerun from studio-app: `.\.venv\Scripts\python.exe -B -X utf8 scripts\verify-r45-real-object-selection.py`',
                         'Every invocation creates a new direct `.run/r45-real-object-*` directory; existing runs are never overwritten.', '']
        (run/'FINDINGS.md').write_text('\n'.join(observations),encoding='utf-8')
    except Exception:
        report['harnessErrors'].append(traceback.format_exc())
        report['status']='harness_error'
    finally:
        after={p:sha(ROOT/p) for p in before}
        report['protectedInputHashesBefore']=before
        report['protectedInputHashesAfter']=after
        report['protectedInputsUnchanged']=(before==after)
        if before != after:
            report['harnessErrors'].append('Concurrent change detected in source/worker/license inputs; examine hashes.')
            report['status']='harness_error'
        if report['harnessErrors']:
            report['status']='harness_error'
        report['finishedAt']=now()
        report['totalWallMs']=round((time.perf_counter()-started)*1000,3)
        report['scriptSha256']=sha(Path(__file__))
        report['writeBoundary']={'allowedRoot':rel(run),'newDirectory':True,'pythonWritesObserved':sorted(observed),
                                 'bytecodeWritesDisabled':sys.dont_write_bytecode,'networkOrSubprocessAllowed':False}
        dump(run/'report.json',report)
        artifacts=[{'path':p.relative_to(run).as_posix(),'sha256':sha(p),'bytes':p.stat().st_size}
                   for p in sorted(run.rglob('*')) if p.is_file() and p.name!='artifact-manifest.json']
        dump(run/'artifact-manifest.json',artifacts)
        print(json.dumps({'runDir':rel(run),'status':report['status'],'summary':report.get('summary'),
                          'protectedInputsUnchanged':report['protectedInputsUnchanged'],
                          'harnessErrors':report['harnessErrors']},ensure_ascii=False))

    return 1 if report['harnessErrors'] else 0


if __name__ == '__main__':
    raise SystemExit(main())
