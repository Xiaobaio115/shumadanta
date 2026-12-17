"""Compare three native sRGB exports with exposure-tolerant local matching."""
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import sys

import cv2
import numpy as np
from PIL import Image, ImageCms, ImageDraw


def luma(rgb):
    return np.asarray(rgb, dtype=np.float32) @ np.array([.2126, .7152, .0722], np.float32)


def opponent_gradient(image):
    rgb = np.asarray(image, np.float32)
    return np.diff(rgb[..., [0, 2]] - rgb[..., 1:2], axis=1)


def register(low, high, box, settings):
    x, y, right, bottom = box
    radius = settings['maxShift']
    sigma = settings['blurSigma']
    # Give both images real neighbouring pixels for the blur at the crop edges.
    pad = round(4 * sigma)
    def smoothed(im, margin):
        r = margin + pad
        region = im.crop((x-r, y-r, right+r, bottom+r))
        return cv2.GaussianBlur(luma(region), (0, 0), sigma)[pad:-pad, pad:-pad]
    scores = cv2.matchTemplate(smoothed(low, radius), smoothed(high, 0), cv2.TM_CCOEFF_NORMED)
    py, px = np.unravel_index(scores.argmax(), scores.shape)
    yy, xx = np.indices(scores.shape)
    other = np.maximum(np.abs(xx-px), np.abs(yy-py)) > settings['peakExclusionRadius']
    peak = float(scores[py, px]); margin = peak - float(scores[other].max())
    dx, dy = int(px-radius), int(py-radius)
    valid = max(abs(dx), abs(dy)) < radius and peak >= settings['minCorrelation'] and margin >= settings['minPeakMargin']
    return dx, dy, peak, margin, valid


def inspect_pair(run, raw):
    spec = json.loads((run/'protocol.json').read_text('utf8'))
    ref = spec['reference']
    assert sha256(raw.read_bytes()).hexdigest() == ref['sha256']
    with Image.open(raw) as image:
        assert image.getexif()[272] == spec['model']
        assert image.getexif().get_ifd(34665)[34855] == ref['iso']
    crops = spec['crops']; size = crops['size']; centers = crops['axisCenterFractions']
    rows = []
    with Image.open(run/'reference.png') as low, Image.open(run/'neutral.png') as high, Image.open(run/'edited.png') as edited:
        images = (low, high, edited)
        assert all(im.mode == 'RGB' and im.size == tuple(spec['dimensions']) for im in images)
        assert all('srgb' in ImageCms.getProfileDescription(ImageCms.ImageCmsProfile(BytesIO(im.info['icc_profile']))).lower() for im in images)
        w,h = low.size
        sheet = Image.new('RGB',(size*3, (size+26)*len(centers)**2+36),'#202020')
        draw = ImageDraw.Draw(sheet)
        for fy in centers:
            for fx in centers:
                x, y = round(w*fx)-size//2, round(h*fy)-size//2
                box = (x,y,x+size,y+size)
                dx, dy, peak, margin, valid = register(low, high, box, spec['alignment'])
                ref_box = (x+dx,y+dy,x+size+dx,y+size+dy) if valid else box
                patches = [low.crop(ref_box), high.crop(box), edited.crop(box)]
                n = len(rows)+1; top = (n-1)*(size+26)
                for col,(label,patch) in enumerate(zip(['ISO 100 reference','ISO 6400 neutral','ISO 6400 colour denoise 75%'], patches)):
                    draw.text((col*size+4,top+5), f'{n}  {label}', fill='white')
                    sheet.paste(patch, (col*size,top+23))
                row = dict(box=box,referenceBox=ref_box,shift=[dx,dy],correlation=peak,peakMargin=margin,registered=valid,medianReferenceLuma=float(np.median(luma(patches[0]))))
                if valid:
                    reference, before, after = map(opponent_gradient,patches)
                    row.update(beforeResidual=float(np.abs(before-reference).mean()), afterResidual=float(np.abs(after-reference).mean()))
                rows.append(row)
        draw.text((4,sheet.height-24),f"{spec['title']} | {spec['author']} | {spec['license']} | See CREDIT.txt",fill='white')
        sheet.save(run/'iso-comparison.png', icc_profile=low.info['icc_profile'])
    return {'crops':rows, 'registered':sum(row['registered'] for row in rows)}


if __name__ == '__main__':
    print(json.dumps(inspect_pair(Path(sys.argv[1]),Path(sys.argv[2]))))
