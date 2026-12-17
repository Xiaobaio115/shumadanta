"""Offline R65 evaluation. Run with python -B. Only R65 outputs are created."""
import os, sys
os.environ["OPENBLAS_NUM_THREADS"] = "1"
sys.dont_write_bytecode = True
from pathlib import Path
import hashlib, json, runpy, time
import numpy as np
import psutil
import cv2
import PIL
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
V = ROOT/'verification'
OUT = V/'r65-denoise'
S = ROOT/'scripts'
CPU = S/'r65-denoise-cpu.py'
alg = runpy.run_path(str(CPU))
filter65, H = alg['denoise'], alg['HALO']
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
    b = filter65(a)
    assert np.array_equal(a,filter65(a,0)) and np.array_equal(b[...,3],a[...,3])
    assert np.array_equal(b,filter65(a)) and np.any(b != a)
    c = a.copy()
    c[c[...,3]!=255,:3] = 0
    opaque = a[...,3]==255
    assert np.array_equal(filter65(c)[opaque],b[opaque])
    assert np.array_equal(a[~opaque], b[~opaque])
    for src in (a, a[...,:3]):
        ref = filter65(src)
        for y in range(0,113,37):
            for x in range(0,147,41):
                i,j = max(0,y-H),max(0,x-H)
                tile = filter65(src[i:y+37+H,j:x+41+H], origin=(i,j))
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
                result = filter65(ctx,origin=(t,l),stats=stats)[core]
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
                old64 = next(v for v in archive['photos'] if v['id']==name)
                assert old64['box']==box and old64['sourceSheetSha256']==digest(ROOT/row['sheet'])
                metrics = old64['metrics'].copy()
                prev = V/'r64-denoise'/old64['sheet']
                assert digest(prev)==archive['sheets'][prev.name]
                with Image.open(prev) as last:
                    r64 = last.crop((w+6,h+48,2*w+6,2*h+48))
                assert base['diagnostics'](tiles[0][1],r64)==metrics['r64']
                # Verify historical panel positions against archived measurements.
                for k, (_, tile) in zip(('neutral','legacy','r60','r61'),tiles):
                    Y = np.asarray(tile,dtype=float) @ [.2126,.7152,.0722]
                    hp = (Y-base['_box'](Y,1))[5:-5,5:-5]
                    assert abs(np.sqrt(np.mean(hp**2))-metrics[k]['highPassLumaRms']) < 1e-8
                metrics['r65'] = base['diagnostics'](tiles[0][1],im)
                resid = Image.fromarray(np.clip(128-12*diff[:,:,0],0,255).astype('uint8'))
                dest = name.replace('/','-')+'.png'
                sheet(dest,tiles[:3]+[('R64 low rank',r64),('R65 texture',im),('Removed Y x12 + 128',resid)])
                rows.append(dict(id=name,box=box,sheet=dest,sourceSheetSha256=digest(ROOT/row['sheet']),
                                 contextStats=stats,filterSeconds=elapsed,metrics=metrics))
                print(name, 'HP/grad neutral legacy R60 R61 R63 R64 R65', ' '.join('%.3f/%.3f'%(m['highPassLumaRms'],m['coherentGradientError']) for m in metrics.values()),flush=True)
    assert len(rows)==len(prior)==17
    return rows


# Only call the frozen pure chart constructor. Its runner and writers never run.
archive = read('r64-denoise/results.json')
for path, expected in archive['hashes'].items():
    assert digest(ROOT/path)==expected
chart = runpy.run_path(str(S/'r63-denoise-test.py'))['chart']


def angles():
    x = np.arange(16,241)
    rows = []
    for prior in read('r63-denoise/orientation.json')['rows']:
        degrees = prior['degrees']
        y = 128 + np.rint((x-128)*np.tan(np.deg2rad(degrees))).astype(int)
        a = np.full((257,257,3),128,np.uint8)
        a[y,x] = 160
        phases = []
        for i in range(3):
            for j in range(3):
                b = filter65(a,origin=(i,j))
                v = b[y[12:-12],x[12:-12],0].astype(float)
                phases.append(dict(origin=[i,j],centerGain=float((v.mean()-128)/32),
                                   centerRMSE=float(np.sqrt(np.mean((v-160)**2))),
                                   changedPixels=int(np.count_nonzero(a[...,0]!=b[...,0]))))
        previous = next(v for v in archive['angles'] if v['degrees']==degrees)
        assert previous['r63']==prior
        rows.append(dict(**previous,r65=phases))
        print(degrees,phases[0],min(p['centerGain'] for p in phases),flush=True)
    return rows


def synth():
    clean,regions = chart()
    scenarios = {}
    for case in ('clean','white3','white10','correlated6','impulse'):
        trials, noise_checks = [], []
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
            diag = {}
            methods = {'input':src, 'r65':filter65(src,diagnostics=diag)}
            # Compare estimates at the same grid points on the flat truth tile.
            # Fixed offsets use eight disjoint patches and no similarity search.
            yy,xx,matched = diag['matched']
            ii,jj = np.where(((yy[:,None]>=12)&(yy[:,None]<144)) & ((xx[None,:]>=12)&(xx[None,:]<144)))
            y,x = yy[ii],xx[jj]
            patch = np.lib.stride_tricks.sliding_window_view(src[...,0].astype(float),(6,6))
            fixed = np.stack([patch[y+i,x+j] for i,j in ((0,0),(-6,-6),(-6,0),(-6,6),(0,-6),(0,6),(6,-6),(6,0))],axis=1)
            fixed_sigma = alg['_project'](fixed.reshape(-1,8,36))[2]
            noise_checks.append(dict(inputStd=float(src[regions['flat']][...,0].std()),
                fixedSpectral=float(fixed_sigma.mean()), selectedSpectral=float(matched[ii,jj].mean()),
                ring=float(diag['sigma'][y+2,x+2].mean()),
                protection={k:float(diag['protection'][region].mean()) for k,region in regions.items()}))
            if seed==0 and case in ('white10','clean','correlated6'):
                ref_png = V/'r64-denoise'/('truth-'+case+'.png')
                assert digest(ref_png)==archive['sheets'][ref_png.name]
                with Image.open(ref_png) as last:
                    w,h = clean.shape[1],clean.shape[0]
                    assert np.array_equal(np.asarray(last.crop((w+6,24,2*w+6,h+24))),src)
                    panels = [(k,last.crop((x,y,x+w,y+h))) for k,x,y in
                              [('Truth',0,24),('Input',w+6,24),('Legacy',2*w+12,24),
                               ('R60',0,h+48),('R64',2*w+12,h+48)]]
                sheet('truth-'+case+'.png',panels+[('R65',Image.fromarray(methods['r65']))])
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
            prior = archive['synthetic'][case]['trials'][seed]
            for k in regions:
                assert scores[k]['input']==prior[k]['input']
                scores[k] = {**prior[k], 'r65': scores[k]['r65']}
            trials.append(scores)
        mean = {k:{m:{metric:float(np.mean([t[k][m][metric] for t in trials])) for metric in scores[k][m]} for m in scores[k]} for k in regions}
        scenarios[case] = dict(mean=mean,trials=trials,noiseChecks=noise_checks)
        print(case,'RMSE/gain/markRMSE input legacy R60 R63 R64 R65',flush=True)
        for k in regions:
            print(k,' '.join('/'.join('%.3f'%value for value in d.values()) for d in mean[k].values()),flush=True)
    return scenarios


if __name__=='__main__':
    OUT.mkdir(exist_ok=True)
    start = time.perf_counter()
    report = dict(qualityAccepted=False,productionIntegrated=False,humanReceipts=0,amount=.35,
                  python=sys.version,numpy=np.__version__,cv=cv2.__version__,pillow=PIL.__version__,
                  hashes={str(p.relative_to(ROOT)):digest(p) for p in [CPU,Path(__file__).resolve(),S/'r60-detail-analyze.py',
                          V/'r60-detail/source/r60-detail-candidate.py',Path(creative.__file__),V/'r61-denoise/protocol.json',V/'r61-denoise/objective-review.json', V/'r63-denoise/results.json', V/'r63-denoise/orientation.json', S/'r63-denoise-test.py',S/'r64-denoise-cpu.py',S/'r64-denoise-test.py',V/'r64-denoise/REPORT.md',V/'r64-denoise/results.json']},
                  checks=check(),photos=photos(),synthetic=synth(),angles=angles())
    assert all(digest(ROOT/k)==v for k,v in report['hashes'].items())
    report['wallSeconds'] = time.perf_counter()-start
    report['peakWorkingSetBytes'] = psutil.Process().memory_info().peak_wset
    report['sheets'] = {f.name:digest(f) for f in sorted(OUT.glob('*.png'))}
    (OUT/'results.json').write_text(json.dumps(report,indent=2,allow_nan=False)+'\n',encoding='utf-8')
