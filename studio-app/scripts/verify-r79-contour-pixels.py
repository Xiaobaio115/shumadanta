"""Validate full-size R79 contour gestures against the same portrait's 15-stroke export."""
from pathlib import Path
import hashlib
import json
import sys
import numpy as np
from PIL import Image


def read(p):
    return json.loads(p.read_text(encoding='utf8'))


def checked(root, record):
    p = root / record['file']
    assert hashlib.sha256(p.read_bytes()).hexdigest() == record['sha256'], p
    return p


def strokes(folder):
    layers = read(folder / 'repaired-recipe.json')['localAdjustments']
    return next(a['mask']['strokes'] for a in layers if a['mask']['kind'] == 'ALPHA')


def main(root, run):
    sys.path.insert(0, str(root/'worker'))
    from studio_worker.masks import BrushMask
    spec = read(run/'extension.json')
    report = read(run/'report.json')
    assert read(checked(root, report['extension'])) == spec
    build = read(checked(root,read(root/'verification/R79-EVIDENCE.json')['receipts']['build']))
    assert report['build']['jarSha256'] == build['webJar']['sha256']
    old = checked(root,spec['reference'])
    reference = read(old)
    assert reference['status']=='passed'
    before = Image.open(checked(root,reference['checks'][3]['result']['repairExport']))
    after = Image.open(run/'repaired.png')
    initial = Image.open(run/'baseline.png')
    assert before.mode == after.mode == initial.mode == 'RGBA'
    assert before.size == after.size == initial.size == (4024,6024)
    w,h=after.size
    all_ops=strokes(run)
    assert len(all_ops)==18 and all_ops[:15]==strokes(old.parent)
    assert all(op['mode']=='ERASE' for op in all_ops[15:])
    mask=BrushMask(dict(inverted=False,strokes=all_ops),w,h)
    delta=BrushMask(dict(inverted=False,strokes=all_ops[15:]),w,h)
    l,t,r,b=spec['bounds']
    total=0
    for y in range(0,h,128):
        end=min(h,y+128)
        box=(0,y,w,end)
        prev,final,base=[np.asarray(im.crop(box)) for im in (before,after,initial)]
        assert np.array_equal(prev[:,:,:3],final[:,:,:3]) and np.array_equal(final[:,:,:3],base[:,:,:3])
        a=prev[:,:,3]
        z=final[:,:,3]
        changed=a!=z
        assert (z<=a).all()
        yy,xx=np.nonzero(changed)
        assert ((xx>=l)&(xx<r)&(yy+y>=t)&(yy+y<b)).all()
        support=delta.weights(w,h,y,end,seed=np.ones(a.shape,dtype=np.float32))
        assert not np.any(changed & (support==1))
        expected=np.rint(mask.weights(w,h,y,end,seed=base[:,:,3].astype('f')/255)*255)
        assert np.abs(expected-z).max()<=1
        total+=int(changed.sum())
    assert total>0
    checks={}
    for k,box in spec['checks'].items():
        values=[np.asarray(im.crop(box))[:,:,3] for im in (before,after)]
        checks[k]=dict(nonzero=[int(np.count_nonzero(v)) for v in values],mean=[float(v.mean()) for v in values])
        assert values[0].any() and not values[1].any(), checks
    protected={}
    for k,box in spec['protected'].items():
        a,z=[np.asarray(im.crop(box)) for im in (before,after)]
        assert np.array_equal(a,z),k
        protected[k]=a.shape[0]*a.shape[1]
    result=dict(reference=spec['reference'],framePixels=w*h,strokes=len(all_ops),changedAlpha=total,
                rgbChanged=0,outsideBrushChanged=0,checks=checks,protectedPixels=protected,
                quality=dict(visualAcceptance='REQUIRES_REVIEW',qualityComplete=False,
                             limits='Single source-traced example. Rectangular checks only. No independent evaluation.'))
    out=run/'pixel-report.json'
    if out.exists(): assert read(out)==result
    else: out.write_text(json.dumps(result,indent=2)+'\n',encoding='utf8')
    print(json.dumps(result))


if __name__=='__main__':
    main(*map(Path,sys.argv[1:]))
