from pathlib import Path
import hashlib, json, re, zipfile, io

ROOT = Path(__file__).resolve().parents[1]
BASE = ROOT / 'verification/r67-culling'
OUT = ROOT.parent / 'outputs/逐眼阅片-48眼-可续填.zip'
EVIDENCE = json.loads((BASE / 'evidence.json').read_bytes())


def checked(name):
    data = (BASE / name).read_bytes()
    if hashlib.sha256(data).hexdigest() != EVIDENCE['files'][name]:
        raise ValueError(name)
    return data


def build():
    original = checked('reader/index.html').decode('utf8')
    binding = re.search(r'const \{slides,pack,reference\}=(.+);', original).group(1)
    payload = json.loads(binding)
    assert payload['reference'] is None and payload['pack'] == EVIDENCE['pack']
    assert len(payload['slides']) == 24 and all(set(s) == {'id','sides','details','face','scene','frame'} for s in payload['slides'])
    images = {name for s in payload['slides'] for name in [s['scene'], s['face'], *s['details']] if name}
    assert len(images) == 87 and all(re.fullmatch(r'images/[a-zA-Z0-9-]+\.png', p) for p in images)
    template = original[:original.index('<footer>')] + '''<footer>
<p id="note">中途离开前请下载进度。下次打开本页，点「继续填写」选择进度文件。填完 48 眼后只需交回答卷。备注请勿填写个人信息。署名见 credits.txt，建议交卷后查阅。</p>
<button id="pause" disabled>下载进度</button><button id="resume">继续填写</button>
<input type="file" id="progressFile" accept=".json,application/json" hidden>
<button id="save" class="main" disabled>导出答卷</button></footer>
<p id="feedback" role="status"></p>
<dialog id="replace" aria-labelledby="prompt"><h2 id="prompt">载入进度</h2><p id="summary"></p>
<form method="dialog"><button value="cancel" autofocus>取消</button><button value="confirm">替换当前填写内容</button></form></dialog>
<style>#replace{width:min(92vw,430px);padding:22px;border:1px solid #555;border-radius:10px}#replace p{margin:12px 0 20px}#replace form{display:flex;flex-wrap:wrap;gap:10px;justify-content:flex-end}#save:disabled{background:#45484d;color:#ddd}#feedback{color:var(--accent);min-height:1.6em}</style>
''' + original[original.index('<dialog id="zoom"'):original.index("$('save').onclick=")]
    template += Path(__file__).with_name('r77-reader-progress.js').read_text('utf8') + '\nshow();\n</script></html>\n'
    local = template.replace("url=src=>(reference?'reader/':'')+src", "url=src=>'r67-culling/reader/'+src").replace('署名见 credits.txt', '署名见 r67-culling/reader/credits.txt')
    assert local != template and 'r67-culling/reader/' in local
    blob = io.BytesIO()
    with zipfile.ZipFile(blob, 'w') as z:
        for name in ['index.html','credits.txt',*sorted(images)]:
            data = template.encode() if name == 'index.html' else checked('reader/'+name)
            z.writestr(zipfile.ZipInfo(name, (2026,12,14,0,0,0)), data, compress_type=zipfile.ZIP_STORED if name.endswith('.png') else zipfile.ZIP_DEFLATED)
    (ROOT/'verification/R77-EYES.html').write_bytes(local.encode())
    OUT.write_bytes(blob.getvalue())
    print(OUT, hashlib.sha256(blob.getvalue()).hexdigest())


if __name__ == '__main__':
    build()
