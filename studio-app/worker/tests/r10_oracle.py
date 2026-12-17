"""R10 independent scalar chroma + direct/convolution window oracle.

No studio_worker imports. Mask/color primitives are independent R3/R4/R9
references; all chroma, sampling, range and guided weighting is defined here.
"""
import math
import numpy as np
from r3_oracle import mask_image as old_mask
from r9_oracle import mask_image as protected_mask
from r4_oracle import direct_sum, convolution_sum, to_linear, to_byte, layer


def config(**changes):
    return dict(version=1, enabled=True, sampleX=.3, sampleY=.62,
                tolerance=.08, softness=.5) | changes


def node(mask=None, **changes):
    return layer(mask=mask, **(dict(amount=1, detailProtection=0, skinRange=config()) | changes))


def scalar_chroma(pixel):
    red, green, blue = (float(v)/255 for v in pixel[:3])
    y = .299*red+.587*green+.114*blue
    return .564*(blue-y), .713*(red-y)


def sample(source, p):
    height, width = source.shape[:2]
    x = min(width-1, math.floor(p['sampleX']*width))
    y = min(height-1, math.floor(p['sampleY']*height))
    radius = min(16, max(1, math.floor(.005*min(width,height)+.5)))
    total, cb, cr = 0., 0., 0.
    for yy in range(max(0,y-radius), min(height,y+radius+1)):
        for xx in range(max(0,x-radius), min(width,x+radius+1)):
            pixel = source[yy,xx]
            a = float(pixel[3])/255 if source.shape[-1] == 4 else 1.
            c = scalar_chroma(pixel)
            total += a
            cb += c[0]*a
            cr += c[1]*a
    return (cb/total, cr/total) if total else None


def range_image(source, p, target=None):
    target = sample(source, p) if target is None else target
    result = np.zeros(source.shape[:2], dtype=np.float64)
    if target is None:
        return result
    lower, upper = p['tolerance']*(1-p['softness']), p['tolerance']
    for y in range(source.shape[0]):
        for x in range(source.shape[1]):
            cb, cr = scalar_chroma(source[y,x])
            d = math.hypot(cb-target[0], cr-target[1])
            if d <= lower:
                result[y,x] = 1
            elif d < upper:
                u = (d-lower)/(upper-lower)
                result[y,x] = 1-3*u*u+2*u*u*u
    return result


def weights(mask, width, height):
    return (protected_mask if mask['kind'] == 'PROTECTED_RADIAL' else old_mask)(mask,width,height)


def retouch(source, layer, sums=direct_sum, filter_range=True, second_range=True, radius_override=None):
    p = layer['params']
    if not layer['enabled'] or not p['amount']:
        return source.copy()
    h,w = source.shape[:2]
    radius = min(64, max(1, math.floor(p['radius']*min(w,h)+.5))) if radius_override is None else radius_override
    config = p.get('skinRange')
    ranges = range_image(source,config) if config and config['enabled'] else np.ones((h,w))
    if not ranges.any():
        return source.copy()
    alpha = source[...,3:4]/255 if source.shape[-1] == 4 else np.ones((h,w,1))
    weighted = alpha*ranges[...,None] if filter_range else alpha
    den = sums(weighted,radius)
    def average(values, a=weighted, d=den):
        return np.divide(sums(values*a,radius), d, out=np.zeros_like(values), where=d>0)
    rgb = to_linear(source[...,:3].astype(np.float64)/255)
    mean = average(rgb)
    var = np.maximum(0, average(rgb*rgb)-mean*mean)
    a = var/(var+(.005+.095*(1-p['detailProtection']))**2)
    b = mean*(1-a)
    if second_range:
        q = average(a)*rgb+average(b)
    else:
        q = average(a,alpha,sums(alpha,radius))*rgb+average(b,alpha,sums(alpha,radius))
    q = np.where(den>0, np.clip(q,0,1), rgb)
    t = (weights(layer['mask'],w,h)*p['amount']*ranges)[...,None]
    chosen = (t[...,0]>0) & (alpha[...,0]>0)
    out = source.copy()
    out[...,:3][chosen] = to_byte(rgb*(1-t)+q*t)[chosen]
    return out


def source(h=27, w=39, channels=4):
    rng = np.random.default_rng(1010)
    y,x = np.indices((h,w))
    base = np.where((x < w*.62)[...,None], [170,115,85], [65,125,175])
    rgb = np.clip(base+rng.integers(-27,28,(h,w,1)),0,255).astype(np.uint8)
    if channels == 3:
        return rgb
    alpha = rng.choice([45,128,255],size=(h,w)).astype(np.uint8)
    alpha[::7,::5] = 0
    return np.dstack((rgb,alpha))
