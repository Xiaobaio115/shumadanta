"""Create an offline R80 edge review from the audited portrait and pixel hashes."""
from pathlib import Path
import base64
import hashlib
import io
import json
import sys
import tempfile
import numpy as np
from PIL import Image

root = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(root/'worker'), str(root/'worker/tests')]
from conftest import make_task, output_image
from test_r68_detail_region import draft
from studio_worker import rendering, super_resolution as sr
from studio_worker.config import Limits
from studio_worker.storage import file_hash


def encode(im):
    buffer = io.BytesIO()
    im.save(buffer, format='PNG')
    return 'data:image/png;base64,' + base64.b64encode(buffer.getvalue()).decode('ascii')


def generate():
    receipt = json.loads((root/'verification/R80-EVIDENCE.json').read_bytes())['receipts']['portrait']
    assert file_hash(root/receipt['file']) == receipt['sha256']
    r = json.loads((root/receipt['file']).read_bytes())
    assert all(file_hash(root/p) == sha for p, sha in r['files'].items())
    assert file_hash(root/r['source']) == r['sha256'] and file_hash(sr.MODEL_PATH) == r['modelSha256']
    with Image.open(root/r['source']) as im:
        src = im.crop(tuple(r['sourceBox']))
    samples = {}
    with tempfile.TemporaryDirectory(prefix='r80-review-') as folder:
        data = Path(folder)
        (data/'originals').mkdir()
        job = make_task(data, np.asarray(src))
        job['job']['request']['recipe']['detail']['superResolution'] = dict(enabled=True, scale=2, modelId=r['model'])
        full = output_image(data, rendering.execute_task(job, data, Limits()))
        assert hashlib.sha256(full.tobytes()).hexdigest() == r['full']['rgbaSha256']
        control = src.resize((2050,2050), Image.Resampling.BICUBIC)
        nearest = src.resize((2050,2050), Image.Resampling.NEAREST)
        for item in r['samples']:
            window = item['region']
            x, y = window['left'], window['top']
            box = (x,y,x+256,y+256)
            task = draft(job, (x+128)/2050, (y+128)/2050)
            out = rendering.execute_task(task, data, Limits())
            preview = output_image(data, out)
            assert out['metrics']['detailRegion'] == window
            assert hashlib.sha256(preview.tobytes()).hexdigest() == item['rgbaSha256']
            assert np.array_equal(preview, full[y:y+256,x:x+256])
            samples[item['label']] = dict(x=x,y=y,bicubic=encode(control.crop(box)),nearest=encode(nearest.crop(box)),
                preview=encode(Image.fromarray(preview)),after=encode(Image.fromarray(full[y:y+256,x:x+256])))
    return samples


template = root/'scripts/r78-edge-view.html'
assert file_hash(template) == 'e3fed2113b692290ffa26981b0dbf1f9c7932cee4b703bb7b95624f5dbaadc51'
html = template.read_bytes().decode('utf8')
for old, new in [
    ('透明边缘检查','2× 超分透明边缘对照'),('R78','R80'),
    ('<button data-area="collar">领口</button><button data-area="crown">发顶</button><button data-area="head">头肩全貌</button>',
     '<button data-area="temple">鬓角</button><button data-area="collar">衣领</button><button data-area="cheek">脸颊</button>'),
    ('<option value="eight">八笔修边</option><option value="auto">自动识别</option><option value="source">原始照片</option>',
     '<option value="bicubic">双三次放大</option><option value="nearest">原像素放大</option><option value="preview">精确局部预览</option>'),
    ("['eight','auto','source']", "['bicubic','nearest','preview']"),
    ("i===0&&state.ref==='source'?'原图':", ''),
    ('十五笔补修','2× 超分 · PNG 导出'),('核对领口背景','统计整个局部'),
    ("area!=='collar'",'local'),('state.box=[60,60,180,155]','state.box=[0,0,state.w,state.h]'),
    ("area:'collar'","area:'temple'"),("sample('collar')","sample('temple')"),
    ("collar:'观察衣领左侧残影，再沿粉色衣领向下检查肩线。',crown:'观察发顶的折角和高光。柔化后的轮廓仍需检查细发是否自然。',head:'结合头肩全貌，检查耳后、颈部、衣领和头发的衔接。'",
     "temple:'在白底上看鬓角轮廓，再用黑底看是否有亮边。',collar:'沿衣领检查半透明过渡，注意边缘颜色是否自然。',cheek:'对照脸颊边缘和肤色，留意暗线以及纹理变化。'"),
    ('原图坐标','图像坐标'),('坐标从原图左上角的 (0, 0) 开始。','样片坐标以 2050 × 2050 输出图左上角为原点。打开本地 PNG 后以该文件为准。'),
    ('经解码、蒙版修边和局部裁切','经解码、蒙版修边、局部裁切和 2× 放大'),
    ('十五笔由网页自动重放人工设计的路径，仅用于这张样片。','样片来自 R79 十八笔修边成片的 1025 × 1025 裁片。超分使用 FSRCNN，半透明边缘使用线性光预乘插值。'),
    ('<p id="guide"></p>', '<p id="guide"></p><p id="explain">左侧可选双三次、最近邻或精确预览。右侧取自完整 PNG 导出。三个位置的精确预览与导出逐像素一致，边缘观感仍需人工判断。</p>'),
    ("$('preset').hidden=local;", "$('explain').hidden=local;$('preset').hidden=local;"),
    ('__SAMPLES__', json.dumps(generate(),separators=(',',':'))),
]:
    assert old in html, old
    html=html.replace(old,new)
payload = html.encode('utf8')
output = root.parent/'outputs/超分透明边缘对照-R80.html'
if output.exists() or '--check' in sys.argv:
    assert output.read_bytes() == payload
else:
    with output.open('xb') as f:
        f.write(payload)
print(output.name, len(payload), file_hash(output))
