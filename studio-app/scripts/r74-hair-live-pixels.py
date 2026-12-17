"""Compare native RGBA, including RGB under zero alpha. No resampling or conversion."""
import hashlib
import itertools
import json
from pathlib import Path
import sys

import numpy as np
from PIL import Image

protocol, *paths = map(Path, sys.argv[1:])
spec = json.loads(protocol.read_text(encoding='utf-8-sig'))
labels = ['offline', 'before', 'after']
assert len(paths) == len(labels)
images = dict(zip(labels, map(Image.open, paths)))
w, h = images['offline'].size
assert (w, h) == (4024, 6024)
info, disks, summary = {}, {}, {}
for name, im in images.items():
    assert im.mode == 'RGBA' and im.size == (w, h) and im.format == 'PNG'
    info[name] = dict(mode=im.mode, metadataKeys=sorted(im.info))
    alpha = np.asarray(im.crop(tuple(spec['cropXYXY'])))[:, :, 3]
    yy, xx = np.ogrid[:alpha.shape[0], :alpha.shape[1]]
    rows = disks[name] = []
    for group, centers in spec['referenceDisks'].items():
        background = 'Background' in group
        for x, y, r in centers:
            a = alpha[(xx - x)**2 + (yy - y)**2 <= r*r]
            p05, p95 = map(float, np.percentile(a, [5, 95]))
            rows.append(dict(group=group, xyr=[x, y, r], pixels=a.size, minimum=int(a.min()),
                             maximum=int(a.max()), p05=p05, p95=p95,
                             passed=p95 <= 26 if background else p05 >= 230))
    fg = [row for row in rows if 'Background' not in row['group']]
    bg = [row for row in rows if 'Background' in row['group']]
    assert len(fg) == len(bg) == 11
    summary[name] = dict(passed=sum(row['passed'] for row in rows), total=len(rows),
                         foregroundPixels=sum(row['pixels'] for row in fg),
                         foregroundMin=min(row['minimum'] for row in fg),
                         highestBackgroundP95=max(row['p95'] for row in bg),
                         earP95=next(row['p95'] for row in bg if row['xyr'] == [381, 694, 3]))

pairs = list(itertools.combinations(labels, 2))
counts = {a+'_'+b: dict(changedRGBPixels=0, changedAlphaPixels=0, changedRGBAPixels=0,
                        maxChannelDelta=0) for a,b in pairs}
digests = {name: hashlib.sha256() for name in labels}
for top in range(0, h, 128):
    strips = {name: np.asarray(im.crop((0, top, w, min(top+128, h)))) for name, im in images.items()}
    for name, pixels in strips.items():
        digests[name].update(pixels.tobytes())
    for a, b in pairs:
        result = counts[a+'_'+b]
        delta = np.abs(strips[a].astype(np.int16) - strips[b])
        rgb, alpha = delta[:, :, :3].any(axis=2), delta[:, :, 3] != 0
        result['changedRGBPixels'] += int(rgb.sum())
        result['changedAlphaPixels'] += int(alpha.sum())
        result['changedRGBAPixels'] += int((rgb | alpha).sum())
        result['maxChannelDelta'] = max(result['maxChannelDelta'], int(delta.max()))
for name in labels:
    info[name]['rgbaSha256'] = digests[name].hexdigest()
passed = all(r['changedRGBAPixels'] == 0 for r in counts.values()) and all(r['passed'] == 22 for r in summary.values())
print(json.dumps(dict(passed=passed, dimensions=[w,h], pixels=w*h, images=info, comparisons=counts,
                      summary=summary, cropXYXY=spec['cropXYXY'], disks=disks)))
