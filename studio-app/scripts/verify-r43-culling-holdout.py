"""Offline production inference for a pre-labelled, immutable culling pilot.
No downloads, model fitting, threshold tuning, services or official data writes.
Invoked by verify-r43-culling-holdout.mjs after freezing all inputs.
"""
from pathlib import Path
import hashlib
import importlib.metadata
import json
import os
import shutil
import socket
import sys
import time
import uuid

root, out = (Path(p).resolve() for p in sys.argv[1:3])
assert out.parent == root / '.run' and out.name.startswith('r43-culling-holdout-eval-')
sys.path.insert(0, str(root / 'worker'))
os.environ['MPLCONFIGDIR'] = str(out / 'matplotlib-cache')
from studio_worker.rendering import execute_task
from studio_worker.config import Limits


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def blocked(*args, **kwargs):
    raise RuntimeError('Network disabled during holdout inference')


socket.create_connection = blocked
socket.socket.connect = blocked
socket.socket.connect_ex = blocked
labels = json.loads((out / 'labels.frozen.json').read_text(encoding='utf-8'))
store = out / 'worker-data'
(store / 'originals').mkdir(parents=True)
report = {'scope': 'Fresh offline CPU production execute_task; frozen inputs; no tuning',
          'samples': [], 'versions': {name: importlib.metadata.version(name) for name in
                                     ['mediapipe', 'numpy', 'Pillow', 'opencv-python-headless']}}
for entry in labels['sources']:
    source = (root / entry['localPath']).resolve()
    assert source.is_relative_to(root / '.run')
    assert digest(source) == entry['sha256']
    dest = store / 'originals' / entry['file']
    assert dest.parent == store / 'originals'
    shutil.copyfile(source, dest)
    job, attempt, photo = [str(uuid.uuid4()) for _ in range(3)]
    task = {'job': {'id': job, 'type': 'ANALYZE', 'photoId': photo, 'revisionId': None,
                    'request': {'analysisVersion': 'mediapipe-landmarks-v1'}},
            'input': {'storageKey': 'originals/' + dest.name, 'size': dest.stat().st_size,
                      'sha256': entry['sha256'], 'mime': 'image/jpeg', 'displayName': dest.name},
            'outputPrefix': f'tmp/{job}/{attempt}/', 'attemptId': attempt,
            'leaseToken': str(uuid.uuid4())}
    started = time.monotonic()
    result = execute_task(task, store, Limits())
    assert digest(source) == entry['sha256']
    report['samples'].append({'file': entry['file'], 'sourceSha256': entry['sha256'],
                              'seconds': time.monotonic() - started, 'metrics': result['metrics']})
    print(entry['file'], len(result['metrics']['faceDetection']['faces']), flush=True)
with (out / 'fresh-landmarks.json').open('x', encoding='utf-8') as stream:
    json.dump(report, stream, ensure_ascii=False, indent=2)
    stream.write('\n')
