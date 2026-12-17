"""Offline check of the recorded R80 coffee background run. Run with .venv Python -B."""
import hashlib
import json
import sys
from copy import deepcopy
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[1]
RUN = ROOT / '.run/r80-coffee-background-b09afa1c-d3d3-4d42-9f65-66c8cffa3ba9'
REPORT_SHA = 'be18a8596189d79d4008567795ac26dffd57d3a7e5266375df147d76f0d3c131'
SHEET = ROOT / 'verification/R80-COFFEE-BACKGROUND.png'
SIZE = (600, 400)
CROPS = {'A': (360, 28, 460, 128), 'B': (300, 232, 400, 332)}
COLORS = {'white': '#FFFFFF', 'black': '#000000'}
CREDIT = 'Rachel Michetti / Pikolo Espresso Bar'


def rel(path):
    return path.relative_to(ROOT).as_posix()


def sha(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def checked(file, digest):
    path = ROOT / file
    assert sha(path) == digest, f'SHA-256 mismatch: {file}'
    return path


def read(path):
    return json.loads(path.read_bytes())


def verify_setup():
    r = read(checked(rel(RUN / 'report.json'), REPORT_SHA))
    assert r['status'] == 'passed' and r['runDir'] == rel(RUN) and not r['pageErrors']
    assert r['sharedSetup'] == 4 and r['workerSourcesUnchanged'] and r['selectedBuildUnchanged']
    ids = [c['name'].split()[0] for c in r['checks']]
    assert ids == ['C01', 'C02', 'C03', 'C04', 'B01', 'B02', 'B03', 'B04']
    assert all(c['passed'] for c in r['checks'])
    for role in ('backend', 'worker'):
        assert [x['generation'] for x in r['lifecycle'] if x.get('role') == role
                and x['event'] == 'started'] == [1, 2]
    build = r['build']
    receipt = read(checked(build['report'], build['sha256']))
    assert receipt['status'] == 'passed' and receipt['webJar']['sha256'] == build['jarSha256']
    assert receipt['webJar']['path'] == build['jar']
    checked(build['jar'], build['jarSha256'])
    for file, digest in r['workerSources'].items():
        checked(file, digest)
    fixture, ref = r['fixture'], r['reference']
    for item in [fixture, fixture['frozen'], *r['screenshots']]:
        checked(item['file'], item['sha256'])
    assert fixture['file'] == 'assets/samples/coffee.png' and tuple(fixture['size']) == SIZE
    assert f'| coffee.png | {CREDIT} | CC0 |' in (ROOT / 'assets/samples/README.md').read_text('utf8')
    old = read(checked(ref['file'], ref['sha256']))
    assert old['status'] == 'passed' and old['fixture'] == fixture
    assert old['build']['jarSha256'] == build['jarSha256']
    c1, c2, c3, c4 = [c['result'] for c in r['checks'][:4]]
    old1, old2, old3, old4 = [c['result'] for c in old['checks'][:4]]
    assert c1['actualPoints'] == old1['actualPoints'] and len(c1['actualPoints']) == 16
    assert np.allclose(c1['actualPoints'], fixture['points'], atol=1e-6, rtol=0)
    assert c2 == old2 and c2['pendingStrokeCancelled'] and c2['sharedDraft'] and c2['easyProfessionalControlsHidden']
    assert c3['errorCode'] == 'OBJECT_SELECTION_TOO_COMPLEX' and c3['unchangedDraft']
    assert c3['request'] == old3['request'] and len(c3['request']['hints']) == 18
    request = read(checked(c4['requestFile'], c4['requestSha256']))
    assert request == c4['request'] == old4['request'] and request['analysisVersion'] == 'grabcut-object-v4'
    assert request['points'] == c1['actualPoints'] == c3['request']['points']
    assert len(request['hints']) == 28 and request['hints'][:18] == c3['request']['hints']
    mask = c4['mask']
    assert c4['oneUndo'] and c4['acceptedNotQualityPass'] and mask == old4['mask']
    assert mask['kind'] == 'POLYGON' and mask['version'] == 2 and not mask['inverted']
    assert mask['feather'] == .02 and len(mask['holes']) == 4 and len(mask['points']) == 25
    return r, mask, dict(sharedSetup=4, reference=ref, sameMask=True, coarsePoints=len(request['points']),
                         cancel=c2, expectedFailure=c3['errorCode'], unchangedDraft=c3['unchangedDraft'],
                         hintsBefore=18, hintsAfter=28, request=c4['requestFile'], requestSha256=c4['requestSha256'],
                         oneUndo=c4['oneUndo'], outerVertices=len(mask['points']), holes=len(mask['holes']))


def load_png(path, mode):
    with Image.open(path) as img:
        assert img.format == 'PNG' and img.size == SIZE and img.mode == mode, path
        return np.array(img), img.info.get('icc_profile', b'')


def load_exports(r, mask):
    first, bg, feather, restart = [c['result'] for c in r['checks'][4:]]
    rows = dict(transparent=first, white=bg['white'], black=bg['black'], restore=bg['restore'],
                sharp=feather['sharp'], soft=feather['soft'], restart=restart['after'])
    assert rows['restart']['revisionId'] == rows['soft']['revisionId']
    assert len({row['revisionId'] for row in rows.values()}) == 6
    images, profiles, records = {}, {}, {}
    for name, row in rows.items():
        assert checked(row['file'], row['sha256']) == RUN / f'{name}.png'
        mode = 'RGB' if name in COLORS else 'RGBA'
        pixels, profiles[name] = load_png(ROOT / row['file'], mode)
        images[name] = pixels
        records[name] = dict(row, mode=mode, pixelSha256=hashlib.sha256(pixels.tobytes()).hexdigest())
        if name == 'restart':
            records[name]['recipeFromSameRevision'] = 'soft.json'
            continue
        path = checked(row['recipe'], row['recipeSha256'])
        assert path == RUN / f'{name}.json'
        recipe = read(path)
        if name == 'transparent':
            base = recipe
            assert base['source']['originalSha256'] == r['fixture']['sha256']
            assert base['source']['photoId'] == r['checks'][0]['result']['photoId']
            layer, = base['localAdjustments']
            assert layer['mask'] == mask and layer['enabled'] and layer['exposureEv'] == 0
            assert not any(base['colorNodes'][0]['params'].values())
            assert base['background'] == dict(mode='TRANSPARENT', foregroundMaskId=layer['id'], backgroundBlobId=None)
        expected = deepcopy(base)
        if name in COLORS:
            expected['background'].update(mode='SOLID', color=COLORS[name])
        if name == 'sharp':
            expected['localAdjustments'][0]['mask']['feather'] = 0
        assert recipe == expected, name
    for name, step in [('restore', bg), ('soft', feather), ('restart', restart)]:
        comp = step['comparison']
        assert comp['beforeFileSha256'] == first['sha256'] and comp['afterFileSha256'] == rows[name]['sha256']
        assert comp['rgbaSha256Before'] == records['transparent']['pixelSha256']
        assert comp['rgbaSha256After'] == records[name]['pixelSha256']
        delta = np.abs(images[name].astype(int) - images['transparent'])
        assert comp['changedPixels'] == np.any(delta, axis=2).sum() == 0
        assert comp['maxChannelDifference'] == delta.max() == 0
        a, b = profiles['transparent'], profiles[name]
        assert len(a) == len(b) > 36
        offsets = [i for i in range(len(a)) if a[i] != b[i]]
        assert offsets == comp['iccDifferingOffsets'] and all(24 <= i < 36 for i in offsets)
        records[name].update(changedRgbaPixels=0, iccDifferingOffsets=offsets)
    return images, records


def counts(alpha):
    return dict(pixels=int(alpha.size), min=int(alpha.min()), max=int(alpha.max()),
                transparent=int((alpha == 0).sum()), partial=int(((alpha > 0) & (alpha < 255)).sum()),
                opaque=int((alpha == 255).sum()))


def linear_composite(src, weights, white):
    # Independent float64 sRGB calculation. Use coverage before PNG alpha quantization.
    x = src.astype(np.float64) / 255
    linear = np.where(x <= .04045, x / 12.92, ((x + .055) / 1.055) ** 2.4)
    a = weights.astype(np.float64)[..., None]
    mixed = linear * a + (1 - a) * float(white)
    srgb = np.where(mixed <= .0031308, 12.92 * mixed, 1.055 * mixed ** (1 / 2.4) - .055)
    return np.rint(srgb * 255).astype(np.uint8)


def verify_pixels(source, images, records, mask):
    sys.path.insert(0, str(ROOT / 'worker'))
    from studio_worker.polygon import PolygonMask
    w, h = SIZE
    weights = {f: PolygonMask(dict(mask, feather=f), w, h).weights(w, h, 0, h) for f in (0, .02)}
    for name, pixels in images.items():
        f = 0 if name == 'sharp' else .02
        records[name]['feather'] = f
        if name in COLORS:
            expected = linear_composite(source, weights[f], name == 'white')
            diff = np.abs(pixels.astype(int) - expected)
            changed = int(np.any(diff, axis=2).sum())
            records[name].update(linearRgbMismatchPixels=changed, maxChannelDifference=int(diff.max()))
            assert changed == 0, (name, changed, diff.max())
        else:
            rgb = int(np.any(pixels[:, :, :3] != source, axis=2).sum())
            alpha = pixels[:, :, 3]
            mismatch = int(np.count_nonzero(alpha != np.rint(weights[f] * 255)))
            records[name].update(rgbChanged=rgb, alphaMismatchPixels=mismatch, alpha=counts(alpha))
            assert rgb == mismatch == 0, (name, rgb, mismatch)
    sharp, soft = (images[key][:, :, 3] for key in ('sharp', 'soft'))
    changed = int(np.count_nonzero(sharp != soft))
    assert changed > 0 and counts(sharp)['partial'] < counts(soft)['partial']
    return changed, measure_holes(mask, sharp, soft)


def measure_holes(mask, sharp, soft):
    # Ray crossing on pixel centers, independent of PolygonMask's 2x2 subpixel sampling.
    holes = []
    for i, ring in enumerate(mask['holes'], 1):
        points = np.array(ring) * SIZE
        left, top = np.floor(points.min(axis=0)).astype(int)
        right, bottom = np.ceil(points.max(axis=0)).astype(int)
        y, x = np.mgrid[top:bottom, left:right]
        inside = np.zeros(x.shape, dtype=bool)
        for (ax, ay), (bx, by) in zip(points, np.roll(points, -1, axis=0)):
            if ay != by:
                crosses = (ay > y + .5) != (by > y + .5)
                inside ^= crosses & (x + .5 < ax + (y + .5 - ay) * (bx - ax) / (by - ay))
        xx, yy = x[inside], y[inside]
        a, b = sharp[yy, xx], soft[yy, xx]
        assert a.size and np.any(a == 0) and np.all((b > a) & (b < 255)), i
        holes.append(dict(id=i, xy=np.column_stack((xx, yy)).tolist(), sharp=counts(a), soft=counts(b),
                          alpha0=a.tolist(), alpha2=b.tolist()))
    return holes


def draw_sheet(source, images, result):
    gold, muted, light, bg = '#f6cf80', '#bdc2ca', '#f4f2ef', '#18191b'
    canvas = Image.new('RGB', (1280, 1770), bg)
    draw = ImageDraw.Draw(canvas)

    def label(x, y, text, size=18, color=light, bold=False, end=1250):
        font = ImageFont.truetype('C:/Windows/Fonts/msyh' + ('bd' if bold else '') + '.ttc', size)
        bounds = draw.textbbox((x, y), text, font=font)
        assert bounds[2] <= end and bounds[3] <= canvas.height, (text, bounds)
        draw.text((x, y), text, font=font, fill=color)

    def checker(key):
        yy, xx = np.indices(images[key].shape[:2])
        grid = np.where((xx // 10 + yy // 10) % 2, 148, 196).astype('uint8')
        view = Image.fromarray(grid).convert('RGB')
        img = Image.fromarray(images[key])
        view.paste(img, mask=img.getchannel('A'))
        return view

    label(30, 17, '咖啡杯圈选   /   背景与羽化', 30, bold=True)
    label(962, 26, 'R80     网页实测     600 × 400 px', 18, gold)
    label(30, 67, '同一张照片、同一组选区。全图按原尺寸显示，金框对应下方局部。灰色棋盘仅用于显示透明度。', 18, muted)
    for x, y, title, img in [
        (30, 150, '01    原图    /    A 杯沿与餐具，B 四个小孔', Image.fromarray(source)),
        (650, 150, '02    透明导出    /    羽化 2% · 棋盘预览', checker('transparent')),
        (30, 606, '03    白底导出    /    羽化 2% · white.png', Image.fromarray(images['white'])),
        (650, 606, '04    黑底导出    /    羽化 2% · black.png', Image.fromarray(images['black'])),
    ]:
        label(x, y - 35, title, 19, end=x + 600)
        canvas.paste(img, (x, y))
    for zone, (l, t, r, b) in CROPS.items():
        x, y = 30 + l, 150 + t
        draw.rectangle((x - 1, y - 1, 30 + r, 150 + b), outline=bg, width=3)
        draw.rectangle((x, y, 30 + r - 1, 150 + b - 1), outline=gold)
        draw.rectangle((x - 24, y, x - 1, y + 23), fill=gold)
        label(x - 18, y, zone, 16, bg, True)
    label(30, 1025, '同位置放大   /   3 倍', 22, bold=True)
    label(298, 1029, '每框 100 × 100 px，最近邻放大。B 直接显示 PNG 的 α 通道，黑色全透明，白色不透明。', 17, muted)
    for index, (zone, name) in enumerate([('A', 'sharp'), ('A', 'soft'), ('B', 'sharp'), ('B', 'soft')]):
        x, y = (30, 336, 650, 956)[index], 1110
        view = checker(name) if zone == 'A' else Image.fromarray(images[name][:, :, 3])
        feature = '杯沿 · 棋盘' if zone == 'A' else '孔洞 · α 通道'
        amount = '0%' if name == 'sharp' else '2%'
        label(x, y - 34, f'{zone}    {feature}    /    羽化 {amount}', 17, end=x + 300)
        canvas.paste(view.crop(CROPS[zone]).resize((300, 300), Image.Resampling.NEAREST), (x, y))
        if zone == 'B':
            # Keep pointers outside measured pixels, including when the holes nearly disappear.
            for hole, offset in zip(result['holes'], [(37, -20), (-33, 7), (40, 23), (-42, 7)]):
                cx, cy = np.mean(hole['xy'], axis=0) + .5 - np.array(CROPS[zone][:2])
                cx, cy = x + round(cx * 3), y + round(cy * 3)
                dx, dy = offset
                tx, ty = cx + dx, cy + dy
                draw.line((cx + round(dx * .25), cy + round(dy * .25), tx, ty), fill='#8c431a', width=2)
                draw.ellipse((tx - 11, ty - 11, tx + 11, ty + 11), fill=bg)
                label(tx - 5, ty - 11, str(hole['id']), 15, gold, True)

    def alpha_range(data):
        lo, hi = data['min'], data['max']
        return str(lo) if lo == hi else f'{lo}–{hi}'

    rows = [['孔号', '样本数', '0% 的 α', '全透明', '2% 的 α', '全透明']]
    for hole in result['holes']:
        a, b = hole['sharp'], hole['soft']
        rows.append([hole['id'], a['pixels'], alpha_range(a), a['transparent'], alpha_range(b), b['transparent']])
    for i, row in enumerate(rows):
        y = 1436 + i * 34
        draw.line((30, y + 28, 627, y + 28), fill='#383b40')
        for x, value in zip((35, 119, 221, 331, 433, 551), row):
            label(x, y, str(value), 17, muted if not i else light)
    holes = result['holes']
    total = sum(h['sharp']['pixels'] for h in holes)
    zeros = sum(h['sharp']['transparent'] for h in holes)
    low = min(h['soft']['min'] for h in holes)
    high = max(h['soft']['max'] for h in holes)
    label(650, 1435, '孔洞保留在配方中，羽化后接近不透明', 21, gold, True)
    label(650, 1476, f'按像素中心落在孔内统计，共 {total} 个像素。α 范围为 0–255。', 17)
    label(650, 1508, f'羽化 0% 时有 {zeros} 个像素完全透明。羽化 2% 时，孔内 α 为', 17)
    label(650, 1540, f'{low}–{high}，没有全透明像素。图中数字对应左表孔号。', 17)
    label(650, 1578, 'A 左上角 (360, 28)     B 左上角 (300, 232)     坐标从 0 开始', 16, muted)
    draw.line((30, 1621, 1250, 1621), fill='#494949')
    label(30, 1640, f'全图有 {result["changedAlphaPixels"]:,} 个像素的 α 随羽化变化。黑白底与线性光重算结果一致，重启前后 RGBA 差异为 0。', 18, gold)
    label(30, 1685, f'原图    {CREDIT}    ·    CC0    ·    scikit-image v0.24.0    /    coffee.png', 16, muted)
    label(30, 1719, '导出    R80 网页记录 b09afa1c    /    transparent、white、black、sharp、soft     ·     单张样片，圈选质量仍需人工评审。', 16, muted)
    canvas.save(SHEET, compress_level=9)
    with Image.open(SHEET) as saved:
        assert saved.size == canvas.size and saved.mode == 'RGB' and saved.tobytes() == canvas.tobytes()
        for x, name in [(30, 'white'), (650, 'black')]:
            assert np.array_equal(np.array(saved.crop((x, 606, x + 600, 1006))), images[name])
    return dict(file=rel(SHEET), sha256=sha(SHEET), size=canvas.size, cropXYXYExclusive=CROPS,
                nearestScale=3, A='sharp/soft RGBA over display checker', B='sharp/soft alpha with numbered pointers')


def main():
    if not __debug__:
        raise RuntimeError('Checks require Python without -O')
    r, mask, setup = verify_setup()
    src, _ = load_png(ROOT / r['fixture']['file'], 'RGB')
    images, records = load_exports(r, mask)
    changed, holes = verify_pixels(src, images, records, mask)
    result = dict(status='passed', report=dict(file=rel(RUN / 'report.json'), sha256=REPORT_SHA),
                  build=r['build'], workerFilesVerified=len(r['workerSources']),
                  screenshotsVerified=len(r['screenshots']), checks=[c['name'] for c in r['checks']],
                  source=dict(file=r['fixture']['file'], sha256=r['fixture']['sha256'], size=SIZE,
                              credit=CREDIT, license='CC0', source='scikit-image v0.24.0',
                              attribution='assets/samples/README.md'),
                  selection=setup, exports=records, changedAlphaPixels=changed, holes=holes,
                  methods=dict(alpha='PolygonMask weights rounded to 8 bits. Original RGB checked even at alpha 0.',
                               composite='Independent float64 sRGB decode, linear blend with unquantized PolygonMask coverage, sRGB encode and round to 8 bits.',
                               holes='Zero-based xy. Pixel centers (x+0.5,y+0.5) inside each ring. Alpha 0 transparent, 255 opaque.',
                               restart='No separate recipe file. Same revision as soft. Web report records recipe equality.'),
                  quality=dict(visualAcceptance='REQUIRES_REVIEW', independentRatings=0,
                               limits='同一张样片复现前四步。仅离线核对记录和像素，未重新执行网页流程，未判定圈选质量。'))
    result['sheet'] = draw_sheet(src, images, result)
    out = RUN / 'pixels.json'
    out.write_text(json.dumps(result, indent=2, ensure_ascii=False) + '\n', encoding='utf8', newline='\n')
    assert read(out) == json.loads(json.dumps(result))
    print('Verified', rel(out), sha(out))
    print('Sheet', rel(SHEET), sha(SHEET))
    print('Changed alpha', changed, 'hole centers', sum(len(h['xy']) for h in holes))


if __name__ == '__main__':
    main()
