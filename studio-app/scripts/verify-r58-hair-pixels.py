"""R58: inspect real native exports; quality probes never determine process success."""
import hashlib
import json
import sys
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw


def main(root, run):
    sys.path.insert(0, str(root / 'worker'))
    from studio_worker.masks import BrushMask
    from studio_worker.imaging import srgb_to_linear, linear_to_srgb
    source = Image.open(root / 'verification/r34-edge/original-decoded.png').convert('RGB')
    baseline = Image.open(run / 'baseline.png').convert('RGBA')
    repaired = Image.open(run / 'repaired.png').convert('RGBA')
    assert baseline.size == repaired.size == source.size == (4024, 6024)
    w, h = source.size
    recipe = json.loads((run / 'repaired-recipe.json').read_text(encoding='utf8'))
    initial = json.loads((run / 'baseline-recipe.json').read_text(encoding='utf8'))
    mask = next(l['mask'] for l in recipe['localAdjustments'] if l['mask']['kind'] == 'ALPHA')
    assert mask['version'] in (2, 3, 4) and not mask['inverted'] and mask['feather'] == 0
    assert mask.get('offsetX', 0) == mask.get('offsetY', 0) == mask.get('rotation', 0) == 0
    assert mask.get('scale', 1) == 1
    delta_recipe = json.loads(json.dumps(recipe))
    index = next(i for i,l in enumerate(recipe['localAdjustments']) if l['mask']['kind'] == 'ALPHA')
    delta_recipe['localAdjustments'][index]['mask'] = initial['localAdjustments'][index]['mask']
    assert delta_recipe == initial, 'Only the chosen model mask may change'
    brush = BrushMask({'inverted': False, 'strokes': mask['strokes']}, w, h)
    totals = dict(changedRgbaPixels=0, changedAlphaPixels=0, rgbChangedPixels=0,
                  outsideBrushChangedPixels=0, baselineSourceRgbChanged=0,
                  repairedSourceRgbChanged=0, alphaOracleComponentsBeyondOne=0, outsideRepairRegionChangedPixels=0, shoulderChangedPixels=0)
    plan = json.loads((run/'stroke-plan.json').read_text(encoding='utf8'))
    rx0, ry0, rx1, ry1 = plan['repairRegionXYXY']
    for top in range(0, h, 128):
        bottom = min(h, top+128)
        a = np.asarray(baseline.crop((0,top,w,bottom)))
        b = np.asarray(repaired.crop((0,top,w,bottom)))
        s = np.asarray(source.crop((0,top,w,bottom)))
        changed = np.any(a != b, axis=-1)
        in_region = ((np.arange(w)[None,:] >= rx0) & (np.arange(w)[None,:] < rx1)
                     & (np.arange(top,bottom)[:,None] >= ry0) & (np.arange(top,bottom)[:,None] < ry1))
        totals['outsideRepairRegionChangedPixels'] += int(np.count_nonzero(changed & ~in_region))
        support = np.zeros(changed.shape, dtype=bool)
        # Independent geometric support, evaluated at pixel centres.
        for stroke in mask['strokes']:
            radius = stroke['radius'] * min(w, h)
            pts = [(x*w,y*h) for x,y in stroke['points']]
            for (ax,ay),(bx,by) in zip(pts, pts[1:] or pts):
                x0,x1 = max(0,int(np.floor(min(ax,bx)-radius))),min(w,int(np.ceil(max(ax,bx)+radius)))
                y0,y1 = max(top,int(np.floor(min(ay,by)-radius))),min(bottom,int(np.ceil(max(ay,by)+radius)))
                if x1<=x0 or y1<=y0: continue
                x = np.arange(x0,x1)[None,:]+.5-ax
                y = np.arange(y0,y1)[:,None]+.5-ay
                dx,dy = bx-ax,by-ay
                t = np.clip((x*dx+y*dy)/max(dx*dx+dy*dy,1e-16),0,1)
                support[y0-top:y1-top,x0:x1] |= ((x-t*dx)**2+(y-t*dy)**2 <= radius*radius)
        predicted = np.rint(brush.weights(w,h,top,bottom,seed=a[:,:,3].astype(np.float32)/255)*255)
        totals['changedRgbaPixels'] += int(changed.sum())
        totals['changedAlphaPixels'] += int(np.count_nonzero(a[:,:,3] != b[:,:,3]))
        totals['rgbChangedPixels'] += int(np.count_nonzero(np.any(a[:,:,:3]!=b[:,:,:3],axis=-1)))
        totals['outsideBrushChangedPixels'] += int(np.count_nonzero(changed & ~support))
        totals['baselineSourceRgbChanged'] += int(np.count_nonzero(np.any(a[:,:,:3]!=s,axis=-1)))
        totals['repairedSourceRgbChanged'] += int(np.count_nonzero(np.any(b[:,:,:3]!=s,axis=-1)))
        totals['alphaOracleComponentsBeyondOne'] += int(np.count_nonzero(np.abs(predicted-b[:,:,3])>1))
    assert totals['changedAlphaPixels']>0
    for key in ('rgbChangedPixels','outsideBrushChangedPixels','baselineSourceRgbChanged','repairedSourceRgbChanged','alphaOracleComponentsBeyondOne','outsideRepairRegionChangedPixels'):
        assert totals[key] == 0, (key,totals[key])
    protocol = json.loads((run/'probe-protocol.json').read_text(encoding='utf8'))
    crop = protocol['cropXYXY']
    planes = [np.asarray(i.getchannel('A').crop(crop)) for i in (baseline,repaired)]
    yy,xx = np.ogrid[:planes[0].shape[0],:planes[0].shape[1]]
    probes = {}
    disk_results = []
    for name,disks in protocol['referenceDisks'].items():
        use = np.zeros(planes[0].shape,dtype=bool)
        for x,y,r in disks: use |= (xx-x)**2+(yy-y)**2<=r*r
        background = 'Background' in name
        percentile = 95 if background else 5
        limit = protocol['limits']['eachBackgroundP95Max' if background else 'eachForegroundP05Min']
        for x,y,r in disks:
            disk = (xx-x)**2+(yy-y)**2 <= r*r
            old,new = [float(np.percentile(a[disk],percentile)) for a in planes]
            disk_results.append(dict(group=name,center=[x,y],radius=r,percentile=percentile,
                                     before=old,after=new,limit=limit,passed=new<=limit if background else new>=limit))
        before,after = [float(np.percentile(a[use],percentile)) for a in planes]
        passed = after <= protocol['limits']['eachBackgroundP95Max'] if background else after >= protocol['limits']['eachForegroundP05Min']
        probes[name] = dict(pixels=int(use.sum()),percentile=percentile,before=before,after=after,passed=bool(passed))
    def composite(image, value):
        a = np.asarray(image).astype(np.float32)/255
        alpha = a[:,:,3:4]
        bg = srgb_to_linear(np.asarray(value/255,dtype=np.float32))
        out = np.rint(linear_to_srgb(srgb_to_linear(a[:,:,:3])*alpha+bg*(1-alpha))*255).clip(0,255).astype('uint8')
        return Image.fromarray(out)
    regions = dict(crown=(1598,2238,2003,2485),ear=(1607,2572,1819,2820),
                   head=(1470,2180,2070,2830),shoulder=(1350,2810,2190,3270),legs=(1170,4070,2410,5350))
    for name,box in regions.items():
        src=source.crop(box);before=baseline.crop(box);after=repaired.crop(box)
        if name in ('shoulder','legs'):
            # Contexts outside the intended correction, unchanged coverage is checked globally.
            assert np.array_equal(np.asarray(before),np.asarray(after)), name+' must remain unchanged'
            if name=='shoulder':
                totals['shoulderChangedPixels'] = int(np.count_nonzero(np.any(np.asarray(before)!=np.asarray(after),axis=-1)))
        tw,th=src.size
        for value in (255,128,0):
            sheet=Image.new('RGB',(tw*3,th+24),'#252525');draw=ImageDraw.Draw(sheet)
            for col,(label,image) in enumerate((('Source',src),('Model',composite(before,value)),('Manual',composite(after,value)))):
                draw.text((col*tw+5,5),f'{label} | {value}',fill='white');sheet.paste(image,(col*tw,24))
            sheet.save(run/f'{name}-{value}.png')
    for value in (255,128,0):
        # Downsample for context only, never used for native quality metrics.
        thumb=[]
        for image in (source,composite(baseline,value),composite(repaired,value)):
            image=image.copy();image.thumbnail((670,1004),Image.Resampling.LANCZOS);thumb.append(image)
        sheet=Image.new('RGB',(2010,1028),'#252525');draw=ImageDraw.Draw(sheet)
        for col,(label,image) in enumerate(zip(('Source','Model','Manual'),thumb)):
            draw.text((col*670+5,5),f'{label} | {value} | context only',fill='white');sheet.paste(image,(col*670,24))
        sheet.save(run/f'full-{value}.png')
    result=dict(size=[w,h],framePixels=w*h,strokes=len(mask['strokes']),**totals,
                quality=dict(probes=probes,disks=disk_results,allDisksPassed=all(d['passed'] for d in disk_results),allProbeGroupsPassed=all(p['passed'] for p in probes.values()),
                    visualAcceptance='REQUIRES_REVIEW',hairQualityAccepted=False,
                    limits='Source-traced manual repair of one real portrait; no full alpha ground truth or fine-hair acceptance.'),
                files=[dict(file=p.name,sha256=hashlib.sha256(p.read_bytes()).hexdigest()) for p in sorted(run.glob('*.png'))])
    (run/'pixel-report.json').write_text(json.dumps(result,indent=2)+'\n',encoding='utf8')
    print(json.dumps(result))

if __name__ == '__main__':
    main(*map(Path,sys.argv[1:]))
