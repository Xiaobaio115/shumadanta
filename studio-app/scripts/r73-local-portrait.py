"""Offline full-resolution R73 portrait replay. No service, database, or browser."""
import sys
sys.dont_write_bytecode = True
import hashlib
import json
import runpy
import traceback
from copy import deepcopy
from datetime import datetime
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageOps, __version__ as pillow

APP = Path(__file__).resolve().parents[1]
V = APP / 'verification'
sys.path.insert(0, str(APP / 'worker'))
from studio_worker.config import Limits
from studio_worker.imaging import decode_image, render
from studio_worker.recipe import validate_recipe


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def read(path):
    return json.loads(path.read_text(encoding='utf-8-sig'))


def dump(path, data):
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')


def check(condition, message):
    if not condition:
        raise ValueError(message)


def diff(a, b):
    check(a.shape == b.shape, 'RGB dimensions differ')
    return np.abs(a.astype(np.int16) - b).max(axis=2)


def neutral(recipe):
    r = deepcopy(recipe)
    for target in r['geometry']['targets']:
        target['amount'] = 0
    for layer in r['localAdjustments']:
        if layer['kind'] == 'LOCAL_TINT':
            layer['params']['amount'] = 0
        else:
            check(layer['kind'] == 'LOCAL_COLOR', 'Unexpected local operator')
            layer['params'] = dict.fromkeys(layer['params'], 0)
    return r


def plate(name, label, base, edited, support, delta, points):
    # Identical crop and scale for all columns. Highlight only computed support on the right.
    h, w = support.shape
    y, x = np.where(support)
    pad = 86 if points else 52
    box = (max(0, int(x.min())-pad), max(0, int(y.min())-pad),
           min(w, int(x.max())+1+pad), min(h, int(y.max())+1+pad))
    l, t, r, b = box
    crop = np.clip(delta[t:b, l:r] * 8, 0, 255).astype('uint8')
    heat = np.zeros((*crop.shape, 3), dtype='uint8')
    heat[support[t:b, l:r]] = [19, 73, 95]
    heat[..., 0] = np.maximum(heat[..., 0], crop)
    heat[..., 1] = np.maximum(heat[..., 1], crop // 2)
    heat[(crop > 0) & ~support[t:b, l:r]] = [255, 0, 255]
    preview = Image.new('RGB', (1260, 414), '#111923')
    draw = ImageDraw.Draw(preview)
    font = ImageFont.truetype('msyh.ttc', 19)
    draw.text((18, 10), label, font=font, fill='white')
    draw.text((420, 10), f'变化 {np.count_nonzero(delta):,} 像素   ·   范围外 {np.count_nonzero(delta[~support]):,}', font=font, fill='#90dbcf')
    for i, (caption, im) in enumerate([('中性', base.crop(box)), ('成片', edited.crop(box)), ('影响范围与差异 ×8', Image.fromarray(heat))]):
        thumb = ImageOps.contain(im, (406, 316), Image.Resampling.LANCZOS)
        ox, oy = 420*i+(420-thumb.width)//2, 46+(316-thumb.height)//2
        preview.paste(thumb, (ox, oy))
        draw.text((420*i+210, 385), caption, anchor='mm', font=font, fill='white')
        if i == 2:
            for px, py, *_ in points:
                cx, cy = ox+(px-l)*thumb.width/(r-l), oy+(py-t)*thumb.height/(b-t)
                draw.ellipse((cx-4, cy-4, cx+4, cy+4), outline='white', width=2)
    preview.save(OUT / (name+'-view.png'))
    return box


def replay(name, label, recipe, sample, reference=None):
    source = APP / sample['localPath']
    digest = sha(source)
    check(digest == sample['sha256'], 'Source hash mismatch')
    limits = Limits()
    decoded = decode_image(source, limits)
    check(decoded.metadata['orientation'] == recipe['source']['orientation'], 'Wrong orientation')
    raw = np.asarray(decoded.image)
    h, w, channels = raw.shape
    check((w, h, channels) == (sample['width'], sample['height'], 3), 'Unexpected dimensions')

    def run(r):
        validated = validate_recipe(r, recipe['source']['photoId'], digest)
        return render(decoded, validated, limits=limits)

    zero = neutral(recipe)
    base, edited = run(zero), run(recipe)
    baseline, actual = np.asarray(base), np.asarray(edited)
    delta = diff(actual, baseline)
    targets = recipe['geometry']['targets']
    layers = recipe['localAdjustments']
    check(bool(targets) != bool(layers) and not recipe['geometry']['manualControlPoints'], 'Mixed operators')
    row = dict(name=name, label=label, source=sample['filename'], size=[w,h],
               neutralVsSource=int(np.count_nonzero(diff(baseline, raw))),
               maxChannelDelta=int(delta.max()), changed=int(np.count_nonzero(delta)))
    support = np.zeros((h, w), dtype=bool)
    points = []
    if targets:
        row['targets'] = targets
        expected = raw.copy()
        yy, xx = np.ogrid[:h, :w]
        for target in targets:
            points.extend(geom['points_for'](target, w, h))
        for p in points:
            expected = geom['apply'](expected, p)
            x, y, dx, dy, rad = p
            support |= np.hypot(xx-(x+dx), yy-(y+dy)) < rad
        row['oracleMaxError'] = int(diff(actual, expected).max())
    else:
        row['params'] = [layer['params'] for layer in layers]
        empty = deepcopy(recipe)
        for layer in empty['localAdjustments']:
            key = json.dumps(layer['mask'], sort_keys=True)
            if key not in masks:
                masks[key] = brush['brush_coverage'](layer['mask'], w, h)[0]
            support |= masks[key]
            layer['mask']['strokes'] = []
        row['emptyVsSource'] = int(np.count_nonzero(diff(np.asarray(run(empty)), raw)))
    row.update(support=int(support.sum()), inside=int(np.count_nonzero(delta[support])),
               outside=int(np.count_nonzero(delta[~support])))
    if reference:
        path, digest = reference
        row['historicalFile'] = path.relative_to(APP).as_posix()
        row['historicalSha256'] = digest
        check(sha(path) == digest, 'Historical PNG hash mismatch')
        with Image.open(path) as im:
            row['historicalRgbMismatch'] = int(np.count_nonzero(diff(actual, np.asarray(im.convert('RGB')))))
    dump(OUT / (name+'-recipe.json'), recipe)
    dump(OUT / (name+'-neutral.json'), zero)
    basefile = OUT / ('body-neutral.png' if targets else 'makeup-neutral.png')
    if not basefile.exists():
        base.save(basefile, compress_level=2)
    elif row['neutralVsSource']:
        basefile = OUT / (name+'-neutral.png')
        base.save(basefile, compress_level=2)
    row['neutralFile'] = basefile.name
    edited.save(OUT / (name+'.png'), compress_level=2)
    row['crop'] = plate(name, label, base, edited, support, delta, points)
    row['passed'] = (row['neutralVsSource'] == row['outside'] == row.get('emptyVsSource', 0) == 0
                     and row['inside'] > 0 and row.get('oracleMaxError', 0) <= 1
                     and row.get('historicalRgbMismatch', 0) == 0)
    return row


if __name__ == '__main__':
    stamp = datetime.now().astimezone()
    OUT = V / 'r73-local-portrait'
    if OUT.exists():
        OUT = APP / '.run' / stamp.strftime('r73-local-portrait-%Y%m%d-%H%M%S-%f')
    OUT.mkdir(exist_ok=False)
    print(OUT, flush=True)
    report = dict(started=stamp.isoformat(), status='running', python=sys.version, pillow=pillow,
                  numpy=np.__version__, scriptSha256=sha(Path(__file__)), cases=[])
    try:
        evidence = read(V / 'R73-EVIDENCE.json')
        receipt = evidence['receipts']['worker']
        report['worker'] = receipt
        check(evidence['selected'] and sha(APP / receipt['file']) == receipt['sha256'], 'R73 receipt mismatch')
        files = read(APP / receipt['file'])['runtimeFileHashes']
        check(files and all(sha(APP / k) == v for k,v in files.items()), 'Worker runtime drift')
        report['runtimeFilesVerified'] = len(files)
        geom = runpy.run_path(str(APP / 'scripts/r30-parametric-oracle.py'))
        brush = runpy.run_path(str(APP / 'scripts/r35-detail-images.py'))
        masks = {}
        samples = {s['filename']: s for s in read(V / 'r25-samples/manifest.json')['samples']}
        face, body = samples['group-four.jpg'], samples['profile-woman.jpg']
        report['sources'] = [face, body]
        r35 = read(V / 'r35-portrait-e2e.json')
        real = r35['records'][1]
        cases = []
        for name, layer in brush['detail_layers'](real['recipe']):
            label = {'teeth':'牙齿净白', 'eyes':'眼睛提亮', 'blush':'腮红上色'}[name]
            cases.append((name, 'F04   '+label, dict(real['recipe'], localAdjustments=[layer]), face))
        cases.append(('makeup', 'F04   三层合成', real['recipe'], face,
                      (APP / real['output'], r35['realPixels']['afterSha256'])))
        web = read(V / 'r30-parametric-e2e.json')['records'][1]
        cases.append(('waist-web', 'F03   腰宽 −30% · 网页锚点', web['recipe'], body,
                      (Path(web['output']['file']), web['output']['artifact']['sha256'])))
        for record in read(V / 'r30-quality-matrix.json')['records']:
            if record['sample'] != 'body':
                continue
            path = APP / record['output']
            label = {'SHOULDERS':'肩宽', 'WAIST':'腰宽', 'HIPS':'胯宽', 'LIMB':'四肢宽度'}[record['feature']]
            cases.append((path.stem, f"F03   {label} {record['amount']:+.0%}",
                          read(path.with_name(path.stem+'-recipe.json')), body, (path, record['outputSha256'])))
        for case in cases:
            try:
                result = replay(*case)
            except Exception:
                result = dict(name=case[0], passed=False, error=traceback.format_exc())
            report['cases'].append(result)
            print(case[0], result['passed'], result.get('inside'), result.get('outside'), result.get('error',''), flush=True)
            dump(OUT / 'report.json', report)
        for group, rows in [('F04', cases[:4]), ('F03-minus',cases[5::2]), ('F03-plus',cases[6::2])]:
            sheet = Image.new('RGB', (1260,414*len(rows)), '#111923')
            for i, case in enumerate(rows):
                p = OUT / (case[0]+'-view.png')
                if p.exists():
                    with Image.open(p) as im:
                        sheet.paste(im, (0, 414*i))
            sheet.save(OUT / (group+'.png'))
        report['passed'] = sum(row['passed'] for row in report['cases'])
        report['status'] = 'passed' if report['passed'] == len(cases) == 13 else 'failed'
    except Exception:
        report.update(status='failed', error=traceback.format_exc())
        print(report['error'])
    report['files'] = {p.name:sha(p) for p in OUT.iterdir() if p.name != 'report.json'}
    report['finished'] = datetime.now().astimezone().isoformat()
    dump(OUT / 'report.json', report)
    sys.exit(0 if report['status']=='passed' else 1)
