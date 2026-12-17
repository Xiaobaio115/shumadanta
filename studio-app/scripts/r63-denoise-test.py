"""Offline R63 evaluation. Run with python -B. Only R63 outputs are created."""
import sys
sys.dont_write_bytecode = True
from pathlib import Path
import hashlib, json, runpy, time
import numpy as np
import cv2
import PIL
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
V = ROOT/'verification'
OUT = V/'r63-denoise'
S = ROOT/'scripts'
CPU = S/'r63-denoise-cpu.py'
alg = runpy.run_path(str(CPU))
filter63, H = alg['denoise'], alg['HALO']
cv2.setNumThreads(1)
cv2.ocl.setUseOpenCL(False)
# All legacy imports use the frozen R60 snapshot. No product paths.
base = runpy.run_path(str(S/'r60-detail-analyze.py'))
from studio_worker import creative
assert Path(creative.__file__).resolve() == V/'r60-detail/source/studio_worker/creative.py'


def digest(p):
    with p.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()


def read(p):
    return json.loads((V/p).read_text(encoding='utf-8-sig'))


def sheet(name, tiles, columns=3):
    w, h = tiles[0][1].size
    canvas = Image.new('RGB', ((w+6)*columns-6, (h+24)*((len(tiles)+columns-1)//columns)), '#1d2026')
    draw = ImageDraw.Draw(canvas)
    for i, (label, im) in enumerate(tiles):
        assert im.size == (w, h)
        x, y = i%columns*(w+6), i//columns*(h+24)
        draw.text((x+5,y+4), label, fill='white')
        canvas.paste(im, (x,y+24))
    canvas.save(OUT/name, compress_level=4)


def check():
    rng = np.random.default_rng(630)
    a = rng.integers(0,256,(113,147,4),dtype=np.uint8)
    a[...,3] = 255
    a[60,70,3], a[27,24,3] = 0, 128
    b = filter63(a)
    assert np.array_equal(a,filter63(a,0)) and np.array_equal(b[...,3],a[...,3])
    assert np.array_equal(b,filter63(a)) and np.any(b != a)
    c = a.copy()
    c[c[...,3]!=255,:3] = 0
    opaque = a[...,3]==255
    assert np.array_equal(filter63(c)[opaque],b[opaque])
    assert np.array_equal(a[~opaque], b[~opaque])
    for src in (a, a[...,:3]):
        ref = filter63(src)
        for y in range(0,113,37):
            for x in range(0,147,41):
                i,j = max(0,y-H),max(0,x-H)
                tile = filter63(src[i:y+37+H,j:x+41+H])
                assert np.array_equal(tile[y-i:y-i+37,x-j:x-j+41],ref[y:y+37,x:x+41])
    return ['off','deterministic','alpha','hidden and partial isolation','RGB and RGBA tiled equality']


def photos():
    p = read('r61-denoise/protocol.json')
    prior = {r['id']:r for r in read('r61-denoise/objective-review.json')['rows']}
    rows = []
    for s in p['samples']:
        path = ROOT/s['neutral']
        assert digest(path)==s['neutralSha256']
        with Image.open(path) as image:
            assert list(image.size)==s['size'] and image.mode=='RGB'
            for key, box in s['crops'].items():
                name = s['id']+'/'+key
                row = prior[name]
                assert row['box']==box
                x,y,r,b = box
                w,h = r-x,b-y
                l,t = max(0,x-H),max(0,y-H)
                ctx = np.array(image.crop((l,t,min(image.width,r+H),min(image.height,b+H))))
                core = np.s_[y-t:y-t+h,x-l:x-l+w]
                stats = {}
                start = time.perf_counter()
                result = filter63(ctx,stats=stats)[core]
                elapsed = time.perf_counter()-start
                diff = result.astype(int)-ctx[core]
                assert np.all(diff == diff[:,:,:1])
                with Image.open(ROOT/row['sheet']) as old:
                    tiles = []
                    for i, label in enumerate(('Neutral','Legacy median','R60 protected median','R61 NLM (archived)')):
                        xx, yy = i%2*(w+12),i//2*(h+40)+28
                        tiles.append((label,old.crop((xx,yy,xx+w,yy+h))))
                assert np.array_equal(ctx[core],np.asarray(tiles[0][1]))
                im = Image.fromarray(result)
                metrics = row['metrics'].copy()
                # Verify historical panel positions against archived measurements.
                for k, (_, tile) in zip(('neutral','legacy','r60','r61'),tiles):
                    Y = np.asarray(tile,dtype=float) @ [.2126,.7152,.0722]
                    hp = (Y-base['_box'](Y,1))[5:-5,5:-5]
                    assert abs(np.sqrt(np.mean(hp**2))-metrics[k]['highPassLumaRms']) < 1e-8
                metrics['r63'] = base['diagnostics'](tiles[0][1],im)
                resid = Image.fromarray(np.clip(128-12*diff[:,:,0],0,255).astype('uint8'))
                dest = name.replace('/','-')+'.png'
                sheet(dest,tiles+[('R63 two bands',im),('Removed Y x12 + 128',resid)])
                rows.append(dict(id=name,box=box,sheet=dest,sourceSheetSha256=digest(ROOT/row['sheet']),
                                 contextStats=stats,filterSeconds=elapsed,metrics=metrics))
                print(name, 'HP/grad neutral legacy R60 R61 R63', ' '.join('%.3f/%.3f'%(m['highPassLumaRms'],m['coherentGradientError']) for m in metrics.values()),flush=True)
    assert len(rows)==len(prior)==17
    return rows


def chart():
    y,x = np.indices((160,160))
    rng = np.random.default_rng(63)
    # Fixed texture is part of the ground truth, noise realizations are independent.
    ridges = np.zeros_like(x)
    for n in range(12,150,16):
        ridges[n,12:148] = (-1)**(n//16)*32
    curves = 28*((y-np.rint(.42*x+5*np.sin(x/19)))%17==0)
    weave = 9*np.cos(2*np.pi*(x+y)/5)+7*np.sin(2*np.pi*(x-y)/4)
    dots = -16*(rng.random(x.shape)<.055)
    grain = rng.standard_normal(x.shape)
    micro = cv2.GaussianBlur(grain,(5,5),.7) - cv2.GaussianBlur(grain,(9,9),1.6)
    parts = [np.zeros_like(x),ridges,curves,weave,dots,4*micro/micro.std()]
    names = ['flat','straight','curved','weave','dots','micro']
    clean = np.rint(128+np.block([parts[:3],parts[3:]])).astype(np.uint8)
    regions = {k:np.s_[i//3*160+12:i//3*160+148,i%3*160+12:i%3*160+148] for i,k in enumerate(names)}
    return clean, regions


def synth():
    clean,regions = chart()
    scenarios = {}
    for case in ('clean','white3','white10','correlated6','impulse'):
        trials = []
        for seed in range(1 if case=='clean' else 6):
            rng = np.random.default_rng(6300+seed)
            z = rng.standard_normal(clean.shape)
            if case=='correlated6':
                z = cv2.GaussianBlur(z,(5,5),.85)
                z = 6*z/z.std()
            elif case=='impulse':
                z = (rng.random(clean.shape)<.02)*np.sign(z)*40
            else:
                z *= {'clean':0,'white3':3,'white10':10}[case]
            src = np.repeat(np.rint(clean+z).clip(0,255).astype('uint8')[...,None],3,axis=2)
            image = Image.fromarray(src)
            methods = {'input':src, 'legacy':np.asarray(creative.apply_detail(image,{'denoise':.35})),
                       'r60':np.asarray(base['candidate'].apply_detail(image,{'denoise':.35})),
                       'r63':filter63(src)}
            if seed==0 and case in ('white10','clean','correlated6'):
                sheet('truth-'+case+'.png',[('Clean truth',Image.fromarray(clean))]+[(k,Image.fromarray(v)) for k,v in methods.items()]+[('R63 error x5 + 128',Image.fromarray(np.clip(128+5*(methods['r63'][...,0].astype(int)-clean),0,255).astype('uint8')))])
            scores = {}
            for k,region in regions.items():
                truth = clean[region].astype(float)
                ref = truth-truth.mean()
                scores[k] = {}
                for method,arr in methods.items():
                    a = arr[region][...,0].astype(float)
                    e = a-truth
                    m = {'rmse':float(np.sqrt(np.mean(e*e)))}
                    if k!='flat':
                        m['gain'] = float(np.sum(ref*(a-a.mean()))/np.sum(ref**2))
                    if k in ('straight','curved','dots'):
                        m['markRmse'] = float(np.sqrt(np.mean(e[truth!=128]**2)))
                    scores[k][method] = m
            trials.append(scores)
        mean = {k:{m:{metric:float(np.mean([t[k][m][metric] for t in trials])) for metric in scores[k][m]} for m in methods} for k in regions}
        scenarios[case] = dict(mean=mean,trials=trials)
        print(case,'RMSE/gain/markRMSE input legacy R60 R63',flush=True)
        for k in regions:
            print(k,' '.join('/'.join('%.3f'%value for value in d.values()) for d in mean[k].values()),flush=True)
    return scenarios


if __name__=='__main__':
    OUT.mkdir(exist_ok=True)
    start = time.perf_counter()
    report = dict(qualityAccepted=False,productionIntegrated=False,humanReceipts=0,amount=.35,
                  python=sys.version,numpy=np.__version__,cv=cv2.__version__,pillow=PIL.__version__,
                  hashes={str(p.relative_to(ROOT)):digest(p) for p in [CPU,Path(__file__).resolve(),S/'r60-detail-analyze.py',
                          V/'r60-detail/source/r60-detail-candidate.py',Path(creative.__file__),V/'r61-denoise/protocol.json',V/'r61-denoise/objective-review.json']},
                  checks=check(),photos=photos(),synthetic=synth())
    report['wallSeconds'] = time.perf_counter()-start
    report['sheets'] = {f.name:digest(f) for f in sorted(OUT.glob('*.png'))}
    (OUT/'results.json').write_text(json.dumps(report,indent=2,allow_nan=False)+'\n',encoding='utf-8')
