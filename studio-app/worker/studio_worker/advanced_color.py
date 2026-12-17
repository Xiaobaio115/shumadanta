"""Versioned, bounded display-sRGB adjustments. Old recipes bypass this module."""
from copy import deepcopy
import colorsys
import math
import numpy as np
from PIL import Image
from .errors import WorkerError

CHANNELS = ("master", "red", "green", "blue")
BANDS = ("red", "orange", "yellow", "green", "aqua", "blue", "purple", "magenta")
CENTERS = np.array([0, 30, 60, 120, 180, 240, 270, 330], dtype=np.float32)
IDENTITY = [0, .25, .5, .75, 1]

def default_color():
    return {"version": 1, "enabled": True,
            "curves": {k: IDENTITY.copy() for k in CHANNELS},
            "hsl": {k: {"hue": 0, "saturation": 0, "lightness": 0} for k in BANDS},
            "grading": {k: {"hue": 0, "saturation": 0, "luminance": 0} for k in ("shadows", "midtones", "highlights")},
            "lut": None, "vignette": 0, "grain": 0, "grainSeed": 0}

def _fields(v, keys):
    if not isinstance(v, dict) or set(v) != set(keys):
        raise WorkerError("INVALID_ADVANCED_COLOR")

def _number(v, low, high):
    if type(v) not in (int, float) or not low <= v <= high or not math.isfinite(v):
        raise WorkerError("INVALID_ADVANCED_COLOR")

def validate(value):
    _fields(value, default_color())
    if type(value["version"]) is not int or value["version"] != 1 or type(value["enabled"]) is not bool:
        raise WorkerError("INVALID_ADVANCED_COLOR")
    _fields(value["curves"], CHANNELS)
    for curve in value["curves"].values():
        if not isinstance(curve, list) or len(curve) != 5: raise WorkerError("INVALID_ADVANCED_COLOR")
        for v in curve: _number(v, 0, 1)
    _fields(value["hsl"], BANDS)
    for band in value["hsl"].values():
        _fields(band, ("hue", "saturation", "lightness"))
        for v in band.values(): _number(v, -1, 1)
    _fields(value["grading"], ("shadows", "midtones", "highlights"))
    for grade in value["grading"].values():
        _fields(grade, ("hue", "saturation", "luminance"))
        _number(grade["hue"], 0, 360); _number(grade["saturation"], 0, 1); _number(grade["luminance"], -.25, .25)
    _number(value["vignette"], -1, 1); _number(value["grain"], 0, 1)
    if type(value["grainSeed"]) is not int or not 0 <= value["grainSeed"] <= 2147483647:
        raise WorkerError("INVALID_ADVANCED_COLOR")
    lut = value["lut"]
    if lut is not None:
        _fields(lut, ("size", "title", "amount", "data"))
        if type(lut["size"]) is not int or not 2 <= lut["size"] <= 17: raise WorkerError("INVALID_ADVANCED_COLOR")
        if not isinstance(lut["title"], str) or not 1 <= len(lut["title"]) <= 80: raise WorkerError("INVALID_ADVANCED_COLOR")
        _number(lut["amount"], 0, 1)
        if not isinstance(lut["data"], list) or len(lut["data"]) != lut["size"] ** 3: raise WorkerError("INVALID_ADVANCED_COLOR")
        for row in lut["data"]:
            if not isinstance(row, list) or len(row) != 3: raise WorkerError("INVALID_ADVANCED_COLOR")
            for v in row: _number(v, 0, 1)
    return deepcopy(value)

def is_identity(p):
    return (not p["enabled"] or (all(v == IDENTITY for v in p["curves"].values())
        and not any(v for band in p["hsl"].values() for v in band.values())
        and not any(g["saturation"] or g["luminance"] for g in p["grading"].values())
        and (p["lut"] is None or p["lut"]["amount"] == 0) and not p["vignette"] and not p["grain"]))

def lut_block(rgb, lut):
    # .cube stores red fastest, then green, then blue.
    n = lut["size"]; table = np.asarray(lut["data"], dtype=np.float32).reshape(n,n,n,3)
    pos = np.clip(rgb,0,1)*(n-1); lo = np.floor(pos).astype(np.int32); hi = np.minimum(lo+1,n-1); frac = pos-lo
    result = np.zeros_like(rgb)
    for r in (0,1):
        for g in (0,1):
            for b in (0,1):
                ri = hi[...,0] if r else lo[...,0]; gi = hi[...,1] if g else lo[...,1]; bi = hi[...,2] if b else lo[...,2]
                w = (frac[...,0] if r else 1-frac[...,0]) * (frac[...,1] if g else 1-frac[...,1]) * (frac[...,2] if b else 1-frac[...,2])
                result += table[bi,gi,ri] * w[...,None]
    return rgb*(1-lut["amount"])+result*lut["amount"]

def color_block(rgb, p, top, width, height):
    out = rgb.astype(np.float32)/255
    for curve_key, channel in (("master",None),("red",0),("green",1),("blue",2)):
        curve = p["curves"][curve_key]
        if curve != IDENTITY:
            if channel is None: out = np.interp(out,IDENTITY,curve).astype(np.float32)
            else: out[...,channel] = np.interp(out[...,channel],IDENTITY,curve)
    if any(v for band in p["hsl"].values() for v in band.values()):
        import cv2
        hls = cv2.cvtColor(out,cv2.COLOR_RGB2HLS); hue,light,sat = (hls[...,i].copy() for i in range(3))
        shifts = np.zeros((*hue.shape,3),dtype=np.float32)
        # Linear interpolation between neighboring, circular color-band centers.
        wrap = np.where(hue < 0, hue+360, hue)
        anchors = np.r_[CENTERS,360.]
        idx = np.minimum(np.searchsorted(anchors,wrap,side="right")-1,7)
        ratio = (wrap-anchors[idx])/(anchors[idx+1]-anchors[idx])
        values = np.array([[p["hsl"][k][v] for v in ("hue","saturation","lightness")] for k in BANDS],dtype=np.float32)
        shifts = values[idx]*(1-ratio[...,None])+values[(idx+1)%8]*ratio[...,None]
        shifts *= (sat>1e-6)[...,None]
        hls[...,0] = (hue+shifts[...,0]*30)%360
        hls[...,2] = np.where(shifts[...,1]>=0,sat+(1-sat)*shifts[...,1],sat*(1+shifts[...,1]))
        hls[...,1] = np.where(shifts[...,2]>=0,light+(1-light)*shifts[...,2],light*(1+shifts[...,2]))
        out = cv2.cvtColor(hls,cv2.COLOR_HLS2RGB)
    if any(g["saturation"] or g["luminance"] for g in p["grading"].values()):
        luma = out @ np.array([.2126,.7152,.0722],dtype=np.float32)
        weights = np.stack(((1-luma)**2,4*luma*(1-luma),luma**2),axis=-1)
        weights /= weights.sum(axis=-1,keepdims=True)
        for i,key in enumerate(("shadows","midtones","highlights")):
            grade = p["grading"][key]; tint = np.array(colorsys.hsv_to_rgb(grade["hue"]/360,1,1),dtype=np.float32)
            tint -= tint @ np.array([.2126,.7152,.0722],dtype=np.float32)
            out += weights[...,i,None] * (tint*grade["saturation"]*.2+grade["luminance"])
        out = np.clip(out,0,1)
    if p["lut"] is not None and p["lut"]["amount"]:
        out = lut_block(out,p["lut"])
    if p["vignette"] or p["grain"]:
        x = np.arange(width,dtype=np.float32)[None,:]; y = np.arange(top,top+rgb.shape[0],dtype=np.float32)[:,None]
        if p["vignette"]:
            radius = ((x+.5-width/2)/(width/2))**2+((y+.5-height/2)/(height/2))**2
            weight = np.clip(radius/2,0,1)**2*abs(p["vignette"])*.75
            out = out*(1-weight[...,None]) if p["vignette"] < 0 else out+(1-out)*weight[...,None]
        if p["grain"]:
            # Pixel-coordinate hash: deterministic across tiles, restarts and exports.
            n = (x.astype(np.uint64)*374761393+y.astype(np.uint64)*668265263+p["grainSeed"]) & 0xffffffff
            n = ((n^(n>>13))*1274126177) & 0xffffffff; n ^= n>>16
            noise = (n.astype(np.float64)/4294967295-.5)*p["grain"]*.12
            out += noise[...,None]
    return np.rint(np.clip(out,0,1)*255).astype(np.uint8)

def apply(image, value, progress=lambda *_:None, rows=None):
    if value is None: return image
    p = validate(value)
    if is_identity(p): return image.copy()
    width,height = image.size; result = Image.new(image.mode,image.size)
    rows = rows or max(1,min(128,262144//width))
    for top in range(0,height,rows):
        bottom = min(height,top+rows); block = np.asarray(image.crop((0,top,width,bottom)))
        rgb = color_block(block[...,:3],p,top,width,height)
        if image.mode == "RGBA":
            rgb[block[...,3]==0] = 0; rgb = np.dstack((rgb,block[...,3]))
        result.paste(Image.fromarray(rgb),(0,top)); progress("ADVANCED_COLOR",.7+.02*bottom/height)
    return result
