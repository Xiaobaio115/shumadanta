"""Native crop diagnostics for the existing basic-denoise recipe and its zero reset."""
import json
import sys
from hashlib import sha256
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw


def signals(image, sigma, trim):
    luma = np.asarray(image, np.float32) @ np.array([.2126,.7152,.0722], np.float32)
    smooth = cv2.GaussianBlur(luma, (0,0), sigma)
    inside = np.s_[trim:-trim, trim:-trim]
    gradient = np.stack(np.gradient(smooth), axis=-1)
    return (luma-smooth)[inside], gradient[inside]


def compare(run, root):
    config = json.loads((run/'basic-protocol.json').read_text('utf8'))
    spec = json.loads((run/'protocol.json').read_text('utf8'))
    ref_report = json.loads((root/config['baseReport']).read_text('utf8'))
    assert ref_report['status'] == 'passed'
    ref_check = next(c for c in ref_report['checks'] if c['name'] == 'Compare registered low and high ISO native crops')
    reference = root/config['referenceExport']
    assert sha256(reference.read_bytes()).hexdigest() == config['referenceSha256']
    rows = []
    with Image.open(reference) as low, Image.open(run/'neutral.png') as neutral, Image.open(run/'edited.png') as edited, Image.open(run/'restored.png') as restored:
        w,h = spec['dimensions']
        assert all(im.mode=='RGB' and im.size==(w,h) for im in [low,neutral,edited,restored])
        profiles = [im.info['icc_profile'] for im in (neutral, edited, restored)]
        # The worker generates sRGB per process. ICC header offsets 24..35 store creation time.
        assert all(p[36:40] == b'acsp' for p in profiles)
        assert all(p[:24] + p[36:] == profiles[0][:24] + profiles[0][36:] for p in profiles)
        reset_icc_identical = profiles[2] == profiles[0]
        # Ensure the shifts derived from the previous neutral apply to this exact pixel grid.
        before = next(c['result'] for c in ref_report['checks'] if c['result'].get('file')=='neutral.png')
        original = (root/config['baseReport']).parent/before['file']
        assert sha256(original.read_bytes()).hexdigest() == before['sha256']
        changed = 0
        with Image.open(original) as previous:
            for top in range(0,h,128):
                strip = (0,top,w,min(top+128,h))
                baseline = np.asarray(neutral.crop(strip))
                assert np.array_equal(baseline, previous.crop(strip))
                assert np.array_equal(baseline, restored.crop(strip))
                changed += int(np.any(baseline != np.asarray(edited.crop(strip)), axis=-1).sum())
        assert changed > 0
        boxes = ref_check['result']['crops']; size = spec['crops']['size']
        sheet = Image.new('RGB', (size*3,(size+24)*len(boxes)+30),'#202020'); draw = ImageDraw.Draw(sheet)
        for index,region in enumerate(boxes):
            patches = (low.crop(region['referenceBox']),neutral.crop(region['box']),edited.crop(region['box']))
            top = index*(size+24)
            for column,(patch,label) in enumerate(zip(patches,['ISO100 reference','ISO6400 neutral','ISO6400 basic denoise 35%'])):
                sheet.paste(patch,(column*size,top+22)); draw.text((column*size+3,top+3),f'{index+1} {label}',fill='white')
            row = {'crop':index+1, 'box':region['box'], 'registered':region['registered']}
            if region['registered']:
                reference_signal, before_signal, after_signal = [signals(p,config['sigma'],config['border']) for p in patches]
                noise, grad = reference_signal
                row['beforeResidual'] = float(np.abs(before_signal[0]-noise).mean())
                row['afterResidual'] = float(np.abs(after_signal[0]-noise).mean())
                mask = np.linalg.norm(grad,axis=-1) >= config['edgeGradientThreshold']
                row['edgePixels'] = int(mask.sum())
                if row['edgePixels']:
                    dot_before = (grad[mask]*before_signal[1][mask]).sum()
                    dot_after = (grad[mask]*after_signal[1][mask]).sum()
                    row['edgeSlopeRetained'] = float(dot_after/dot_before) if dot_before>0 else None
            rows.append(row)
        draw.text((4,sheet.height-22),f"{spec['title']} | {spec['author']} | {spec['license']} | See CREDIT.txt",fill='white')
        sheet.save(run/'basic-comparison.png',icc_profile=neutral.info['icc_profile'])
    return dict(crops=rows,changedPixels=changed,resetChangedPixels=0,resetIccBytesIdentical=reset_icc_identical,resetIccApartFromTimestampIdentical=True)


if __name__=='__main__':
    print(json.dumps(compare(Path(sys.argv[1]),Path(sys.argv[2]))))
