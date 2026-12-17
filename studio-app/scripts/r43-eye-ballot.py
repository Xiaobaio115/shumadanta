"""Prepare anonymous eye crops for local review, or compare a completed ballot offline."""
import argparse
import base64
import hashlib
import html
import io
import json
import math
import random
import re
import uuid
import zipfile
from pathlib import Path

from PIL import Image, ImageOps

ROOT = Path(__file__).resolve().parents[1]
FIXTURE = ROOT / 'verification/r43-culling-signals/fixture.json'
PHOTOS = ROOT / '.run/r43-culling-holdout-dcc052f7-a858-4232-af42-9d507ada6634/images'
EVAL = ROOT / '.run/r43-culling-holdout-eval-abd1e5ec-a468-4832-9c9f-af81483f1419/report.json'
VALID = {'OPEN', 'CLOSED', 'UNKNOWN'}


def unique_keys(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError('复核文件含重复字段 ' + key)
        result[key] = value
    return result


def read(path):
    return json.loads(path.read_text('utf8'), object_pairs_hook=unique_keys)


def write(path, value):
    with path.open('x', encoding='utf8') as f:
        json.dump(value, f, ensure_ascii=False, indent=2)


def digest(path):
    with path.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()


def prepare():
    fixture = read(FIXTURE)
    sources = {s['file']: s for s in fixture['sources']}
    rows = list(fixture['labels'])
    random.SystemRandom().shuffle(rows)
    code = str(uuid.uuid4())
    folder = ROOT / '.run' / ('r43-eye-ballot-' + code)
    folder.mkdir()
    slides, credits, mapping = [], [], []
    for index, row in enumerate(rows, 1):
        src = sources[row['file']]
        path = PHOTOS / row['file']
        assert digest(path) == src['sha256']
        with Image.open(path) as im:
            im = ImageOps.exif_transpose(im).convert('RGB')
            w, h = im.size
            box = [int(math.floor(v*n)) if i < 2 else int(math.ceil(v*n)) for i,(v,n) in enumerate(zip(row['region'], [w,h,w,h]))]
            thumb = im.crop(box)
            thumb.thumbnail((940,760), Image.Resampling.LANCZOS)
            buffer = io.BytesIO()
            thumb.save(buffer, 'PNG', optimize=True)
        item = f'P{index:02d}'
        slides.append({'id':item,'image':'data:image/png;base64,'+base64.b64encode(buffer.getvalue()).decode()})
        mapping.append({'id':item,'file':row['file'],'target':row['target']})
        author = html.unescape(re.sub('<[^>]+>', '', src['author']))
        credits.append(f"{src['title']} | {author} | {src['license']} | {src['pageUrl']} | {src['licenseUrl']}")
    template = Path(__file__).with_name('r43-eye-ballot-template.html')
    page = template.read_text('utf8').replace('/*CASES*/[]',json.dumps(slides)).replace('PACK_ID',code)
    (folder/'阅片.html').write_text(page,'utf8')
    (folder/'素材署名.txt').write_text('源照片按人物区域裁切和缩小，供本机复核。\n'+'\n'.join(sorted(set(credits))), 'utf8')
    write(folder/'key.json', {'pack':code,'mapping':mapping,'fixtureSha256':digest(FIXTURE),'evalSha256':digest(EVAL)})
    write(folder/'report.json', {'status':'ready-for-review','humanReviewReceived':False,'photos':len(set(r['file'] for r in rows)),'targets':len(rows),'eyes':2*len(rows),'pageSha256':digest(folder/'阅片.html'),'keySha256':digest(folder/'key.json'),'fixtureSha256':digest(FIXTURE),'modelReportSha256':digest(EVAL)})
    print(folder)


def reviewer_zip(folder, destination):
    manifest = read(folder/'report.json')
    if digest(folder/'阅片.html') != manifest['pageSha256'] or digest(folder/'key.json') != manifest['keySha256']:
        raise ValueError('当前阅片页与冻结编号不匹配')
    if not read(folder/'key.json')['fixtureSha256'] == digest(FIXTURE):
        raise ValueError('来源与冻结素材不匹配')
    instructions = ('数码蛋挞 · 独立眼部复核\n\n'
        '1. 将整个压缩包解压，再用浏览器打开“阅片.html”。断网也能填写。\n'
        '2. 逐人判断画面左、右各一只眼睛，按实际所见选择睁眼、闭眼或无法判断。\n'
        '3. 填写期间保持页面打开。可以翻回修改，刷新会重置尚未导出的选择。\n'
        '4. 完成全部判断后点“导出复核记录”，把下载的 JSON 交回项目负责人。\n'
        '5. 素材署名中含原照片标题，建议完成后查阅。作者与各自许可列在署名文件中。\n')
    credit = (folder/'素材署名.txt').read_text('utf8') + '\n本包的人像裁切沿用各原图的对应许可。\n'
    with zipfile.ZipFile(destination,'x',compression=zipfile.ZIP_DEFLATED) as archive:
        archive.write(folder/'阅片.html','阅片.html')
        archive.writestr('使用说明.txt',instructions.encode('utf-8-sig'))
        archive.writestr('素材署名.txt',credit.encode('utf-8-sig'))
    print(destination)


def compare(key_path, ballot_path):
    key, ballot = read(key_path), read(ballot_path)
    if key['fixtureSha256'] != digest(FIXTURE) or key['evalSha256'] != digest(EVAL):
        raise ValueError('复核材料或基线版本不一致')
    if ballot.get('pack') != key['pack'] or ballot.get('schema') != 1:
        raise ValueError('复核材料编号或文件格式不匹配')
    answers = ballot['answers']
    if not isinstance(answers, dict) or set(answers) != {r['id'] for r in key['mapping']}:
        raise ValueError('目标缺失或重复')
    baseline = {(r['file'],r['target']):r for r in read(EVAL)['rows']}
    comparisons = []
    for item in key['mapping']:
        marks = answers[item['id']]
        if not isinstance(marks,list) or len(marks) != 2 or not all(x in VALID for x in marks):
            raise ValueError('每人需要两个有效眼部判断')
        row = baseline[(item['file'],item['target'])]
        for side,mark,old,hint in zip(['画面左','画面右'],marks,row['eyes'],row['hints']):
            comparisons.append({'id':item['id'],'side':side,'review':mark,'previous':old,'modelHint':hint,'needsDiscussion':mark!=old})
    tally = {state: {} for state in sorted(VALID)}
    for eye in comparisons:
        by_hint = tally[eye['review']]
        hint = eye['modelHint']
        by_hint[hint] = by_hint.get(hint, 0) + 1
    result = key_path.parent / ('comparison-'+str(uuid.uuid4())+'.json')
    write(result, {'pack':key['pack'],'ballotSha256':digest(ballot_path),'disagreements':sum(r['needsDiscussion'] for r in comparisons),'rows':comparisons,'hintsByReaderLabel':tally,'stageClosure':False})
    print(result)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--reviewer-zip',nargs=2,type=Path,metavar=('KIT','ZIP'))
    mode.add_argument('--compare',nargs=2,type=Path,metavar=('KEY','BALLOT'))
    args = parser.parse_args()
    if args.reviewer_zip:
        reviewer_zip(*args.reviewer_zip)
    elif args.compare:
        compare(*args.compare)
    else:
        prepare()
