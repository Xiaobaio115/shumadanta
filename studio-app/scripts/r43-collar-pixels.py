"""Measure the photographed collar from two full-resolution web exports."""
import hashlib
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw


def evaluate(run, source):
    plan = json.loads((run / 'collar-strokes.json').read_text('utf-8-sig'))
    with source.open('rb') as stream:
        assert hashlib.file_digest(stream, 'sha256').hexdigest() == plan['sourceSha256']
    base_x, base_y = 1370, 2080
    with Image.open(source) as original, Image.open(run / 'model.png') as before, Image.open(run / 'manual.png') as after:
        assert before.mode == after.mode == 'RGBA' and before.size == after.size == original.size == (4024, 6024)
        x0, y0, x1, y1 = plan['visualCrop']
        box = (x0+base_x, y0+base_y, x1+base_x, y1+base_y)
        source_tile = original.crop(box).convert('RGB')
        crops = [im.crop(box) for im in (before, after)]
        yy, xx = np.ogrid[y0:y1, x0:x1]
        metrics = {}
        for group, points in plan['samples'].items():
            mask = np.zeros((y1-y0, x1-x0), dtype=bool)
            for x, y in points:
                mask |= (xx-x)**2 + (yy-y)**2 <= plan['referenceRadiusPx']**2
            is_background = group.endswith('Background')
            quantile = 95 if is_background else 5
            values = [float(np.percentile(np.asarray(im.getchannel('A'))[mask], quantile)) for im in crops]
            passed = values[1] <= plan['backgroundP95Max'] if is_background else values[1] >= plan['foregroundP05Min']
            metrics[group] = dict(pixels=int(mask.sum()), percentile=quantile, baseline=values[0], repaired=values[1], passed=passed)
        width, height = source_tile.size
        sheet = Image.new('RGB', (width*3, (height+22)*3), '#282828')
        draw = ImageDraw.Draw(sheet)
        for row, bg in enumerate((255, 128, 0)):
            background = Image.new('RGB', source_tile.size, (bg,)*3)
            tiles = [source_tile] + [Image.composite(im.convert('RGB'), background, im.getchannel('A')) for im in crops]
            for col, (title, tile) in enumerate(zip(('Source','Model','Brush repair'), tiles)):
                left, top = width*col, (height+22)*row
                draw.text((left+4, top+3), f'{title} | {bg}', fill='white')
                sheet.paste(tile, (left, top+22))
        sheet.save(run / 'collar-inspection.png')
    result = dict(collarSamples=metrics, collarProbeGroupsPassed=all(row['passed'] for row in metrics.values()))
    (run / 'collar-pixels.json').write_text(json.dumps(result, indent=2) + '\n', 'utf8')
    print(json.dumps(result))


if __name__ == '__main__':
    evaluate(*map(Path, sys.argv[1:]))
