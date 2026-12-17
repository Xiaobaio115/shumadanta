"""Generate offline review assets for one pinned R78 export. Use -B and --check to verify only."""
import argparse
import hashlib
import io
import json
import sys
from pathlib import Path

from PIL import Image, ImageCms

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / 'verification/r78-sr-review'
REPORT = ROOT / '.run/r78-sr-live-d13f8721-2d17-42a2-acb0-84728d6ba1fe/report.json'
REPORT_HASH = 'b2d5d67b49b32f8cc3d31ccdc621f1873691421bfc1619b76885df9e395c1168'
REGIONS = [
    ('eye', '眉眼', 1380, 804, '沿眉毛和下眼睑查看细线是否连续，留意眼白与皮肤交界处。'),
    ('glasses', '镜框', 2624, 882, '沿镜框的亮边查看有无重复轮廓，再对照镜片内的反光。'),
    ('cheek', '脸颊', 2752, 1144, '查看肤色过渡和小斑点，区分已有纹理、平滑区域和新增颗粒。'),
    ('hair', '发梢', 2384, 456, '从浅色背景向深色头发看，检查细小卷发与背景之间的边界。'),
    ('denim', '牛仔布', 1660, 1320, '沿布料接缝查看针脚和织纹是否仍可分辨，有无异常重复的线条。'),
    ('road', '路面', 264, 924, '对照斜线两侧的路面颗粒，留意边缘台阶和明暗光晕。'),
]


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def verified(path, expected):
    data = path.read_bytes()
    require(digest(data) == expected, f'Input hash changed: {path}')
    return data


def inputs():
    report = json.loads(verified(REPORT, REPORT_HASH))
    src, export = report['source'], report['export']
    require(report['status'] == 'passed' and len(report['checks']) == 8 and
            all(c['passed'] for c in report['checks']), 'Incomplete live report')
    proof, metadata = [json.loads(verified(ROOT / src[key], src[key + 'Sha256']))['query']['pages'][str(src['id'])]
                       for key in ('sourceEvidence', 'metadataEvidence')]
    wikitext = proof['revisions'][0]['slots']['main']['*']
    info = metadata['imageinfo'][0]
    tags = info['extmetadata']
    require(proof['title'] == metadata['title'] == src['title'] and src['author'] == 'Abiba Pauline'
            and src['author'] in wikitext and src['author'] in tags['Artist']['value']
            and '{{self|cc-by-4.0}}' in wikitext and info['descriptionurl'] == src['pageUrl']
            and tags['LicenseShortName']['value'] == src['license'] == 'CC BY 4.0'
            and tags['LicenseUrl']['value'] == src['licenseUrl'], 'Unverified attribution or license')
    raw = verified(ROOT / src['original'], src['sha256'])
    verified(ROOT / src['isolatedCopy'], src['sha256'])
    require(hashlib.sha1(raw).hexdigest() == info['sha1'] == src['repositorySha1'], 'Original differs from Commons')
    record, = [r for r in report['records'] if r['jobId'] == export['jobId']]
    recipe = record['request']['recipe']
    require(record['artifact']['role'] == 'EXPORT' and record['revisionId'] == export['revisionId']
            and record['artifact']['sha256'] == record['sha256'] == export['sha256']
            and record['file'] == export['file'] and recipe == report['checks'][4]['result']['finalRecipe']
            and recipe['source']['originalSha256'] == src['sha256'], 'Export provenance mismatch')
    original = Image.open(io.BytesIO(raw))
    output = Image.open(io.BytesIO(verified(ROOT / export['file'], export['sha256'])))
    require(original.size == (3088, 2316) and original.getexif().get(274) == 1
            and original.mode == output.mode == 'RGB' and output.format == 'PNG', 'Unexpected image format')
    framing = recipe['framing']
    require(not any(framing[k] for k in ('flipX', 'flipY', 'rotateQuarterTurns'))
            and framing['crop'] == report['fit']['crop'], 'Unexpected framing')
    worker = 'worker/studio_worker/recipe.py'
    verified(ROOT / worker, report['workerSources'][worker])
    sys.path.insert(0, str(ROOT / 'worker'))
    from studio_worker.recipe import crop_box
    box = crop_box(*original.size, framing['crop'])
    x, y, x2, y2 = box
    scale = recipe['detail']['superResolution']['scale']
    require(box == (101, 76, 2987, 2240) and scale == 2 and
            ((x2-x)*scale, (y2-y)*scale) == output.size == tuple(export['dimensions']), 'Crop mismatch')
    manifest = dict(report=REPORT.relative_to(ROOT).as_posix(), reportSha256=REPORT_HASH, source=src,
                    export=export, framing=framing, detail=recipe['detail'], crop=list(box),
                    coordinates='Pixels from top left, [left, top, right, bottom), right and bottom excluded.',
                    changes='Overview resized from original. Detail pairs cropped losslessly from original and processed export with their respective ICC profiles.',
                    regions=[])
    return manifest, original, output


def main(check):
    manifest, original, output = inputs()
    if not check:
        OUT.mkdir(exist_ok=True)

    def asset(image, name, box=None):
        profile = image.info['icc_profile']
        patch = image.crop(box) if box else image.resize((772, 579), Image.Resampling.LANCZOS)
        path = OUT / name
        if not check:
            options = dict(lossless=True, method=6) if box else dict(quality=84, optimize=True)
            patch.save(path, icc_profile=profile, **options)
        data = path.read_bytes()
        with Image.open(io.BytesIO(data)) as stored:
            require(stored.size == patch.size and stored.info['icc_profile'] == profile, name)
            if box:
                require(stored.mode == 'RGB' and stored.tobytes() == patch.tobytes(), f'Pixel mismatch: {name}')
        return dict(file=name, box=box, size=list(patch.size), bytes=len(data), sha256=digest(data),
                    profile=ImageCms.getProfileDescription(ImageCms.getOpenProfile(io.BytesIO(profile))).strip())

    manifest['overview'] = asset(original, 'overview.jpg')
    left, top, right, bottom = manifest['crop']
    for key, name, x, y, hint in REGIONS:
        box = [x, y, x+224, y+168]
        require(left <= x and top <= y and box[2] <= right and box[3] <= bottom, key)
        mapped = [2*(n-offset) for n, offset in zip(box, (left, top, left, top))]
        manifest['regions'].append(dict(id=key, name=name, hint=hint,
                                        original=asset(original, key+'-original.webp', box),
                                        export=asset(output, key+'-export.webp', mapped)))
    file = OUT / 'manifest.json'
    if check:
        require(json.loads(file.read_bytes()) == manifest, 'Manifest differs from verified assets')
    else:
        file.write_text(json.dumps(manifest, ensure_ascii=False, indent=2)+'\n', encoding='utf-8')
        # Local file pages cannot reliably fetch adjacent JSON. Embed only the region index.
        html = OUT.parent / 'R78-SR-REVIEW.html'
        if html.exists():
            before, index = html.read_text('utf-8').split('<script id="regions" type="application/json">')
            _, after = index.split('</script>', 1)
            html.write_text(before+'<script id="regions" type="application/json">'+
                            json.dumps(manifest['regions'], ensure_ascii=False, separators=(',', ':'))+
                            '</script>'+after, encoding='utf-8')
    print(f"Verified {len(REGIONS)} pairs: RGB pixels, ICC profiles, provenance and crop {manifest['crop']}")


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--check', action='store_true', help='Verify existing materials without writing files')
    main(parser.parse_args().check)

