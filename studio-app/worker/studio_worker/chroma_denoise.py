"""Opt-in CHROMA_LOCAL_V1 colour-noise filter; no luminance smoothing.

Two alpha-weighted box passes average a local linear chroma shrinkage model.
The common coefficient uses total chroma variance to retain colour boundaries.
All statistics read the immutable input with a complete two-radius halo.
"""
import numpy as np
from PIL import Image
from .creative import _box, _alpha, tiles

METHOD = "CHROMA_LOCAL_V1"
RADIUS = 3
EPSILON = .12 ** 2
LUMA = np.array([.2126, .7152, .0722], dtype=np.float64)


def apply(image, amount, progress=lambda stage, value: None):
    if amount == 0:
        return image
    result = image.copy()
    halo = 2 * RADIUS
    for l, t, r, b in tiles(*image.size):
        x0, y0 = max(0, l-halo), max(0, t-halo)
        x1, y1 = min(image.width, r+halo), min(image.height, b+halo)
        block = np.asarray(image.crop((x0, y0, x1, y1)))
        alpha = _alpha(block)
        rgb = block[..., :3].astype(np.float64) / 255
        y = rgb @ LUMA
        chroma = np.stack((rgb[..., 0]-y, rgb[..., 2]-y), axis=-1)
        # An opaque halo has weight and denominator exactly one. Keep the same
        # box arithmetic while avoiding redundant multiplies, divides and a pass.
        # Check the complete halo: transparent neighbours still affect the core.
        opaque = block.shape[2] == 3 or np.all(block[..., 3] == 255)
        if opaque:
            def mean(values):
                return _box(values, RADIUS)
        else:
            denominator = _box(alpha, RADIUS)

            def mean(values):
                return np.divide(_box(values*alpha, RADIUS), denominator,
                                 out=np.zeros_like(values), where=denominator > 1e-12)

        means = [mean(chroma[..., c]) for c in range(2)]
        variance = sum(np.maximum(0, mean(chroma[..., c]**2)-means[c]**2) for c in range(2))
        coefficient = variance / (variance + EPSILON)
        averaged = mean(coefficient)
        filtered = np.stack([averaged*chroma[..., c] + mean((1-coefficient)*means[c])
                             for c in range(2)], axis=-1)
        core = np.s_[t-y0:b-y0, l-x0:r-x0]
        mixed = chroma[core]*(1-amount) + filtered[core]*amount
        y = y[core]
        offsets = np.stack((mixed[..., 0],
                            -(LUMA[0]*mixed[..., 0]+LUMA[2]*mixed[..., 1])/LUMA[1],
                            mixed[..., 1]), axis=-1)
        # Scale all chroma components together at gamut boundaries, retaining Y.
        scale = np.ones_like(y)
        for c in range(3):
            v = offsets[..., c]
            bound = np.divide(np.where(v > 0, 1-y, -y), v,
                              out=np.ones_like(y), where=np.abs(v) > 1e-12)
            scale = np.minimum(scale, bound)
        encoded = np.rint(np.clip(y[..., None]+offsets*np.clip(scale, 0, 1)[..., None], 0, 1)*255).astype(np.uint8)
        output = block[core].copy()
        np.copyto(output[..., :3], encoded, where=(alpha[core] > 0)[..., None])
        result.paste(Image.fromarray(output), (l, t))
        progress("DETAIL", .749+.001*b/image.height)
    return result
