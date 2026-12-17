"""Compare R78 native exports and the signed eight-gesture reference at native scale."""
import hashlib
import json
from pathlib import Path
import sys
import numpy as np
from PIL import Image


def read(path):
    return json.loads(path.read_text(encoding='utf8'))


def checked(root, receipt):
    path = root / receipt['file']
    assert hashlib.sha256(path.read_bytes()).hexdigest() == receipt['sha256'], path
    return path


def strokes(path):
    recipe = read(path)
    mask = next(layer['mask'] for layer in recipe['localAdjustments'] if layer['mask']['kind'] == 'ALPHA')
    return mask.get('strokes', [])


def main(root, run):
    sys.path.insert(0, str(root / 'worker'))
    from studio_worker.masks import BrushMask
    spec = read(run/'extension.json')
    receipt = read(root/'verification/R78-EVIDENCE.json')['receipts']['hair']
    old_path = checked(root, receipt)
    old = read(old_path)
    assert old['status'] == 'passed' and old['build']['jarSha256'] == read(run/'report.json')['build']['jarSha256']
    before = Image.open(checked(root, old['checks'][3]['result']['repairExport'])).convert('RGBA')
    baseline = Image.open(run/'baseline.png').convert('RGBA')
    after = Image.open(run/'repaired.png').convert('RGBA')
    source = Image.open(root/'verification/r34-edge/original-decoded.png').convert('RGB')
    assert before.size == after.size == source.size == baseline.size == (4024, 6024)
    w,h = before.size
    gestures = strokes(run/'repaired-recipe.json')
    assert gestures[:8] == strokes(old_path.parent/'repaired-recipe.json') and len(gestures)==8+len(spec['extra'])
    recipe = read(run/'repaired-recipe.json')
    initial = read(run/'baseline-recipe.json')
    for i,layer in enumerate(recipe['localAdjustments']):
        if layer['mask']['kind']=='ALPHA':
            layer['mask'] = initial['localAdjustments'][i]['mask']
    assert recipe == initial
    brush = BrushMask({'inverted':False,'strokes':gestures},w,h)
    extension = BrushMask({'inverted':False,'strokes':gestures[8:]},w,h)
    counts = dict(collar=0,crown=0,other=0,protectedShoulder=0,sourceRgbChanged=0,outsideBrush=0,oracleBeyondOne=0)
    x = np.arange(w)[None,:]+.5
    shoulder_y = np.interp(x,*np.array(spec['shoulderEdge']).T)
    for top in range(0,h,128):
        bottom = min(h,top+128)
        y = np.arange(top,bottom)[:,None]+.5
        def inside(box):
            l,t,r,b = box
            return (x>=l)&(x<r)&(y>=t)&(y<b)
        rect = (0,top,w,bottom)
        a,b,c = (np.asarray(im.crop(rect)) for im in (before,after,baseline))
        rgb = np.asarray(source.crop(rect))
        counts['sourceRgbChanged'] += int(np.count_nonzero(np.any((b[:,:,:3]!=rgb)|(c[:,:,:3]!=rgb),axis=2)))
        changed = np.any(a!=b,axis=2)
        collar,crown = inside(spec['collarBox']),inside(spec['crownBox'])
        counts['collar'] += int((changed & collar).sum())
        counts['crown'] += int((changed & crown).sum())
        counts['other'] += int((changed & ~(collar|crown)).sum())
        counts['protectedShoulder'] += int((changed & collar & (y>=shoulder_y)).sum())
        expected = np.rint(brush.weights(w,h,top,bottom,seed=c[:,:,3].astype(np.float32)/255)*255)
        counts['oracleBeyondOne'] += int(np.count_nonzero(np.abs(expected-b[:,:,3])>1))
        if changed.any():
            # Geometric support independent of opacity, falloff and seed values.
            support = np.zeros(changed.shape,dtype=bool)
            for _,radius,_,_,bounds,segments in extension.strokes:
                l,t,r,d = bounds
                t,d = max(t,top),min(d,bottom)
                if t>=d: continue
                for (ax,ay),(bx,by) in segments:
                    u,v=x[:,l:r]-ax,y[t-top:d-top]-ay
                    dx,dy=bx-ax,by-ay
                    k=np.clip((u*dx+v*dy)/max(dx*dx+dy*dy,1e-16),0,1)
                    support[t-top:d-top,l:r] |= (u-k*dx)**2+(v-k*dy)**2 <= radius**2
            counts['outsideBrush'] += int((changed & ~support).sum())
    assert counts['collar'] and counts['crown'] and not any(v for k,v in counts.items() if k not in ('collar','crown')), counts
    protocol = read(run/'probe-protocol.json')
    assert protocol == read(old_path.parent/'probe-protocol.json')
    disks = []
    x0,y0 = protocol['cropXYXY'][:2]
    for group,points in protocol['referenceDisks'].items():
        for x,y,r in points:
            rect=(x0+x-r,y0+y-r,x0+x+r+1,y0+y+r+1)
            yy,xx=np.ogrid[-r:r+1,-r:r+1]
            a,b = (np.asarray(im.crop(rect))[:,:,3][xx*xx+yy*yy<=r*r] for im in (before,after))
            bg='Background' in group
            value=float(np.percentile(b,95 if bg else 5))
            limits=protocol['limits']
            assert np.array_equal(a,b) and (value<=limits['eachBackgroundP95Max'] if bg else value>=limits['eachForegroundP05Min']), (group,x,y,value)
            disks.append(dict(group=group,center=[x,y],value=value))
    assert len(disks)==22
    clear = [np.asarray(im.crop(spec['clearBox']))[:,:,3] for im in (before,after)]
    assert clear[0].any() and not clear[1].any()
    result=dict(reference=receipt,framePixels=w*h,strokes=len(gestures),changes=counts,
                clearBox=spec['clearBox'],testedPixels=clear[0].size,nonzeroAlpha=[int(np.count_nonzero(a)) for a in clear],
                quality=dict(unchangedDisks=disks,visualAcceptance='REQUIRES_REVIEW',qualityComplete=False,
                             limits='One source-traced example with no alpha ground truth. No independent evaluation.'))
    (run/'pixel-report.json').write_text(json.dumps(result,indent=2)+'\n',encoding='utf8')
    print(json.dumps(result))


if __name__ == '__main__':
    main(*map(Path,sys.argv[1:]))