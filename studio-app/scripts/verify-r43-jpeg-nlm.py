"""One fixed local CPU JPEG experiment; never imported by the product worker."""
import json
import math
import time
from datetime import datetime, timezone
from hashlib import sha256
from pathlib import Path
from uuid import uuid4
import cv2
import numpy as np
from PIL import Image
from detail_quality_metrics import metrics, regions
ROOT = Path(__file__).resolve().parents[1]
PROTOCOL = ROOT / '.run/r43-background-quality-01/jpeg-candidate-protocol.json'
def digest(path):
    return sha256(path.read_bytes()).hexdigest()
def checked(row):
    p = ROOT / row['path']
    assert digest(p) == row['sha256'], str(p)
    return p
def candidate(image, config):
    if image.mode != 'RGB':
        raise ValueError('Experimental candidate accepts RGB only')
    out = cv2.fastNlMeansDenoisingColored(cv2.cvtColor(np.asarray(image), cv2.COLOR_RGB2BGR), None, **config)
    result = Image.fromarray(cv2.cvtColor(out, cv2.COLOR_BGR2RGB))
    result.info.update(image.info)
    return result
def pooled(rows, side, key):
    v = [r[side][key] for r in rows]
    return math.sqrt(sum(x*x for x in v)/len(v)) if key.endswith('Rmse') else sum(v)/len(v)
def main():
    config = json.loads(PROTOCOL.read_bytes())
    grid_protocol = ROOT / config['previousProtocol']
    previous = json.loads(grid_protocol.read_bytes())
    source = checked({'path':previous['baselineReport'], 'sha256':previous['baselineSha256']})
    run = ROOT / '.run' / ('r43-jpeg-nlm-' + str(uuid4())); run.mkdir()
    (run/'protocol.json').write_bytes(PROTOCOL.read_bytes())
    (run/'runner.py').write_bytes(Path(__file__).read_bytes())
    report = {'status':'running','startedAt':datetime.now(timezone.utc).isoformat(),
        'scope':previous['sample'], 'protocolSha256':digest(PROTOCOL),'sourceSha256':digest(Path(__file__)),
        'baselineSha256':digest(source),'cv2':cv2.__version__, 'technicalChecks':[], 'scenes':[],
        'productionIntegrated':False, 'humanReview':False, 'inputHashes':{}}
    cv2.setNumThreads(1)
    for size in [(1,1),(17,19),(256,256)]:
        im=Image.new('RGB',size,(100,100,100));im.info['icc_profile']=b'test-profile'
        before=im.tobytes();out=candidate(im,config['parameters'])
        assert out.size==size and out.mode=='RGB' and out.info['icc_profile']==b'test-profile'
        assert im.tobytes()==before
        assert max(abs(np.asarray(im,dtype=int)-np.asarray(out,dtype=int)).flatten())<=1
        assert out.tobytes()==candidate(im,config['parameters']).tobytes()
        report['technicalChecks'].append({'size':size,'passed':True,'checks':['shape','metadata','input-preserved','constant-error<=1','deterministic']})
    try:candidate(Image.new('RGBA',(16,16)),config['parameters'])
    except ValueError:report['technicalChecks'].append({'nonRgbRejected':True})
    else:raise AssertionError('RGBA silently accepted')
    for scene in json.loads(source.read_bytes())['scenes']:
        ref_path=checked(scene['reference']);report['inputHashes'][str(ref_path.relative_to(ROOT))]=digest(ref_path)
        summary={'scene':scene['id'],'cases':[]}
        with Image.open(ref_path) as ref:
            for case in scene['cases']:
                inp=checked(case['input']);report['inputHashes'][str(inp.relative_to(ROOT))]=digest(inp)
                rows=[];started=time.perf_counter()
                with Image.open(inp) as src:
                    for region in regions(*ref.size):
                        target,original=ref.crop(region['box']),src.crop(region['box'])
                        out=candidate(original,config['parameters'])
                        rows.append({'region':region,'before':metrics(target,original),'after':metrics(target,out)})
                        if region['id']=='r2c2':
                            sheet=Image.new('RGB',(768,256))
                            for i,im in enumerate((target,original,out)):sheet.paste(im,(256*i,0))
                            sheet.save(run/(scene['id']+'-'+case['id']+'.png'),icc_profile=ref.info.get('icc_profile'))
                y0,y1=(pooled(rows,k,'lumaRmse') for k in ('before','after'))
                if case['id']=='native':
                    passed=all(r['after']['lumaRmse']<=1.2 and r['after']['lumaGradientErrorMae']<=.75 for r in rows)
                else:
                    passed=(y1<=.9*y0 and all(pooled(rows,'after',k)<=pooled(rows,'before',k) for k in ('rgbRmse','lumaGradientErrorMae'))
                        and all(r['after']['lumaRmse']<=1.02*r['before']['lumaRmse'] for r in rows))
                summary['cases'].append({'case':case['id'],'cropGatesPassed':passed,'lumaRmseBefore':y0,'lumaRmseAfter':y1,
                    'improvementPercent':100*(1-y1/y0) if y0 else None,'seconds':time.perf_counter()-started,'regions':rows})
        report['scenes'].append(summary)
        (run/'report.json').write_text(json.dumps(report,indent=2),encoding='utf-8')
    report.update(status='evaluated',qualifiesForFullFrame=all(c['cropGatesPassed'] for s in report['scenes'] for c in s['cases']),
        inputsUnchanged=all(digest(ROOT/p)==h for p,h in report['inputHashes'].items()),finishedAt=datetime.now(timezone.utc).isoformat())
    (run/'report.json').write_text(json.dumps(report,indent=2),encoding='utf-8')
    print(json.dumps({'report':str((run/'report.json').relative_to(ROOT)),'qualifiesForFullFrame':report['qualifiesForFullFrame'],
        'results':[{ 'scene':s['scene'],'cases':[{k:c[k] for k in ['case','cropGatesPassed','improvementPercent']} for c in s['cases']]} for s in report['scenes']]}))
if __name__=='__main__':main()
