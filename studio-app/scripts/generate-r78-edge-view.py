"""Build the portable viewer only from hash-verified PNG exports."""
import base64
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import sys
from PIL import Image

root = Path(__file__).resolve().parents[1]
report_path = Path(sys.argv[1]).resolve()
run = report_path.parent
out = root.parent/'outputs'/'透明边缘检查-R78.html'


def read(path):
    return json.loads(path.read_text('utf8'))


def verify(entry):
    path = root/entry['file']
    assert sha256(path.read_bytes()).hexdigest()==entry['sha256'], path
    return path


def embed(image,box):
    buf=BytesIO()
    image.crop(box).save(buf,format='PNG')
    return 'data:image/png;base64,'+base64.b64encode(buf.getvalue()).decode('ascii')


r=read(report_path)
assert r['status']=='passed' and len(r['checks'])==5 and all(c['passed'] for c in r['checks'])
assert all(r['protectedUnchanged'].values()) and r['workerSourcesUnchanged'] and r['productSourcesUnchanged']
assert r['build']['jarSha256']==read(root/'releases/current-web-build.json')['sha256']
verify(r['extension'])
old=read(verify(read(root/'verification/R78-EVIDENCE.json')['receipts']['hair']))
assert old['build']['jarSha256']==r['build']['jarSha256']
assert r['checks'][4]['result']['changedPixels']==0
verify(r['checks'][4]['result']['after'])
images={'source':Image.open(verify(r['inputs'][0])).convert('RGB'),
        'auto':Image.open(verify(r['checks'][0]['result']['beforeExport'])),
        'eight':Image.open(verify(old['checks'][3]['result']['repairExport'])),
        'after':Image.open(verify(r['checks'][3]['result']['repairExport']))}
boxes={'collar':(1430,2680,1870,3000),'crown':(1620,2190,2030,2450),'head':(1400,2110,2140,3050)}
samples={key:dict(x=box[0],y=box[1],**{label:embed(image,box) for label,image in images.items()}) for key,box in boxes.items()}
html=(root/'scripts/r78-edge-view.html').read_text('utf8')
assert html.count('__SAMPLES__')==1
payload=html.replace('__SAMPLES__',json.dumps(samples,separators=(',',':'))).encode('utf8')
if '--check' in sys.argv:
    assert out.read_bytes()==payload
else:
    out.write_bytes(payload)
print(out.name, len(payload), sha256(payload).hexdigest())