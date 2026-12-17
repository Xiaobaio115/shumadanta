"""R40 actual saved/exported PNG protection checks; no UI or service startup."""
from pathlib import Path
import copy, hashlib, json, sys
from datetime import datetime, timezone
sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'worker'))
import importlib.util
spec = importlib.util.spec_from_file_location('r40_oracle', ROOT/'scripts/verify-r40-beauty-sampling.py')
oracle = importlib.util.module_from_spec(spec); spec.loader.exec_module(oracle)
from PIL import Image, ImageDraw
from studio_worker.imaging import decode_image
from studio_worker.config import Limits
from studio_worker.recipe import DEFAULTS, validate_recipe

def sha(p):
    with Path(p).open('rb') as f: return hashlib.file_digest(f, 'sha256').hexdigest()
def relative(p): return Path(p).relative_to(ROOT).as_posix()
def run(value):
    directory = Path(value).resolve()
    assert directory.parent == ROOT/'.run' and directory.name.startswith('r40-beauty-sampling-live-')
    report_path = directory/'report.json'
    report = json.loads(report_path.read_text('utf-8'))
    assert report['status'] == 'passed' and report['isolationUnchanged'] and report['port8080FinallyFree']
    replay = next(c['details'] for c in report['checks'] if c.get('passed') and 'pixelComparison' in c.get('details', {}))
    recipe = replay['savedRecipe']
    saved = Path(replay['savedRecipeFile']).resolve()
    assert saved.parent == directory and sha(saved) == replay['savedRecipeSha256']
    assert json.loads(saved.read_text('utf-8')) == recipe
    sample = ROOT/'verification/r25-samples/group-four.jpg'
    manifest = json.loads((ROOT/'verification/r25-samples/manifest.json').read_text('utf-8'))
    licensed = next(s for s in manifest['samples'] if s['filename'] == sample.name)
    assert licensed['status'] == 'downloaded' and not licensed.get('excluded')
    assert sha(sample) == licensed['sha256'] == recipe['source']['originalSha256']
    validate_recipe(recipe, recipe['source']['photoId'], recipe['source']['originalSha256'])
    default = copy.deepcopy(DEFAULTS)
    for key, value in default.items():
        if key not in ('source', 'localAdjustments', 'colorNodes'): assert recipe[key] == value, ('unexpected non-beauty edit', key)
    colors = recipe['colorNodes']
    assert len(colors) == 1
    assert colors[0]['kind'] == 'BASIC_COLOR' and colors[0]['version'] == 1 and colors[0]['enabled']
    assert colors[0]['params'] == {key:0 for key in ('contrast','exposureEv','highlights','saturation','shadows','temperatureOffset','tint')}
    layers = recipe['localAdjustments']
    assert len(layers) == 6 and all(l['kind']=='LOCAL_RETOUCH' and l['enabled'] and l['params']['sharedProtection'] == {'version':1,'enabled':True} for l in layers)
    assert all(len(l['mask']['features']) == 3 and all(f['enabled'] for f in l['mask']['features']) for l in layers)
    decoded = decode_image(sample, Limits()); assert not decoded.raw_linear
    with decoded.image as image: original = image.convert('RGB')
    result = {'status':'running', 'startedAt':datetime.now(timezone.utc).isoformat(),
              'scope':'Actual full-six-layer saved browser recipe and exported PNG; independent ellipse/feature-core oracle. No skin/occlusion semantic claim.',
              'report':relative(report_path), 'reportSha256':sha(report_path), 'sourceSha256':sha(sample),
              'scriptSha256':sha(__file__), 'oracleSha256':sha(ROOT/'scripts/verify-r40-beauty-sampling.py'), 'exports':[], 'crops':[]}
    assert replay['pixelComparison']['passed'] and replay['pixelComparison']['changedPixels'] == 0
    first_image = None
    for key in ('first', 'second'):
        item = replay[key]; path = Path(item['file']).resolve()
        assert path.parent == directory and path.suffix == '.png' and sha(path) == item['sha256']
        with Image.open(path) as png:
            assert png.format == 'PNG' and png.size == original.size
            rgba = png.convert('RGBA'); assert rgba.getchannel('A').getextrema() == (255,255)
            image = rgba.convert('RGB'); rgba.close()
        metrics = oracle.safety(original, image, layers)
        assert metrics['changedPixels'] > 0 and metrics['outsideMaxChange'] == metrics['protectedCoreMaxChange'] == 0, metrics
        result['exports'].append({'file':relative(path), 'sha256':sha(path), 'dimensions':list(image.size), **metrics})
        if first_image is None: first_image = image
        else: image.close()
    for i,layer in enumerate(layers):
        s = layer['params']['skinRange']; w,h = original.size
        left = max(0,min(w-320,int(s['sampleX']*w)-160)); top = max(0,min(h-320,int(s['sampleY']*h)-160))
        box = (left,top,min(w,left+320),min(h,top+320)); cw,ch=box[2]-left,box[3]-top
        sheet=Image.new('RGB',(cw*2,ch+30),'#202020');draw=ImageDraw.Draw(sheet)
        for j,(label,image) in enumerate((('Original',original),('Actual saved PNG',first_image))):
            sheet.paste(image.crop(box),(j*cw,30));draw.text((j*cw+4,8),label,fill='white')
        output=directory/f'actual-export-face-{i+1}.png'
        with output.open('xb') as f: sheet.save(f,format='PNG')
        sheet.close();result['crops'].append({'file':relative(output),'sha256':sha(output),'nativeBox':list(box)})
    first_image.close();original.close()
    result.update(status='passed',finishedAt=datetime.now(timezone.utc).isoformat())
    output=directory/'pixel-protection.json'
    with output.open('x',encoding='utf-8') as f: json.dump(result,f,ensure_ascii=False,indent=2);f.write('\n')
    print(json.dumps({'status':result['status'],'report':relative(output),'exports':result['exports']},ensure_ascii=False))
if __name__=='__main__':
    assert len(sys.argv)==2
    run(sys.argv[1])
