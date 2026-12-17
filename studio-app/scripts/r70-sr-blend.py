"""A09, offline only. From studio-app: .venv/Scripts/python.exe -B -X utf8 scripts/r70-sr-blend.py"""
import csv
import json
import runpy
import sys
import time
from pathlib import Path

sys.dont_write_bytecode = True
SCRIPT = Path(__file__).resolve()
ROOT = SCRIPT.parents[1]
OUT = ROOT / 'verification/r70-sr'
OLD = ROOT / 'verification/r67-sr'
if not __debug__:
    raise RuntimeError('Checks require Python without -O')
# R67 imports the pinned R64 metrics, disables OpenCL, caps affinity and threads at two.
g = runpy.run_path(str(SCRIPT.with_name('r67-sr-guard.py')))
r, sr, digest = g['r'], g['sr'], g['digest']
r.OUT = OUT
import numpy as np
from PIL import Image, ImageDraw, ImageFont

WEIGHTS = (0, 25, 50, 75, 100)
MODES = ('down', 'noise', 'noise2', 'noise3', 'native')
# Locations fixed using only the originals. Boxes here are in original JPEG coordinates.
EXTRA = [
    ('flight', 'verification/r10-samples/NHQ202009150003.jpg',
     '8d1c2bc32763b8429695457980be96cc46d1415cbc9f1192a6d15973fac0f1ae',
     (0, 0, 1280, 800), [('curls', 364, 60, 64), ('forehead', 382, 132, 48), ('patch', 396, 474, 96)]),
    ('mono', 'verification/r25-samples/closed-eyes-mono.jpg',
     'cb0b1f0b64ae348790d18db74c953a389f9b0422ebea53dfd12efd1bbfe10d5f',
     (576, 64, 1728, 832), [('strands', 640, 180, 192), ('lashes', 1350, 280, 192), ('cheek', 1380, 570, 192)])]


def mix(bicubic, model, weight):
    """Mix two matching 8-bit RGB outputs, exact quarter steps, round ties to even."""
    if weight not in WEIGHTS or model.size != bicubic.size or model.mode != 'RGB' or bicubic.mode != 'RGB':
        raise ValueError('Expected equal RGB crops and one of 0/25/50/75/100')
    if weight in (0, 100):
        return (bicubic if weight == 0 else model).copy()
    b = np.asarray(bicubic, dtype=np.float32)
    m = np.asarray(model, dtype=np.float32)
    return Image.fromarray(np.rint(b + (m - b) * (weight / 100)).astype(np.uint8))


def sources():
    assert digest(OLD/'report.json') == '244b6630c7fbd935cd08a5276455d340cefd2a43f152898add3dbc4df261a47e'
    old = json.loads((OLD/'report.json').read_text('utf8'))
    assert digest(OLD/'protocol.json') == old['protocolSha256']
    p = json.loads((OLD/'protocol.json').read_text('utf8'))
    assert digest(SCRIPT.with_name('r67-sr-guard.py')) == p['script']
    assert digest(sr.MODEL_PATH) == p['model']
    samples = p['sources']
    for s, src in zip(samples, r.verify(), strict=True):
        assert s['id'] == src['id'] and s['rois'] == src['rois'] and s['sha'] == src['modelInput']['sha256']
        s.update(path=src['modelInput']['path'], bicubicRGB=src['bicubic']['pixelsSha256'], group='fixed')
    for i, (sid, path, sha, window, boxes) in enumerate(EXTRA):
        assert digest(ROOT/path) == sha
        rois = []
        for name, x, y, size in boxes:
            x, y = x-window[0], y-window[1]
            box = [x, y, x+size, y+size]
            rois.append(dict(name=name, sourceBox=box, outputBox=[2*t for t in box]))
        samples.append(dict(id=sid, path=path, sha=sha, window=window, group='independent',
                            seeds=[6403+i, 6703+i, 6713+i], rois=rois))
    return samples, {s['sample']:s['conditions'] for s in old['samples']}


def sheet(filename, rows, native, icc):
    headers = ([] if native else ['Reference']) + ['Bicubic', '25%', '50%', '75%', 'FSRCNN']
    im = Image.new('RGB', (120+200*len(headers), 42+200*len(rows)), '#151d26')
    draw = ImageDraw.Draw(im)
    font = ImageFont.load_default(size=16)
    small = ImageFont.load_default(size=13)
    cells = []
    for i, head in enumerate(headers):
        draw.text((216+200*i, 20), head, fill='#ddedf5', font=font, anchor='mm')
    for j, (name, tiles) in enumerate(rows):
        y = 42+200*j
        assert len(tiles) == len(headers)
        n = min(96, tiles[0].width)
        assert 192 % n == 0
        draw.text((10, y+74), name, fill='#edf2f8', font=small)
        draw.text((10, y+98), f'{n} px / {192//n}x', fill='#81d6cc', font=small)
        for i, tile in enumerate(tiles):
            a = (tile.width-n)//2
            t = tile.crop((a,a,a+n,a+n)).resize((192,192), Image.Resampling.NEAREST)
            x = 120+200*i
            im.paste(t, (x,y))
            cells.append(((x,y,x+192,y+192), t))
    path = OUT/filename
    im.save(path, icc_profile=icc)
    with Image.open(path) as check:
        assert check.info.get('icc_profile') == icc
        assert all(check.crop(box).tobytes() == t.tobytes() for box,t in cells)
    return dict(file=filename, sha256=digest(path), verifiedCells=len(cells))


def process(s, old, rows):
    sid = s['id']
    with Image.open(ROOT/s['path']) as im:
        assert im.mode == 'RGB' and im.getexif().get(274,1) == 1
        src = im.crop(s['window']) if 'window' in s else im.copy()
        icc = im.info.get('icc_profile')
    gt = src.crop((0,0,src.width//2*2,src.height//2*2))
    lr = gt.resize((gt.width//2,gt.height//2), Image.Resampling.BICUBIC)
    conditions = {}
    clean = {}
    for mode,seed in zip(MODES, [None,*s['seeds'],None], strict=True):
        native = mode == 'native'
        if seed is not None:
            e = np.random.default_rng(seed).normal(0,6.,(lr.height,lr.width,1))
            inp = Image.fromarray(np.clip(np.rint(np.asarray(lr)+e),0,255).astype('uint8'))
        else:
            inp = src if native else lr
        model, run = r.infer(sr, inp, False)
        t = time.perf_counter()
        bic = inp.resize(model.size, Image.Resampling.BICUBIC)
        record = conditions[mode] = dict(inputSize=inp.size, inputRGB=r.hashbytes(inp.tobytes()), seed=seed,
            model=run, bicubicSeconds=time.perf_counter()-t, bicubicRGB=r.hashbytes(bic.tobytes()), rois={})
        if old:
            assert record['inputRGB'] == old[mode]['inputRGB']
            assert run['rgbSha256'] == old[mode]['runs']['base']['rgbSha256']
            if native:
                assert record['bicubicRGB'] == s['bicubicRGB']
        for roi in s['rois']:
            name, box = roi['name'], roi['sourceBox']
            assert 0 <= box[0] < box[2] <= gt.width and 0 <= box[1] < box[3] <= gt.height
            region = roi['outputBox'] if native else box
            b, m = bic.crop(region), model.crop(region)
            # Pointwise mixing commutes with crop. Both spatial operators run on the complete input.
            tiles = {w:mix(b,m,w) for w in WEIGHTS}
            ref = None if native else r.features(gt.crop(box))
            if mode in ('down','noise','native'):
                rows[s['group'],mode].append((name, ([] if native else [gt.crop(box)]) + list(tiles.values())))
            masks = {name:None}
            if not native and name in ('hair-dark','weave'):
                masks[name+'-subset'] = g['mask_for'](lr,box,name)
            for w, tile in tiles.items():
                f = r.features(tile)
                if mode == 'down':
                    clean[name,w] = f[0]
                for label,mask in masks.items():
                    v = g['measure'](f,ref,mask)
                    if seed is not None:
                        delta = f[0]-clean[name,w]
                        v['responseToNoiseRms'] = r.rms(delta if mask is None else delta[r.core][mask])
                    if old and w == 100:
                        prev = old[mode]['rois'][label]['base']
                        assert v.keys() == prev.keys() and all(abs(prev[k]-v[k]) < 1e-8 for k in v)
                    record['rois'].setdefault(label,{})[w] = v
        del model, bic
        print(sid, mode, round(run['seconds'],3), flush=True)
    return conditions, icc


FIELDS = ('psnrY','ssimY','fineCos','fineProjection','excessBendRms','missingBendRms',
          'bendRMSE','responseToNoiseRms','fineRms','bendRms')


def table(data):
    for sid, conditions in data.items():
        for mode, modes in [('down',['down']), ('noiseMean',MODES[1:4]), ('native',['native'])]:
            for label in conditions[modes[0]]['rois']:
                for w in WEIGHTS[:-1]:
                    row = dict(sample=sid, mode=mode, roi=label, modelPct=w)
                    for key in FIELDS:
                        absolute = key in ('psnrY','ssimY','fineCos')
                        values = []
                        for k in modes:
                            arms = conditions[k]['rois'][label]
                            if key in arms[w]:
                                a,b = arms[w][key], arms[100][key]
                                values.append(a-b if absolute else 100*(a/b-1))
                        row[key+('Delta' if absolute else 'PctChange')] = float(np.mean(values)) if values else None
                    yield row


def main():
    start = time.perf_counter()
    samples, historical = sources()
    OUT.mkdir(exist_ok=True)
    # All 65,536 possible pairs, including .5 rounding and both endpoints.
    x,y = np.indices((256,256), dtype='uint8')
    for w in WEIGHTS:
        test = mix(Image.fromarray(x).convert('RGB'),Image.fromarray(y).convert('RGB'),w)
        assert np.all(np.asarray(test) == np.rint((x.astype(float)*(100-w)+y.astype(float)*w)/100)[:,:,None])
    protocol = dict(script=digest(SCRIPT), r67Report=digest(OLD/'report.json'), r67Protocol=digest(OLD/'protocol.json'),
        model=digest(sr.MODEL_PATH), modelId=sr.MODEL_ID, versions=[sys.version,r.PIL.__version__,g['cv2'].__version__,np.__version__],
        affinity=r.SYS.cpu_affinity(), samples=samples, modelPct=WEIGHTS,
        formula='roundEven(B + weight*(F-B)) in encoded RGB8. B=Pillow Bicubic x2, F=worker FSRCNN x2.',
        modes='R67 even crop then Bicubic half; three LR shared RGB Gaussian sigma=6 draws. Native uses original input without even crop, no reference.',
        metrics='R67 measure/mask helpers unchanged. Changes relative to matched FSRCNN; average paired changes over three noise seeds. No subset in native.',
        sheets='Center min(96, ROI width) square in output pixels, integer nearest enlargement. Noise uses first seed.')
    r.write('protocol.json',protocol)
    rows = {(group,mode):[] for group in ('fixed','independent') for mode in ('down','noise','native')}
    data, profiles = {}, {}
    for s in samples:
        sid = s['id']
        data[sid],icc = process(s,historical.get(sid),rows)
        # Built-in sRGB profiles differ only in their creation timestamp (bytes 24..35).
        first = profiles.setdefault(s['group'],icc)
        assert first == icc or (first and icc and first[:24]+first[36:] == icc[:24]+icc[36:])
    sheets = [sheet(f'{group}-{mode}.png',tiles,mode=='native',profiles[group]) for (group,mode),tiles in rows.items()]
    with (OUT/'changes.csv').open('w',encoding='utf8',newline='') as f:
        summary = list(table(data))
        writer = csv.DictWriter(f,fieldnames=summary[0].keys())
        writer.writeheader()
        writer.writerows(summary)
    assert digest(SCRIPT) == protocol['script'] and samples == sources()[0]
    assert len(historical) == 2 and len(summary) == 160
    r.write('report.json',dict(status='completed',protocolSha256=digest(OUT/'protocol.json'),csvSha256=digest(OUT/'changes.csv'),
        checks=dict(mixPairsPerWeight=65536, r67InputAndModelMatches=10, r61BicubicMatches=2,
                    r67MetricGroups=sum(len(c['rois']) for modes in historical.values() for c in modes.values())),
        sheets=sheets, data=data, seconds=time.perf_counter()-start, peakProcessMiB=getattr(r.SYS.memory_info(),'peak_wset',0)/2**20))

if __name__ == '__main__':
    main()

