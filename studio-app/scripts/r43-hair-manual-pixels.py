"""Compare the two real RGBA exports on the previously frozen sample disks."""
import hashlib
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw


def main(guides, run, full_source=None):
    protocol = (guides / 'protocol.json').read_bytes()
    digest = hashlib.sha256(protocol).hexdigest()
    assert digest == '2732bab1c12c162a522d0140d6da3ce02833e3d31bc469a475ade3aea9f0ec3a'
    spec = json.loads(protocol)
    model, manual = [Image.open(run / name) for name in ('model.png', 'manual.png')]
    assert model.mode == manual.mode == 'RGBA'
    spatial = {}
    if full_source:
        assert model.size == manual.size == (4024, 6024)
        crop = tuple(spec['cropXYXY'])
        source = Image.open(full_source).crop(crop).convert('RGB')
        repairs = json.loads((run / 'repairs.json').read_bytes())
        # Test changed pixels against the distance to the recorded brush segments.
        support = np.zeros((model.height, model.width), np.uint8)
        for stroke in repairs:
            coords = np.asarray(stroke['points'])*model.size
            radius = stroke['radius']*min(model.size)
            for a, b in zip(coords, coords[1:]):
                x0, y0 = np.maximum(0, np.floor(np.minimum(a,b)-radius)).astype(int)
                x1, y1 = np.minimum(model.size, np.ceil(np.maximum(a,b)+radius)).astype(int)
                yy, xx = np.ogrid[y0:y1,x0:x1]
                dx, dy = b-a
                vx, vy = xx+.5-a[0], yy+.5-a[1]
                t = np.clip((vx*dx+vy*dy)/max(dx*dx+dy*dy,1e-12),0,1)
                support[y0:y1,x0:x1] |= ((vx-t*dx)**2+(vy-t*dy)**2<=radius**2)
        changed = outside = 0
        for y in range(0,model.height,192):
            box = (0,y,model.width,min(model.height,y+192))
            changed_plane = np.any(np.asarray(model.crop(box)) != np.asarray(manual.crop(box)),axis=2)
            changed += int(changed_plane.sum())
            outside += int(np.count_nonzero(changed_plane & (support[y:box[3]]==0)))
        assert changed>0 and outside==0, (changed, outside)
        spatial = dict(changedRgbaPixels=changed, outsideBrushChanged=outside, framePixels=model.width*model.height)
        model, manual = model.crop(crop), manual.crop(crop)
    else:
        source = Image.open(run / 'portrait-crop.png').convert('RGB')
    assert model.size == manual.size == (810,820)
    planes = [np.asarray(im.getchannel('A')) for im in (model, manual)]
    yy, xx = np.ogrid[:model.height, :model.width]
    metrics = {}
    for key, disks in spec['referenceDisks'].items():
        mask = np.zeros(planes[0].shape, dtype=bool)
        for x, y, radius in disks:
            mask |= (xx-x)**2 + (yy-y)**2 <= radius**2
        background = 'Background' in key
        percentile = 95 if background else 5
        before, after = [float(np.percentile(plane[mask], percentile)) for plane in planes]
        passes = after <= spec['limits']['eachBackgroundP95Max'] if background else after >= spec['limits']['eachForegroundP05Min']
        metrics[key] = dict(pixels=int(mask.sum()), model=before, manual=after, percentile=percentile, passed=passes)
    for label, box in [('crown', (228,158,633,405)), ('ear', (237,492,449,740))]:
        width, height = box[2]-box[0], box[3]-box[1]
        tile = Image.new('RGB', (width*3, (height+22)*3), '#282828')
        for row, back in enumerate((255, 128, 0)):
            images = [source] + [Image.composite(im.convert('RGB'), Image.new('RGB', im.size, (back,)*3), im.getchannel('A')) for im in (model,manual)]
            for col, (title, image) in enumerate(zip(('Source','Model','Manual'), images)):
                x, y = col*width, row*(height+22)
                ImageDraw.Draw(tile).text((x+4,y+3), f'{title} | {back}', fill='white')
                tile.paste(image.crop(box), (x, y+22))
        tile.save(run / (label+'-inspection.png'))
    print(json.dumps(dict(protocolSha256=digest, sample=metrics, **spatial, fourProbeGroupsPassed=all(v['passed'] for v in metrics.values()))))


if __name__ == '__main__':
    main(*map(Path, sys.argv[1:]))
