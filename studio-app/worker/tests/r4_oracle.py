"""Independent R4 float64 oracle: direct window sums, scalar R3 mask/color.

No production pixel helpers, runtime imports, or main-agent scripts are used.
The optional convolution form is a separate implementation for larger seams.
"""
import math
import numpy as np
from r3_oracle import mask_image, pixels


def layer(mask=None, id="retouch", enabled=True, **params):
    return {"id": id, "kind": "LOCAL_RETOUCH", "version": 1, "enabled": enabled,
            "params": {"amount": .65, "radius": .03, "detailProtection": .35, **params},
            "mask": ({"kind": "BRUSH", "version": 1, "inverted": True, "strokes": []}
                     if mask is None else mask)}


def to_linear(x):
    return np.where(x <= .04045, x/12.92, ((x+.055)/1.055)**2.4)


def to_byte(x):
    x = np.clip(x, 0, 1)
    y = np.where(x <= .0031308, x*12.92, 1.055*x**(1/2.4)-.055)
    return np.rint(np.clip(y, 0, 1)*255).astype(np.uint8)


def direct_sum(values, r):
    h, w = values.shape[:2]
    out = np.empty_like(values, dtype=np.float64)
    for y in range(h):
        for x in range(w):
            out[y, x] = np.sum(values[max(0, y-r):min(h, y+r+1),
                                        max(0, x-r):min(w, x+r+1)], axis=(0, 1), dtype=np.float64)
    return out


def convolution_sum(values, r):
    def line(x):
        return np.convolve(x, np.ones(2*r+1), mode="full")[r:r+len(x)]
    return np.apply_along_axis(line, 0, np.apply_along_axis(line, 1, values))


def retouch(source, node, *, sums=direct_sum, radius_override=None):
    h, w = source.shape[:2]
    p = node["params"]
    weights = mask_image(node["mask"], w, h)
    if not node["enabled"] or not p["amount"] or not np.any(weights):
        return source.copy()
    r = min(64, max(1, math.floor(p["radius"]*min(w, h)+.5))) if radius_override is None else radius_override
    eps = (.005+.095*(1-p["detailProtection"]))**2
    rgb = to_linear(source[..., :3].astype(np.float64)/255)
    alpha = (source[..., 3:4].astype(np.float64)/255 if source.shape[2] == 4
             else np.ones((h, w, 1), dtype=np.float64))
    den = sums(alpha, r)
    valid = den > 0
    mean = np.divide(sums(rgb*alpha, r), den, out=np.zeros_like(rgb), where=valid)
    var = np.divide(sums(rgb*rgb*alpha, r), den, out=np.zeros_like(rgb), where=valid)-mean**2
    var = np.maximum(var, 0)
    a = var/(var+eps)
    b = mean*(1-a)
    qa = np.divide(sums(a*alpha, r), den, out=np.zeros_like(rgb), where=valid)
    qb = np.divide(sums(b*alpha, r), den, out=np.zeros_like(rgb), where=valid)
    q = np.where(valid, np.clip(qa*rgb+qb, 0, 1), rgb)
    t = weights[..., None]*p["amount"]
    result = source.copy()
    selected = (weights > 0) & (alpha[..., 0] > 0)
    result[..., :3][selected] = to_byte(rgb*(1-t)+q*t)[selected]
    return result


def pipeline(source, nodes, bg=None, global_params=None):
    result = pixels(source, [], global_params=global_params) if global_params else source.copy()
    pending = []
    h, w = source.shape[:2]
    for node in nodes:
        if node["kind"] != "LOCAL_RETOUCH":
            pending.append(node)
        elif node["enabled"] and node["params"]["amount"] and np.any(mask_image(node["mask"], w, h)):
            if pending:
                result = pixels(result, pending)
                pending.clear()
            result = retouch(result, node)
    if pending:
        result = pixels(result, pending)
    if bg:
        disabled = [{**node, "enabled": False} for node in nodes]
        result = pixels(result, disabled, bg)
    return result
