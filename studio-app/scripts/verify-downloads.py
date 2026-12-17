"""Independently inspect native browser downloads from verify-app.mjs."""
from pathlib import Path
import hashlib
import io
import json
import sys
import numpy as np
from PIL import Image, ImageCms


def validate(report_path):
    report_path = Path(report_path).resolve()
    report = json.loads(report_path.read_text(encoding='utf-8-sig'))
    app = Path(__file__).resolve().parents[1]
    run = app / report['runDirectory']
    checks = []
    for item in report['downloads']:
        file = Path(item['path'])
        artifact = item['artifact']
        assert file.resolve().is_relative_to(run.resolve())
        raw = file.read_bytes()
        assert hashlib.sha256(raw).hexdigest() == artifact['sha256']
        assert len(raw) == artifact['size']
        is_portrait = item['photoId'] == report['photoId']
        source_path = app / 'assets/samples/astronaut.png' if is_portrait else run / 'coffee.jpg'
        with Image.open(source_path) as source:
            source.load()
            if source.info.get('icc_profile'):
                converted = ImageCms.profileToProfile(source, ImageCms.ImageCmsProfile(io.BytesIO(source.info['icc_profile'])), ImageCms.createProfile('sRGB'), outputMode='RGB')
            else:
                converted = source.convert('RGB')
            pixels = np.asarray(converted, dtype=np.float64) / 255.0
            source_size = source.size
        expected_ev = (1 if artifact['mime'] == 'image/png' else -1) if is_portrait else 0
        if expected_ev:
            linear = np.where(pixels <= 0.04045, pixels / 12.92, ((pixels + 0.055) / 1.055) ** 2.4)
            linear = np.clip(linear * (2 ** expected_ev), 0, 1)
            pixels = np.where(linear <= 0.0031308, linear * 12.92, 1.055 * linear ** (1 / 2.4) - 0.055)
        expected = np.rint(np.clip(pixels, 0, 1) * 255)
        with Image.open(file) as output:
            output.load()
            assert output.size == source_size == (artifact['width'], artifact['height'])
            assert Image.MIME[output.format] == artifact['mime']
            profile = ImageCms.ImageCmsProfile(io.BytesIO(output.info['icc_profile']))
            assert 'srgb' in ImageCms.getProfileDescription(profile).lower()
            actual = np.asarray(output.convert('RGB'), dtype=np.float64)
            delta = np.abs(actual - expected)
            if output.format == 'PNG':
                assert float(delta.max()) <= 1, f'PNG max delta: {delta.max()}'
            else:
                assert float(delta.mean()) < 4, f'JPEG mean delta: {delta.mean()}'
        checks.append({'file': file.name, 'format': artifact['mime'], 'dimensions': source_size, 'expectedExposureEv': expected_ev, 'maxChannelError': round(float(delta.max()), 4), 'meanChannelError': round(float(delta.mean()), 4), 'sha256': artifact['sha256'], 'status': 'passed'})
    assert checks, 'No native downloads to validate'
    originals = report.get('sourceHashes', {})
    for relative, digest in originals.items():
        assert hashlib.sha256((app / relative).read_bytes()).hexdigest() == digest
    return {'status': 'passed', 'downloads': checks, 'sharedOriginalHashesVerified': len(originals)}


if __name__ == '__main__':
    print(json.dumps(validate(sys.argv[1]), ensure_ascii=True))
