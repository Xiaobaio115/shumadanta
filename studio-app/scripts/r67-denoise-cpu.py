"""R67 offline A08 candidate. Reuse the frozen R65 estimates and tile grid."""
from pathlib import Path
import runpy

import cv2
import numpy as np

_r65 = runpy.run_path(str(Path(__file__).with_name('r65-denoise-cpu.py')))
HALO = _r65['HALO']
_sum = _r65['_sum']


def _guard(y):
    """Protect weak band-pass structure, not just strong or periodic edges."""
    # In a stationary patch half the mean squared difference at lag d is
    # variance minus covariance(d). Average both axes and both directions.
    h, w = y.shape
    pad = np.pad(y, 3, mode='edge')
    energy = np.maximum(_sum(y*y, 17) - _sum(y, 17)**2 / 289, 289.)

    def corr(d):
        diff = np.zeros_like(y)
        for i, j in ((3+d, 3), (3-d, 3), (3, 3+d), (3, 3-d)):
            diff += (y - pad[i:i+h, j:j+w])**2
        return 1 - _sum(diff, 17) / (8 * energy)

    # Positive short-range correlation followed by a weak negative lobe.
    # Strong anticorrelation suggests periodic texture, already handled
    # by R65. Back off when white noise masks the structure.
    hi = np.array([1., -2., 1.])
    hh = cv2.sepFilter2D(y, -1, hi, hi, borderType=cv2.BORDER_REPLICATE)
    ratio = _sum(hh*hh, 17) / (36 * energy)
    second = corr(2)
    return (np.clip((energy/289 - 4)/5, 0, 1)
            * np.clip((corr(1)-.20)/.12, 0, 1) * np.clip(-second/.08, 0, 1)
            * np.clip((second+.4)/.15, 0, 1) * np.clip((.04-corr(3))/.08, 0, 1)
            * np.clip((.40-ratio)/.20, 0, 1))


def _impulses(y):
    """Require isolation, low background activity and opposite-polarity evidence."""
    # The 1/256 luma grid is exactly representable in float32.
    med = cv2.medianBlur(y.astype(np.float32), 5).astype(float)
    residual = y - med
    size = np.abs(residual)
    active = size > np.maximum(20., 6 * _sum(size, 11) / 121)
    # Reject dense texture and clusters of large deviations.
    active &= _sum((size > 10).astype(float), 11) <= 12
    neighbors = np.ones((3, 3), np.uint8)
    neighbors[1, 1] = 0
    # Reject connected highlights and thin strokes, including diagonals.
    bright = active & (cv2.dilate(y, neighbors, borderType=cv2.BORDER_REPLICATE) < med + residual*.5) & (residual > 0)
    dark = active & (cv2.erode(y, neighbors, borderType=cv2.BORDER_REPLICATE) > med + residual*.5) & (residual < 0)
    # The companion test uses only the raw 5x5 residual (9+2 = HALO).
    # Searching on 'active' would silently enlarge the tile dependency.
    window = np.ones((19, 19), np.uint8)
    repair = ((bright & (cv2.erode(residual, window) < -20)) |
              (dark & (cv2.dilate(residual, window) > 20)))
    # An impulse on the pixel next to a line endpoint can hide its only
    # connected neighbor. Look past a one-pixel gap along eight rays.
    i, j = np.nonzero(repair)
    if i.size:
        pad = np.pad(y, 3, mode='edge')
        center = med[i, j]
        sign = np.sign(residual[i, j])
        threshold = .5 * size[i, j]
        for dy, dx in zip(*np.nonzero(neighbors)):
            dy, dx = dy-1, dx-1
            near = pad[i+3+2*dy, j+3+2*dx]
            far = pad[i+3+3*dy, j+3+3*dx]
            extends = ((near-center)*sign > threshold) & ((far-center)*sign > threshold)
            repair[i[extends], j[extends]] = False
    return residual, repair


def denoise(a, amount=.35, *, origin=(0, 0), stats=None, diagnostics=None):
    """uint8 RGB(A). Include 11 real pixels of context, pass expanded (y,x), trim."""
    if a.dtype != np.uint8 or a.ndim != 3 or a.shape[2] not in (3, 4) or not a.size:
        raise ValueError('expected nonempty uint8 RGB or RGBA')
    if not 0 <= amount <= 1:
        raise ValueError('amount outside [0,1]')
    if amount == 0:
        return a.copy()
    rgb = a[..., :3]
    y = np.rint(256 * (.2126*rgb[..., 0] + .7152*rgb[..., 1] + .0722*rgb[..., 2])) / 256
    if a.shape[2] == 4:
        unsafe = (a[..., 3] != 255).astype(np.uint8)
        y[unsafe != 0] = 0
    sigma, protect = _r65['_gate'](y)
    low_rank, ranks, selected = _r65['_estimate'](y, origin)
    flat = _sum(y, 7) / 49 - y
    guard = _guard(y)
    residual, repair = _impulses(y)
    delta = amount * (flat + protect * (low_rank - flat)) * (1 - .85 * guard)
    # Replace only the center correction. Do not feed repaired values into R65.
    delta[repair] = -min(2 * amount, 1.) * residual[repair]
    inc = np.rint(delta).astype(np.int16)
    if a.shape[2] == 4:
        locked = cv2.dilate(unsafe, np.ones((2*HALO+1,)*2, np.uint8), borderType=cv2.BORDER_REPLICATE)
        inc[locked != 0] = 0
        repair[locked != 0] = False
    bounded = np.clip(inc, -rgb.min(axis=2).astype(np.int16), 255-rgb.max(axis=2).astype(np.int16))
    if diagnostics is not None:
        diagnostics.update(sigma=sigma, protection=protect, matched=selected, guard=guard, repair=repair)
    if stats is not None:
        stats.update(meanProtection=float(protect.mean()), meanSigma=float(sigma.mean()),
                     meanGuard=float(guard.mean()), repairCount=int(repair.sum()),
                     pixels=inc.size, constrained=int(np.count_nonzero(inc != bounded)),
                     changed=int(np.count_nonzero(bounded)), ranks=ranks.tolist())
    out = a.copy()
    out[..., :3] = rgb + bounded[..., None]
    return out
