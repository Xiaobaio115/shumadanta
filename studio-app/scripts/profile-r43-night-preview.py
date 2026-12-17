"""Replay the saved Nikon draft from its isolated catalogue and profile one EXACT preview."""
import hashlib
import json
import os
from pathlib import Path
import runpy
import shutil
import sqlite3
import subprocess
import sys
import uuid
from contextlib import closing

from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
BROWSER_RUN = ROOT / '.run/r43-night-raw-f762764c-34a5-45c8-ac92-f55e128963cf'
PROFILER = Path(__file__).with_name('profile-r43-preview.py')


def read(path):
    return json.loads(path.read_bytes())


def write(path, obj):
    path.write_text(json.dumps(obj, indent=2) + '\n', encoding='utf8')


def measure():
    protocol = read(BROWSER_RUN / 'protocol.json')
    baseline = read(BROWSER_RUN / 'reuse-comparison.json')['after']
    edited = next(p for p in baseline['previews'] if p['draft'])
    with closing(sqlite3.connect((BROWSER_RUN / 'data/app.db').as_uri() + '?mode=ro', uri=True)) as db:
        photo, request_json = db.execute('SELECT photo_id,request_json FROM job JOIN artifact ON artifact.job_id=job.id WHERE artifact.id=?', (edited['id'],)).fetchone()
    request = json.loads(request_json)
    assert request['previewQuality'] == 'EXACT' and request['renderKey'] == edited['renderKey']
    original = ROOT / protocol['file']
    assert hashlib.sha256(original.read_bytes()).hexdigest() == request['recipe']['source']['originalSha256'] == protocol['sha256']
    run = ROOT / '.run' / ('r43-night-preview-profile-' + str(uuid.uuid4()))
    src = run / 'data/originals/night.nef'
    src.parent.mkdir(parents=True)
    shutil.copyfile(original, src)
    attempt, job = str(uuid.uuid4()), str(uuid.uuid4())
    task = {'job': {'id': job, 'type': 'PREVIEW', 'photoId': photo, 'request': request},
            'input': {'storageKey': 'originals/night.nef', 'sha256': protocol['sha256'], 'size': src.stat().st_size},
            'outputPrefix': f'tmp/{job}/{attempt}/', 'attemptId': attempt}
    write(run / 'spec.json', {'source': str(ROOT / 'worker'), 'run': str(run), 'task': task})
    sources = {p.name:hashlib.sha256(p.read_bytes()).hexdigest() for p in sorted((ROOT/'worker/studio_worker').glob('*.py'))}
    report = {'status': 'running', 'scope': 'Single instrumented Worker replay; nested wall times overlap', 'workerSources': sources,
              'sourceReceipt': BROWSER_RUN.relative_to(ROOT).as_posix(), 'baselineArtifact': edited['id'], 'originalSha256': protocol['sha256']}
    write(run / 'report.json', report)
    print(run, flush=True)
    try:
        env = {**os.environ, **runpy.run_path(str(PROFILER))['THREADS'], 'PYTHONDONTWRITEBYTECODE':'1', 'TEMP':str(run), 'TMP':str(run)}
        with (run / 'worker.log').open('w', encoding='utf8') as log:
            subprocess.run([sys.executable, '-B', '-X', 'utf8', str(PROFILER), '--child', str(run/'spec.json')],
                           check=True, timeout=300, cwd=run, env=env, stdout=log, stderr=subprocess.STDOUT,
                           creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
        measured = read(run / 'measurement.json')
        output = next(o for o in measured['outputs'] if o['role'] == 'PREVIEW')
        with Image.open(run / 'data' / output['tempKey']) as im:
            assert im.mode == 'RGB' and im.info['icc_profile']
            pixels = {'width':im.width, 'height':im.height, 'rgbSha256':hashlib.sha256(im.tobytes()).hexdigest()}
        assert pixels == edited['pixels']
        report.update(status='passed', metrics=measured['metrics'], wallSeconds=measured['wallSeconds'], timings=measured['timings'], pixels=pixels)
    except Exception as error:
        report.update(status='failed', error=str(error))
        raise
    finally:
        write(run / 'report.json', report)
    print(json.dumps(report['metrics']))


if __name__ == '__main__':
    measure()
