"""Independent R6 reference: full arrays, direct convolution and scalar sampling.
No production imaging/creative helpers. Separate from the main agent's oracle.
"""
import math
import numpy as np
from r3_oracle import mask_image


def linear(v):
    x = np.asarray(v, dtype=np.float64)/255
    return np.where(x <= .04045, x/12.92, ((x+.055)/1.055)**2.4)


def byte(v):
    x = np.clip(v, 0, 1)
    return np.rint(255*np.where(x <= .0031308, 12.92*x, 1.055*x**(1/2.4)-.055)).astype(np.uint8)


def smooth(v, radius):
    kernel = np.ones(2*radius+1)/(2*radius+1)
    for _ in range(3):
        for axis in (1, 0):
            v = np.apply_along_axis(lambda row: np.convolve(np.pad(row, radius, mode='edge'), kernel, mode='valid'), axis, v)
    return v


def median(v):
    h, w = v.shape
    padded = np.pad(v, 1, mode='edge')
    windows = np.stack([padded[dy:dy+h, dx:dx+w] for dy in range(3) for dx in range(3)])
    return np.sort(windows, axis=0)[4]


def filtered(data, radius, denoise=False):
    a = data[...,3]/255 if data.shape[-1] == 4 else np.ones(data.shape[:2])
    op = median if denoise else lambda x: smooth(x, radius)
    denominator = op(a)
    rgb = linear(data[...,:3])
    out = rgb.copy()
    for c in range(3):
        np.divide(op(rgb[...,c]*a), denominator, out=out[...,c], where=denominator>1e-12)
    return out


def local(data, layer):
    p = layer['params']
    if not layer['enabled'] or p['amount'] == 0:
        return data.copy()
    h, w = data.shape[:2]
    rgb = linear(data[...,:3])
    weight = mask_image(layer['mask'],w,h)*p['amount']
    kind = layer['kind']
    if kind == 'LOCAL_TINT':
        target = linear([int(p['color'][i:i+2],16) for i in (1,3,5)])
        if p['preserveLuminance']:
            luminance = rgb @ np.array([.2126,.7152,.0722])
            color_luminance = sum(float(target[c])*coef for c,coef in enumerate((.2126,.7152,.0722)))
            target = np.zeros_like(rgb) if color_luminance == 0 else np.clip(luminance[...,None]*target/color_luminance,0,1)
    elif kind == 'LOCAL_BLUR':
        radius = min(64,max(1,math.floor(p['radius']*min(w,h)+.5)))
        target = filtered(data,radius)
    else:
        if p['sourceOffsetX'] == 0 and p['sourceOffsetY'] == 0:
            return data.copy()
        target = np.zeros_like(rgb)
        for y in range(h):
            for x in range(w):
                sx = min(w-1,max(0,x+p['sourceOffsetX']*w))
                sy = min(h-1,max(0,y+p['sourceOffsetY']*h))
                xx, yy = int(sx), int(sy)
                alpha, premultiplied = 0., np.zeros(3)
                for tx,wx in ((xx,1-(sx-xx)),(min(w-1,xx+1),sx-xx)):
                    for ty,wy in ((yy,1-(sy-yy)),(min(h-1,yy+1),sy-yy)):
                        a = data[ty,tx,3]/255 if data.shape[-1] == 4 else 1.
                        alpha += a*wx*wy
                        premultiplied += rgb[ty,tx]*a*wx*wy
                if alpha:
                    target[y,x] = premultiplied/alpha
                weight[y,x] *= alpha
    result = data.copy()
    selected = weight>0
    if data.shape[-1] == 4:
        selected &= data[...,3]>0
    result[...,:3][selected] = byte(rgb*(1-weight[...,None])+target*weight[...,None])[selected]
    return result


def detail(data, denoise=0, clarity=0):
    for name, amount in (('denoise',denoise),('clarity',clarity)):
        if not amount:
            continue
        rgb = linear(data[...,:3])
        radius = min(16,max(1,math.floor(min(data.shape[:2])*.003+.5)))
        blurred = filtered(data,radius,name=='denoise')
        target = blurred if name=='denoise' else np.clip(2*rgb-blurred,0,1)
        out = data.copy()
        selected = data[...,3]>0 if data.shape[-1]==4 else np.ones(data.shape[:2],bool)
        out[...,:3][selected] = byte(rgb*(1-amount)+target*amount)[selected]
        data = out
    return data
