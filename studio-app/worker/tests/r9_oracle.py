"""Independent R9 contract oracle. No studio_worker imports or raster helpers.

Scalar float64 geometry and direct window sums deliberately differ from the
production vectorized tile implementation. Small fixtures keep this tractable.
"""
import math
from copy import deepcopy

import numpy as np


def protected(**changes):
    return dict(kind="PROTECTED_RADIAL", version=1, x1=.08, y1=.06, x2=.92,
                y2=.94, feather=.3, inverted=False, protection=1,
                features=[dict(id=name, x=x, y=y, rx=rx, ry=ry, angle=0, enabled=True)
                          for name, x, y, rx, ry in [("eye-1", .3, .32, .16, .11),
                          ("eye-2", .7, .32, .16, .11), ("mouth", .5, .74, .2, .1)]]) | changes


def radial(mask):
    return {k: ("RADIAL" if k == "kind" else deepcopy(v)) for k, v in mask.items()
            if k not in {"version", "protection", "features"}}


def layer(kind="LOCAL_RETOUCH", mask=None, **changes):
    params = {
        "LOCAL_RETOUCH": dict(amount=1, radius=.03, detailProtection=0),
        "LOCAL_COLOR": dict(exposureEv=.4, temperatureOffset=.2, tint=-.1,
                            contrast=.2, highlights=.1, shadows=.2, saturation=-.3),
        "LOCAL_TINT": dict(amount=.7, color="#DD8833", preserveLuminance=True),
        "LOCAL_BLUR": dict(amount=.9, radius=.03),
        "LOCAL_HEAL": dict(amount=.8, sourceOffsetX=.1, sourceOffsetY=-.1),
    }
    result = dict(id="local", kind=kind, version=1, enabled=True,
                  mask=protected() if mask is None else deepcopy(mask))
    result.update(exposureEv=.8) if kind == "LOCAL_EXPOSURE" else result.update(params=params[kind])
    return result | changes


def point(mask, px, py):
    u = (px-mask["x1"])/(mask["x2"]-mask["x1"])
    v = (py-mask["y1"])/(mask["y2"]-mask["y1"])
    d = math.hypot(2*u-1, 2*v-1)
    base = float(d <= 1) if mask["feather"] == 0 else max(0., min(1., (1-d)/mask["feather"]))
    factor, core = 1., False
    for feature in mask["features"]:
        if not feature["enabled"]:
            continue
        a = feature["angle"]*math.pi/180
        dx, dy = u-feature["x"], v-feature["y"]
        qx = (math.cos(a)*dx+math.sin(a)*dy)/feature["rx"]
        qy = (-math.sin(a)*dx+math.cos(a)*dy)/feature["ry"]
        r = math.hypot(qx, qy)
        hole = 1. if r <= .65 else max(0., min(1., (1-r)/.35))
        core |= r <= .65
        factor *= 1-mask["protection"]*hole
    w = base*factor
    return (1-w if mask["inverted"] else w), core, base


def mask_image(mask, width, height):
    return np.array([[point(mask, (x+.5)/width, (y+.5)/height)[0]
                      for x in range(width)] for y in range(height)])


def core_image(mask, width, height):
    return np.array([[point(mask, (x+.5)/width, (y+.5)/height)[1]
                      for x in range(width)] for y in range(height)])


def linear(rgb):
    s = np.asarray(rgb, dtype=np.float64)/255
    return np.where(s <= .04045, s/12.92, ((s+.055)/1.055)**2.4)


def encoded(values):
    values = np.clip(values, 0, 1)
    s = np.where(values <= .0031308, values*12.92, 1.055*values**(1/2.4)-.055)
    return np.rint(s*255).astype(np.uint8)


def exposure(source, node):
    h, w = source.shape[:2]
    weight = mask_image(node["mask"], w, h)[..., None]
    out = source.copy()
    out[..., :3] = encoded(linear(source[..., :3])*(1+weight*(2**node["exposureEv"]-1)))
    return out if node["enabled"] else source.copy()


def window_sum(a, radius):
    h, w = a.shape[:2]
    result = np.empty_like(a, dtype=np.float64)
    for y in range(h):
        for x in range(w):
            result[y, x] = a[max(0, y-radius):min(h, y+radius+1),
                             max(0, x-radius):min(w, x+radius+1)].sum(axis=(0, 1))
    return result


def retouch(source, node):
    h, w = source.shape[:2]
    weights = mask_image(node["mask"], w, h)
    p = node["params"]
    if not node["enabled"] or p["amount"] == 0:
        return source.copy()
    radius = min(64, max(1, math.floor(p["radius"]*min(w, h)+.5)))
    rgb = linear(source[..., :3])
    alpha = source[..., 3:4]/255 if source.shape[2] == 4 else np.ones((h, w, 1))
    den = window_sum(alpha, radius)
    def mean(a):
        return np.divide(window_sum(alpha*a, radius), den, out=np.zeros_like(a), where=den > 0)
    m = mean(rgb)
    variance = np.maximum(0, mean(rgb*rgb)-m*m)
    a = variance/(variance+(.005+.095*(1-p["detailProtection"]))**2)
    b = m*(1-a)
    q = np.where(den > 0, np.clip(mean(a)*rgb+mean(b), 0, 1), rgb)
    t = weights[..., None]*p["amount"]
    selected = (weights > 0) & (alpha[..., 0] > 0)
    result = source.copy()
    result[..., :3][selected] = encoded(rgb*(1-t)+q*t)[selected]
    return result


def background(source, mask, mode, color="#123456"):
    h, w = source.shape[:2]
    alpha = mask_image(mask, w, h)
    if source.shape[2] == 4:
        alpha *= source[..., 3]/255
    if mode == "TRANSPARENT":
        return np.dstack((source[..., :3], np.rint(alpha*255).astype(np.uint8)))
    backdrop = linear([int(color[i:i+2], 16) for i in (1, 3, 5)])
    return encoded(linear(source[..., :3])*alpha[..., None]+backdrop*(1-alpha[..., None]))


def framing(source, spec):
    h, w = source.shape[:2]
    c = spec["crop"]
    x0, y0 = math.floor(c["x"]*w), math.floor(c["y"]*h)
    x1, y1 = math.ceil((c["x"]+c["width"])*w), math.ceil((c["y"]+c["height"])*h)
    result = source[y0:y1, x0:x1]
    result = np.rot90(result, -spec["rotateQuarterTurns"])
    if spec["flipX"]:
        result = result[:, ::-1]
    if spec["flipY"]:
        result = result[::-1]
    return result.copy()
