"""LOCAL_RETOUCH@1: alpha-weighted self-guided filtering in linear sRGB.

Each 512x512 output tile reads a 2r halo from the immutable layer input. Two
radius-r box operations therefore see the real image neighbourhood, including
at tile seams. Float64 work arrays cover at most 768x768 pixels (r<=64),
including the optional encoded-sRGB chroma calculation. Only byte images scale
with the complete image dimensions; sampled ranges use no full-frame float map.
"""
import math

import numpy as np
from PIL import Image

from .imaging import linear_to_srgb, mask_weights, srgb_to_linear

TILE_EDGE = 512


def tiles(width, height):
    for top in range(0, height, TILE_EDGE):
        for left in range(0, width, TILE_EDGE):
            yield left, top, min(width, left+TILE_EDGE), min(height, top+TILE_EDGE)


def pixel_radius(radius, width, height):
    return min(64, max(1, math.floor(radius*min(width, height)+.5)))


def has_coverage(mask, width, height):
    return any(np.any(mask_weights(mask, width, height, t, b, l, r))
               for l, t, r, b in tiles(width, height))


def box_sum(value, radius):
    """Truncated square sum. No border padding; separable float64 accumulation."""
    height, width = value.shape
    x, y = np.arange(width), np.arange(height)
    horizontal = np.empty((height, width+1), dtype=np.float64)
    horizontal[:, 0] = 0
    np.cumsum(value, axis=1, dtype=np.float64, out=horizontal[:, 1:])
    rows = horizontal[:, np.minimum(width, x+radius+1)] - horizontal[:, np.maximum(0, x-radius)]
    del horizontal
    vertical = np.empty((height+1, width), dtype=np.float64)
    vertical[0] = 0
    np.cumsum(rows, axis=0, dtype=np.float64, out=vertical[1:])
    return vertical[np.minimum(height, y+radius+1)] - vertical[np.maximum(0, y-radius)]


def guided_channel(intensity, alpha, denominator, radius, epsilon):
    valid = denominator > 0
    mean = np.divide(box_sum(alpha*intensity, radius), denominator,
                     out=np.zeros_like(intensity), where=valid)
    variance = np.divide(box_sum(alpha*intensity*intensity, radius), denominator,
                         out=np.zeros_like(intensity), where=valid)
    variance -= mean*mean
    np.maximum(variance, 0, out=variance)
    a = variance/(variance+epsilon)
    b = mean*(1-a)
    # Same alpha/denominator in both boxes; an alpha-empty window keeps I.
    q = np.divide(box_sum(alpha*a, radius), denominator,
                  out=np.zeros_like(intensity), where=valid)
    q *= intensity
    q += np.divide(box_sum(alpha*b, radius), denominator,
                   out=np.zeros_like(intensity), where=valid)
    np.copyto(q, intensity, where=~valid)
    return np.clip(q, 0, 1)


def chroma(block):
    """Encoded sRGB chroma in float64 (not the filter's linear-light RGB)."""
    rgb = block[..., :3].astype(np.float64)/255
    luminance = .299*rgb[..., 0]+.587*rgb[..., 1]+.114*rgb[..., 2]
    return .564*(rgb[..., 2]-luminance), .713*(rgb[..., 0]-luminance)


def sample_chroma(image, config):
    """Sample once from the immutable, upstream-edited layer input."""
    width, height = image.size
    x = min(width-1, math.floor(config["sampleX"]*width))
    y = min(height-1, math.floor(config["sampleY"]*height))
    radius = min(16, max(1, math.floor(.005*min(width, height)+.5)))
    block = np.asarray(image.crop((max(0, x-radius), max(0, y-radius),
                                   min(width, x+radius+1), min(height, y+radius+1))))
    cb, cr = chroma(block)
    if image.mode != "RGBA":
        return float(np.mean(cb)), float(np.mean(cr))
    alpha = block[..., 3].astype(np.float64)/255
    total = np.sum(alpha)
    if total == 0:
        return None
    return float(np.sum(cb*alpha)/total), float(np.sum(cr*alpha)/total)


def range_weights(block, sample, config):
    cb, cr = chroma(block)
    distance = np.hypot(cb-sample[0], cr-sample[1])
    outer = config["tolerance"]
    inner = outer*(1-config["softness"])
    u = np.clip((distance-inner)/(outer-inner), 0, 1)
    return 1-u*u*(3-2*u)


def protected_weights(mask, shared_masks, width, height, top, bottom, left, right):
    """Strongest foreign face guard, with no repeated own-hole feathering.

    Per-face holes retain their v1 product. Faces combine by minimum remaining
    coverage (union of protection), so duplicates/order do not strengthen it.
    Only output-tile arrays are allocated. Protection follows each face's mask.
    """
    weight = mask_weights(mask, width, height, top, bottom, left, right)
    if not shared_masks or not np.any(weight):
        return weight
    from .masks import protect_radial
    guard = np.ones(weight.shape, dtype=np.float32)
    for other in shared_masks:
        factor = np.ones(weight.shape, dtype=np.float32)
        protect_radial(factor, other, width, height, top, bottom, left, right)
        np.minimum(guard, factor, out=guard)
    if isinstance(mask, dict) and mask["kind"] == "PROTECTED_RADIAL" and not mask["inverted"]:
        base = mask_weights({**mask, "kind": "RADIAL"}, width, height, top, bottom, left, right)
        np.minimum(weight, base * guard, out=weight)
    else:
        weight *= guard
    return weight


def retouch(image, params, mask, progress=lambda stage, value: None, shared_masks=()):
    """Return the input object for enabled ranges with no effective coverage.

    The caller uses identity to avoid committing/quantizing pending color runs.
    Missing/disabled ranges retain the original R4/R9 arithmetic and copy path.
    """
    width, height = image.size
    config = params.get("skinRange")
    sample = None
    if config is not None and config["enabled"]:
        sample = sample_chroma(image, config)
        if sample is None:
            # No opaque sample is not permission to smooth the entire mask.
            return image
    radius = pixel_radius(params["radius"], width, height)
    epsilon = (.005+.095*(1-params["detailProtection"]))**2
    # The input is never pasted into: later tiles must read the same layer input.
    # An enabled range with no selected pixels returns the input object. The
    # caller can then retain pending color accumulation without quantizing it.
    result = image.copy() if sample is None and not shared_masks else None
    for left, top, right, bottom in tiles(width, height):
        weight = protected_weights(mask, shared_masks, width, height, top, bottom, left, right)
        if not np.any(weight):
            continue
        x0, y0 = max(0, left-2*radius), max(0, top-2*radius)
        x1, y1 = min(width, right+2*radius), min(height, bottom+2*radius)
        block = np.asarray(image.crop((x0, y0, x1, y1)))
        core = np.s_[top-y0:bottom-y0, left-x0:right-x0]
        output = block[core].copy()
        alpha = (block[..., 3].astype(np.float64)/255 if image.mode == "RGBA"
                 else np.ones(block.shape[:2], dtype=np.float64))
        t = weight.astype(np.float64)*params["amount"]
        if sample is not None:
            # Compute the halo from this same layer input, never processed tiles.
            range_weight = range_weights(block, sample, config)
            t *= range_weight[core]
            alpha *= range_weight
        selected = (t > 0) & (alpha[core] > 0)
        if not np.any(selected):
            continue
        denominator = box_sum(alpha, radius)
        for channel in range(3):
            intensity = srgb_to_linear(block[..., channel].astype(np.float64)/255)
            q = guided_channel(intensity, alpha, denominator, radius, epsilon)
            mixed = intensity[core]*(1-t)+q[core]*t
            encoded = np.rint(linear_to_srgb(mixed)*255).astype(np.uint8)
            # Retain both alpha and hidden/unselected RGB byte-for-byte.
            np.copyto(output[..., channel], encoded, where=selected)
        if result is None:
            result = image.copy()
        result.paste(Image.fromarray(output), (left, top))
        progress("LOCAL_ADJUSTMENTS", .7+.04*bottom/height)
    return image if result is None else result
