"""Compare real FSRCNN detail jobs with full PNG export on a licensed RGBA crop."""
import hashlib
import json
from pathlib import Path
import statistics
import sys
import tempfile
from unittest.mock import patch

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / 'worker'), str(ROOT / 'worker/tests')]
from conftest import make_task, output_image
from test_r68_detail_region import draft
from studio_worker import rendering, super_resolution as sr
from studio_worker.config import Limits
from studio_worker.storage import file_hash

SOURCE = ROOT / '.run/r79-contour-ui-d9e20915-6fa0-4ee4-8a09-c458cd497449/repaired.png'
SHA = '8a27b2649348e9260fe0fcef8fb68b60aba1c4c38a7a27e4a147431b11c066df'
BOX = (1500, 2000, 2525, 3025)


def main():
    assert file_hash(SOURCE) == SHA and sr.available()
    with Image.open(SOURCE) as image:
        assert image.size == (4024, 6024) and image.mode == 'RGBA'
        source = np.asarray(image.crop(BOX))
    report = dict(source=SOURCE.relative_to(ROOT).as_posix(), sha256=SHA, sourceBox=BOX,
                  model=sr.MODEL_ID, modelSha256=file_hash(sr.MODEL_PATH), policy=sr.ALPHA_POLICY,
                  timings='Worker renderMs. Excludes decode/encode. Full PNG export is the full-frame control.',
                  qualityComplete=False, visualAcceptance='REQUIRES_REVIEW', samples=[])
    with tempfile.TemporaryDirectory(prefix='r80-sr-') as folder:
        data = Path(folder)
        (data / 'originals').mkdir()
        job = make_task(data, source)
        job['job']['request']['recipe']['detail']['superResolution'] = dict(enabled=True, scale=2, modelId=sr.MODEL_ID)

        def measure(task):
            count = 0
            def track(stage, value):
                nonlocal count
                if stage == 'SUPER_RESOLUTION' and value < .89:
                    count += 1
            result = rendering.execute_task(task, data, Limits(), track)
            return output_image(data, result), result['metrics'], count

        full, meta, n = measure(job)
        assert n == 25 and full.shape == (2050, 2050, 4)
        assert not full[full[..., 3] == 0, :3].any()
        report['full'] = dict(tiles=n, renderMs=meta['renderMs'], shape=full.shape,
                              rgbaSha256=hashlib.sha256(full.tobytes()).hexdigest())
        for label, x, y in [('temple', 2000, 2400), ('collar', 2012, 2780), ('cheek', 2045, 2580)]:
            point = ((x - BOX[0]) / 1025, (y - BOX[1]) / 1025)
            times = []
            for _ in range(3):
                preview, metrics, tiles = measure(draft(job, *point))
                window = metrics['detailRegion']
                left, top = window['left'], window['top']
                ref = full[top:top+256, left:left+256]
                assert np.array_equal(preview, ref) and 1 <= tiles <= 4
                times.append(metrics['renderMs'])
            translucent = int(((ref[..., 3] > 0) & (ref[..., 3] < 255)).sum())
            assert translucent > 0
            report['samples'].append(dict(label=label, region=window, tiles=tiles, renderMs=times,
                                          medianRenderMs=statistics.median(times), translucent=translucent,
                                          changedPixels=0, rgbaSha256=hashlib.sha256(ref.tobytes()).hexdigest()))
        assert file_hash(data / job['input']['storageKey']) == job['input']['sha256']
    assert file_hash(SOURCE) == SHA
    report['files'] = {str(p.relative_to(ROOT).as_posix()):file_hash(p) for p in [Path(__file__).resolve(),
                       ROOT / 'worker/tests/test_r80_sr_detail.py', *[ROOT / 'worker/studio_worker' / (name + '.py')
                       for name in ['super_resolution', 'rendering', 'imaging', 'creative']]]}
    print(json.dumps(report, indent=2))


if __name__ == '__main__':
    main()
