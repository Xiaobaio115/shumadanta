"""R42 live acceptance: independent integer-grid alpha oracle, no mocked Worker.
The opaque matte control has exactly the RGB that segment._as_rgb receives for
our transparent source. Both masks are computed by real UI-submitted CPU jobs.
No product imports, fixture monkeypatches or changes to application data.
"""
import sys, json, hashlib, zipfile
from pathlib import Path
import numpy as np
from PIL import Image


def rgba(file):
    with Image.open(file) as image:
        return np.array(image.convert('RGBA'))


def emit(value):
    print(json.dumps(value, ensure_ascii=False))


def overlay_stats(file, expected):
    a = rgba(file)[:, :, 3]
    h, w = a.shape
    expected_image = Image.fromarray(expected).resize((w, h), Image.Resampling.BILINEAR)
    want = np.rint(np.array(expected_image).astype(float) * 112 / 255)
    d = np.abs(a.astype(float) - want)
    stats = dict(width=w, height=h, mean=float(d.mean()), p99=float(np.quantile(d, .99)),
                 maximum=int(d.max()), over16=int((d > 16).sum()), pixels=int(d.size))
    assert stats['mean'] <= .8 and stats['p99'] <= 5 and stats['over16'] <= .005 * d.size, stats
    return stats


def shift(a, dx):
    b = np.zeros_like(a)
    if dx > 0:
        b[:, dx:] = a[:, :-dx]
    elif dx < 0:
        b[:, :dx] = a[:, -dx:]
    else:
        b[:] = a
    return b


mode, *args = sys.argv[1:]
if mode == 'jar':
    with zipfile.ZipFile(args[0]) as z:
        emit({n[len('BOOT-INF/classes/static/'):]: hashlib.sha256(z.read(n)).hexdigest()
              for n in z.namelist() if n.startswith('BOOT-INF/classes/static/') and not n.endswith('/')})
elif mode == 'fixtures':
    source, target = map(Path, args)
    with Image.open(source) as image:
        opaque = image.convert('RGB')
        opaque.save(target / 'astronaut-opaque.png')
        transparent = opaque.convert('RGBA')
        alpha = Image.new('L', opaque.size, 255)
        alpha.paste(0, (232, 344, 264, 376))
        transparent.putalpha(alpha)
        transparent.save(target / 'astronaut-fixed-gap.png')
        matte = Image.new('RGB', opaque.size, 'white')
        matte.paste(transparent, mask=alpha)
        matte.save(target / 'astronaut-matte-control.png')
    emit(dict(kind='NASA astronaut with synthetic 32x32 source-alpha gap', gap=[232,344,264,376],
              note='Opaque matte control reproduces the white-composited RGB used by the actual segmentation model.'))
elif mode == 'equal':
    a, b = [rgba(x) for x in args[:2]]
    assert a.shape == b.shape
    delta = np.abs(a.astype(int)-b.astype(int))
    assert not delta.any(), dict(maximum=int(delta.max()), pixels=int(np.any(delta,axis=2).sum()))
    with Image.open(args[0]) as first, Image.open(args[1]) as second:
        assert first.info.get('icc_profile') == second.info.get('icc_profile')
    emit(dict(rgbaIdentical=True, iccIdentical=True, pixels=int(a.shape[0]*a.shape[1]), maximum=0))
elif mode == 'overlay':
    emit(overlay_stats(args[0], rgba(args[1])[:,:,3]))
elif mode == 'recovery':
    base, clipped, restored = [rgba(x) for x in args[:3]]
    assert np.array_equal(base,restored), 'Restored Worker RGBA differs from saved baseline'
    assert np.array_equal(base[:,:,:3],clipped[:,:,:3]), 'Source RGB moved with mask'
    assert np.count_nonzero(clipped[:,:,3]) < np.count_nonzero(base[:,:,3]) * .4
    x,y=256,328
    assert base[y,x,3] == 0 and base[y,x+40,3] > 220, 'Synthetic erase hole and foreground must both exist'
    # The right-side subject lies outside a +75% translated saved guide.
    recovered = (base[:,:,3]>200) & (np.indices(base.shape[:2])[1] >=128)
    assert np.count_nonzero(recovered)>10000
    emit(dict(rgbaRestoredExactly=True, clippedNonzero=int(np.count_nonzero(clipped[:,:,3])),
              baselineNonzero=int(np.count_nonzero(base[:,:,3])),recoveredForegroundPixels=int(recovered.sum()),
              hole=[x,y,int(restored[y,x,3])],neighborAlpha=int(restored[y,x+40,3])))
elif mode == 'transparent':
    control, source, output = [rgba(x) for x in args[:3]]
    overlay, transform = args[3:5]
    model = control[:,:,3]
    hole = source[:,:,3] == 0
    if transform == 'translate64':
        transformed = shift(model,64)
        ghost = shift(hole,64)
    elif transform == 'rotate90':
        transformed = np.rot90(model,-1)
        ghost = np.rot90(hole,-1)
    elif transform == 'identity':
        transformed = model
        ghost = np.zeros_like(hole)
    else:
        raise AssertionError(transform)
    expected=np.rint(transformed.astype(float)*source[:,:,3]/255).astype(np.uint8)
    d=np.abs(output[:,:,3].astype(int)-expected.astype(int))
    assert int(d.max()) <= 1, dict(maximum=int(d.max()),mean=float(d.mean()))
    assert not output[hole,3].any(), 'Fixed source gap must remain transparent'
    g=ghost & ~hole & (expected>220)
    if transform != 'identity':
        assert int(g.sum())>=400, 'Weak fixture: moved-hole location lacks foreground'
        assert np.all(output[g,3]>219), 'A ghost of the source hole followed the mask'
    a=rgba(overlay)[:,:,3]; h,w=a.shape
    # Inspect the interior, away from browser interpolation at alpha boundaries.
    fx0=int(np.ceil(232*w/512))+2;fx1=int(np.floor(264*w/512))-2
    fy0=int(np.ceil(344*h/512))+2;fy1=int(np.floor(376*h/512))-2
    assert fx1>fx0 and fy1>fy0 and not a[fy0:fy1,fx0:fx1].any(), 'Source gap moved in browser overlay'
    ghost_small=np.array(Image.fromarray(g.astype(np.uint8)*255).resize((w,h),Image.Resampling.NEAREST))>0
    ghost_good=int(np.count_nonzero(a[ghost_small]>90))
    if transform != 'identity':
        assert ghost_good >= int(ghost_small.sum()*.90), dict(ghost_good=ghost_good,total=int(ghost_small.sum()))
    emit(dict(transform=transform, workerMaxAlphaDifference=int(d.max()),fixedGapPixels=int(hole.sum()),
              fixedGapWorkerAlphaMaximum=int(output[hole,3].max()),fixedGapOverlayAlphaMaximum=int(a[fy0:fy1,fx0:fx1].max()),
              ghostForegroundPixels=int(g.sum()),ghostOverlayForegroundPixels=ghost_good,
              overlay=overlay_stats(overlay,expected), oracle='Real Worker matte-control alpha, independent integer translation/clockwise rotation, multiplied by unmoved source alpha'))
else:
    raise AssertionError(mode)
