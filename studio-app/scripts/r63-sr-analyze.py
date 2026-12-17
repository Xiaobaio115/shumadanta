"""Compare frozen six ROIs at native resolution. No model execution."""
import runpy
from pathlib import Path
from statistics import mean
import sys

sys.dont_write_bytecode = True
bench = runpy.run_path(str(Path(__file__).with_name('r63-sr-experiment.py')))
ROOT, OUT, PROTOCOL, MIB, read, write, sha, digest, np, cv2 = (
    bench[k] for k in ('ROOT','OUT','PROTOCOL','MIB','read','write','sha','digest','np','cv2'))
from PIL import Image, ImageDraw, ImageFont


def luma(im):
    return np.asarray(im, np.float64) @ np.array([.299, .587, .114])


def rms(a):
    return float(np.sqrt(np.mean(a*a)))


def cosine(a, b):
    return float(np.mean(a*b)/(rms(a)*rms(b)))


def features(y):
    # Level-set turning of smoothed luma, downweight flat zones. Descriptive only.
    sm = cv2.GaussianBlur(y, (7,7), .85)
    gy, gx = np.gradient(sm)
    xy, xx = np.gradient(gx)
    yy, _ = np.gradient(gy)
    g2 = gx*gx + gy*gy
    core = np.s_[5:-5,5:-5]
    tangent = (gy*gy*xx - 2*gx*gy*xy + gx*gx*yy) / (g2+1e-12)
    turning = np.abs(tangent) / np.sqrt(g2+1.)
    grad = np.stack([gy[core],gx[core]])
    tv = (np.abs(np.diff(y,axis=0)).mean() + np.abs(np.diff(y,axis=1)).mean())/2
    fine = (y - cv2.GaussianBlur(y, (9,9), 1.2))[core]
    desc = dict(variation=float(tv), turnProxy=float(turning[core].mean()),
                gradientRms=rms(grad), fineRms=rms(fine))
    return desc, grad, fine


def roi_metrics(images):
    b, m, c = map(luma, images)
    base, single, d4 = map(features, (b,m,c))
    changes = {k: 100*(d4[0][k]/val-1) for k,val in single[0].items()}
    data = dict(bicubic=base[0], single=single[0], d4=d4[0], deltaPctVsSingle=changes,
                gradientCosine=cosine(single[1], d4[1]), fineCosine=cosine(single[2], d4[2]),
                rmsSingleMinusB=rms(m-b), rmsD4MinusB=rms(c-b), rmsD4MinusSingle=rms(c-m),
                residualCosine=cosine(m-b,c-b), residualRatio=rms(c-b)/rms(m-b),
                residualDifferenceRatio=rms(c-m)/rms(m-b))
    return data


def sheet(path, images, title, icc):
    labels = ['Bicubic', 'R61   /   FSRCNN 2x', 'R63   /   D4 trimmed mean']
    w, h = images[0].size
    assert (w,h) == (384,384)
    canvas = Image.new('RGB', (3*w+16,h+44), '#14191f')
    d = ImageDraw.Draw(canvas)
    for j, (image, label) in enumerate(zip(images, labels)):
        x = (w+8)*j
        canvas.paste(image, (x,44))
        d.text((x+8, 13), label, fill='#a3ebd6' if j == 2 else '#f4f6f8',font=ImageFont.load_default(size=16))
        d.text((x+w-9, 15), title, fill='#b9c2ca', anchor='rt',font=ImageFont.load_default(size=13))
    canvas.save(path,icc_profile=icc)
    with Image.open(path) as check:
        for j, img in enumerate(images):
            x = (w+8)*j
            assert check.crop((x,44,x+w,44+h)).tobytes() == img.tobytes()
    return dict(path=path.name, sha256=digest(path), nativePixelsVerified=True)


def full(model, d4, bic):
    m, c, b = map(np.asarray, (model,d4,bic))
    delta = np.abs(c.astype(np.int16)-m)
    counts = dict(changedFraction=float((delta.max(axis=2)>0).mean()),
                  maxRgbDelta=int(delta.max()), meanAbsRgbDelta=float(delta.mean()))
    for value, label in [(0,'Black'),(255,'White')]:
        old = (m == value).all(axis=2)
        new = (c == value).all(axis=2)
        counts[label] = dict(single=int(old.sum()), d4=int(new.sum()), addedVsSingle=int((new & ~old).sum()),
                             addedVsBoth=int((new & ~old & ~(b==value).all(axis=2)).sum()))
    return counts


def analyze(s):
    sid = s['id']
    cost = {}
    for arm in ('single','d4'):
        records = [read(OUT / f'{sid}-{arm}-{i}.json') for i in (1,2)]
        for i, rec in enumerate(records,1):
            assert (rec['sample'],rec['arm'],rec['repeat']) == (sid, arm, i)
            assert rec['protocol'] == digest(PROTOCOL) and rec['threads'] == len(rec['affinity']) == 2
        assert records[0]['pixelSha256'] == records[1]['pixelSha256']
        cost[arm] = dict(wallSec=[r['wallSec'] for r in records], meanSec=mean(r['wallSec'] for r in records),
                         meanCpuSec=mean(r['cpuSec'] for r in records), forwardsPerRun=records[0]['forwards'],
                         peakMiB=max(r['osPeakBytes'] for r in records)/MIB,
                         peakThroughOperatorMiB=max(r['osPeakAtOperatorReturn'] for r in records)/MIB,
                         rawRGB=records[0]['pixelSha256'], deterministic=True)
    cost['meanWallRatio'] = cost['d4']['meanSec']/cost['single']['meanSec']
    cost['meanCpuRatio'] = cost['d4']['meanCpuSec']/cost['single']['meanCpuSec']
    print(sid,cost)
    path = OUT / (sid+'-d4.png')
    assert digest(path) == records[0]['fileSha256']
    rows = []
    with Image.open(ROOT / s['modelOutput']['path']) as m, Image.open(path) as c, Image.open(ROOT / s['bicubic']['path']) as b:
        assert m.mode == b.mode == c.mode == 'RGB' and m.size == c.size == b.size
        assert cost['single']['rawRGB'] == sha(m.tobytes()) == s['modelOutput']['pixelsSha256']
        assert cost['d4']['rawRGB'] == sha(c.tobytes()) and sha(b.tobytes()) == s['bicubic']['pixelsSha256']
        icc = c.info['icc_profile']
        assert icc == m.info['icc_profile'] == b.info['icc_profile']
        frame = full(m,c,b)
        print(frame)
        for r in s['rois']:
            name = r['name']
            imgs = [im.crop(r['outputBox']) for im in (b,m,c)]
            comp = sheet(OUT / f'{sid}-{name}.png', imgs, name, icc)
            data = roi_metrics(imgs)
            print(name, {k:round(v,4) for k,v in {**data['deltaPctVsSingle'], **{k:v for k,v in data.items() if type(v)==float}}.items()})
            rows.append(dict(**r,metrics=data,comparison=comp))
    return dict(sample=sid,output=path.name,sha256=digest(path),iccSha256=sha(icc),cost=cost,
                singleMatchesR61=True,fullFrame=frame,rois=rows)


if __name__ == '__main__':
    if not __debug__:
        raise RuntimeError('Run without -O')
    cv2.setNumThreads(2)
    p = bench['verify']()
    bench['check_geometry']()
    results = [analyze(s) for s in p['sources']]
    write(OUT / 'report.json', dict(protocol=digest(PROTOCOL), geometryRoundTrip=True,
          candidate=p['candidate'], modelForwards=sum(2*r['cost'][k]['forwardsPerRun'] for r in results for k in ('single','d4')),
          metricNotes='Y=.299R+.587G+.114B. Variation per R61. Gradient after sigma=.85 Gaussian, turnProxy=mean(abs(tangent second derivative)/sqrt(gradient norm squared+1)). Fine=Y-Gaussian sigma=1.2. Exclude 5px perimeter for derivative/fine metrics. Cosines are uncentered. Proxies do not count arcs or recover ground truth.',
          results=results))
    bench['verify']()
