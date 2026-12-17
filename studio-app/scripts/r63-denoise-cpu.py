"""R63 CPU experiment. NumPy and OpenCV only. Process RGB(A) uint8 with HALO context."""
import numpy as np
import cv2

# Cascaded separable binomials reach 1 and 3. Outer direction and noise
# windows reach 8 more pixels. The mask must include all 11 pixels.
HALO = 11
BORDER = cv2.BORDER_REPLICATE


def _shrink(band, step):
    """Return the unsupported part, without synthesizing or amplifying detail."""
    # Gaussian absolute first moment correction. This is a local scale estimate,
    # biased high by structure. No knowledge of the test noise is used.
    scale = cv2.boxFilter(np.abs(band), -1, (17, 17), normalize=False,
                          borderType=BORDER) * (np.sqrt(np.pi / 2) / 289)
    h, w = band.shape
    pad = 4 * step
    field = np.pad(band, pad, mode='edge')
    sign = np.sign(band)
    support = np.zeros_like(band)
    for dy, dx in ((0, 1), (1, 0), (1, 1), (1, -1)):
        def side(direction):
            total = np.zeros_like(band)
            for k in (2, 3, 4):
                y = pad + k * step * dy * direction
                x = pad + k * step * dx * direction
                total += field[y:y+h, x:x+w]
            return sign * (total / 3)
        # A single bright spot cannot vote for itself, even in the coarse band.
        np.maximum(support, np.minimum(side(-1), side(1)), out=support)
    ratio2 = np.square(support / np.maximum(scale, 1e-10))
    return band / (1 + ratio2 * ratio2)


def denoise(a, amount=0.35, *, stats=None):
    """Luma-only denoise on encoded RGB(A). A new array is always returned."""
    if a.dtype != np.uint8 or a.ndim != 3 or a.shape[2] not in (3, 4) or not a.size:
        raise ValueError('expected nonempty uint8 RGB or RGBA')
    if not 0 <= amount <= 1:
        raise ValueError('amount outside [0, 1]')
    out = a.copy()
    if amount == 0:
        return out
    rgb = a[:, :, :3]
    y = np.rint((.2126*rgb[..., 0] + .7152*rgb[..., 1] + .0722*rgb[..., 2])*256) / 256
    if a.shape[2] == 4:
        unsafe = (a[..., 3] != 255).astype(np.uint8)
        y[unsafe != 0] = 0
    remove = np.zeros_like(y)
    for step in (1, 2):
        kernel = np.zeros(2*step + 1)
        kernel[::step] = (.25, .5, .25)
        low = cv2.sepFilter2D(y, -1, kernel, kernel, borderType=BORDER)
        remove += _shrink(y - low, step)
        y = low
    delta = np.rint(-amount * remove).astype(np.int16)
    if a.shape[2] == 4:
        blocked = cv2.dilate(unsafe, np.ones((2*HALO+1,)*2, np.uint8), borderType=BORDER)
        delta[blocked != 0] = 0
    limited = np.clip(delta, -rgb.min(axis=2).astype(np.int16), 255-rgb.max(axis=2).astype(np.int16))
    if stats is not None:
        stats.update(pixels=delta.size, constrained=int(np.count_nonzero(limited != delta)),
                     changed=int(np.count_nonzero(limited)))
    out[..., :3] = rgb + limited[..., None]
    return out
