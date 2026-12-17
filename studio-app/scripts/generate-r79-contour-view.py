"""Build a standalone review of the three additional contour strokes from checked exports."""
import base64
import hashlib
import io
import json
from pathlib import Path
import sys
from PIL import Image

root = Path(__file__).resolve().parents[1]
output = root.parent / 'outputs/人像轮廓补修-R79.html'


def read(path):
    return json.loads(path.read_text('utf8'))


def checked(record):
    p = root / record['file']
    assert hashlib.sha256(p.read_bytes()).hexdigest() == record['sha256'], p
    return p


def embed(image, box):
    stream = io.BytesIO()
    image.crop(box).save(stream, format='PNG')
    return 'data:image/png;base64,' + base64.b64encode(stream.getvalue()).decode('ascii')


r = read(Path(sys.argv[1]))
assert r['status']=='passed' and len(r['checks'])==5 and all(c['passed'] for c in r['checks'])
assert all(r['protectedUnchanged'].values()) and r['workerSourcesUnchanged'] and r['productSourcesUnchanged']
assert r['build']['jarSha256']==read(checked(read(root/'verification/R79-EVIDENCE.json')['receipts']['build']))['webJar']['sha256']
assert r['checks'][4]['result']['changedPixels']==0
checked(r['checks'][4]['result']['after'])
spec=read(checked(r['extension']))
old=read(checked(spec['reference']))
images={'source':Image.open(checked(r['inputs'][0])).convert('RGB'),
        'auto':Image.open(checked(r['checks'][0]['result']['beforeExport'])),
        'prior':Image.open(checked(old['checks'][3]['result']['repairExport'])),
        'after':Image.open(checked(r['checks'][3]['result']['repairExport']))}
boxes={'temple':(1820,2300,2120,2510),'cheek':(1840,2420,2140,2690),
       'neck':(1820,2600,2120,2810),'head':(1470,2180,2130,2880)}
samples={}
for key,box in boxes.items():
    preset=None
    if key in spec['checks']:
        l,t,rgt,b=spec['checks'][key]
        assert box[0]<=l<rgt<=box[2] and box[1]<=t<b<=box[3]
        preset=[l-box[0],t-box[1],rgt-l,b-t]
    samples[key]=dict(x=box[0],y=box[1],preset=preset,**{k:embed(img,box) for k,img in images.items()})
# Reuse the frozen standalone PNG viewer. Fail on template drift.
template=(root/'scripts/r78-edge-view.html').read_bytes()
assert hashlib.sha256(template).hexdigest()=='e3fed2113b692290ffa26981b0dbf1f9c7932cee4b703bb7b95624f5dbaadc51'
html=template.decode('utf8')
for old,new in [
    ('透明边缘检查','人像轮廓补修'),('R78','R79'),
    ('<button data-area="collar">领口</button><button data-area="crown">发顶</button>',
     '<button data-area="temple">鬓角</button><button data-area="cheek">脸颊</button><button data-area="neck">颈部</button>'),
    ('八笔修边','补修前 · 15 笔'),('"eight"','"prior"'),("'eight'","'prior'"),('十五笔补修','补修后 · 18 笔'),
    ('十五笔由网页','补修前取自 R78，补修后取自 R79。所示十八笔由网页'),
    ('核对领口背景','核对局部背景'),("area:'collar'","area:'cheek'"),("sample('collar')","sample('cheek')"),
    ("area!=='collar'","!samples[area]?.preset"),('state.box=[60,60,180,155]','state.box=samples[state.area].preset.slice()'),
    ("collar:'观察衣领左侧残影，再沿粉色衣领向下检查肩线。',crown:'观察发顶的折角和高光。柔化后的轮廓仍需检查细发是否自然。'",
     "temple:'对照原图看鬓角和额头的转折。注意暗色碎发是否被误擦。',cheek:'看画面右侧脸颊的暗边。点「核对局部背景」比较框内残留，同时检查肤色轮廓。',neck:'检查下颌、颈侧和衣领的衔接。白底看暗边，黑底看缺口。'"),
    ('__SAMPLES__',json.dumps(samples,separators=(',',':'))),
]:
    assert old in html,old
    html=html.replace(old,new)
payload=html.encode('utf8')
if '--check' in sys.argv or output.exists():
    assert output.read_bytes()==payload
else:
    with output.open('xb') as f: f.write(payload)
print(output.name,len(payload),hashlib.sha256(payload).hexdigest())
