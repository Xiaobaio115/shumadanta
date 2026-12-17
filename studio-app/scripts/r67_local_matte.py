"""Offline finite-support matte refinement. Operates on straight RGB, alpha and coverage."""
import math
import cv2
import numpy as np


def ramp(x, start, end):
    v = np.clip((x-start)/(end-start), 0, 1)
    return v*v*(3-2*v)


def halo(width=14):
    """Sufficient context on each side of a tile, in native pixels."""
    if not isinstance(width, (int, np.integer)) or not 4 <= width <= 32:
        raise ValueError('Expected an integer width in [4,32]')
    width = int(width)
    # Truncated chamfer, side averaging, evidence, reconstruction, fringe, blur.
    # A knight step costs >2, a diagonal costs >1, so x/y travel <= path cost.
    return max(width+2, 3+5) + math.ceil(1.8*width) + (width+width//2) + 1 + 2


def _blur(a, radius, sigma):
    k = cv2.getGaussianKernel(2*radius+1, sigma, cv2.CV_64F)
    return cv2.sepFilter2D(a, cv2.CV_64F, k, k, borderType=cv2.BORDER_REFLECT_101)


def _norm(a):
    return np.sqrt(np.mean(a*a, axis=2))


def refine(rgb, alpha, selection, width=14):
    """Return a new uint8 alpha. Tile from immutable inputs with halo(width), then trim."""
    halo(width)
    width = int(width)
    if (alpha.ndim != 2 or not alpha.size or rgb.shape != (*alpha.shape, 3)
            or selection.shape != alpha.shape or any(a.dtype != np.uint8 for a in (rgb, alpha, selection))):
        raise ValueError('Expected matching uint8 RGB, alpha and selection planes')
    inside = (alpha >= 128).astype('uint8')
    if not selection.any() or not inside.any() or inside.all():
        return alpha.copy()
    dist = np.clip(cv2.distanceTransform(inside, cv2.DIST_L2, 5)
                   - cv2.distanceTransform(1-inside, cv2.DIST_L2, 5), -width, width).astype(float)
    edit = (selection != 0) & (np.abs(dist) < width)
    if not edit.any():
        return alpha.copy()
    guide = _blur(rgb, 3, .65)

    def side(a):
        return _blur(a, math.ceil(1.8*width), width*.60)

    def mean(weights):
        mass = side(weights)
        avg = side(guide*weights[..., None])/np.maximum(mass[..., None], 1e-8)
        return avg, mass

    outer = ramp(-dist, width*.52, width*.88)
    bg, zb = mean(outer)
    inner = ramp(dist, width*.50, width*.85)
    fg, zf = mean(inner)
    texture = side(outer*_norm(guide-_blur(guide, 5, 1.6)))/np.maximum(zb, 1e-8)
    axis = fg-bg
    contrast = _norm(axis)
    # Signed projection along the local background-to-foreground color line.
    # Reject opposite-polarity edges and soften atypical colored outliers.
    proj = np.mean((guide-bg)*axis, axis=2)/np.maximum(contrast**2, 1.)
    residual = _norm(guide-bg-axis*np.clip(proj, 0, 1)[..., None])
    floor = .45 + 1.2*texture
    color_trust = ramp(contrast, 1.45*floor, 3.25*floor+.75)
    confidence = color_trust * ramp(np.minimum(zb, zf), .002, .04)
    mismatch = ramp(residual, 2*floor+.12*contrast, 4*floor+.55*contrast)
    signal = ramp(proj, .04, .94) * (1-.85*mismatch)
    # Use trusted interior as roots. Keep the soft strand response around the
    # mask. A finite walk cannot inherit a distant connection across a tile.
    kernel = np.ones((3, 3), np.uint8)
    core = ramp(dist, width*.25, width*.70)
    support = np.maximum(core, signal)
    reachable = (dist >= width*.50).astype('uint8')
    allowed = (support >= .14).astype('uint8')
    for _ in range(width + width//2):
        reachable = cv2.dilate(reachable, kernel) & allowed
    fringe = cv2.dilate(reachable, kernel)
    proposed = _blur(support*fringe, 2, .48)
    # Retain the existing matte if color is inconsistent inside the subject.
    trust = confidence*(1-mismatch*ramp(dist, -1, 3))
    # A mixed foreground (shadows or highlights in the same lock) breaks
    # the single-color assumption. Limit erosion of an already opaque lock.
    second = side(inner*np.mean(guide*guide, axis=2))/np.maximum(zf, 1e-8)
    spread = np.sqrt(np.maximum(0, second-np.mean(fg*fg, axis=2)))
    mixed = ramp(spread, 1.4+.07*contrast, 2.0+.21*contrast)
    erosion = np.maximum(0, alpha/255.-proposed)
    proposed += erosion*mixed*ramp(dist, -1, 3)
    # With low signal-to-noise, adding opacity in clear background requires
    # stronger evidence than removing a spill from the existing edge.
    growth = np.maximum(0, proposed-alpha/255.)
    proposed -= growth*(1-color_trust**3)*(1-ramp(alpha.astype(float), 0, 128))
    weight = selection/255. * (1-ramp(np.abs(dist), width*.55, width)) * trust
    out = alpha.copy()
    blend = alpha + (255*proposed-alpha)*weight
    out[edit] = np.rint(blend[edit]).clip(0, 255).astype('uint8')
    return out
