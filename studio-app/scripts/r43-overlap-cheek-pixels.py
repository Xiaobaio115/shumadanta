"""Inspect the actual downloaded PNGs on the unchanged source coordinate system."""
import hashlib
import json
import math
import sys
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

root, run = map(Path, sys.argv[1:3])
def load(path):
    return json.loads(path.read_text(encoding='utf-8-sig'))
plan = load(run / 'protocol.json')
archive = root / plan['archive']
old_png = archive / 'group-full-six-beauty-balanced-before-restart.png'
assert hashlib.sha256(old_png.read_bytes()).hexdigest() == plan['oldPngSha256']

def rgb(path):
    with Image.open(path) as im:
        assert im.size == tuple(plan['size']) and im.mode in ('RGB','RGBA')
        rgba = np.asarray(im.convert('RGBA'))
        assert rgba[:,:,3].min() == 255
        return rgba[:,:,:3].copy()

neutral, beauty, old = [rgb(p) for p in (run/'neutral.png',run/'beauty.png',old_png)]
w,h = plan['size']
def point(recipe):
    skin = recipe['localAdjustments'][plan['targetLayerIndex']]['params']['skinRange']
    return [math.floor(w*skin['sampleX']),math.floor(h*skin['sampleY'])]
new_point = point(load(run/'recipe.json'))
old_point = point(load(archive/'group-full-six-beauty-balanced-saved-recipe.json'))
area = Image.new('L',(w,h)); ImageDraw.Draw(area).polygon(list(map(tuple,plan['visibleCheek'])),fill=255)
radius = min(16,max(1,math.floor(min(w,h)*.005+.5)))
def footprint(pt):
    x,y = pt
    return int(np.count_nonzero(np.asarray(area.crop((x-radius,y-radius,x+radius+1,y+radius+1)))))

def stats(a,b,box):
    x1,y1,x2,y2=box
    delta=np.abs(a[y1:y2,x1:x2].astype(np.int16)-b[y1:y2,x1:x2]);return {'pixels':int(np.any(delta,axis=2).sum()),'maxChannel':int(delta.max())}
boxes={**plan['probes'],'oldSampleAtRim':[old_point[0]-12,old_point[1]-12,old_point[0]+13,old_point[1]+13], 'newSampleOnCheek':[new_point[0]-12,new_point[1]-12,new_point[0]+13,new_point[1]+13]}
probes={name:{'currentVsNeutral':stats(beauty,neutral,box),'currentVsPriorBeauty':stats(beauty,old,box)} for name,box in boxes.items()}
box=(1840,876,2310,1235)
strip=Image.new('RGB',((box[2]-box[0])*3,box[3]-box[1]+24)); dr=ImageDraw.Draw(strip)
for i,(a,label,pt) in enumerate([(neutral,'Neutral',None),(old,'Previous sample',old_point),(beauty,'New sample',new_point)]):
    crop=Image.fromarray(a).crop(box);x=i*crop.width;strip.paste(crop,(x,24));dr.text((x+6,5),label,fill='white');
    if pt:
        cx=x+pt[0]-box[0];cy=24+pt[1]-box[1];dr.rectangle((cx-radius,cy-radius,cx+radius,cy+radius),outline='#ffad36')
strip.save(run/'native-comparison.png')
report={'oldSample':old_point,'newSample':new_point,'patchPixels':(2*radius+1)**2,'insideCheekBefore':footprint(old_point),'insideCheekAfter':footprint(new_point),'probes':probes}
(run/'pixels.json').write_text(json.dumps(report,indent=2),encoding='utf8')
assert report['insideCheekBefore']==0 and report['insideCheekAfter']==report['patchPixels'],report
assert all(probes[k]['currentVsNeutral']['pixels']==0 for k in ('rearGreenLensCore','foregroundBlueLensCore')),probes
assert probes['otherPersonsCheek']['currentVsPriorBeauty']['pixels']==0 and probes['newSampleOnCheek']['currentVsNeutral']['pixels']>0,probes
if sys.argv[3:] == ['manual']:
    manual = rgb(run/'manual.png')
    report = {name:stats(manual,neutral,box) for name,box in boxes.items()}
    report['otherCheekVsAuto'] = stats(manual,beauty,boxes['otherPersonsCheek'])
    (run/'manual-pixels.json').write_text(json.dumps(report,indent=2),encoding='utf8')
    assert all(report[k]['pixels']==0 for k in ('oldSampleAtRim','rearGreenLensCore','foregroundBlueLensCore','otherCheekVsAuto')),report
    assert report['newSampleOnCheek']['pixels']>0,report
print(json.dumps(report))
