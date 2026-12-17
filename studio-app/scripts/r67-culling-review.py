"""R67 offline review. Build once with --build. Default mode verifies without writing."""
import argparse
import base64
import hashlib
import html
import io
import json
import math
import re
import subprocess
import zipfile
from collections import Counter
from pathlib import Path

from PIL import Image, ImageOps

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / 'verification/r67-culling'
SCRIPTS = ROOT / 'scripts'
LABELS = '.run/r43-culling-7e62c172-279b-480b-a0b7-ff6cc45ed0e0/labels.frozen.json'
CACHE = 'verification/r31-quality/landmarks.json'
FIX = 'verification/r43-culling-signals/fixture.json'
OLD = '.run/r43-culling-holdout-eval-abd1e5ec-a468-4832-9c9f-af81483f1419/report.json'
ROLL = '.run/r43-culling-roll-7d104f0d-b7c0-4b2c-be46-f95e878b26f2/report.json'
ZIP = '../outputs/闭眼筛片-独立阅片包.zip'
PINS = {
    LABELS: '7cf368c73d54924661c6a9cad6be9747bfa10def8ea81a6ece66292c84ab9f92',
    CACHE: '117efa7f246c1296b7a27e7eb5fda547a41492ac8fd6ac567ae13dfb9f9e9f68',
    FIX: '61747ce92d03bd6ac6f9cea1dba75a326a7217ef59acd535cd4d7ecdcd851bb6',
    OLD: '6b6ca65d2ed413579fe89a0f1e1da32b4eaf087e2a81cede93735a4932e80be7',
    ROLL: '6ae2c5a4424e88bbe26058938da09d64eed646ec0f809d9044ee904ddee23ecd',
    ZIP: 'b0250095bde27cdb09eaa20eb95b7fb3dcb923d28f60cfc0bac4daf2a010d82a',
}
# Face context and near-eye detail in oriented source pixels, chosen from the photos.
# No mesh for these three. The second slot intentionally has no crop.
MANUAL = {
    'closed-eyes-mono.jpg': ([925, 0, 1920, 1271], [1215, 155, 1915, 575]),
    'profile-woman.jpg': ([334, 15, 951, 600], [420, 185, 636, 315]),
    'profile-man.jpg': ([627, 40, 1652, 1320], [1150, 585, 1560, 831]),
}


def sha(data):
    return hashlib.sha256(data).hexdigest()


def encode(obj):
    return json.dumps(obj, ensure_ascii=False, sort_keys=True, separators=(',', ':')).replace('<', '\\u003c')


def clean(text):
    return ' '.join(html.unescape(re.sub('<[^>]+>', '', text)).split())


def local_only(text):
    assert not re.search(r'(?i)(?:[a-z]:[\\/](?!/)|file:/{2}|/Users/|/home/|/mnt/|\\\\[^\\]+\\)', text)


def audit_zip(fixture, photos):
    with zipfile.ZipFile(ROOT / ZIP) as z:
        assert sorted(z.namelist()) == sorted(['阅片.html', '使用说明.txt', '素材署名.txt']) and z.testzip() is None
        page = z.read('阅片.html')
        text = page.decode()
        credits = z.read('素材署名.txt').decode('utf-8-sig')
        local_only(text + credits + z.read('使用说明.txt').decode('utf-8-sig'))
    pack = re.search(r"const pack = '([0-9a-f-]{36})'", text)[1]
    location = ROOT / '.run' / ('r43-eye-ballot-' + pack)
    key_data = (location / 'key.json').read_bytes()
    key = json.loads(key_data)
    report = json.loads((location / 'report.json').read_bytes())
    assert sha(page) == report['pageSha256'] and sha(key_data) == report['keySha256']
    assert key['pack'] == pack and key['fixtureSha256'] == PINS[FIX] and key['evalSha256'] == PINS[OLD]
    assert '画面左眼' in text and '画面右眼' in text
    slides = json.JSONDecoder().raw_decode(text.split('const cases = ', 1)[1])[0]
    labels = {(r['file'], r['target']): r for r in fixture['labels']}
    assert len(slides) == len(labels) == len(key['mapping']) == 11
    assert {(m['file'], m['target']) for m in key['mapping']} == set(labels)
    for idx, (slide, item) in enumerate(zip(slides, key['mapping']), 1):
        assert slide['id'] == item['id'] == f'P{idx:02}' and set(slide) == {'id','image'}
        row = labels[item['file'], item['target']]
        source = photos[item['file']]
        assert source['pageUrl'] in credits and source['license'] in credits and clean(source['author']) in clean(credits)
        with Image.open(ROOT / source['localPath']) as im:
            image = ImageOps.exif_transpose(im).convert('RGB')
            box = [fn(n*v) for fn,n,v in zip([math.floor]*2+[math.ceil]*2, image.size*2, row['region'])]
            expected = image.crop(box)
            expected.thumbnail((940,760), Image.Resampling.LANCZOS)
            payload = base64.b64decode(slide['image'].removeprefix('data:image/png;base64,'), validate=True)
            verify_image(payload, expected)
    return {'photos':10,'targets':11,'eyes':22,'pageSha256':sha(page),'keySha256':sha(key_data),
            'originalCropPixelsMatched':11, 'comparisonInput':OLD}


def verify_image(raw, expected):
    with Image.open(io.BytesIO(raw)) as image:
        assert image.format == 'PNG' and image.mode == 'RGB' and image.size == expected.size
        assert image.tobytes() == expected.tobytes() and not image.getexif() and not image.text


def locate(name, detection, face, result, roll):
    if face is None:
        assert not detection['faces'] and name in MANUAL and result is None
        frame, near = MANUAL[name]
        return frame, [near,None], [dict(hint='UNDETECTED', signal='未检出人脸', geometry='无测量') for _ in range(2)]
    w, h = detection['width'], detection['height']
    x,y,bw,bh = result['crop']
    frame = [math.floor(x),math.floor(y),min(w, math.ceil(x+bw)),min(h, math.ceil(y+bh))]
    mesh = [(x*w,y*h) for x,y,*_ in face['mesh']]
    points = []
    for model, indices in [('modelRight',[33,133,160,144,158,153]), ('modelLeft',[362,263,385,380,387,373])]:
        a,b = [mesh[i] for i in indices[:2]]
        points.append(((a[0]+b[0])/2,(a[1]+b[1])/2,math.dist(a,b),model,indices))
    points.sort()
    assert points[0][0] < points[1][0]
    crops = []
    for eye,(cx,cy,span,model,indices) in zip(result['eyes'],points,strict=True):
        assert all(roll['after']['eyes'][model][k] == eye[k] for k in ('hint','state','ratio'))
        # Cover the lid and margin without including the neighbouring eye centre.
        half = min(span*1.08, (points[1][0]-points[0][0])*.86)
        box = [math.floor(cx-half), math.floor(cy-half*.62), math.ceil(cx+half), math.ceil(cy+half*.62)]
        for i in indices:
            u,v = mesh[i]
            assert box[0] <= u < box[2] and box[1] <= v < box[3]
        crops.append(box)
    return frame, crops, result['eyes']


def assemble():
    for path, digest in PINS.items():
        assert sha((ROOT/path).read_bytes()) == digest, path
    labels, cache, fixture, old, rotation = [json.loads((ROOT/p).read_bytes()) for p in (LABELS,CACHE,FIX,OLD,ROLL)]
    sources = {s['file']:s for s in labels['sources']+fixture['sources']}
    assert len(sources) == len({s['sha256'] for s in sources.values()}) == 18
    for source in sources.values():
        assert sha((ROOT/source['localPath']).read_bytes()) == source['sha256']
    legacy = audit_zip(fixture,sources)
    run = json.loads(subprocess.check_output(['node','scripts/r67-culling-replay.mjs'], cwd=ROOT))
    current = {(r['file'],r['id']):r for r in run['rows']}
    roll = {(r['file'],r['faceId']):r for r in rotation['rows']}
    assert len(current) == 21 and current.keys() == roll.keys()
    baseline = {(r['file'],r['target']):r for r in old['rows']}
    samples = {s['file']:s for s in cache['samples']+fixture['samples']}
    records, images, slides, credits = [], {}, [], []
    counts = {'A':Counter(), 'B':Counter()}
    groups = [('A',labels['labelRecords']),('B',fixture['labels'])]
    for group,rows in groups:
        # Stable order independent of label, hint and historical reader IDs.
        for index,row in enumerate(sorted(rows,key=lambda r:sha(encode([r['file'],r.get('target'),r.get('faceId')]).encode())),1):
            code = f'{group}{index:02}'
            name = row['file']
            prior = baseline[name,row['target']] if group=='B' else None
            if prior:
                assert all(prior[k]==row[k] for k in ('region','eyes','reason')) and prior['matching']=='UNIQUE'
            face_id = (prior or row)['faceId']
            source, sample = sources[name], samples[name]
            d = sample['metrics']['faceDetection']
            assert d['sourceSha256']==source['sha256']==sample['sourceSha256']
            face = next((f for f in d['faces'] if f['id']==face_id),None)
            frame, crops, eyes = locate(name,d,face,current.get((name,face_id)),roll.get((name,face_id)))
            sides = ['画面左眼','画面右眼'] if face else ['近侧 / 唯一入画眼','另一侧 / 画外眼']
            with Image.open(ROOT/source['localPath']) as original:
                image = ImageOps.exif_transpose(original).convert('RGB')
                w,h = image.size
                assert (w,h)==(d['width'],d['height'])
                def render(tag, box, limit=None):
                    if box is None:
                        return None
                    x,y,r,b = box
                    assert 0 <= x < r <= w and 0 <= y < b <= h
                    pic = image.crop(box)
                    if limit:
                        pic.thumbnail(limit, Image.Resampling.LANCZOS)
                    buf = io.BytesIO()
                    pic.save(buf, 'PNG')
                    raw = buf.getvalue()
                    verify_image(raw, pic)
                    filename = f'images/{tag}.png'
                    assert images.setdefault(filename,raw)==raw
                    return dict(src=filename,box=box,size=pic.size,sha256=sha(raw))
                photo = render('scene-'+source['sha256'][:10], [0,0,w,h], (650,490))
                portrait = render(code+'-face',frame,(750,660))
                for i,(eye,box,side,label) in enumerate(zip(eyes,crops,sides,row['eyes'],strict=True)):
                    if box:
                        assert frame[0]<=box[0]<box[2]<=frame[2] and frame[1]<=box[1]<box[3]<=frame[3], code
                    eye.update(position=side,detail=render(code+f'-{i+1}',box),previous=label)
                    if prior:
                        eye['legacyBallotHint']=prior['hints'][i]
                    counts[group][label,eye['hint']]+=1
            record = dict(id=code, file=name,faceId=face_id,target=row.get('target'),sourceSha256=source['sha256'],
                          placement='landmarks' if face else 'manual-context',scene=photo,face=portrait,eyes=eyes,reason=row['reason'])
            records.append(record)
            slides.append(dict(id=code,scene=photo['src'],frame=[frame[0]/w,frame[1]/h,(frame[2]-frame[0])/w,(frame[3]-frame[1])/h],
                               face=portrait['src'],details=[e['detail']['src'] if e['detail'] else None for e in eyes],sides=sides))
            credits.append(f"{code}  {clean(source['author'])}  ·  {source['license']}\n{source['pageUrl']}\n{source['licenseUrl']}")
    assert len(records)==24 and len(images)==87 and len({(r['file'],r['faceId']) for r in records})==24
    assert [sum(c.values()) for c in counts.values()]==[26,22]
    assert [c['CLOSED','CLOSED'] for c in counts.values()]==[1,5]
    assert [(r['file'],i) for r in records for i,e in enumerate(r['eyes']) if e.get('legacyBallotHint',e['hint'])!=e['hint']]==[('andy.jpg',1)]
    attribution = '实拍原片按人物及眼区裁切，概览和人脸另缩小。各图沿用所列原许可。原图标题可能影响判断，建议交卷后阅读。\n\n'+'\n\n'.join(credits)+'\n'
    pack = sha(encode([slides,{p:sha(b) for p,b in images.items()}]).encode())
    template = (SCRIPTS/'r67-culling-page.html').read_text('utf-8-sig')
    files = {'reader/'+p:b for p,b in images.items()}
    files['reader/credits.txt'] = attribution.encode('utf8')
    for page,reference in [('reader/index.html',None),('compare.html',records)]:
        content = template.replace('/*DATA*/null',encode(dict(pack=pack,slides=slides,reference=reference)))
        if not reference:
            content = re.sub(r'/\*ADMIN\*/.*?/\*ENDADMIN\*/', '', content, flags=re.S)
            assert all(n not in content for n in sources) and not any(tag in content for tag in ('NARROW_SIGNAL', 'OPEN_SIGNAL', 'legacyBallotHint', '旧标注依据'))
        files[page]=content.encode()
    report = dict(pack=pack,history=PINS,legacy=legacy,runtime=run['hashes'],sources=[{
        k:clean(src[k]) for k in ('file','author','license','pageUrl','licenseUrl','sha256','localPath')
    } for src in sources.values()],rows=records,previousBySignal={g:{'/'.join(k):n for k,n in c.items()} for g,c in counts.items()},
        humanReviewReceived=False,eyeQualityAccepted=False,freshInference=False,
        files={p:sha(b) for p,b in files.items()})
    files['evidence.json']=(json.dumps(report,indent=2,ensure_ascii=False)+'\n').encode()
    for p,b in files.items():
        if not p.endswith('.png'):
            local_only(b.decode())
    return files, report


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    modes=parser.add_mutually_exclusive_group()
    modes.add_argument('--build',action='store_true')
    modes.add_argument('--check',action='store_true')
    args=parser.parse_args()
    if not __debug__:
        raise RuntimeError('Run without -O')
    files,report=assemble()
    if args.build:
        assert not OUT.is_symlink() and not OUT.is_junction() and not (OUT/'reader').exists()
        assert not any((OUT/p).exists() for p in files)
        (OUT/'reader/images').mkdir(parents=True)
        for p,b in files.items():
            with (OUT/p).open('xb') as dest:
                dest.write(b)
    assert {p.relative_to(OUT).as_posix() for p in (OUT/'reader').rglob('*') if p.is_file()}=={p for p in files if p.startswith('reader/')}
    for p,b in files.items():
        assert (OUT/p).read_bytes()==b,p
    print('Verified',len(files),'files, including 87 PNGs. R43 ZIP: 11/11 source crops matched.')
    print(encode(report['previousBySignal']))

