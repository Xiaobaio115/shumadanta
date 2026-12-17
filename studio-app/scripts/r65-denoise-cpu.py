"""R65 texture-preserving mode. Ring noise test and R64 spectral projection. Standalone CPU RGB(A) experiment."""
import cv2
import numpy as np

PATCH, STRIDE, SEARCH, GROUP = 6, 3, 6, 8
HALO = PATCH - 1 + SEARCH
OFFSETS = [(dy, dx) for dy in range(-SEARCH, SEARCH + 1)
           for dx in range(-SEARCH, SEARCH + 1) if dy or dx]


def _sum(a, width):
    return cv2.boxFilter(a, -1, (width, width), normalize=False,
                         borderType=cv2.BORDER_REPLICATE)


def _gate(y):
    """Estimate noise before block matching, using no samples in the central 7x7."""
    h, w = y.shape
    padded = np.pad(y, 2, mode='edge')
    # A difference of two independent N(0,sigma^2) samples has
    # E|D| = 2 sigma / sqrt(pi). Spacing four also tolerates short correlations.
    dx = np.abs(padded[2:2+h, :w] - padded[2:2+h, 4:])
    dy = np.abs(padded[:h, 2:2+w] - padded[4:, 2:2+w])
    def ring(d):
        return (_sum(d,19)-_sum(d,11)) * (np.sqrt(np.pi)/2 / (19**2 - 11**2))
    sigma = (ring(dx) + ring(dy)) * .5
    # Compare central unbiased variance to the independent-of-matching estimate.
    # Allow about one sampling SD (sqrt(2/24)) before starting the blend.
    v = np.maximum(_sum(y*y,5)-_sum(y,5)**2/25,0) / 24
    ratio = v / np.maximum(sigma**2, 1e-10)
    structure = np.clip((ratio - 1.25) / .75, 0, 1)
    # A periodic texture can raise both variances equally. Check for repeated
    # patterns using normalized correlations between 9x9 windows, fixed lags.
    p = np.pad(y, 4, mode='edge')
    total = _sum(y,9)
    energy = np.maximum(81*_sum(y*y,9) - total**2, 0)
    repeat = np.zeros_like(y)
    for r,c in ((0,4),(4,0),(4,4),(4,-4),(2,-2),(2,2),(3,-3),(3,3)):
        shifted = p[4+r:4+r+h,4+c:4+c+w]
        other = _sum(shifted,9)
        cov = 81*_sum(y*shifted,9)-total*other
        var = np.maximum(81*_sum(shifted*shifted,9)-other**2,0)
        repeat = np.maximum(repeat, cov / np.sqrt(np.maximum(energy*var,1e-12)))
    protect = np.maximum(structure, np.clip((repeat-.5)/.25,0,1))
    return sigma, protect


def _project(blocks):
    """Project the reference row of each group onto its signal subspace."""
    # Keep one scalar DC per group. A repeated pattern can form a rank-one
    # component, while the mean of mismatched noisy patches need not survive.
    dc = blocks.mean(axis=(1, 2), keepdims=True)
    data = blocks - dc
    gram = data @ data.transpose(0, 2, 1)
    power, basis = np.linalg.eigh(gram)
    # Estimate noise power from the middle-lower part of the spectrum. The
    # random-matrix noise edge is a heuristic with overlapping selected blocks.
    p = PATCH**2
    variance = np.maximum(0, power[:, 2:5].mean(axis=1)) / p
    edge = variance * (np.sqrt(p) + np.sqrt(GROUP))**2
    keep = power > np.maximum(edge[:, None], 1e-9)
    weights = np.einsum('bi,bji->bj', basis[:, 0, :] * keep, basis)
    prediction = np.einsum('bi,bik->bk', weights, data) + dc[:, 0, :]
    return prediction - blocks[:, 0], keep.sum(axis=1), np.sqrt(variance)


def _estimate(y, origin):
    h, w = y.shape
    # Include all reference patches intersecting this image on the global grid.
    oy, ox = origin
    yy = np.arange((PATCH-1-oy) % STRIDE - (PATCH-1), h, STRIDE)
    xx = np.arange((PATCH-1-ox) % STRIDE - (PATCH-1), w, STRIDE)
    a = np.pad(y, HALO, mode='edge')
    windows = np.lib.stride_tricks.sliding_window_view(a, (PATCH, PATCH))
    anchors = (yy[:, None] + HALO, xx[None, :] + HALO)
    rows, cols = (p.ravel() for p in np.broadcast_arrays(*anchors))
    # Exact dyadic samples and double sums keep tied SSDs independent of tile size.
    dists = np.empty((len(rows), len(OFFSETS)), np.float64, order='F')
    ref = a[SEARCH:-SEARCH, SEARCH:-SEARCH]
    rh, rw = ref.shape
    buf, sums = np.empty_like(ref), np.empty_like(ref)
    for i, (dy, dx) in enumerate(OFFSETS):
        r, c = SEARCH + dy, SEARCH + dx
        np.subtract(ref, a[r:r+rh, c:c+rw], out=buf)
        np.square(buf, out=buf)
        cv2.boxFilter(buf, -1, (PATCH, PATCH), dst=sums, anchor=(0, 0),
                      normalize=False, borderType=cv2.BORDER_REPLICATE)
        dists[:, i] = sums[yy[0]+HALO-SEARCH:yy[-1]+HALO-SEARCH+1:STRIDE,
                           xx[0]+HALO-SEARCH:xx[-1]+HALO-SEARCH+1:STRIDE].ravel()
    # Deterministic tie order. Always include the reference in position zero.
    indices = np.argsort(dists, axis=1, kind='stable')[:, :GROUP-1].copy()
    del dists
    shifts = np.asarray(OFFSETS)[indices]
    shifts = np.pad(shifts, ((0, 0), (1, 0), (0, 0)))
    corrections = np.empty((len(rows), PATCH*PATCH))
    selected_sigma = np.empty(len(rows))
    ranks = np.zeros(GROUP+1, dtype=int)
    for start in range(0, len(rows), 2048):
        ix = slice(start, start+2048)
        patches = windows[rows[ix, None]+shifts[ix, :, 0], cols[ix, None]+shifts[ix, :, 1]]
        corrections[ix], count, selected_sigma[ix] = _project(patches.reshape(-1, GROUP, PATCH*PATCH))
        ranks += np.bincount(count, minlength=GROUP+1)
    correction = np.zeros_like(a)
    views = corrections.reshape(len(yy), len(xx), PATCH, PATCH)
    for i in range(PATCH):
        for j in range(PATCH):
            correction[anchors[0]+i, anchors[1]+j] += views[:, :, i, j]
    # PATCH = 2 * STRIDE. There are exactly four estimates for each pixel.
    return correction[HALO:-HALO, HALO:-HALO] / 4, ranks, (yy, xx, selected_sigma.reshape(len(yy),len(xx)))


def denoise(a, amount=.35, *, origin=(0, 0), stats=None, diagnostics=None):
    """Filter a uint8 RGB(A) array. origin is global (y,x) of the supplied array.

    For large images call this on tiles with HALO real context, passing the origin
    of the expanded tile. Clip context at true image edges and discard it afterwards.
    """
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
    sigma, protect = _gate(y)
    low_rank, ranks, selected = _estimate(y, origin)
    flat = _sum(y, 7) / 49 - y
    delta = flat + protect * (low_rank - flat)
    if diagnostics is not None:
        diagnostics.update(sigma=sigma, protection=protect, matched=selected)
    inc = np.rint(amount * delta).astype(np.int16)
    if a.shape[2] == 4:
        locked = cv2.dilate(unsafe, np.ones((2*HALO+1,)*2, np.uint8), borderType=cv2.BORDER_REPLICATE)
        inc[locked != 0] = 0
    bounded = np.clip(inc, -rgb.min(axis=2).astype(np.int16), 255-rgb.max(axis=2).astype(np.int16))
    if stats is not None:
        stats.update(meanProtection=float(protect.mean()), meanSigma=float(sigma.mean()),
                     pixels=inc.size, constrained=int(np.count_nonzero(inc != bounded)),
                     changed=int(np.count_nonzero(bounded)), ranks=ranks.tolist())
    out = a.copy()
    out[..., :3] = rgb + bounded[..., None]
    return out
