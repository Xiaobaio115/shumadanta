"""Build/verify the fixed-denoise comparison. Writes only six local crops and a receipt."""
import argparse
import copy
import hashlib
import json
from pathlib import Path
import sys
from PIL import Image, ImageChops, __version__ as pillow_version

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT/'verification/r78-sr-review'

def require(value, message):
    if not value:
        raise ValueError(message)

def sha(data):
    return hashlib.sha256(data).hexdigest()

def read(ref):
    content = (ROOT/ref['file']).read_bytes()
    require(sha(content) == ref['sha256'], ref['file'])
    return json.loads(content)

def compare(check):
    index = json.loads((ROOT/'verification/R78-EVIDENCE.json').read_bytes())
    audit = read(index['report'])
    for name, digest in audit['workerBinding']['runtimeFileHashes'].items():
        require(sha((ROOT/name).read_bytes()) == digest, name)
    sys.path.insert(0, str(ROOT/'worker'))
    from studio_worker.config import Limits
    from studio_worker.imaging import decode_image, render
    from studio_worker.recipe import validate_recipe
    from studio_worker.super_resolution import apply, check_output, MODEL_PATH
    manifest = json.loads((OUT/'manifest.json').read_bytes())
    preview = {'file': manifest['report'], 'sha256': manifest['reportSha256']}
    formal = index['receipts']['sr']
    first, live = read(preview), read(formal)
    require(first['export']['sha256'] == manifest['export']['sha256'], 'preview')
    require(first['export']['file'] == manifest['export']['file'], 'preview file')
    require(sha(MODEL_PATH.read_bytes()) == live['modelHashes'][MODEL_PATH.name], 'model')
    source = ROOT/manifest['source']['original']
    digest = sha(source.read_bytes())
    require(digest == manifest['source']['sha256'] == live['sources'][0]['sha256'], 'source')
    on = next(x for x in live['records'] if x['file']==live['export']['file'])['request']['recipe']
    off = next(x for x in live['records'] if x['file'].endswith('/creative-off.jpg'))['request']['recipe']
    edited = copy.deepcopy(on)
    edited['detail']['superResolution'] = {'enabled':False, 'modelId':None, 'scale':2}
    require(off==edited and not on['overlays'] and on['detail']['denoise']==.32 and on['detail']['colorDenoise']['amount']==.28, 'isolated toggle')
    limits = Limits()
    decoded = decode_image(source, limits)
    settings = validate_recipe(off,live['photoId'],digest)
    baseline = render(decoded,settings,limits=limits)
    require(baseline.size==(2886,2164) and baseline.mode=='RGB','baseline')
    check_output(*baseline.size, limits, decoded.image.width*decoded.image.height, False)
    prepared = apply(baseline,on['detail']['superResolution'],lambda *a: None,limits)
    require(prepared.size==(5772,4328),'model output')
    proof = {'scope':'Offline Worker replay, fixed crop and denoise. No human rating.', 'audit':index['report'],
             'sourceSha256':digest,'modelSha256':live['modelHashes'][MODEL_PATH.name], 'denoise':.32, 'colorDenoise':.28,
             'crop':manifest['crop'], 'baselineRGB':sha(baseline.tobytes()), 'size':list(prepared.size),
             'replayedRGB':sha(prepared.tobytes()),'exports':[], 'comparison':'Pillow BICUBIC on full sRGB render before taking crops',
             'pillow':pillow_version,'regions':{}}
    for receipt,result in [(preview,first),(formal,live)]:
        item = result['export']
        path = ROOT/item['file']
        require(sha(path.read_bytes())==item['sha256'], 'PNG')
        with Image.open(path) as image:
            require(image.size==prepared.size and image.mode=='RGB', 'size')
            bounds=ImageChops.difference(image,prepared).getextrema()
            require(all(mx==0 for _,mx in bounds),'Worker output differs '+str(bounds))
            profile = image.info['icc_profile']
            proof['exports'].append(dict(report=receipt,file=item['file'],sha256=item['sha256'],rgbSha256=sha(image.tobytes()),
                                         maxChannelDifference=[mx for _,mx in bounds],iccSha256=sha(profile)))
    scaled = baseline.resize(prepared.size,Image.Resampling.BICUBIC)
    for region in manifest['regions']:
        key = region['id']
        box = region['export']['box']
        patch = scaled.crop(box)
        with Image.open(OUT/region['export']['file']) as shown:
            require(shown.tobytes()==prepared.crop(box).tobytes(),key+' FSRCNN')
            profile = shown.info['icc_profile']
        dest=OUT/(key+'-bicubic.webp')
        if not check:
            patch.save(dest,lossless=True,method=6,icc_profile=profile)
        with Image.open(dest) as stored:
            require(stored.mode=='RGB' and stored.size==patch.size and stored.tobytes()==patch.tobytes() and stored.info['icc_profile']==profile,key)
        proof['regions'][key]=dict(file=dest.name,box=box,sha256=sha(dest.read_bytes()),rgbSha256=sha(patch.tobytes()))
    report=OUT/'bicubic.json'
    if check:
        require(json.loads(report.read_bytes())==proof,'receipt differs')
    else:
        report.write_text(json.dumps(proof,indent=2)+'\n',encoding='utf8')
    print('Matched full Worker RGB against both PNG files, verified six full-frame bicubic crops:',proof['replayedRGB'])

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--check',action='store_true')
    compare(parser.parse_args().check)
