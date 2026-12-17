"""Paired FAST replay with and without the downstream clarity pass."""
import importlib.util
import json
from pathlib import Path
import tempfile
import shutil
from PIL import Image

script = Path(__file__).resolve()
spec = importlib.util.spec_from_file_location('chain',script.with_name('r70-denoise-chain.py'))
chain = importlib.util.module_from_spec(spec)
spec.loader.exec_module(chain)
original = chain.make_task


def task(item, source):
    result = original(item,source)
    result['job']['request']['recipe']['detail']['clarity'] = item['clarity']
    return result


def main():
    chain.make_task = task
    ref = chain.OUT/'results.json'
    prior = json.loads(ref.read_text('utf8'))
    paths = [script,ref]
    hashes = {p.relative_to(chain.ROOT).as_posix():chain.file_hash(p) for p in paths}
    assert all(chain.file_hash(chain.ROOT/k)==v for k,v in prior['sha256'].items())
    groups = []
    seq = [chain.BASE,(.12,chain.A),(.85,chain.A),chain.BASE,(.85,chain.A),(.12,chain.A),chain.BASE]
    refs = {(j['seq'][0][0],.1):j['batch'][0]['pixels'] for g in prior['groups'] for j in g['jobs']
            if j['tag'] in ('ref0','ref1','ref3')}
    with tempfile.TemporaryDirectory(dir=chain.OUT,prefix='paired-') as temp:
        root = Path(temp)
        path = root/'originals/singer.jpg'
        path.parent.mkdir()
        shutil.copyfile(chain.PHOTO,path)
        source = dict(storageKey='originals/singer.jpg',size=path.stat().st_size,sha256=chain.file_hash(path))
        settings = chain.Settings(root,'','','offline',chain.Limits())
        runs = [dict(chain.job('single'+str(i),seq=[q]),clarity=0) for i,q in enumerate(seq[:3])]
        runs += [dict(chain.job('replay'+str(i),mode='session',seq=seq),clarity=v) for i,v in enumerate((0,.1,0))]
        for run in runs:
            g = chain.group(settings,source,[run])
            j = g['jobs'][0]
            for i,(row,(amount,_)) in enumerate(zip(j['batch'],j['seq'])):
                out = row['outputs'][0]
                p = root/out['tempKey']
                assert chain.file_hash(p)==out['sha256']
                with Image.open(p) as im:
                    assert im.size==(1600,1068)
                    row['pixels'] = chain.pixels(im)
                key = amount,run['clarity']
                if j['mode']=='direct':
                    refs[key] = row['pixels']
                else:
                    assert row['pixels']==refs[key]
                    assert row['probe']['path']==('hit' if i else 'build')
            groups.append(g)
        assert len(set(refs.values()))==6 and not any(root.rglob('*.part'))
    stats = {}
    for clarity in (0,.1):
        rows = [row for g in groups for j in g['jobs'] if j['mode']=='session' and j['clarity']==clarity
                for row in j['batch'][1:]]
        stats[str(clarity)] = {k:chain.stats([r['probe'][k] for r in rows]) for k in ('taskMs','denoiseMs','rssMiB')}
        stats[str(clarity)].update({k:chain.stats([r['metrics'][k] for r in rows]) for k in ('decodeMs','renderMs','encodeMs')})
    assert all(chain.file_hash(chain.ROOT/k)==v for k,v in {**prior['sha256'],**hashes}.items())
    (chain.OUT/'paired.json').write_text(json.dumps(dict(sha256=hashes,groups=groups,stats=stats,matched=21),indent=2)+'\n','utf8')
    print(stats)


if __name__=='__main__':
    main()
