"""Isolated local JPEG-grid candidate, scored against the frozen development crops."""
import json
import math
import sys
from hashlib import file_digest
from pathlib import Path
from uuid import uuid4

import numpy as np
from PIL import Image
from detail_quality_metrics import LUMA, metrics, regions

ROOT = Path(__file__).resolve().parents[1]
PROTOCOL = ROOT / 'verification/r43-raw-quality/jpeg-grid-protocol.json'


def digest(path):
    with path.open('rb') as stream:
        return file_digest(stream, 'sha256').hexdigest()


def checked(record):
    path = ROOT / record['path']
    assert digest(path) == record['sha256'], path
    return path


def correction(y, config):
    # d[i] spans pixels i and i+1. Compare with the two neighbouring slopes.
    d = np.diff(y, axis=1)
    step = d[:, 1:-1]
    near = np.maximum(np.abs(d[:, :-2]), np.abs(d[:, 2:]))
    excess = np.abs(step) - near
    eligible = (np.abs(step) >= config['stepMin']) & (np.abs(step) <= config['stepMax']) & (excess >= config['excessMin'])
    phase = (np.arange(step.shape[1]) + 2) % 8
    rates = np.array([np.mean(eligible[:, phase == i]) for i in range(8)])
    median = np.median(rates)
    phases = [int(i) for i in np.argsort(-rates, kind='stable')[:2]
              if rates[i] > max(median * config['phaseRatio'], median + config['phaseMargin'])]
    offsets = np.where(eligible & np.isin(phase, phases), config['strength'] * np.sign(step) * excess, 0)
    delta = np.zeros_like(y)
    delta[:, 1:-2] += offsets
    delta[:, 2:-1] -= offsets
    return delta, phases


def candidate(image, config):
    pixels = np.asarray(image, dtype=np.float32)
    y = pixels @ LUMA.astype(np.float32)
    dx, x_phases = correction(y, config)
    dy, y_phases = correction(y.T, config)
    result = np.clip(np.rint(pixels + (dx + dy.T)[..., None]), 0, 255).astype(np.uint8)
    out = Image.fromarray(result)
    out.info.update(image.info)
    return out, [x_phases, y_phases]


def aggregate(rows, side, key):
    values = [r[side][key] for r in rows]
    if key.endswith('Rmse'):
        return math.sqrt(sum(v*v for v in values)/len(values))
    return sum(values)/len(values)


def main():
    config = json.loads(PROTOCOL.read_bytes())
    previous = checked({'path':config['baselineReport'], 'sha256':config['baselineSha256']})
    run = ROOT / '.run' / ('r43-jpeg-grid-' + str(uuid4()))
    run.mkdir()
    (run / 'protocol.json').write_bytes(PROTOCOL.read_bytes())
    (run / 'candidate.py').write_bytes(Path(__file__).read_bytes())
    report = {'scope':config['sample'], 'protocolSha256':digest(PROTOCOL), 'sourceSha256':digest(Path(__file__)), 'scenes':[]}
    for scene in json.loads(previous.read_bytes())['scenes']:
        summary = {'scene':scene['id'], 'cases':[]}
        with Image.open(checked(scene['reference'])) as ref:
            for case in scene['cases']:
                rows = []
                with Image.open(checked(case['input'])) as src:
                    for region in regions(*ref.size):
                        target, input_image = ref.crop(region['box']), src.crop(region['box'])
                        out, detected = candidate(input_image, config)
                        initial, final = metrics(target, input_image), metrics(target, out)
                        rows.append({'region':region, 'phasesXY':detected, 'before':initial, 'after':final})
                        if region['id'] == 'r2c2':
                            preview = Image.new('RGB', (768, 256))
                            for i, im in enumerate((target, input_image, out)):
                                preview.paste(im, (256*i, 0))
                            preview.save(run / (scene['id']+'-'+case['id']+'.png'), icc_profile=ref.info.get('icc_profile'))
                y0, y1 = (aggregate(rows, k, 'lumaRmse') for k in ('before','after'))
                if case['id'] == 'native':
                    passed = all(r['after']['lumaRmse'] <= 1.2 and r['after']['lumaGradientErrorMae'] <= .75 for r in rows)
                else:
                    passed = (y1 <= .9*y0 and all(aggregate(rows,'after',k) <= aggregate(rows,'before',k) for k in ('rgbRmse','lumaGradientErrorMae'))
                              and all(r['after']['lumaRmse'] <= 1.02*r['before']['lumaRmse'] for r in rows))
                summary['cases'].append({'case':case['id'], 'cropGatesPassed':passed, 'lumaRmseBefore':y0, 'lumaRmseAfter':y1, 'regions':rows})
        report['scenes'].append(summary)
    report.update(status='evaluated', qualifiesForFullFrame=all(c['cropGatesPassed'] for s in report['scenes'] for c in s['cases']))
    (run / 'report.json').write_text(json.dumps(report, indent=2)+'\n','utf-8')
    print(run.relative_to(ROOT), report['qualifiesForFullFrame'])


if __name__ == '__main__':
    main()
