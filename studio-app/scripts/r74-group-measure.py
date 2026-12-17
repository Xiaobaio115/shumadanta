"""Read a JSON map of PNG paths from stdin. Measure decoded pixels without Worker code."""
import hashlib
import json
import runpy
import sys
from functools import lru_cache
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
REGIONS = ('cores', '1.eye-1', '3.eye-1', '3.eye-2', '3.mouth', 'otherCores',
           'eye', 'brow', 'lips', 'overlap', 'cross', 'crossOutside1', 'lensInCore')
PAIRS = {
    'singleOnVsOff': ('singleOn', 'singleOff'),
    'forwardVsTogether': ('forward', 'together'),
    'reverseVsTogether': ('reverse', 'together'),
    'manualVsOptOut': ('manual', 'optOut'),
    'manualVsReverse': ('manual', 'reverse'),
    **{k + 'ReplayVsSaved': (k + 'Replay', k) for k in ('forward', 'reverse', 'optOut', 'manual')},
}


def measure(files):
    expected = {'base'} | {name for pair in PAIRS.values() for name in pair}
    if set(files) != expected:
        raise ValueError(f'Unexpected or missing exports: {set(files) ^ expected}')
    metric = runpy.run_path(str(ROOT / 'scripts/r70-group-measure.py'))
    areas, _ = metric['regions'](metric['read'](ROOT / 'verification/r70-group/recipes.json'))
    rgb = {}

    @lru_cache(maxsize=3)
    def load(key):
        path = (ROOT / files[key]).resolve(strict=True)
        path.relative_to((ROOT / '.run').resolve())
        with Image.open(path) as im:
            if im.format != 'PNG' or im.size != (3088, 2316):
                raise ValueError(f'Wrong format or dimensions: {key}')
            if im.convert('RGBA').getchannel('A').getextrema() != (255, 255):
                raise ValueError(f'Non-opaque output: {key}')
            image = im.convert('RGB')
        digest = hashlib.sha256(image.tobytes()).hexdigest()
        if rgb.setdefault(key, digest) != digest:
            raise ValueError(f'Export changed during measurement: {key}')
        return image

    def compare(a, b):
        delta = metric['delta'](a, b)
        row = {'all': metric['count'](delta)}
        row.update({k: metric['count'](delta[areas[k]]) for k in REGIONS})
        row['outsideCount'] = row['all']['changed'] - int(np.count_nonzero(delta[areas['ovals']]))
        if row['all']['changed'] <= 20:
            row['samplesXYDelta'] = [[int(i % 3088), int(i // 3088), int(delta[i])]
                                     for i in np.flatnonzero(delta)]
        return row

    base = load('base')
    rows = {name: compare(load(name), base) for name in files if name != 'base'}
    pairs = {key: compare(load(x), load(y)) for key, (x, y) in PAIRS.items()}
    return dict(dimensions=list(base.size), opaque=True, rgbSha256=rgb,
                areas={k: len(areas[k]) for k in REGIONS}, versusBase=rows, comparisons=pairs)


if __name__ == '__main__':
    print(json.dumps(measure(json.load(sys.stdin))))
