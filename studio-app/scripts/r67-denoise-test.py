"""Offline paired R65/R67 evaluation. Only writes verification/r67-denoise."""
import json
import runpy
import sys
import time
from pathlib import Path
from types import FunctionType

S = Path(__file__).resolve().parent
ROOT = S.parent
V = ROOT / 'verification'
OLD, OUT = V / 'r65-denoise', V / 'r67-denoise'
CPU = S / 'r67-denoise-cpu.py'
# Reuse the frozen setup, in particular single-thread BLAS before importing numpy.
bench = runpy.run_path(str(S / 'r65-denoise-test.py'))
np, cv2, Image, PIL, psutil = (bench[k] for k in ('np', 'cv2', 'Image', 'PIL', 'psutil'))
read, digest, chart, r65 = (bench[k] for k in ('read', 'digest', 'chart', 'filter65'))
archive = read('r65-denoise/results.json')
lines65 = read('r65-denoise/lines.json')
alg = runpy.run_path(str(CPU))
r67, H = alg['denoise'], alg['HALO']
assert H == bench['H'] == 11 and archive['amount'] == .35
# Bind copies of two unchanged R65 helpers. Never change the original globals.
sheet = FunctionType(bench['sheet'].__code__, dict(bench, OUT=OUT), argdefs=(3,))
check = FunctionType(bench['check'].__code__, dict(bench, filter65=r67, H=H))


def verify_inputs():
    expected = {ROOT/k: v for k, v in archive['hashes'].items()}
    expected.update({OLD/k: v for k, v in archive['sheets'].items()})
    expected[S/'r65-denoise-lines.py'] = lines65['sha256']['r65-denoise-lines.py']
    expected.update({ROOT/s['neutral']: s['neutralSha256'] for s in read('r61-denoise/protocol.json')['samples']})
    for p, sha in expected.items():
        assert digest(p) == sha, p
    for p in (CPU, Path(__file__).resolve(), OLD/'results.json', OLD/'lines.json', OLD/'REPORT.md'):
        expected[p] = digest(p)
    return {str(p.relative_to(ROOT)): v for p, v in expected.items()}


def tiled(a, ref, origin=(0, 0), stride=(119, 127)):
    h, w = a.shape[:2]
    dy, dx = stride
    count = 0
    for y in range(0, h, dy):
        for x in range(0, w, dx):
            i, j = max(0, y-H), max(0, x-H)
            tile = r67(a[i:y+dy+H, j:x+dx+H], origin=(origin[0]+i, origin[1]+j))
            assert np.array_equal(tile[y-i:y-i+dy, x-j:x-j+dx], ref[y:y+dy, x:x+dx]), (y, x)
            count += 1
    return count


def checks():
    results = check()
    assert results == archive['checks']
    # Exercise both new branches at seams, also for RGBA and nonzero grid phase.
    clean, _ = chart()
    src = np.repeat(clean[160:, 320:, None], 4, axis=2)
    src[..., 3] = 255
    src[20, 20, 3] = 128
    src[42, 41, :3], src[50, 50, :3] = 170, 85
    for a in (src, src[..., :3]):
        diag = {}
        ref = r67(a, origin=(5, 7), diagnostics=diag)
        assert diag['guard'].mean() > .5 and diag['repair'][42, 41] and diag['repair'][50, 50]
        if a.shape[2] == 4:
            assert np.array_equal(ref[9:32, 9:32], a[9:32, 9:32])
        tiled(a, ref, (5, 7), (42, 41))
    line = np.full((45, 45), 128., float)
    line[20, 12:32] = 160
    line[20, 13] -= 40
    line[24, 12] -= 40
    mask = alg['_impulses'](line)[1]
    assert not mask[20, 12] and mask[24, 12]
    return results + ['guard and bipolar impulses across seams', '11px alpha lock', 'broken line endpoint']


def photos():
    rows = []
    prior = {r['id']: r for r in archive['photos']}
    for sample in read('r61-denoise/protocol.json')['samples']:
        with Image.open(ROOT/sample['neutral']) as im:
            assert list(im.size) == sample['size'] and im.mode == 'RGB'
            for key, box in sample['crops'].items():
                name = sample['id'] + '/' + key
                old = prior[name]
                assert old['box'] == box
                x, y, right, bottom = box
                w, h = right-x, bottom-y
                l, t = max(0, x-H), max(0, y-H)
                a = np.array(im.crop((l, t, min(im.width, right+H), min(im.height, bottom+H))))
                core = np.s_[y-t:y-t+h, x-l:x-l+w]
                # Interleave order. Both measurements include stats and real context.
                methods = [('r65', r65), ('r67', r67)]
                outputs, timings, stats = {}, {}, {}
                for method, fn in (methods if len(rows)%2 == 0 else methods[::-1]):
                    stats[method] = {}
                    start = time.perf_counter()
                    outputs[method] = fn(a, origin=(t, l), stats=stats[method])
                    timings[method] = time.perf_counter() - start
                with Image.open(OLD/old['sheet']) as last:
                    neutral = last.crop((0, 24, w, h+24))
                    legacy = last.crop((w+6, 24, 2*w+6, h+24))
                    old_im = last.crop((w+6, h+48, 2*w+6, 2*h+48))
                assert np.array_equal(neutral, a[core]) and np.array_equal(old_im, outputs['r65'][core])
                out = outputs['r67'][core]
                diff = out.astype(int) - a[core]
                assert np.all(diff == diff[..., :1])
                new_im = Image.fromarray(out)
                metrics = dict(old['metrics'], r67=bench['base']['diagnostics'](neutral, new_im))
                change = out[..., 0].astype(int) - outputs['r65'][core][..., 0]
                # Separate core counts from the stats for the padded context.
                yy = np.rint((.2126*a[..., 0]+.7152*a[..., 1]+.0722*a[..., 2])*256)/256
                mask = alg['_impulses'](yy)[1]
                assert mask.sum() == stats['r67']['repairCount']
                tiles = tiled(a, outputs['r67'], (t, l))
                def amplify(delta):
                    return Image.fromarray(np.clip(128+12*delta, 0, 255).astype('uint8'))
                sheet(old['sheet'], [('Neutral', neutral), ('Legacy median', legacy), ('R65', old_im),
                                     ('R67', new_im), ('12x (Neutral - R67) + 128', amplify(-diff[..., 0])),
                                     ('12x (R67 - R65) + 128', amplify(change))])
                rows.append(dict(id=name, box=box, sheet=old['sheet'], metrics=metrics,
                                 contextStats=stats, filterSeconds=timings, equalTiles=tiles,
                                 repairs=int(mask[core].sum()), changedVs65=int(np.count_nonzero(change)),
                                 maxAbsVs65=int(np.abs(change).max())))
                print(name, timings, 'repairs', rows[-1]['repairs'], flush=True)
    assert len(rows) == len(prior) == 17
    return rows


def score(a, truth, k):
    ref = truth - truth.mean()
    err = a - truth
    row = dict(rmse=float(np.sqrt(np.mean(err**2))))
    if k != 'flat':
        row['gain'] = float(np.sum(ref*(a-a.mean()))/np.sum(ref**2))
    if k in ('straight', 'curved', 'dots'):
        row['markRmse'] = float(np.sqrt(np.mean(err[truth != 128]**2)))
    return row


def synth():
    clean, regions = chart()
    scenarios = {}
    for case, frozen in archive['synthetic'].items():
        trials, noise_checks, masks = [], [], []
        for seed, prior in enumerate(frozen['trials']):
            rng = np.random.default_rng(6300+seed)
            z = rng.standard_normal(clean.shape)
            if case == 'correlated6':
                z = cv2.GaussianBlur(z, (5, 5), .85)
                z = 6*z/z.std()
            elif case == 'impulse':
                z = (rng.random(clean.shape)<.02)*np.sign(z)*40
            else:
                z *= {'clean': 0, 'white3': 3, 'white10': 10}[case]
            src = np.repeat(np.rint(clean+z).clip(0, 255).astype('uint8')[..., None], 3, axis=2)
            diag = {}
            old = r65(src)
            new = r67(src, diagnostics=diag)
            scores, counts = {}, {}
            for k, region in regions.items():
                truth = clean[region].astype(float)
                scores[k] = prior[k].copy()
                for label, a in [('input', src), ('r65', old), ('r67', new)]:
                    m = score(a[region][..., 0].astype(float), truth, k)
                    if label != 'r67':
                        assert m == prior[k][label], (case, seed, k, label)
                    scores[k][label] = m
                mask = diag['repair'][region]
                noise = src[region][..., 0] != truth
                counts[k] = dict(guard=float(diag['guard'][region].mean()), repairs=int(mask.sum()),
                                 corrupted=int(noise.sum()), cleanRepairs=int((mask & ~noise).sum()))
            yy, xx, matched = diag['matched']
            ii, jj = np.where(((yy[:, None]>=12) & (yy[:, None]<144)) & ((xx[None, :]>=12) & (xx[None, :]<144)))
            # Both the fixed reference spectrum and R65 matching inputs are unchanged.
            checks65 = frozen['noiseChecks'][seed]
            assert float(matched[ii, jj].mean()) == checks65['selectedSpectral']
            assert float(diag['sigma'][yy[ii]+2, xx[jj]+2].mean()) == checks65['ring']
            assert {k: float(diag['protection'][r].mean()) for k, r in regions.items()} == checks65['protection']
            noise_checks.append(checks65)
            trials.append(scores)
            masks.append(counts)
            if seed == 0:
                legacy = bench['creative'].apply_detail(Image.fromarray(src), {'denoise': .35})
                delta = new[..., 0].astype(int)-old[..., 0]
                sheet('truth-'+case+'.png', [('Truth', Image.fromarray(clean)), ('Input', Image.fromarray(src)),
                      ('Legacy', legacy), ('R65', Image.fromarray(old)), ('R67', Image.fromarray(new)),
                      ('12x (R67 - R65) + 128', Image.fromarray(np.clip(128+12*delta, 0, 255).astype('uint8')))])
        mean = {k: {m: {key: float(np.mean([t[k][m][key] for t in trials])) for key in scores[k][m]}
                    for m in scores[k]} for k in regions}
        scenarios[case] = dict(mean=mean, trials=trials, noiseChecks=noise_checks, decisions=masks)
        print(case, {k: round(m['r67']['rmse'], 4) for k, m in mean.items()}, flush=True)
    return scenarios


def angles():
    rows, lines, panels = [], [], []
    x = np.arange(16, 241)
    for prior, previous in zip(archive['angles'], lines65['angles'], strict=True):
        angle = prior['degrees']
        assert previous['degrees'] == angle
        y = 128 + np.rint((x-128)*np.tan(np.deg2rad(angle))).astype(int)
        a = np.full((257, 257, 3), 128, np.uint8)
        a[y, x] = 160
        phases = []
        for p in prior['r65']:
            v = r67(a, origin=tuple(p['origin']))[..., 0].astype(float)
            center = v[y[12:-12], x[12:-12]]
            gain = float((center.mean()-128)/32)
            phases.append(dict(origin=p['origin'], centerGain=gain, centerRMSE=float(np.sqrt(np.mean((center-160)**2))),
                               changedPixels=int(np.count_nonzero(a[..., 0] != v))))
            if p['origin'] == [0, 0]:
                neighbors = v[y[None, 12:-12]+np.array([-4, -3, -2, -1, 1, 2, 3, 4])[:, None], x[None, 12:-12]]-128
                score67 = dict(centerGain=gain, neighborChanged=int(np.count_nonzero(neighbors)),
                               neighborRMSE=float(np.sqrt(np.mean(neighbors**2))), neighborMaxAbs=float(np.max(np.abs(neighbors))))
                lines.append(dict(degrees=angle, scores=dict(previous['scores'], R67=score67)))
                if angle in (22.5, 30):
                    for label, z in [('Input', a[..., 0]), ('R65', r65(a)[..., 0]), ('R67', v)]:
                        crop = z[113:144, 104:153].astype(float)
                        for kind, pixels in [('level x6', 32+6*(crop-128)), ('error x24', 128+24*(crop-a[113:144, 104:153, 0]))]:
                            im = Image.fromarray(np.clip(pixels, 0, 255).astype('uint8')).resize((294, 186), Image.Resampling.NEAREST)
                            panels.append((f'{angle} deg   {label}   {kind}', im.convert('RGB')))
        rows.append(dict(prior, r67=phases))
    sheet('lines.png', [panels[j+i] for j in (0, 6) for i in (0, 2, 4, 1, 3, 5)])
    return rows, lines


def main():
    OUT.mkdir(exist_ok=True)
    start = time.perf_counter()
    hashes = verify_inputs()
    report = dict(qualityAccepted=False, productionIntegrated=False, humanReceipts=0, amount=.35,
                  python=sys.version, numpy=np.__version__, cv=cv2.__version__, pillow=PIL.__version__,
                  hashes=hashes, checks=checks(), photos=photos(), synthetic=synth())
    report['angles'], report['lines'] = angles()
    assert hashes == verify_inputs()
    report['wallSeconds'] = time.perf_counter()-start
    report['peakWorkingSetBytes'] = psutil.Process().memory_info().peak_wset
    report['sheets'] = {f.name: digest(f) for f in sorted(OUT.glob('*.png'))}
    assert len(report['sheets']) == 23
    (OUT/'results.json').write_text(json.dumps(report, indent=2, allow_nan=False)+'\n', encoding='utf-8')
    print('verified', report['wallSeconds'], 's')


if __name__ == '__main__':
    main()
