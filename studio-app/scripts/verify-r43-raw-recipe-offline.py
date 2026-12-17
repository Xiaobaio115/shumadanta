"""Service-free RAW render checks. Does not accept API freeze or service restart."""
from pathlib import Path
import copy
import hashlib
import io
import json
import os
import shutil
import sys
import time
import traceback
import uuid

ROOT = Path(__file__).resolve().parents[1]
for key in ('OMP_NUM_THREADS', 'OPENBLAS_NUM_THREADS'):
    os.environ[key] = '1'
sys.path.insert(0, str(ROOT / 'worker'))
from PIL import Image, ImageCms, ImageFilter
import numpy as np
import rawpy
from studio_worker.config import Limits
from studio_worker.imaging import RAW_ORIENTATION
from studio_worker.rendering import execute_task
from studio_worker.storage import file_hash


def rel(p):
    return Path(p).relative_to(ROOT).as_posix()


def sha(p):
    return file_hash(Path(p))


def manifest(p):
    return {rel(f): sha(f) for f in sorted(Path(p).rglob('*')) if f.is_file()}


preflight_path = (ROOT / sys.argv[1]).resolve()
preflight = json.loads(preflight_path.read_text('utf-8'))
assert preflight['status'] == 'passed' and preflight['preflightOnly'] is True
assert len(preflight['checks']) == 1 and preflight['checks'][0]['passed']
fixture = preflight['checks'][0]['result']
source_manifest_path = ROOT / '.run/r43-raw-quality-sources-7d4d45c7-5755-4d7b-8e94-82c500e673e4/manifest.json'
source = next(s for s in json.loads(source_manifest_path.read_text('utf-8'))['samples'] if s['id'] == 'nikon-lights')
source_path = ROOT / source['localPath']
assert sha(source_path) == fixture['sourceSha256'] == source['sha256']
run = ROOT / '.run' / ('r43-raw-recipe-offline-' + str(uuid.uuid4()))
run.mkdir()
shutil.copyfile(__file__, run / 'runner.py')
data = run / 'data'
(data / 'originals').mkdir(parents=True)
protected = {key: manifest(ROOT / key) for key in ('data', 'backend/target', 'frontend/dist', 'backend/src', 'frontend/src', 'worker/studio_worker')}
report = {'status': 'running', 'scope': 'Direct CPU execute_task with existing Nikon RAW and explicit test recipes; no services, network or browser',
          'preflight': {'path': rel(preflight_path), 'sha256': sha(preflight_path)},
          'buildReferenceOnly': preflight['build'], 'javaBuildExecuted': False,
          'limits': ['Does NOT exercise HTTP, database versions, queue submission/freeze, filename policy or restart',
                     'Manual test brush, generated background and inline LUT; no AI mask or .cube UI acceptance',
                     'Reused CC0 sample, not an independent new image-quality acceptance source',
                     'Current 8-bit sRGB outputs only; no cross-camera or 16-bit claim'],
          'source': source, 'checks': [], 'outputs': {}, 'protectedBefore': protected,
          'serviceProcessesStarted': 0, 'portsOpened': 0}


def save():
    (run / 'report.json').write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')


def check(name, action):
    report['activeCheck'] = name
    save()
    start = time.monotonic()
    try:
        result = action()
        report['checks'].append({'name': name, 'passed': True, 'seconds': round(time.monotonic()-start, 3), 'result': result})
        print('passed: ' + name, flush=True)
    except Exception:
        report['checks'].append({'name': name, 'passed': False, 'error': traceback.format_exc()})
        raise
    finally:
        report.pop('activeCheck', None)
        save()


shutil.copyfile(source_path, data / 'originals/source.nef')
for key, color in [('a', (36,86,176)), ('b', (198,64,43))]:
    Image.new('RGB', (800,600), color).save(data / ('originals/bg-' + key + '.png'))
managed_originals = manifest(data / 'originals')
with rawpy.RawPy() as raw:
    raw.open_file(str(data / 'originals/source.nef'))
    orientation = RAW_ORIENTATION[raw.sizes.flip]
recipes = copy.deepcopy(fixture['recipes'])
for recipe in recipes.values():
    recipe['source']['orientation'] = orientation
assert recipes['A'] != recipes['B']
report['recipes'] = recipes
report['orientation'] = orientation
report['managedOriginals'] = managed_originals


def input_spec(file, key, **extra):
    return {'storageKey': key, 'size': file.stat().st_size, 'sha256': sha(file), **extra}


def inspect(file):
    with Image.open(file) as im:
        im.load()
        profile = im.info.get('icc_profile')
        assert profile
        description = ImageCms.getProfileDescription(ImageCms.ImageCmsProfile(io.BytesIO(profile))).strip()
        assert 'srgb' in description.lower()
        rgba = np.asarray(im.convert('RGBA'))
        alpha = rgba[:,:,3]
        return {'size': list(im.size), 'mode': im.mode, 'profileDescription': description,
                'profileSha256ExceptCreationTime': hashlib.sha256(profile[:24]+bytes(12)+profile[36:]).hexdigest(),
                'pixelSha256': hashlib.sha256(im.tobytes()).hexdigest(),
                'alphaMin': int(alpha.min()), 'alphaMax': int(alpha.max()),
                'transparentPixels': int((alpha==0).sum()), 'opaquePixels': int((alpha==255).sum()),
                'partialPixels': int(((alpha>0)&(alpha<255)).sum()),
                'corners': [rgba[y,x].tolist() for x,y in [(0,0),(im.width-1,0),(0,im.height-1),(im.width-1,im.height-1)]],
                'exifOrientation': im.getexif().get(274)}


def render(name, recipe_key, fmt='PNG'):
    recipe = copy.deepcopy(recipes[recipe_key])
    task = {'job': {'type': 'EXPORT', 'photoId': 'preflight-photo', 'request': {'recipe': recipe, 'options': {'format': fmt, 'quality': 95}}},
            'input': input_spec(data / 'originals/source.nef', 'originals/source.nef'), 'outputPrefix': 'tmp/' + name + '/1/'}
    if recipe['background']['mode'] == 'IMAGE':
        suffix = 'b' if recipe['background']['backgroundBlobId'] == 'preflight-bg-b' else 'a'
        key = 'originals/bg-' + suffix + '.png'
        task['backgroundInput'] = input_spec(data / key, key, blobId=recipe['background']['backgroundBlobId'], mime='image/png')
    start = time.monotonic()
    result = execute_task(task, data, Limits())
    artifact = result['outputs'][0]
    file = data / artifact['tempKey']
    assert sha(file) == artifact['sha256']
    identity = inspect(file)
    assert identity['exifOrientation'] in (None, 1)
    if 'backgroundInput' in task:
        assert result['metrics']['backgroundSha256'] == task['backgroundInput']['sha256']
    assert result['metrics']['outputBitDepth'] == 8 and result['metrics']['outputColorSpace'] == 'sRGB'
    output = {'file': rel(file), 'sha256': sha(file), 'identity': identity, 'metrics': result['metrics'], 'seconds': round(time.monotonic()-start,3)}
    report['outputs'][name] = output
    save()
    return output


def difference(a, b):
    with Image.open(ROOT / a['file']) as ai, Image.open(ROOT / b['file']) as bi:
        assert ai.size == bi.size
        x = np.asarray(ai.convert('RGBA')).astype('int16')
        y = np.asarray(bi.convert('RGBA')).astype('int16')
        delta = np.abs(x-y)
        return {'changedPixels': int(np.any(delta>0,axis=2).sum()), 'meanAbsoluteDifference': float(delta.mean()), 'maxDifference': int(delta.max())}


try:
    def exports():
        a = render('a-baseline', 'A')
        b = render('b-result', 'B')
        # Change only the outside fixture; managed copies must retain their hashes.
        Image.new('RGB',(800,600),(11,230,55)).save(run / 'external-background-now.png')
        replay = render('a-replay', 'A')
        assert a['identity'] == replay['identity']
        assert a['identity']['size'] != b['identity']['size']
        assert a['identity']['pixelSha256'] != b['identity']['pixelSha256']
        for output,color in [(a,[36,86,176,255]), (b,[198,64,43,255])]:
            assert output['identity']['alphaMin'] == 255
            assert all(c==color for c in output['identity']['corners'])
        return {'A':a,'B':b,'AReplay':replay,'replayDifference':difference(a,replay)}
    check('O01 real RAW crop rotation mask LUT background exports and deterministic A replay', exports)

    def transparency():
        png=render('transparent-png','transparent')
        jpeg=render('transparent-jpeg','transparent','JPEG')
        identity=png['identity']
        assert identity['mode']=='RGBA' and identity['alphaMin']==0 and identity['alphaMax']==255
        assert min(identity[k] for k in ['transparentPixels','opaquePixels','partialPixels'])>10000
        with Image.open(ROOT/png['file']) as im,Image.open(ROOT/jpeg['file']) as jpg:
            p=np.asarray(im.convert('RGBA'));j=np.asarray(jpg.convert('RGB'))
            a=p[:,:,3:4].astype('float64')/255
            expected=np.rint(p[:,:,:3]*a+255*(1-a))
            rmse=float(np.sqrt(np.mean((j.astype('float64')-expected)**2)))
            interior=np.asarray(im.getchannel('A').filter(ImageFilter.MaxFilter(17)))==0
            white=j[interior]
            assert int(interior.sum())>10000
            assert int(white.min())>=253 and rmse<5,(int(white.min()),rmse)
            assert jpeg['identity']['mode']=='RGB'
        return {'PNG':png,'JPEG':jpeg,'whiteInteriorPixels':int(interior.sum()),'minimumWhiteChannel':int(white.min()),'whiteCompositeRmse':rmse}
    check('O02 transparent PNG and white JPEG with valid sRGB ICC', transparency)

    def controls():
        no_lut=render('without-lut','noLut')
        no_local=render('without-local-exposure','noLocal')
        a=report['outputs']['a-baseline']
        lut_diff=difference(a,no_lut);local_diff=difference(a,no_local)
        for diff in [lut_diff,local_diff]:
            assert diff['changedPixels']>10000 and diff['meanAbsoluteDifference']>.1
        for output in [no_lut,no_local]:
            assert all(c==[36,86,176,255] for c in output['identity']['corners'])
        return {'withoutLut':no_lut,'withoutLocal':no_local,'lutDifference':lut_diff,'localExposureDifference':local_diff}
    check('O03 LUT and local exposure independently change real image pixels', controls)
    assert manifest(data/'originals')==managed_originals
    assert sha(source_path)==source['sha256']
    report['status']='passed'
except Exception:
    report['status']='failed';report['error']=traceback.format_exc();print(report['error'],flush=True)
finally:
    report['protectedUnchanged']={key:manifest(ROOT/key)==value for key,value in protected.items()}
    report['managedOriginalsUnchanged']=manifest(data/'originals')==managed_originals
    if not all(report['protectedUnchanged'].values()) or not report['managedOriginalsUnchanged']:
        report['status']='failed'
    report['finishedAtUtc']=time.strftime('%Y-%m-%dT%H:%M:%SZ',time.gmtime())
    save();print(json.dumps({'report':rel(run/'report.json'),'status':report['status'],'checks':len(report['checks'])}),flush=True)
sys.exit(0 if report['status']=='passed' else 1)
