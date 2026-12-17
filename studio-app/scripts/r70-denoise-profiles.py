"""Reproduce cross-process file differences on two real R68 FAST outputs."""
import importlib.util
import json
from pathlib import Path
import tempfile
import shutil
import time
import struct
from PIL import Image

script = Path(__file__).resolve()
spec = importlib.util.spec_from_file_location('chain',script.with_name('r70-denoise-chain.py'))
chain = importlib.util.module_from_spec(spec)
spec.loader.exec_module(chain)


def main():
    ref = chain.OUT/'results.json'
    prior = json.loads(ref.read_text('utf8'))
    hashes = {p.relative_to(chain.ROOT).as_posix():chain.file_hash(p) for p in (script,ref)}
    assert all(chain.file_hash(chain.ROOT/k)==v for k,v in prior['sha256'].items())
    groups, profiles, normalized = [], [], []
    with tempfile.TemporaryDirectory(dir=chain.OUT,prefix='profiles-') as temp:
        root = Path(temp)
        path = root/'originals/singer.jpg'
        path.parent.mkdir()
        shutil.copyfile(chain.PHOTO,path)
        source = dict(storageKey='originals/singer.jpg',size=path.stat().st_size,sha256=chain.file_hash(path))
        settings = chain.Settings(root,'','','offline',chain.Limits())
        for i in range(2):
            if i:
                time.sleep(1.05)
            g = chain.group(settings,source,[chain.job(f'check{i}')])
            row = g['jobs'][0]['batch'][0]
            out = row['outputs'][0]
            p = root/out['tempKey']
            assert chain.file_hash(p)==out['sha256']
            with Image.open(p) as im:
                assert im.size==(1600,1068)
                row['pixels'] = chain.pixels(im)
                assert row['pixels']==prior['groups'][0]['jobs'][0]['batch'][0]['pixels']
                profile = im.info['icc_profile']
                profiles.append(profile)
                row['iccCreated'] = struct.unpack('>6H',profile[24:36])
            data = p.read_bytes()
            assert data.count(profile)==1
            normalized.append(data.replace(profile,profile[:24]+bytes(12)+profile[36:]))
            groups.append(g)
        offsets = [k for k,(a,b) in enumerate(zip(*profiles)) if a!=b]
        assert normalized[0]==normalized[1] and all(24<=i<36 for i in offsets)
    report = dict(sha256=hashes,groups=groups,iccChangedBytes=offsets,equalAfterMaskingProfileDate=True)
    (chain.OUT/'profiles.json').write_text(json.dumps(report,indent=2)+'\n','utf8')
    print(offsets)


if __name__=='__main__':
    main()
