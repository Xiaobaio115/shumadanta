"""Frozen R61 clarity-only experiment. No production method, no denoise execution."""
import math
import numpy as np
from PIL import Image
from studio_worker.creative import _linear, _encode, _alpha, _box, _filtered, tiles
CONSTANTS = {"amount": .30, "noiseAbsoluteResidualScale": 1.4826,
 "noiseGateSigmaMultiplier": 2.0, "gatePrefilterRadius": 1,
 "noiseAverageRadius": 2, "extremaRadius": 1, "contextHaloMinimum": 5}

def neighborhoods(v):
    return np.lib.stride_tricks.sliding_window_view(np.pad(v,1,mode="edge"),(3,3))

def bounded_target(block, core, broad, amount):
    rgb = _linear(block[...,:3]); current = rgb[core]
    y = rgb @ np.array([.2126,.7152,.0722])
    sigma = 1.4826*_box(np.abs(y-np.median(neighborhoods(y),axis=(-1,-2))),2)
    prefiltered = np.stack([_box(rgb[...,c],1)[core] for c in range(3)],axis=-1)
    signal = np.abs((prefiltered-broad) @ np.array([.2126,.7152,.0722]))
    gate = np.maximum(0,1-(2*sigma[core]/np.maximum(signal,1e-12))**2)
    legacy_target = np.clip(2*current-broad,0,1)
    legacy_delta = amount*(legacy_target-current)
    # Sole functional change vs R60 clarity: retain legacy per-channel direction.
    delta = legacy_delta*gate[...,None]
    low = np.stack([neighborhoods(rgb[...,c]).min(axis=(-1,-2))[core] for c in range(3)],axis=-1)
    high = np.stack([neighborhoods(rgb[...,c]).max(axis=(-1,-2))[core] for c in range(3)],axis=-1)
    target = np.clip(current+delta,low,high)
    safe = (_box(_alpha(block),5)[core] >= 1-1e-12) & (_alpha(block[core])>0)
    # Same alpha fallback as R60, with legacy arithmetic for exact equality.
    return np.where(safe[...,None],target,current*(1-amount)+legacy_target*amount)

def apply_detail(image,params,progress=lambda stage,value: None):
    if params.get("denoise",0) or params.get("colorDenoise",{}).get("amount",0):
        raise ValueError("R61 is clarity-only; denoise must remain zero")
    amount=params.get("clarity",0)
    if not amount:return image
    radius=min(16,max(1,math.floor(min(image.size)*.003+.5)))
    result=image.copy()
    for box in tiles(*image.size):
        l,t,r,b=box; halo=max(5,3*radius)
        x0,y0,x1,y1=max(0,l-halo),max(0,t-halo),min(image.width,r+halo),min(image.height,b+halo)
        block=np.asarray(image.crop((x0,y0,x1,y1)));core=np.s_[t-y0:b-y0,l-x0:r-x0]
        original=block[core];output=original.copy()
        target=bounded_target(block,core,_filtered(image,box,radius),amount)
        np.copyto(output[...,:3],_encode(target),where=(_alpha(original)>0)[...,None])
        result.paste(Image.fromarray(output),(l,t))
        progress("DETAIL",.749+.001*b/image.height)
    return result
