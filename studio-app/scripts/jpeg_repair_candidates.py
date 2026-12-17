"""Experimental JPEG cleanup candidates. Not imported by the production worker.

The parameters live in a frozen development protocol. These methods cannot
reconstruct lost JPEG information; full-frame and clean-control gates apply.
"""
import math
import numpy as np
from PIL import Image


def _rgb(image):
    if image.mode != "RGB" or min(image.size) < 1:
        raise ValueError("Experimental candidates accept nonempty RGB images only")


def bilateral(image, radius, spatial_sigma, range_sigma, rows=128):
    _rgb(image)
    if radius not in (2, 3) or spatial_sigma <= 0 or range_sigma <= 0 or rows < 1:
        raise ValueError("Invalid bilateral parameters")
    width, height = image.size
    out = Image.new("RGB", image.size)
    for top in range(0, height, rows):
        bottom = min(height, top + rows)
        lo, hi = max(0, top-radius), min(height, bottom+radius)
        block = np.asarray(image.crop((0, lo, width, hi)), dtype=np.float64)
        block = np.pad(block, ((max(0, radius-top), max(0, bottom+radius-height)),
                               (radius, radius), (0, 0)), mode="edge")
        center = block[radius:radius+bottom-top, radius:radius+width]
        total, denom = np.zeros_like(center), np.zeros(center.shape[:2])
        for dy in range(-radius, radius+1):
            for dx in range(-radius, radius+1):
                other = block[radius+dy:radius+dy+bottom-top,
                              radius+dx:radius+dx+width]
                distance = np.mean((other-center)**2, axis=2)
                weight = np.exp(-distance/(2*range_sigma**2)
                                -(dx*dx+dy*dy)/(2*spatial_sigma**2))
                total += other * weight[..., None]
                denom += weight
        out.paste(Image.fromarray(np.rint(np.clip(total/denom[..., None], 0, 255)).astype(np.uint8)), (0, top))
    out.info.update(image.info)
    return out


def dct_firm(image, luma_threshold, chroma_threshold, ratio=3., rows=128):
    _rgb(image)
    if min(luma_threshold, chroma_threshold) < 0 or ratio <= 1 or rows < 4 or rows % 4:
        raise ValueError("Invalid DCT parameters; row strips must align to the global 4px grid")
    width, height = image.size
    c = np.cos(np.pi*(np.arange(8)[None, :]+.5)*np.arange(8)[:, None]/8)*.5
    c[0] /= math.sqrt(2)
    window = np.sin(np.pi*(np.arange(8)+.5)/8)**2
    weights = window[:, None]*window[None, :]
    thresholds = np.array([luma_threshold, chroma_threshold, chroma_threshold])[:, None, None]
    nx = math.ceil(width/4)+1
    xs = np.clip(np.arange(-4, 4*(nx-1)+4), 0, width-1)
    out = Image.new("RGB", image.size)
    for top in range(0, height, rows):
        bottom = min(height, top+rows)
        ny = math.ceil((bottom-top)/4)+1
        ys = np.clip(np.arange(top-4, top+4*(ny-1)+4), 0, height-1)
        lo, hi = int(ys.min()), int(ys.max())+1
        raw = np.asarray(image.crop((0, lo, width, hi)), dtype=np.float64)
        rgb = raw[ys-lo][:, xs]
        y = rgb @ np.array([.2126, .7152, .0722])
        block = np.stack((y, (rgb[..., 2]-y)/1.8556, (rgb[..., 0]-y)/1.5748), axis=2)
        patches = np.lib.stride_tricks.sliding_window_view(block, (8, 8), axis=(0, 1))[::4, ::4]
        coefs = c @ patches @ c.T
        dc = coefs[..., 0, 0].copy()
        magnitude = np.abs(coefs)
        shrunk = np.minimum(magnitude, np.maximum(0, ratio/(ratio-1)*(magnitude-thresholds)))
        coefs = np.sign(coefs)*shrunk
        coefs[..., 0, 0] = dc
        restored = c.T @ coefs @ c
        acc = np.zeros_like(block)
        denom = np.zeros(block.shape[:2])
        for dy in range(8):
            for dx in range(8):
                target = np.s_[dy:dy+4*ny:4, dx:dx+4*nx:4]
                acc[target] += restored[..., dy, dx]*weights[dy, dx]
                denom[target] += weights[dy, dx]
        q = acc[4:4+bottom-top, 4:4+width]/denom[4:4+bottom-top, 4:4+width, None]
        red, blue = q[..., 0]+1.5748*q[..., 2], q[..., 0]+1.8556*q[..., 1]
        green = (q[..., 0]-.2126*red-.0722*blue)/.7152
        encoded = np.rint(np.clip(np.stack((red, green, blue), axis=2), 0, 255)).astype(np.uint8)
        out.paste(Image.fromarray(encoded), (0, top))
    out.info.update(image.info)
    return out


def apply(image, candidate, rows=128):
    if candidate["method"] == "bilateral":
        return bilateral(image, candidate["radius"], candidate["spatialSigma"], candidate["rangeSigma"], rows)
    if candidate["method"] == "dct-firm":
        if candidate["block"] != 8 or candidate["stride"] != 4:
            raise ValueError("Only frozen 8px blocks and 4px stride are supported")
        return dct_firm(image, candidate["lumaThreshold"], candidate["chromaThreshold"], candidate["firmRatio"], rows)
    raise ValueError("Unknown candidate")
