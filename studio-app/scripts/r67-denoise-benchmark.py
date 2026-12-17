"""R67 offline feasibility. Only benchmark* outputs. No service or full-resolution render."""
import os
os.environ['OPENBLAS_NUM_THREADS'] = '1'
import gc
import hashlib
import json
import runpy
import subprocess
import sys
from pathlib import Path
from time import perf_counter as clock

import numpy as np
import psutil
import PIL
from PIL import Image, ImageDraw

S = Path(__file__).resolve().parent
ROOT = S.parent
W = ROOT/'worker'
OUT = ROOT/'verification/r67-denoise'
CPU = S/'r67-denoise-cpu.py'
PROTOCOL = ROOT/'verification/r61-denoise/protocol.json'
sys.path.insert(0, str(W))
from studio_worker import creative, imaging
assert Path(creative.__file__).resolve() == W/'studio_worker/creative.py'
assert creative.TILE == 256
P = psutil.Process()
MIB = 1024**2
AMOUNT = .35


def digest(path):
    with path.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()


def load_candidate():
    alg = runpy.run_path(str(CPU))
    cv = alg['cv2']
    cv.setNumThreads(1)
    cv.ocl.setUseOpenCL(False)
    assert alg['HALO'] == 11
    return alg['denoise']


def mem():
    info = P.memory_info()
    return {k: getattr(info, k)/MIB for k in ('rss', 'peak_wset', 'private', 'peak_pagefile')}


def block(im, box, fn, offset=(0, 0), halo=11):
    x, y, r, b = box
    i, j = max(0, x-halo), max(0, y-halo)
    patch = im.crop((i, j, min(r+halo, im.width), min(b+halo, im.height)))
    arr = fn(np.asarray(patch), AMOUNT, origin=(offset[1]+j, offset[0]+i))
    return Image.fromarray(arr[y-j:b-j, x-i:r-i])


def render(im, fn):
    if fn is None:
        return creative.apply_detail(im, {'denoise': AMOUNT})
    out = im.copy()
    for box in creative.tiles(*im.size):
        out.paste(block(im, box, fn), box[:2])
    return out


def child(mode, width, height):
    im = Image.frombytes('RGB', (width, height), sys.stdin.buffer.read())
    gc.collect()
    base = mem()
    start = clock()
    fn = load_candidate() if mode == 'r67' else None
    load_ms = (clock()-start)*1000
    ready = mem()
    times = []
    hashes = []
    for _ in range(2):
        start = clock()
        out = render(im, fn)
        times.append(clock()-start)
        peak = mem()
        hashes.append(hashlib.sha256(out.tobytes()).hexdigest())
        del out
    assert hashes[0] == hashes[1]
    print(json.dumps(dict(seconds=times, meanSeconds=sum(times)/2, additionalLoadMs=load_ms,
                          beforeLoadMiB=base, readyMiB=ready, afterFilterMiB=peak,
                          peakOverBaseMiB=peak['peak_wset']-base['rss'], sha256=hashes[0])))


def measure(im):
    row = dict(size=im.size, tileCount=len(list(creative.tiles(*im.size))))
    for mode in ('worker', 'r67'):
        cmd = [sys.executable, '-B', '-X', 'utf8', str(Path(__file__).resolve()), mode, *map(str, im.size)]
        result = subprocess.run(cmd, input=im.tobytes(), stdout=subprocess.PIPE, check=True,
                                creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0), timeout=90)
        row[mode] = json.loads(result.stdout)
        print(im.size, mode, row[mode]['seconds'], row[mode]['peakOverBaseMiB'], flush=True)
    row['ratio'] = row['r67']['meanSeconds']/row['worker']['meanSeconds']
    return row


def area(w, h, halo):
    boxes = list(creative.tiles(w, h))
    pixels = sum((min(w, r+halo)-max(0, l-halo))*(min(h, b+halo)-max(0, t-halo)) for l,t,r,b in boxes)
    return len(boxes), pixels


def estimate(w, h, measurements):
    row = dict(size=[w, h], tiles=area(w, h, 0)[0], twoPILBuffersMiB=w*h*8/MIB)
    for method, halo in [('worker', 1), ('r67', 11)]:
        pixels = area(w, h, halo)[1]
        projected = [s*pixels/area(*v['size'], halo)[1] for v in measurements.values() for s in v[method]['seconds']]
        # Includes lazy load and scratch. Remove the measured destination before scaling both PIL images.
        extra = max(v[method]['peakOverBaseMiB']-4*np.prod(v['size'])/MIB for v in measurements.values())
        row[method] = dict(expandedPixels=pixels, seconds=float(np.median(projected)),
                           calibrationRangeSeconds=[min(projected), max(projected)],
                           buffersPlusOverheadMiB=float(row['twoPILBuffersMiB']+extra))
    return row


def errors(a, b, band):
    d = np.max(np.abs(a.astype(int)-b), axis=-1)
    return dict(changed=int((d!=0).sum()), maxAbs=int(d.max()), seamChanged=int((d[band]!=0).sum()),
                seamMaxAbs=int(d[band].max()))


def fidelity(a, b):
    diff = b.astype(float)-a
    change = diff @ [.2126, .7152, .0722]
    return dict(lumaChangeRms=float(np.mean(change**2)**.5),
                maxChannelSpread=int(np.ptp(diff, axis=2).max()),
                unequalChannelPixels=int(np.count_nonzero(np.ptp(diff, axis=2))))


def seam(im, x, y, fn):
    # Crop 256x256 at a native grid intersection. Compare against a single
    # 278x278 reference with real context. Test both sides of both seams.
    assert x%256 == y%256 == 0
    n, pad = 128, 11
    d = n+pad
    off = (x-d, y-d)
    ctx = im.crop((*off, x+d, y+d))
    src = np.asarray(ctx)[pad:-pad, pad:-pad]
    ref = fn(np.asarray(ctx), AMOUNT, origin=off[::-1])[pad:-pad, pad:-pad]
    worker = np.asarray(render(ctx, None))[pad:-pad, pad:-pad]
    # Four full 256px tiles at the actual global grid intersection. Keep only
    # the central 256x256 to exclude outer edges even in the no-halo control.
    full = im.crop((x-256,y-256,x+256,y+256))
    current = np.asarray(render(full, None))[n:-n,n:-n]
    stitched, bare = (Image.new('RGB', full.size) for _ in range(2))
    for box in creative.tiles(*full.size):
        left, top, right, bottom = box
        native = (left+x-256, top+y-256, right+x-256, bottom+y-256)
        stitched.paste(block(im, native, fn), box[:2])
        bare.paste(block(im, native, fn, halo=0), box[:2])
    stitched = stitched.crop((n,n,3*n,3*n))
    bare = bare.crop((n,n,3*n,3*n))
    yy, xx = np.indices((2*n, 2*n))
    band = (np.abs(xx+.5-n)<11) | (np.abs(yy+.5-n)<11)
    tiled = np.asarray(stitched)
    checks = dict(centerXY=[x, y], seamPixels=int(band.sum()), worker=errors(worker,np.asarray(current),band),
                  r67=errors(ref,tiled,band), noHalo=errors(ref,np.asarray(bare),band),
                  workerChange=fidelity(src,worker), r67Change=fidelity(src,tiled))
    assert not checks['worker']['changed'] and not checks['r67']['changed']
    def err(v):
        return np.clip(128+24*(np.asarray(v).astype(int)-ref),0,255).astype('uint8')
    return checks, [src,worker,tiled,err(stitched),err(bare)]


def main():
    start = clock()
    archived = json.loads((OUT/'results.json').read_text('utf8'))
    samples = {s['id']: s for s in json.loads(PROTOCOL.read_text('utf-8-sig'))['samples']}
    singer, canon = samples['singer'], samples['canon-pair-6400']
    jpeg = ROOT/singer['provenance']['localPath']
    with Image.open(jpeg) as original:
        exif = original.getexif()
        assert exif.get(272).strip() == 'NIKON D800' and exif.get_ifd(34665)[34855] == 3200
    assert canon['provenance']['iso'] == 6400
    inputs = [Path(__file__).resolve(), CPU, S/'r65-denoise-cpu.py', PROTOCOL, jpeg, OUT/'results.json',
              W/'requirements.txt', W/'requirements-face.txt']
    inputs += [W/'studio_worker'/f'{n}.py' for n in ('creative','imaging','rendering','creative_validation','config')]
    inputs += [ROOT/s['neutral'] for s in (singer,canon)]
    hashes = {str(p.relative_to(ROOT)): digest(p) for p in inputs}
    for p in (CPU,S/'r65-denoise-cpu.py',PROTOCOL):
        assert hashes[str(p.relative_to(ROOT))] == archived['hashes'][str(p.relative_to(ROOT))]
    assert hashes[str(jpeg.relative_to(ROOT))] == singer['provenance']['sha256']
    for s in (singer,canon):
        assert hashes[str(Path(s['neutral']))] == s['neutralSha256']
    report = dict(productionIntegrated=False, qualityAccepted=False, amount=AMOUNT, tile=256, halo=11,
                  hashes=hashes, python=sys.version, numpy=np.__version__, pillow=PIL.__version__,
                  cpu=os.getenv('PROCESSOR_IDENTIFIER'), logicalCpus=psutil.cpu_count(),
                  ramMiB=psutil.virtual_memory().total/MIB, measured={}, seams={})
    fn = load_candidate()
    report['cv2'] = sys.modules['cv2'].__version__
    canvas = Image.new('RGB',(5*262,4*284),'#1d2026')
    draw = ImageDraw.Draw(canvas)
    regions = [('skin',3840,1536),('fabric',3072,3328),('dark hair',3328,1536),('Canon ISO 6400',2816,1792)]
    with Image.open(ROOT/singer['neutral']) as im, Image.open(ROOT/canon['neutral']) as hi:
        preview = imaging.resized(im,1600)
        report['measured']['native1MP'] = measure(im.crop((3072,1024,4096,2048)))
        report['measured']['fast1600'] = measure(preview)
        report['measured']['canon1MP'] = measure(hi.crop((2304,1280,3328,2304)))
        loc = im.resize((759,507))
        ld = ImageDraw.Draw(loc)
        for row,(name,x,y) in enumerate(regions):
            data, panels = seam(im if row<3 else hi, x, y, fn)
            report['seams'][name] = data
            print(name, data['r67'], data['noHalo'],flush=True)
            if row<3:
                ld.rectangle((x//8-16,y//8-16,x//8+16,y//8+16),outline='cyan',width=2)
                ld.text((x//8-16,y//8+17),name,fill='white',stroke_width=1,stroke_fill='black')
            for col,(arr, label) in enumerate(zip(panels,(name,'Worker .35','R67 .35','R67 seam error x24','No halo error x24'))):
                u,v = col*262,row*284
                canvas.paste(Image.fromarray(arr),(u,v+24))
                draw.text((u+4,v+4),label,fill='white')
        loc.save(OUT/'benchmark-locations.png')
        canvas.save(OUT/'benchmark-seams.png')
    report['estimates'] = [estimate(w,h,report['measured']) for w,h in [(4000,3000),(6000,4000)]]
    for k, v in hashes.items():
        assert digest(ROOT/k) == v, k
    report['wallSeconds'] = clock()-start
    report['images'] = {p.name:digest(p) for p in (OUT/'benchmark-locations.png',OUT/'benchmark-seams.png')}
    (OUT/'benchmark.json').write_text(json.dumps(report,indent=2,allow_nan=False)+'\n',encoding='utf8')
    print(report['estimates'], report['wallSeconds'])


if __name__ == '__main__':
    if len(sys.argv)==4:
        child(sys.argv[1],int(sys.argv[2]),int(sys.argv[3]))
    else:
        main()
