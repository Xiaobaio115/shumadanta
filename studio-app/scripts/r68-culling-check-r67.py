"""Reproduce the original R67 check in a disposable mirror with its pinned domain sources."""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import zipfile

ROOT = Path(__file__).resolve().parents[1]
HERE = ROOT / 'verification/r68-culling'
OLD = 'verification/r67-culling/'
PINS = {
    OLD + 'evidence.json': 'e2bd6316d9b4b9c75d29ce95feb57e1e070848d1ddfd20f1f33fd0d3d6945349',
    'scripts/r67-culling-review.py': '0fed100519d75ecf3aec14eef701747cd9861c7fe1d2a6097983dba8136539ae',
    'scripts/r67-culling-replay.mjs': '1ca63f3ae80e3e6c692594a6cd33e8d8150d87dcc1824662ed34119bdb58e686',
    'scripts/r67-culling-page.html': 'e471e4c23e64631a0dae9cd3b8e7fdbd6e2074e0a9cb6f60d4f3c5e958a6df3e',
}


def check(base):
    def copy(name, digest=None, source=None):
        data = (source or ROOT / name).read_bytes()
        if digest and hashlib.sha256(data).hexdigest() != digest:
            raise ValueError('R67 input mismatch: ' + name)
        dest = (base / name).resolve()
        dest.relative_to(base.parent)  # The original ZIP is a sibling of studio-app.
        dest.parent.mkdir(parents=True, exist_ok=True)
        with dest.open('xb') as stream:
            stream.write(data)
        return dest

    for name, digest in PINS.items():
        copy(name, digest)
    evidence = json.loads((base / OLD / 'evidence.json').read_bytes())
    copy('frontend/package.json')
    for name, digest in evidence['runtime'].items():
        snapshot = HERE / 'baseline' / (Path(name).name + '.txt')
        copy(name, digest, snapshot if snapshot.exists() else None)
    for name, digest in evidence['history'].items():
        copy(name, digest)
    for photo in evidence['sources']:
        copy(photo['localPath'], photo['sha256'])
    reader = ROOT / OLD / 'reader'
    actual = {p.relative_to(reader.parent).as_posix() for p in reader.rglob('*') if p.is_file()}
    if actual != {p for p in evidence['files'] if p.startswith('reader/')}:
        raise ValueError('R67 reader inventory changed')
    for name, digest in evidence['files'].items():
        copy(OLD + name, digest)
    with zipfile.ZipFile(base / next(p for p in evidence['history'] if p.endswith('.zip'))) as archive:
        pack = re.search(r"const pack = '([0-9a-f-]{36})'", archive.read('阅片.html').decode())[1]
    for name in ('key.json', 'report.json'):
        copy(f'.run/r43-eye-ballot-{pack}/{name}')
    env = dict(os.environ, NODE_PATH=str(ROOT / 'frontend/node_modules'))
    subprocess.run([sys.executable, '-B', '-X', 'utf8', 'scripts/r67-culling-review.py', '--check'],
                   cwd=base, env=env, check=True)


if __name__ == '__main__':
    with tempfile.TemporaryDirectory(prefix='check-', dir=HERE) as temp:
        check(Path(temp) / 'studio-app')
