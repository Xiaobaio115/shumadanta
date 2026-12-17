"""Independent scalar float64 reference. No production pixel/validation imports."""
import math
import numpy as np


def point(**changes):
    return {"id": "warp", "kind": "TRANSLATE", "version": 1, "enabled": True,
            "x": .5, "y": .5, "dx": .08, "dy": -.03, "radius": .3, "strength": .75, **changes}


def sample_at(source, p, x, y):
    original = source[y, x].copy()
    if not p["enabled"] or not p["strength"] or (not p["dx"] and not p["dy"]):
        return original
    h, w = source.shape[:2]
    s = min(w, h)
    dx, dy = p["dx"]*s*p["strength"], p["dy"]*s*p["strength"]
    tx, ty = p["x"]*(w-1)+dx, p["y"]*(h-1)+dy
    u = math.hypot(x-tx, y-ty)/(p["radius"]*s)
    if u >= 1:
        return original
    weight = (1-u*u)**2
    qx, qy = max(0., min(w-1., x-dx*weight)), max(0., min(h-1., y-dy*weight))
    if not weight or (qx == x and qy == y):
        return original
    x0, y0 = math.floor(qx), math.floor(qy)
    x1, y1 = min(x0+1, w-1), min(y0+1, h-1)
    fx, fy = qx-x0, qy-y0
    rgba = source.shape[2] == 4
    accum = [0., 0., 0.]
    alpha = 0.
    for ix, iy, factor in ((x0, y0, (1-fx)*(1-fy)), (x1, y0, fx*(1-fy)),
                           (x0, y1, (1-fx)*fy), (x1, y1, fx*fy)):
        pixel = source[iy, ix]
        a = float(pixel[3])/255 if rgba else 1.
        alpha += a*factor
        for c in range(3):
            v = float(pixel[c])/255
            linear = v/12.92 if v <= .04045 else ((v+.055)/1.055)**2.4
            accum[c] += linear*(a*factor)
    out = np.zeros(source.shape[2], np.uint8)
    if rgba:
        out[3] = round(max(0., min(1., alpha))*255)
        if out[3] == 0:
            return out
    for c in range(3):
        v = accum[c]/alpha if rgba and alpha else accum[c]
        v = max(0., min(1., v))
        srgb = v*12.92 if v <= .0031308 else 1.055*v**(1/2.4)-.055
        out[c] = round(max(0., min(1., srgb))*255)
    return out


def reshape(source, points):
    result = source.copy()
    h, w = source.shape[:2]
    for p in points:
        previous = result
        result = np.empty_like(previous)
        for y in range(h):
            for x in range(w):
                result[y, x] = sample_at(previous, p, x, y)
    return result
