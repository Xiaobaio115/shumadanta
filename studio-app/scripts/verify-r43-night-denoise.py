"""Paired full-frame Worker replays of the isolated Nikon browser draft."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import statistics
import subprocess
import sys
import uuid

from PIL import Image, ImageCms
from io import BytesIO

ROOT = Path(__file__).resolve().parents[1]
TASK_RUNNER = ROOT / 'scripts/verify-r43-preview-performance.py'


def load(path):
    return json.loads(path.read_bytes())


def write(path, data):
    path.write_text(json.dumps(data, indent=2) + '\n', encoding='utf8')


def replay(args):
    source_spec = load(args.profile / 'spec.json')
    baseline = load(args.profile / 'report.json')
    browser = ROOT / baseline['sourceReceipt']
    truth = load(browser / 'reuse-comparison.json')['after']
    run = ROOT / '.run' / ('r43-night-denoise-replay-' + str(uuid.uuid4()))
    data = run / 'data'
    (data / 'originals').mkdir(parents=True)
    original = data / source_spec['task']['input']['storageKey']
    original.write_bytes((args.profile / 'data' / source_spec['task']['input']['storageKey']).read_bytes())
    assert hashlib.sha256(original.read_bytes()).hexdigest() == baseline['originalSha256']
    variants = {'before': args.before.resolve(), 'after': ROOT/'worker'}
    source_hashes = {variant: {p.name:hashlib.sha256(p.read_bytes()).hexdigest() for p in (src/'studio_worker').glob('*.py')} for variant,src in variants.items()}
    assert source_hashes['before'] == baseline['workerSources']
    assert set(source_hashes['before']) == set(source_hashes['after'])
    assert [p for p,h in source_hashes['before'].items() if h != source_hashes['after'][p]] == ['chroma_denoise.py']
    env = {**os.environ, 'PYTHONDONTWRITEBYTECODE':'1', 'OMP_NUM_THREADS':'4', 'OPENBLAS_NUM_THREADS':'1', 'MKL_NUM_THREADS':'1', 'NUMEXPR_NUM_THREADS':'1', 'TEMP':str(run), 'TMP':str(run)}
    rows = []
    report = {'status':'running', 'profile':str(args.profile), 'sourceSha256':baseline['originalSha256'], 'workerSources':source_hashes, 'runs':rows}
    write(run/'report.json',report)
    print(run,flush=True)
    try:
        # Each pair uses a new process per variant. Alternate which one runs first.
        for n, order in enumerate([('before','after'),('after','before'),('before','after'),('after',)]):
            kind = 'EXPORT' if n == 3 else 'PREVIEW'
            for variant in order:
                label = f'{n}-{variant}'
                task = load(args.profile / 'spec.json')['task']
                task['job']['type'] = kind
                job, attempt = str(uuid.uuid4()), str(uuid.uuid4())
                task['job']['id'] = job
                task.update(attemptId=attempt,outputPrefix=f'tmp/{job}/{attempt}/')
                if kind == 'EXPORT':
                    task['job']['request'] = {'recipe':task['job']['request']['recipe'], 'options':{'format':'PNG','quality':95}}
                result = run / (label+'-result.json')
                spec = run / (label+'-spec.json')
                write(spec, {'task':task, 'source':str(variants[variant]), 'data':str(data), 'result':str(result)})
                with (run/(label+'.log')).open('w',encoding='utf8') as log:
                    subprocess.run([sys.executable,'-B',str(TASK_RUNNER),'--task',str(spec)], check=True,timeout=300,env=env,stdout=log,stderr=subprocess.STDOUT,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
                result_data = load(result)
                output = result_data['outputs'][0]
                expected = truth['edited'] if kind=='EXPORT' else baseline['pixels']
                with Image.open(data/output['tempKey']) as im:
                    assert im.mode=='RGB' and 'srgb' in ImageCms.getProfileDescription(ImageCms.ImageCmsProfile(BytesIO(im.info['icc_profile']))).lower()
                    assert im.size == (expected['width'],expected['height'])
                    pixels = hashlib.sha256(im.tobytes()).hexdigest()
                    assert pixels == expected['rgbSha256']
                metrics = result_data['metrics']
                if kind == 'PREVIEW':
                    assert metrics['effectivePreviewQuality']=='EXACT' and (metrics['workingWidth'],metrics['workingHeight'])==(4948,3280)
                rows.append(dict(variant=variant,kind=kind,processingMs=sum(metrics[k] for k in ['decodeMs','renderMs','encodeMs']),renderMs=metrics['renderMs'],pixelsSha256=pixels))
                write(run/'report.json',report)
                print(label,kind,rows[-1]['processingMs'],flush=True)
        report['medianProcessingMs'] = {v:statistics.median(r['processingMs'] for r in rows if r['variant']==v and r['kind']=='PREVIEW') for v in variants}
        report['status']='passed'
    except Exception as error:
        report.update(status='failed',error=str(error))
        raise
    finally:
        write(run/'report.json',report)


if __name__ == '__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('profile',type=Path,help='Original night-preview profile directory')
    parser.add_argument('before',type=Path,help='Frozen Worker source root')
    replay(parser.parse_args())
