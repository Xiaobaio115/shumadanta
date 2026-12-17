"""Create an oriented linear-light chart or check a downloaded full-size PNG."""
import json
from io import BytesIO
from pathlib import Path
import sys

import numpy as np
from PIL import Image, ImageCms

root = Path(sys.argv[1])
sys.path.insert(0, str(root / 'worker/tests'))
from linear_icc_fixture import chart_pixels, linear_rgb_profile, reference_pixels

run, action = Path(sys.argv[2]), sys.argv[3]
chart = chart_pixels()
reference = reference_pixels(chart, 6)
if action == 'prepare':
    exif = Image.Exif()
    exif[274] = 6
    Image.fromarray(chart).save(run/'linear.png',icc_profile=linear_rgb_profile(),exif=exif)
    samples=[]
    for y in range(8, reference.shape[0], 16):
        for x in range(8, reference.shape[1], 16):
            samples.append({'x': x, 'y': y, 'rgba': reference[y,x].tolist()})
    print(json.dumps(samples))
elif action == 'export':
    with Image.open(run/'export.png') as image:
        assert image.format=='PNG' and image.mode=='RGBA' and image.getexif().get(274,1)==1
        assert 'sRGB' in ImageCms.getProfileDescription(ImageCms.ImageCmsProfile(BytesIO(image.info['icc_profile'])))
        errors = np.abs(np.asarray(image).astype(int)-reference.astype(int))
    rgb, alpha = int(errors[:,:,:3].max()), int(errors[:,:,3].max())
    assert rgb <= 1 and alpha == 0
    print(json.dumps({'maxRgbError':rgb,'maxAlphaError':alpha,'pixelCount':int(reference.shape[0]*reference.shape[1])}))
else:
    raise ValueError(action)
