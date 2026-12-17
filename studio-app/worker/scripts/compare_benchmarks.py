"""Compare a baseline report with a focused rerun using decoded output hashes."""
import argparse
import hashlib
import json
from pathlib import Path

from PIL import Image

WORKER = Path(__file__).resolve().parents[1]


def pixel_hash(path):
    digest = hashlib.sha256()
    with Image.open(path) as image:
        image.load()
        digest.update(f'{image.mode}:{image.width}x{image.height}:'.encode('ascii'))
        for top in range(0, image.height, 128):
            digest.update(image.crop((0, top, image.width, min(top + 128, image.height))).tobytes())
    return digest.hexdigest()


def compare(baseline_path, candidate_path):
    baseline, candidate = [json.loads(p.read_text(encoding='utf-8')) for p in (baseline_path, candidate_path)]
    if baseline['status'] != 'PASSED' or candidate['status'] != 'PASSED':
        raise ValueError('Both reports must have passed')
    roots = [Path(r['dataDirectory']).resolve() for r in (baseline, candidate)]
    if any(not root.is_relative_to((WORKER / '.test-data').resolve()) for root in roots):
        raise ValueError('Input data must be inside worker/.test-data')
    checks = []
    for source in candidate['sources']:
        old = next(s for s in baseline['sources'] if s['name'] == source['name'])
        checks.append({'source': source['name'], 'kind': 'SOURCE',
                       'sha256': source['sha256Before'],
                       'passed': old['sha256Before'] == source['sha256Before']})
        for task in (t for t in candidate['tasks'] if t['source'] == source['name']):
            previous = next(t for t in baseline['tasks'] if t['source'] == task['source']
                            and t['kind'] == task['kind'] and t['exportFormat'] == task['exportFormat'])
            for artifact in task['verifiedOutputs']:
                prior = next(o for o in previous['verifiedOutputs'] if o['role'] == artifact['role'])
                digests = [pixel_hash(root / item['tempKey']) for root, item in zip(roots, (prior, artifact))]
                checks.append({'source': source['name'], 'kind': task['kind'],
                               'format': artifact['actualFormat'], 'role': artifact['role'],
                               'baselineFileSha256': prior['sha256'], 'candidateFileSha256': artifact['sha256'],
                               'baselinePixelSha256': digests[0], 'candidatePixelSha256': digests[1],
                               'passed': digests[0] == digests[1]})
    changed = [name for name, digest in candidate['environment']['implementationSha256'].items()
               if baseline['environment']['implementationSha256'].get(name) != digest]
    result = {'baseline': str(baseline_path), 'candidate': str(candidate_path),
              'passed': bool(checks) and all(c['passed'] for c in checks),
              'changedRuntimeFiles': changed, 'checks': checks,
              'scope': 'Identical decoded output pixels for the same synthetic inputs; not portrait quality.'}
    output = candidate_path.parent / 'comparison.json'
    if not output.resolve().is_relative_to((WORKER / 'verification').resolve()):
        raise ValueError('Comparison report must be inside worker/verification')
    output.write_text(json.dumps(result, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(json.dumps({'passed': result['passed'], 'checks': len(checks),
                      'changedRuntimeFiles': changed, 'report': str(output)}, ensure_ascii=False))
    return 0 if result['passed'] else 1


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('baseline', type=Path)
    parser.add_argument('candidate', type=Path)
    args = parser.parse_args()
    raise SystemExit(compare(args.baseline.resolve(), args.candidate.resolve()))
