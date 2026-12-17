"""Reproduce R64 on unchanged data and compare bounded local matte refinement."""
import hashlib
import json
from pathlib import Path
import sys
import time

import cv2
import numpy as np
from PIL import Image, ImageDraw, PngImagePlugin
import r64_local_matte as prior
from r67_local_matte import refine, halo

cv2.setNumThreads(1)
cv2.ocl.setUseOpenCL(False)
ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT/'verification/r67-hair'
RUN = ROOT/'.run/r63-hair-repair-ui-9a01af88-230b-4f30-99f9-b933b3268b01'
PROTO = RUN/'probe-protocol.json'
PHOTO = RUN/'repaired.png'
OLD = ROOT/'verification/r64-hair/results.json'
CREDIT = ('Cinematic Portrait in Golden Hour, pu.photograph, CC BY-SA 4.0. '
          'Cropped, refined and composited under CC BY-SA 4.0. '
          'https://discuss.pixls.us/t/cinematic-portrait-in-golden-hour/54881 '
          'https://creativecommons.org/licenses/by-sa/4.0/')
sys.path.insert(0, str(ROOT/'worker'))
from studio_worker.imaging import srgb_to_linear, linear_to_srgb


def digest(p):
    return hashlib.sha256(p.read_bytes()).hexdigest()


def save(im, name, photo=False):
    meta = PngImagePlugin.PngInfo()
    if photo:
        meta.add_text('Description', CREDIT)
    im.save(OUT/name, pnginfo=meta)


def sheet(name, labels, rows, photo=False):
    h,w = rows[0][0].shape[:2]
    credit = 22 if photo else 0
    canvas = Image.new('RGB', ((w+4)*len(labels)-4, 23+len(rows)*(h+3)+credit), '#20242a')
    draw = ImageDraw.Draw(canvas)
    for i,label in enumerate(labels):
        draw.text((i*(w+4)+4,4), label, fill='white')
    for j,row in enumerate(rows):
        for i,a in enumerate(row):
            canvas.paste(Image.fromarray(a), (i*(w+4),23+j*(h+3)))
    if photo:
        draw.text((5,canvas.height-19),'Cinematic Portrait in Golden Hour  /  pu.photograph  /  CC BY-SA 4.0  /  cropped and composited',fill='white')
    save(canvas,name,photo)


def tile_test(rgb, old, sel, reference, fn=refine, width=14, tile=128):
    h,w = old.shape
    pad = halo(width)
    checks = []
    for oy,ox in [(0,0),(37,53)]:
        dst = np.empty_like(old)
        count = 0
        for y in range(-oy,h,tile):
            for x in range(-ox,w,tile):
                t,l,b,r = max(0,y),max(0,x),min(y+tile,h),min(x+tile,w)
                i,j = max(0,t-pad),max(0,l-pad)
                box = np.s_[i:b+pad,j:r+pad]
                result = fn(rgb[box],old[box],sel[box],width)
                dst[t:b,l:r] = result[t-i:b-i,l-j:r-j]
                count += 1
        diff = np.abs(dst.astype(int)-reference)
        checks.append(dict(offsetYX=[oy,ox], size=tile, halo=pad, count=count,
                           changed=int(np.count_nonzero(diff)), maxAbs=int(diff.max())))
        if fn is refine:
            assert not diff.any(), checks
    return checks


def evaluate(rgb,old,sel,truth,band,region=None,flyaway=None):
    a = prior.refine(rgb,old,sel)
    b = refine(rgb,old,sel)
    assert np.array_equal(b,refine(rgb,old,sel))
    assert np.array_equal(b[sel==0],old[sel==0])
    data = dict(tiles=tile_test(rgb,old,sel,b),changed=int(np.count_nonzero(b!=old)))
    for name,z in [('input',old),('r64',a),('r67',b)]:
        err = np.abs(z/255-truth)
        bg = band & (truth==0)
        stats = dict(mae=float(err[band].mean()),backgroundMean=float((z[bg]/255).mean()),
                     backgroundAbove26=int(np.count_nonzero(z[bg]>26)))
        if flyaway is not None:
            stats['strandMAE'] = float(err[flyaway].mean())
            stats['strandMean'] = float((z[flyaway]/255).mean())
        if region is not None:
            stats['interferenceMean'] = float(np.mean(z[region]/255))
            stats['interferenceAbove26'] = int(np.count_nonzero(z[region]>26))
        data[name] = stats
    return data,[rgb,np.rint(truth*255).astype('uint8'),old,a,b]


def synthetic(archived):
    results, rows = [], []
    ramp = prior.ramp
    for k,(background,foreground) in enumerate(((12,37),(215,32),(80,165),(26,18),(96,96))):
        rng = np.random.default_rng(20261214+k)
        y,x = np.indices((168,324),dtype=np.float32)
        line = 91+16*np.sin(x*.031)+1.8*np.cos(x*.16)
        truth = ramp(y-line,-1.35,1.35)
        for i in range(8):
            w = (x-20-i*40)/18
            strand = line-7*(1-w*w)*(1+.17*np.sin(i))
            truth = np.maximum(truth,(1-ramp(abs(y-strand),.15,1.45))*(abs(w)<=1))
        old = np.uint8(np.rint(255*ramp(y-89-16*np.sin(x*.031)-4*np.cos(x*.05),-1,1)))
        source = background+(foreground-background)*truth
        rgb = np.uint8(np.clip(np.rint(source[:,:,None]+rng.normal(0,1.5,(*x.shape,3))),0,255))
        sel = np.full_like(old,255)
        data,row = evaluate(rgb,old,sel,truth,np.abs(y-line)<15,flyaway=(y<line-1.35)&(truth>.5))
        assert np.array_equal(refine(rgb,old,sel*0),old)
        for level in (0,255):
            flat = np.full_like(old,level)
            assert np.array_equal(refine(rgb,flat,sel),flat)
        frozen = archived['synthetic'][k]
        assert round(data['input']['mae'],5)==frozen['beforeMAE']
        assert round(data['r64']['mae'],5)==frozen['afterMAE']
        assert np.count_nonzero(row[3]!=old)==frozen['changed']
        data.update(background=background,foreground=foreground,legacyTiles=tile_test(rgb,old,sel,row[3],prior.refine))
        results.append(data)
        rows.append([v[44:124,36:292] for v in row])
    sheet('truth.png',['Source','Truth','Input alpha','R64','R67'],rows)
    return results


def stress():
    # Keep a flat true edge, two narrow flyaways and a separate background line.
    # The last two cases share identical pixels. Only the ground truth differs.
    y,x = np.indices((192,640),dtype=float)
    edge = 103+1.5*np.sin(x/33)
    body = prior.ramp(y-edge,-1.,1.)
    for cx in (188,444):
        u = (x-cx)/13
        body = np.maximum(body,(1-prior.ramp(np.abs(y-edge+4*(1-u*u)),.25,1.35))*(abs(u)<1))
    old = np.uint8(np.rint(255*prior.ramp(y-edge+2.5,-1,1)))
    sel = np.full_like(old,255)
    band = abs(y-edge)<15
    wire = (abs(y-94)<=.5) & (x>=24) & (x<=616)
    bridge = (x>=24)&(x<=26)&(y>=94)&(y<=106)
    rows,results = [],[]
    cases = [('lowContrast',94,88,0),('lowContrastNoise',94,90,0),
             ('accurateMaskNoise',94,90,0),('opposite',94,86,115),
             ('crossColor',94,86,(86,115,65)),('detached',154,42,42),
             ('remoteBridge',154,42,42),('trueLongStrand',154,42,42)]
    for name,bg,fg,tint in cases:
        noise = np.random.default_rng(6714).normal(0, 2.5 if name in ('lowContrastNoise','accurateMaskNoise') else 1.5, (*x.shape,3))
        line = wire | bridge if name in ('remoteBridge','trueLongStrand','opposite','crossColor') else wire
        truth = body.copy()
        src = np.repeat((bg+(fg-bg)*body)[...,None],3,axis=2)
        if tint:
            src[line] = tint
        if name=='trueLongStrand':
            truth[line] = 1
        rgb = np.uint8(np.clip(np.rint(src+noise),0,255))
        region = wire & (x>50) & (x<600)
        initial = np.uint8(np.rint(255*truth)) if name=='accurateMaskNoise' else old
        data,row = evaluate(rgb,initial,sel,truth,band,region if tint else None)
        data.update(name=name,background=bg,foreground=fg,tint=tint)
        data['legacyTiles'] = tile_test(rgb,initial,sel,row[3],prior.refine)
        if name=='remoteBridge':
            for width in (4,32):
                data[f'width{width}'] = tile_test(rgb,old,sel,refine(rgb,old,sel,width),width=width)
        for key in ('input','r64','r67'):
            if name=='trueLongStrand':
                data[key]['strandMean'] = data[key].pop('interferenceMean')
                data[key]['strandAbove26'] = data[key].pop('interferenceAbove26')
        results.append(data)
        rows.append([np.repeat(np.repeat(z[86:113,:128],2,axis=0),2,axis=1) for z in row])
    sheet('stress.png',['Source x2','Truth','Input alpha','R64','R67'],rows)
    return results


def photograph():
    proto = json.loads(PROTO.read_text('utf8'))
    with Image.open(PHOTO) as im:
        assert im.mode == 'RGBA'
        data = np.array(im.crop(proto['cropXYXY']))
    rgb,old = data[:,:,:3],data[:,:,3]
    y,x = np.indices(old.shape,dtype=np.float32)
    ramp = prior.ramp
    sel = np.uint8(np.rint(255*ramp(x,240,290)*(1-ramp(x,610,665))*(1-ramp(y,305,355))))
    data.setflags(write=False)
    for plane in (rgb,old,sel):
        plane.setflags(write=False)
    a,b = prior.refine(rgb,old,sel),refine(rgb,old,sel)
    assert np.array_equal(b,refine(rgb,old,sel))
    lim = proto['limits']
    report = dict(cropXYXY=proto['cropXYXY'],limits=lim,disks=[],
                  tiles=tile_test(rgb,old,sel,b,tile=192),
                  legacyTiles=tile_test(rgb,old,sel,a,prior.refine,tile=192))
    planes = dict(input=old,r64=a,r67=b)
    for group,disks in proto['referenceDisks'].items():
        bg = 'Background' in group
        for cx,cy,r in disks:
            disk = (x-cx)**2+(y-cy)**2<=r*r
            result = dict(group=group,xyr=[cx,cy,r],percentile=95 if bg else 5,
                          selectedPixels=int(np.sum(disk & (sel>0))),
                          changedPixels=int(np.sum(disk & (old!=b))))
            for key,z in planes.items():
                v = float(np.percentile(z[disk],result['percentile']))
                ok = v<=lim['eachBackgroundP95Max'] if bg else v>=lim['eachForegroundP05Min']
                result[key] = dict(value=v,passed=ok)
            report['disks'].append(result)
    assert len(report['disks'])==22
    for key,z in planes.items():
        report[key] = dict(changed=int(np.sum(z!=old)),outside=int(np.sum((z!=old)&(sel==0))),
                           passedDisks=sum(d[key]['passed'] for d in report['disks']))
    assert report['r67']['outside']<=lim['outsideChangedMax'] and report['r67']['passedDisks']==22
    report['selectedDisks'] = sum(d['selectedPixels']>0 for d in report['disks'])
    report['changedDisks'] = sum(d['changedPixels']>0 for d in report['disks'])

    linear = srgb_to_linear(rgb.astype(np.float32)/255)
    def render(z,bg):
        alpha = z[...,None].astype(np.float32)/255
        matte = alpha*linear+(1-alpha)*srgb_to_linear(np.asarray(bg/255,dtype=np.float32))
        return np.rint(255*linear_to_srgb(matte)).clip(0,255).astype('uint8')

    crown = np.s_[145:365,220:665]
    ear = np.s_[485:735,206:456]
    assert np.array_equal(old[ear],b[ear]) and np.array_equal(old[ear],a[ear])
    labels = ['Input','R64','R67']
    sheet('alpha.png',labels,[[z[crown] for z in planes.values()]],True)
    sheet('crown.png',labels,[[render(z,bg)[crown] for z in planes.values()] for bg in (255,128,0)],True)
    sheet('ear.png',['White / unchanged','Gray / unchanged','Black / unchanged'],
          [[render(b,bg)[ear] for bg in (255,128,0)]],True)
    sheet('overview.png',['Source RGB 50%','Input on white 50%','R67 on white 50%'],
          [[cv2.resize(v,None,fx=.5,fy=.5,interpolation=cv2.INTER_AREA) for v in (rgb,render(old,255),render(b,255))]],True)
    return report


def main():
    started = time.perf_counter()
    OUT.mkdir(exist_ok=True)
    files = [PHOTO,PROTO,OLD,Path(prior.__file__),ROOT/'scripts/r64-hair-test.py',
             ROOT/'scripts/r67_local_matte.py',Path(__file__).resolve()]
    hashes = {p.relative_to(ROOT).as_posix():digest(p) for p in files}
    archived = json.loads(OLD.read_text('utf8'))
    assert hashes['scripts/r64_local_matte.py']==archived['algorithmSHA256']
    report = dict(automaticModelChanged=False,productionIntegrated=False,visualAcceptance='pending',
                  attribution=CREDIT,sha256=hashes,sourceMatchesR64=digest(PHOTO)==archived['sourceSHA256'],
                  versions=dict(python=sys.version,numpy=np.__version__,opencv=cv2.__version__),
                  width=14,halo=halo(),synthetic=synthetic(archived),stress=stress(),photo=photograph())
    assert all(digest(ROOT/p)==h for p,h in hashes.items())
    if report['sourceMatchesR64']:
        assert report['photo']['r64']['changed']==archived['changed']
    checks = [v for case in [*report['synthetic'],*report['stress'],report['photo']]
              for key in ('tiles','width4','width32') for v in case.get(key,[])]
    report['tileSummary'] = dict(comparisons=len(checks),tiles=sum(v['count'] for v in checks),
                                 differentPixels=sum(v['changed'] for v in checks),maxAbs=max(v['maxAbs'] for v in checks))
    report['seconds'] = round(time.perf_counter()-started,2)
    (OUT/'results.json').write_text(json.dumps(report,indent=2,allow_nan=False)+'\n',encoding='utf8')
    print(report['tileSummary'],report['photo']['r67'],report['seconds'])


if __name__=='__main__':
    main()
