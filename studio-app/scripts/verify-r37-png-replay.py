"""R37 lossless PNG replay: exact RGBA and ICC except creation date bytes 24..35.
ICC.1:2010 section 7.2.8: https://www.color.org/specification/ICC1v43_2010-12.pdf
This comparator never changes either input or treats pixel differences as tolerance.
"""
from PIL import Image, ImageCms
from io import BytesIO
import hashlib, json, sys
from pathlib import Path

def require(ok, message):
    if not ok: raise ValueError(message)
def sha(raw): return hashlib.sha256(raw).hexdigest()
def compare(first, second):
    paths = [Path(first), Path(second)]
    require(all(p.suffix.lower() == '.png' and p.name.lower() != 'contact.jpg' for p in paths), 'PNG only')
    with Image.open(paths[0]) as a, Image.open(paths[1]) as b:
        require(a.format == b.format == 'PNG', 'PNG format required')
        a.load(); b.load()
        require(a.size == b.size, 'Dimensions differ')
        pixels = [im.convert('RGBA').tobytes() for im in (a,b)]
        require(pixels[0] == pixels[1], 'RGBA pixels differ')
        profiles = [im.info.get('icc_profile', b'') for im in (a,b)]
        for p in profiles:
            require(len(p) >= 128 and len(p) == int.from_bytes(p[:4], 'big') and p[36:40] == b'acsp', 'Valid ICC profile required')
            require('sRGB' in ImageCms.getProfileName(ImageCms.ImageCmsProfile(BytesIO(p))), 'Expected sRGB profile')
        normalize = lambda p: p[:24] + bytes(12) + p[36:]
        require(normalize(profiles[0]) == normalize(profiles[1]), 'ICC differs outside creation timestamp')
        require({k:v for k,v in a.info.items() if k!='icc_profile'} == {k:v for k,v in b.info.items() if k!='icc_profile'}, 'Other PNG metadata differs')
        files = [p.read_bytes() for p in paths]
        return {'passed': True, 'dimensions': list(a.size), 'rgbaSha256': sha(pixels[0]), 'changedPixels': 0,
            'iccSha256': [sha(p) for p in profiles], 'iccExceptCreationTimestampSha256': sha(normalize(profiles[0])),
            'iccDifferingOffsets': [i for i,(x,y) in enumerate(zip(*profiles)) if x!=y],
            'ignoredICCByteRange': [24,35], 'filesByteIdentical': files[0] == files[1], 'fileSha256': [sha(p) for p in files],
            'scope': 'Exact decoded RGBA and all other ICC/PNG metadata; not visual quality certification'}
if __name__ == '__main__':
    require(len(sys.argv)==3, 'Provide exactly two PNGs')
    print(json.dumps(compare(sys.argv[1],sys.argv[2]),ensure_ascii=False))
