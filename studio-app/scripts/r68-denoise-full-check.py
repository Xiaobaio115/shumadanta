"""Full-size cancellation, retry and 1:1 preview against the measured export."""
import hashlib
import json
from pathlib import Path
import threading
from time import perf_counter

import numpy as np
from PIL import Image
from r68_denoise import HALO, Preview, denoise

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / 'verification/r68-denoise'


def digest(path):
    with path.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()


def main():
    benchmark = OUT / 'benchmark.json'
    bench = json.loads(benchmark.read_text('utf8'))
    protocol = json.loads((OUT.parent / 'r61-denoise/protocol.json').read_text('utf-8-sig'))
    path = ROOT / next(s['neutral'] for s in protocol['samples'] if s['id'] == 'singer')
    files = [benchmark, Path(__file__).resolve(), path, ROOT/'scripts/r68_denoise.py', OUT/'r68.dll']
    hashes = {p.relative_to(ROOT).as_posix(): digest(p) for p in files}
    for p in files[2:]:
        key = p.relative_to(ROOT).as_posix()
        assert hashes[key] == bench['sha256'][key]
    with Image.open(path) as im:
        a = np.asarray(im)
    original = hashlib.sha256(a).hexdigest()
    rows = []
    for delay in (.01, .05, .16, .45, 1.50):
        cancel = threading.Event()
        requested = []
        def stop():
            requested.append(perf_counter())
            cancel.set()
        timer = threading.Timer(delay, stop)
        start = perf_counter()
        timer.start()
        try:
            denoise(a, workers=6, cancel=cancel)
        except InterruptedError:
            end = perf_counter()
            rows.append(dict(requestMs=1000*(requested[0]-start),returnMs=1000*(end-requested[0])))
        else:
            raise AssertionError('Full image unexpectedly completed before cancel')
        finally:
            timer.join()
    assert hashlib.sha256(a).hexdigest() == original
    # A different phase and worker count from the full-frame benchmark.
    output = denoise(a, tile=256, workers=4, offset=(37, 53), cancel=threading.Event())
    checksum = hashlib.sha256(output).hexdigest()
    assert checksum == bench['full']['r686']['sha256'] == bench['full']['r688']['sha256']
    checks = []
    for name, x, y in [('skin',3840,1536),('fabric',3072,3328),('dark hair',3328,1536),
                       ('top left',128,128),('bottom right',a.shape[1]-128,a.shape[0]-128)]:
        left, top = max(0,x-128-HALO), max(0,y-128-HALO)
        patch = a[top:y+128+HALO,left:x+128+HALO]
        rendered = Preview(patch, origin=(top,left)).render(.35)
        core = rendered[y-128-top:y+128-top,x-128-left:x+128-left]
        count = int(np.any(core != output[y-128:y+128,x-128:x+128],axis=2).sum())
        assert count == 0
        checks.append(dict(name=name,centerXY=[x,y],pixels=256**2,changed=count))
    assert all(hashes[p.relative_to(ROOT).as_posix()] == digest(p) for p in files)
    result = dict(sha256=hashes,fullRetrySha256=checksum,sourceUnchanged=True,cancellations=rows,crops=checks)
    (OUT/'full-check.json').write_text(json.dumps(result,indent=2)+'\n',encoding='utf8')
    print(rows, checks)


if __name__ == '__main__':
    main()
