"""R63 offline RGB benchmark. Run from studio-app with .venv/Scripts/python.exe -B."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import threading
import time
from datetime import datetime

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve()
ROOT = HERE.parents[1]
OUT = ROOT / 'verification/r63-sr'
PROTOCOL = OUT / 'protocol.json'
OLD = {61: '72f54bdbe67e2c93717bcaFA7bc7bb7a74d967aa1ebeafe6bec6b61c0b73c381'.lower(),
       62: '9404e9a497843d02528b30fe4f5cccafc7768c17e4efbaa3b3326216e297edee'}
MIB = 1024 ** 2
LIMIT = 768 * MIB
SECONDS = 120
for var in ('OPENBLAS_NUM_THREADS', 'MKL_NUM_THREADS', 'OMP_NUM_THREADS'):
    os.environ[var] = '1'
os.environ['OPENCV_OPENCL_RUNTIME'] = 'disabled'
import psutil
import cv2
import numpy as np
import PIL
from PIL import Image


def sha(data):
    return hashlib.sha256(data).hexdigest()


def digest(path):
    return sha(path.read_bytes())


def read(path):
    return json.loads(path.read_text(encoding='utf-8'))


def write(path, obj):
    path.write_text(json.dumps(obj, ensure_ascii=False, indent=2, allow_nan=False) + '\n', encoding='utf-8')


def versions():
    return dict(python=sys.version, opencv=cv2.__version__, numpy=np.__version__, pillow=PIL.__version__, psutil=psutil.__version__)


def freeze():
    paths = {i: ROOT / f'verification/r{i}-super-resolution/protocol.json' for i in OLD}
    assert all(digest(paths[i]) == h for i, h in OLD.items())
    r61, r62 = map(read, paths.values())
    files = {x.relative_to(ROOT).as_posix(): digest(x) for x in [*paths.values(), HERE, HERE.with_name('r63-sr-analyze.py')]}
    for name in ('__init__', 'super_resolution', 'errors', 'config'):
        path = f'worker/studio_worker/{name}.py'
        files[path] = r61['workerSources'][path]
    files['worker/models/FSRCNN_x2.pb'] = r61['modelFiles']['worker/models/FSRCNN_x2.pb']
    sources = r62['sources']
    assert [s['id'] for s in sources] == ['singer-1024', 'hat-full']
    for s, old in zip(sources, r61['samples'], strict=True):
        assert s['id'] == old['id'] and len(s['rois']) == 3
        assert old['rois'] == {r['name']: r['sourceBox'] for r in s['rois']}
        assert all(r['outputBox'] == [x*2 for x in r['sourceBox']] for r in s['rois'])
        for key in ('modelInput', 'modelOutput', 'bicubic'):
            files[s[key]['path']] = s[key]['sha256']
    assert all(digest(ROOT / f) == h for f, h in files.items())
    assert not PROTOCOL.exists()
    OUT.mkdir(exist_ok=True)
    write(PROTOCOL, dict(frozenAt=datetime.now().astimezone().isoformat(), versions=versions(),
          sources=sources, protected=files, candidate='D4-trim1-FSRCNN-x2-RGB',
          operator='For each padded tile, rotate encoded input Y by k*90 CCW then optionally reflect columns. Invert reflection then rotation on 2x Y. Sort eight float32 predictions, discard min and max per pixel, mean middle six in float64, cast float32. Original chroma and one final quantization. No guide or bicubic in inference.',
          controls='R61 pixels, same worker apply CPU, tile 256 halo 16. Two fresh processes per arm per image, order single/D4/D4/single. Forward pass count includes tiles. Operator includes model loading, excludes PNG I/O. Peak process working set includes imports and PNG I/O.',
          budget=dict(threads=2, affinityCount=2, maxSecondsPerChild=SECONDS, maxMiB=LIMIT//MIB),
          assessment='Require clearly reduced hooks across all three hair ROIs without losing long strands or weave, no new visible defects, check full-frame extrema, finite predictions and bit repeatability. Adjacent variation, local tangent curvature, gradient similarity and residuals are descriptive only. No HR truth. No retuning.'))
    (OUT / 'protocol.sha256').write_text(digest(PROTOCOL)+'\n', encoding='ascii')


def verify():
    assert digest(PROTOCOL) == (OUT / 'protocol.sha256').read_text().strip()
    p = read(PROTOCOL)
    assert p['versions'] == versions()
    for name, h in p['protected'].items():
        assert digest(ROOT / name) == h, name
    return p


def transform(a, k, flip):
    rotated = np.rot90(a, k)
    return rotated[:, ::-1] if flip else rotated


def undo(a, k, flip):
    return np.rot90(a[:, ::-1] if flip else a, -k)


def check_geometry():
    # Index coordinates only. No extra model inputs. Include odd and non-square extents.
    for h, w in ((667, 1000), (288, 272), (1024, 1024)):
        ids = np.arange(h*w, dtype=np.int32).reshape(h,w)
        up = lambda a: a.repeat(2, 0).repeat(2, 1)
        ref = up(ids)
        for k in range(4):
            for flip in (False, True):
                assert np.array_equal(undo(up(transform(ids, k, flip)), k, flip), ref)
                assert np.array_equal(undo(transform(ref, k, flip), k, flip), ref)


def trimmed(predict, net, y):
    h, w = y.shape
    stack = np.empty((2*h, 2*w, 8), np.float32)
    for j in range(8):
        k, flip = j % 4, j >= 4
        # Original _predict checks shape and finiteness of each forward result.
        stack[..., j] = undo(predict(net, transform(y, k, flip)), k, flip)
    stack.sort(axis=-1)
    mean = stack[..., 1:-1].mean(axis=-1, dtype=np.float64).astype(np.float32)
    assert np.isfinite(mean).all() and (mean >= stack[..., 0]).all() and (mean <= stack[..., -1]).all()
    return mean


def child(sid, arm, repeat):
    proc = psutil.Process()
    proc.cpu_affinity(proc.cpu_affinity()[:2])
    proc.nice(psutil.BELOW_NORMAL_PRIORITY_CLASS if os.name == 'nt' else 10)
    sys.path.insert(0, str(ROOT / 'worker'))
    from studio_worker import super_resolution as sr
    p = verify()
    src = next(s for s in p['sources'] if s['id'] == sid)
    assert arm in ('single','d4') and repeat in ('1','2') and (sr.TILE,sr.HALO) == (256,16)
    assert sr.MODEL_ID == 'fsrcnn-x2-v1'
    cv2.ocl.setUseOpenCL(False)
    cv2.setNumThreads(2)
    peak = [proc.memory_info().rss]
    done = threading.Event()
    def sample():
        while not done.wait(.02):
            peak[0] = max(peak[0], proc.memory_info().rss)
            if peak[0] > LIMIT:
                os._exit(3)
    threading.Thread(target=sample, daemon=True).start()
    with Image.open(ROOT / src['modelInput']['path']) as im:
        im.load()
        assert im.mode == 'RGB' and sha(im.tobytes()) == src['modelInput']['pixelsSha256']
        icc = im.info['icc_profile']
        assert sha(icc) == src['modelOutput']['iccSha256']
        original = sr._predict
        calls = 0
        def counted(net, y):
            nonlocal calls
            calls += 1
            return original(net,y)
        # Process-local hook only, leaving tile slicing, checks and RGB conversion identical.
        sr._predict = counted if arm == 'single' else lambda net,y: trimmed(counted, net, y)
        config = dict(enabled=True, scale=2, modelId=sr.MODEL_ID)
        cpu = time.process_time()
        start = time.perf_counter()
        try:
            out = sr.apply(im, config)
        finally:
            sr._predict = original
        elapsed, cpu = time.perf_counter()-start, time.process_time()-cpu
        at_return = getattr(proc.memory_info(), 'peak_wset', None)
        assert calls == ((im.width+255)//256)*((im.height+255)//256)*(8 if arm == 'd4' else 1)
        assert out.mode == 'RGB' and list(out.size) == src['modelOutput']['size']
    raw = sha(out.tobytes())
    if arm == 'single':
        assert raw == src['modelOutput']['pixelsSha256'], 'single deviates from R61'
    path = OUT / f'{sid}-d4.png'
    if arm == 'd4' and repeat == '1':
        out.save(path, icc_profile=icc)
    done.set()
    info = proc.memory_info()
    assert max(peak[0],getattr(info, 'peak_wset', 0)) <= LIMIT
    rec = dict(sample=sid, arm=arm, repeat=int(repeat), pid=proc.pid, finishedAt=datetime.now().astimezone().isoformat(),
               protocol=digest(PROTOCOL), wallSec=elapsed, cpuSec=cpu, threads=cv2.getNumThreads(), affinity=proc.cpu_affinity(),
               sampledPeakBytes=peak[0], osPeakAtOperatorReturn=at_return, osPeakBytes=getattr(info,'peak_wset',None),
               forwards=calls, pixelSha256=raw, iccSha256=sha(icc))
    if arm == 'd4' and repeat == '1':
        rec['fileSha256'] = digest(path)
    write(OUT / f'{sid}-{arm}-{repeat}.json', rec)
    print(sid, arm, repeat, calls, round(elapsed,3), 's', round(rec['osPeakBytes']/MIB,2), 'MiB', raw[:16])


def run():
    p = verify()
    check_geometry()
    for s in p['sources']:
        sid = s['id']
        for arm, rep in [('single','1'), ('d4','1'), ('d4','2'), ('single','2')]:
            assert psutil.virtual_memory().available > 2*LIMIT
            subprocess.run([sys.executable,'-B','-X','utf8',str(HERE),'child',sid,arm,rep], timeout=SECONDS,
                           creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0), check=True)
    verify()


if __name__ == '__main__':
    if not __debug__:
        raise RuntimeError('Run without -O')
    mode = sys.argv[1]
    if mode == 'freeze':
        freeze()
    elif mode == 'run':
        run()
    elif mode == 'child':
        child(*sys.argv[2:])
    elif mode == 'validate':
        verify()
        check_geometry()
        print('Protocol, old pixels/files, code hashes and alignment verified.')
    else:
        raise ValueError(mode)
