"""One frozen R60 experiment; not a production method or recipe migration."""
import math
import numpy as np
from PIL import Image
from studio_worker.creative import _linear, _encode, _alpha, _box, _filtered, tiles

CONSTANTS = {
    'tensorPrefilterRadius': 1, 'tensorAverageRadius': 2,
    'medianCorrectionMaximumMultiplier': 1.5, 'coherencePower': 2,
    'noiseAbsoluteResidualScale': 1.4826, 'noiseGateSigmaMultiplier': 2.0,
    'clarityResidualPrefilterRadius': 1, 'extremaRadius': 1,
    'contextHaloMinimum': 5,
}

def neighborhoods(v):
    return np.lib.stride_tricks.sliding_window_view(np.pad(v, 1, mode='edge'), (3, 3))

def local_fields(rgb):
    y = rgb @ np.array([.2126, .7152, .0722])
    sm = _box(y, 1)
    gy, gx = np.gradient(sm)
    xx, yy, xy = _box(gx*gx, 2), _box(gy*gy, 2), _box(gx*gy, 2)
    coherence = np.clip(np.sqrt((xx-yy)**2+4*xy*xy)/(xx+yy+1e-12), 0, 1)
    sigma = 1.4826*_box(np.abs(y-np.median(neighborhoods(y), axis=(-1,-2))), 2)
    return coherence, sigma

def apply_detail(image, params, progress=lambda stage,value: None):
    if params.get('colorDenoise', {}).get('amount', 0):
        from studio_worker.chroma_denoise import apply
        image = apply(image, params['colorDenoise']['amount'], progress)
    radius = min(16, max(1, math.floor(min(image.size)*.003+.5)))
    for name in ('denoise', 'clarity'):
        amount = params.get(name, 0)
        if not amount:
            continue
        result = image.copy()
        for box in tiles(*image.size):
            l,t,r,b = box
            halo = max(5, 3*radius)
            x0,y0,x1,y1 = max(0,l-halo),max(0,t-halo),min(image.width,r+halo),min(image.height,b+halo)
            block = np.asarray(image.crop((x0,y0,x1,y1)))
            core = np.s_[t-y0:b-y0,l-x0:r-x0]
            rgb = _linear(block[...,:3])
            current = rgb[core]
            coherence, sigma = local_fields(rgb)
            if name == 'denoise':
                median = _filtered(image, box, radius, median=True)
                weight = 1.5*(1-coherence[core])**2
                target = current + amount*weight[...,None]*(median-current)
            else:
                broad = _filtered(image, box, radius)
                residual = np.stack([_box(rgb[...,c],1)[core] for c in range(3)],axis=-1)-broad
                signal = np.abs(residual @ np.array([.2126,.7152,.0722]))
                gate = np.maximum(0,1-(2*sigma[core]/np.maximum(signal,1e-12))**2)
                delta = amount*residual*gate[...,None]
                legacy_delta = amount*(np.clip(2*current-broad,0,1)-current)
                delta = np.clip(delta, -np.abs(legacy_delta), np.abs(legacy_delta))
                low = np.stack([neighborhoods(rgb[...,c]).min(axis=(-1,-2))[core] for c in range(3)],axis=-1)
                high = np.stack([neighborhoods(rgb[...,c]).max(axis=(-1,-2))[core] for c in range(3)],axis=-1)
                target = np.clip(current+delta,low,high)
            original = block[core]
            output = original.copy()
            # Partial-alpha boundaries use legacy semantics in this experiment.
            coverage = _box(_alpha(block),5)[core]
            safe = (coverage >= 1-1e-12) & (_alpha(original)>0)
            if np.any(~safe):
                filtered = _filtered(image,box,radius,median=name=='denoise')
                fallback = filtered if name=='denoise' else np.clip(2*current-filtered,0,1)
                target = np.where(safe[...,None],target,current*(1-amount)+fallback*amount)
            np.copyto(output[...,:3],_encode(target),where=(_alpha(original)>0)[...,None])
            result.paste(Image.fromarray(output),(l,t))
            progress('DETAIL',.749+.001*b/image.height)
        image = result
    return image
