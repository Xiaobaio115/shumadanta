"""Measure the frozen full-resolution exports and lay out unscaled paired crops."""
import hashlib
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageCms, ImageDraw
from io import BytesIO


def colour_activity(patch):
    rgb = np.asarray(patch, dtype=np.float64)
    opponent = rgb[..., [0, 2]] - rgb[..., 1:2]
    return float(np.abs(np.diff(opponent, axis=1)).mean())


def compare(run, source):
    spec = json.loads((run / 'protocol.json').read_text('utf8'))
    assert hashlib.sha256(source.read_bytes()).hexdigest() == spec['sha256']
    with Image.open(source) as raw:
        tags = raw.getexif()
        model = tags.get(272)
        iso = tags.get_ifd(34665).get(34855)
    assert (model, iso) == (spec['model'], spec['iso'])
    with Image.open(run / 'neutral.png') as neutral, Image.open(run / 'edited.png') as edited:
        assert neutral.size == edited.size == tuple(spec['dimensions'])
        assert neutral.mode == edited.mode == 'RGB'
        descriptions = [ImageCms.getProfileDescription(ImageCms.ImageCmsProfile(BytesIO(im.info['icc_profile']))).strip() for im in (neutral, edited)]
        assert all('srgb' in desc.lower() for desc in descriptions)
        width, height = neutral.size
        changed = 0
        max_luma = 0.
        for top in range(0, height, 128):
            box = (0, top, width, min(top+128, height))
            diff = np.asarray(edited.crop(box), dtype=np.int16) - np.asarray(neutral.crop(box), dtype=np.int16)
            changed += int(np.count_nonzero(np.any(diff, axis=-1)))
            max_luma = max(max_luma, float(np.abs(diff @ [.2126,.7152,.0722]).max()))
        assert changed > spec['numericChecks']['changedPixelsGreaterThan']
        assert max_luma <= spec['numericChecks']['maxEncodedLumaChange']
        size = spec['crops']['size']
        fractions = spec['crops']['axisCenterFractions']
        pair_w, pair_h = size * 2 + 12, size + 28
        sheet = Image.new('RGB',(len(fractions)*pair_w,len(fractions)*pair_h+30),'#202020')
        draw = ImageDraw.Draw(sheet)
        rows = []
        for row, fy in enumerate(fractions):
            for col, fx in enumerate(fractions):
                x, y = round(width * fx) - size//2, round(height * fy) - size//2
                box = (x, y, x+size, y+size)
                original, filtered = neutral.crop(box), edited.crop(box)
                ox, oy = col*pair_w, row*pair_h
                draw.text((ox+4,oy+6), f'{row+1}.{col+1}   Original', fill='white')
                draw.text((ox+size+8,oy+6),'Colour denoise 75%', fill='white')
                sheet.paste(original,(ox,oy+24))
                sheet.paste(filtered,(ox+size+4,oy+24))
                rows.append({'box':box,'meanHorizontalOpponentDifferenceBefore':colour_activity(original),'meanHorizontalOpponentDifferenceAfter':colour_activity(filtered)})
        draw.text((6,sheet.height-21), f"{spec['title']} | {spec['author']} | {spec['license']} | Native crops, colour denoise | See CREDIT.txt", fill='white')
        sheet.save(run / 'native-crops.png', icc_profile=neutral.info['icc_profile'])
    return {'model':model,'iso':iso,'size':[width,height],'iccProfiles':descriptions,'changedPixels':changed,'maxEncodedLumaChange':max_luma,'crops':rows}


if __name__ == '__main__':
    print(json.dumps(compare(Path(sys.argv[1]), Path(sys.argv[2]))))
