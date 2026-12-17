"""Isolated closed-form alpha / foreground-colour experiment, never product rendering.

Requires a pre-existing r43-edge-matting run/plan and dependencies installed only
in its deps directory. Every output is written under that same fresh run.
"""
import hashlib
import importlib.metadata
import json
import os
from pathlib import Path
import sys
import time

ROOT = Path(__file__).resolve().parents[1]
RUN = Path(sys.argv[1]).resolve()
if RUN.parent != (ROOT / '.run').resolve() or not RUN.name.startswith('r43-edge-matting-'):
    raise ValueError('Expected a new isolated .run/r43-edge-matting-* directory')
if (RUN / 'report.json').exists():
    raise ValueError('Refusing to overwrite previous experiment')
PLAN = RUN / 'plan.json'
plan = json.loads(PLAN.read_text('utf8'))
DEPS = (ROOT / plan.get('dependencyDirectory', str(RUN.relative_to(ROOT) / 'deps'))).resolve()
if not DEPS.is_relative_to((ROOT / '.run').resolve()) or DEPS.name != 'deps' or not DEPS.parent.name.startswith('r43-edge-matting-'):
    raise ValueError('Experimental dependencies must stay in an r43-edge-matting run')
sys.path.insert(0, str(DEPS))
os.environ['NUMBA_CACHE_DIR'] = str(RUN / 'numba-cache')
os.environ['OMP_NUM_THREADS'] = '1'
os.environ['OPENBLAS_NUM_THREADS'] = '1'
os.environ['NUMBA_NUM_THREADS'] = '1'
import cv2
import numpy as np
from PIL import Image, ImageDraw
from pymatting import estimate_alpha_cf, estimate_foreground_ml
cv2.setNumThreads(1)

def sha(p):
    with p.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()

def rel(p):
    return p.relative_to(ROOT).as_posix()

def decode(v):
    return np.where(v <= .04045, v / 12.92, ((v + .055) / 1.055) ** 2.4)

def encode(v):
    v = np.clip(v, 0, 1)
    return np.where(v <= .0031308, v * 12.92, 1.055 * v ** (1 / 2.4) - .055)

def save_rgb(p, v):
    Image.fromarray(np.rint(encode(v) * 255).astype(np.uint8)).save(p)

def save_alpha(p, v):
    Image.fromarray(np.rint(np.clip(v, 0, 1) * 255).astype(np.uint8)).save(p)

source = ROOT / 'verification/r34-edge/original-decoded.png'
base = ROOT / '.run/r43-matting-3e550b21-a95c-4537-95a8-507db45ecb87/candidate-512'
alpha_path = base / 'modnet-alpha-native.png'
expected = {rel(source): 'a651fa35df696cf6e6c815f9b84edecdf3136c1b76d098ec877452af41d478f6'}
previous = json.loads((ROOT / '.run/r43-matting-review-3471790d-23b5-4a76-98e6-97eb4593c624/report.json').read_text('utf8'))
expected[rel(alpha_path)] = previous['inputs'][rel(alpha_path)]
dependency_sources = [DEPS / p for p in [
    'pymatting/alpha/estimate_alpha_cf.py', 'pymatting/foreground/estimate_foreground_ml.py',
    'pymatting/solver/cg.py', 'pymatting-1.1.14.dist-info/licenses/LICENSE.md']]
inputs = {rel(p): sha(p) for p in [source, alpha_path, PLAN, Path(__file__), *dependency_sources]}
assert all(inputs[p] == h for p, h in expected.items())
(RUN / 'runner.py').write_bytes(Path(__file__).read_bytes())
versions = {n: importlib.metadata.version(n) for n in ['pymatting','numpy','scipy','numba','llvmlite','pillow']}
report = {'status': 'running', 'scope': 'Isolated closed-form alpha and foreground-colour experiment', 'runDir': rel(RUN),
          'inputs': inputs, 'parameters': plan, 'versions': versions, 'productIntegration': False,
          'freshModelInference': False, 'groundTruthReal': False, 'cases': [], 'artifacts': {}}

def checkpoint():
    (RUN / 'report.json').write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n', 'utf8')

checkpoint()

def trimap_of(a):
    radius = plan['trimap']['erodeRadiusPixels']
    kernel = np.ones((2 * radius + 1, 2 * radius + 1), np.uint8)
    bg = cv2.erode((a <= plan['trimap']['backgroundMax']).astype(np.uint8), kernel, borderType=cv2.BORDER_REPLICATE).astype(bool)
    fg = cv2.erode((a >= plan['trimap']['foregroundMin']).astype(np.uint8), kernel, borderType=cv2.BORDER_REPLICATE).astype(bool)
    t = np.full(a.shape, .5, np.float64)
    t[bg] = 0
    t[fg] = 1
    return t

def refine(image, initial):
    t = trimap_of(initial)
    fg, bg = t == 1, t == 0
    if not fg.any() or not bg.any():
        return {'declined': True, 'reason': 'missing-confident-foreground-or-background', 'alpha': initial.copy(), 'foreground': image.copy(), 'trimap': t}
    separation = float(np.linalg.norm(np.median(image[fg], axis=0) - np.median(image[bg], axis=0)))
    if separation < .025:
        return {'declined': True, 'reason': 'ambiguous-colours', 'separation': separation, 'alpha': initial.copy(), 'foreground': image.copy(), 'trimap': t}
    start = time.perf_counter()
    alpha = estimate_alpha_cf(np.ascontiguousarray(image, dtype=np.float64), t, laplacian_kwargs={'epsilon': 1e-7}, cg_kwargs={'maxiter': 3000})
    foreground = np.asarray(estimate_foreground_ml(np.ascontiguousarray(image, dtype=np.float64), alpha), dtype=np.float64)
    # Confident opaque pixels must retain their exact source colour.
    foreground[fg] = image[fg]
    assert np.array_equal(foreground[fg], image[fg])
    assert np.isfinite(alpha).all() and np.isfinite(foreground).all()
    assert np.all(alpha[fg] == 1) and np.all(alpha[bg] == 0)
    return {'declined': False, 'alpha': alpha, 'foreground': foreground, 'trimap': t,
            'seconds': time.perf_counter() - start, 'separation': separation,
            'trustedRegionAlphaError': float(max(np.max(np.abs(alpha[fg] - 1)), np.max(np.abs(alpha[bg])))),
            'trustedForegroundColorChangedComponents': int(np.count_nonzero(foreground[fg] != image[fg]))}

BACKGROUNDS = [('white', 1.), ('gray', float(decode(np.array(.5)))), ('black', 0.)]

def board(p, columns):
    # Native scale, no resampling of image data. Each column is one candidate.
    h, w = columns[0][1].shape[:2]
    canvas = Image.new('RGB', (len(columns) * w, 3 * (h + 24)), '#202225')
    draw = ImageDraw.Draw(canvas)
    for x, (label, fg, a) in enumerate(columns):
        for y, (name, b) in enumerate(BACKGROUNDS):
            rgb = np.rint(encode(fg * a[..., None] + b * (1 - a[..., None])) * 255).astype(np.uint8)
            canvas.paste(Image.fromarray(rgb), (x * w, y * (h + 24) + 24))
            draw.text((x * w + 5, y * (h + 24) + 6), label + ' | ' + name + ' | 1:1', fill='white')
    canvas.save(p)

def synthetic(name):
    w, h, scale = 384, 288, 4
    im = Image.new('L', (w * scale, h * scale))
    d = ImageDraw.Draw(im)
    if name == 'sharp-object':
        d.rounded_rectangle((90*scale, 68*scale, 300*scale, 240*scale), radius=7*scale, fill=255)
    else:
        d.ellipse((84*scale, 82*scale, 302*scale, 330*scale), fill=255)
        # Thin opaque and translucent strands outside a coarse silhouette.
        for i in range(12):
            x = 98 + i * 16
            d.line([(x*scale, 150*scale), ((x-10)*scale, (44 + (i%3)*13)*scale), ((x-20)*scale, (30+(i%4)*11)*scale)], fill=130 if i%3 == 0 else 255, width=(2+(i%2))*scale)
        if name == 'semi-transparent-cloth':
            d.rectangle((35*scale, 115*scale, 80*scale, 230*scale), fill=115)
            d.rectangle((75*scale, 150*scale, 145*scale, 210*scale), fill=115)
    a = np.asarray(im.resize((w,h), Image.Resampling.LANCZOS), dtype=np.float64)/255
    palette = {
        'dark-hair-light-background': ([.11,.08,.05], [.88,.9,.92]),
        'light-hair-dark-background': ([.85,.76,.58], [.07,.08,.1]),
        'color-spill': ([.46,.24,.13], [.05,.88,.1]),
        'semi-transparent-cloth': ([.6,.36,.2], [.09,.15,.27]),
        'sharp-object': ([.22,.4,.7], [.85,.7,.2]),
        'low-contrast-ambiguous': ([.35,.35,.35], [.35,.35,.35])}
    f,b = [decode(np.array(c)) for c in palette[name]]
    foreground = np.broadcast_to(f, (h,w,3)).copy()
    background = np.broadcast_to(b, (h,w,3)).copy()
    image = foreground * a[...,None] + background * (1-a[...,None])
    # Simulate the separately identified low-resolution alpha problem, without a model.
    coarse = cv2.resize(cv2.resize(a, (w//16,h//16), interpolation=cv2.INTER_AREA), (w,h), interpolation=cv2.INTER_LINEAR)
    return image, a, foreground, coarse

try:
    for name in plan['syntheticCases']:
        print('synthetic ' + name, flush=True)
        dest = RUN / ('synthetic-' + name)
        dest.mkdir()
        image, truth, fg_truth, initial = synthetic(name)
        result = refine(image, initial)
        save_rgb(dest/'source.png', image)
        save_alpha(dest/'truth-alpha.png', truth)
        save_alpha(dest/'initial-alpha.png', initial)
        save_alpha(dest/'refined-alpha.png', result['alpha'])
        save_alpha(dest/'trimap.png', result['trimap'])
        board(dest/'comparison-native.png', [('truth',fg_truth,truth),('initial',image,initial),('refined',result['foreground'],result['alpha'])])
        unknown = (truth > .01) & (truth < .99)
        error_before = float(np.mean(np.abs(initial - truth)))
        error_after = float(np.mean(np.abs(result['alpha'] - truth)))
        mass_ratio = float(result['alpha'][unknown].sum()/truth[unknown].sum())
        comp = []
        for label,b in BACKGROUNDS:
            reference = encode(fg_truth*truth[...,None]+b*(1-truth[...,None]))
            before = encode(image*initial[...,None]+b*(1-initial[...,None]))
            after = encode(result['foreground']*result['alpha'][...,None]+b*(1-result['alpha'][...,None]))
            comp.append({'background':label,'beforeMae':float(np.mean(np.abs(before-reference))),'afterMae':float(np.mean(np.abs(after-reference)))})
        ambiguity = name == 'low-contrast-ambiguous'
        accepted = (result['declined'] and np.array_equal(result['alpha'],initial) and np.array_equal(result['foreground'],image)) if ambiguity else (
            not result['declined'] and error_after <= error_before * plan['gate']['perRecoverableCaseAlphaMaeRatioMax']
            and all(c['afterMae'] <= c['beforeMae'] for c in comp)
            and plan['gate']['translucentMassRatio'][0] <= mass_ratio <= plan['gate']['translucentMassRatio'][1]
            and result['trustedRegionAlphaError'] <= plan['gate']['trustedRegionDeltaMax']
            and result['trustedForegroundColorChangedComponents'] == 0)
        record = {k:v for k,v in result.items() if k not in ['alpha','foreground','trimap']}
        record.update({'kind':'synthetic','name':name,'groundTruth':True,'alphaMaeBefore':error_before,'alphaMaeAfter':error_after,'translucentMassRatio':mass_ratio,'composites':comp,'gatePassed':bool(accepted),'directory':rel(dest)})
        report['cases'].append(record)
        checkpoint()
        print(json.dumps(record), flush=True)
    original = Image.open(source).convert('RGB')
    native_alpha = Image.open(alpha_path).convert('L')
    for name, box in plan['regions'].items():
        print('real ' + name, flush=True)
        dest = RUN / ('real-' + name)
        dest.mkdir()
        pad = plan['haloPixels']
        x0,y0,x1,y1 = box
        expanded = (max(0,x0-pad),max(0,y0-pad),min(original.width,x1+pad),min(original.height,y1+pad))
        ex,ey,_,_ = expanded
        image = decode(np.asarray(original.crop(expanded),dtype=np.float64)/255)
        initial = np.asarray(native_alpha.crop(expanded),dtype=np.float64)/255
        result = refine(image,initial)
        ys,xs = slice(y0-ey,y1-ey),slice(x0-ex,x1-ex)
        image,initial = image[ys,xs],initial[ys,xs]
        refined, foreground = result['alpha'][ys,xs],result['foreground'][ys,xs]
        save_rgb(dest/'source.png',image)
        save_alpha(dest/'initial-alpha.png',initial)
        save_alpha(dest/'refined-alpha.png',refined)
        save_alpha(dest/'trimap.png',result['trimap'][ys,xs])
        save_rgb(dest/'foreground.png',foreground)
        board(dest/'comparison-native.png',[('initial',image,initial),('refined',foreground,refined)])
        # Separate columns retain 1:1 review on smaller displays.
        board(dest/'initial-native.png',[('initial',image,initial)])
        board(dest/'refined-native.png',[('refined',foreground,refined)])
        record = {k:v for k,v in result.items() if k not in ['alpha','foreground','trimap']}
        record.update({'kind':'real','name':name,'groundTruth':False,'box':box,'contextBox':expanded,'directory':rel(dest),'gatePassed':None,'alphaChangedPixels':int(np.count_nonzero(np.rint(initial*255)!=np.rint(refined*255)))})
        report['cases'].append(record)
        checkpoint()
        print(json.dumps(record),flush=True)
    assert {p:sha(ROOT/p) for p in inputs} == inputs
    report['inputsUnchanged'] = True
    report['status'] = 'awaiting-visual-review'
    report['syntheticGatePassed'] = all(c['gatePassed'] for c in report['cases'] if c['kind']=='synthetic')
except BaseException as exc:
    report['status'] = 'experiment-error'
    report['error'] = type(exc).__name__ + ': ' + str(exc)
    raise
finally:
    report['artifacts'] = {rel(p):sha(p) for p in sorted(RUN.glob('*/**/*.png')) if 'deps' not in p.parts}
    checkpoint()
print(rel(RUN/'report.json'),flush=True)
