"""Bounded-memory diagnostics; numbers are not a perceptual-quality judgement."""
import io
import numpy as np
from PIL import Image
LUMA = np.array([.2126, .7152, .0722], dtype=np.float64)

def regions(width, height, size=256, centers=(.2,.5,.8)):
    if width < size or height < size: raise ValueError("Image smaller than fixed region")
    return [{"id":f"r{row+1}c{col+1}","box":[x,y,x+size,y+size]}
            for row,cy in enumerate(centers) for col,cx in enumerate(centers)
            for x,y in [(max(0,min(width-size,int(cx*width)-size//2)),
                         max(0,min(height-size,int(cy*height)-size//2)))]]

def metrics(reference, candidate, rows=256):
    if reference.size != candidate.size or reference.mode != candidate.mode or reference.mode not in {"RGB","RGBA"}:
        raise ValueError("Identical RGB/RGBA grids required")
    if rows < 1: raise ValueError("rows must be positive")
    w,h=reference.size; rgb_sse=y_sse=gradient_sum=0.; gradient_count=alpha_changes=0; max_y=0.; previous=None
    for top in range(0,h,rows):
        bottom=min(h,top+rows)
        a=np.asarray(reference.crop((0,top,w,bottom)),dtype=np.float64)
        b=np.asarray(candidate.crop((0,top,w,bottom)),dtype=np.float64)
        d=b[...,:3]-a[...,:3]; y=d@LUMA
        rgb_sse+=float(np.sum(d*d)); y_sse+=float(np.sum(y*y));max_y=max(max_y,float(np.max(np.abs(y))))
        if reference.mode=="RGBA":alpha_changes+=int(np.count_nonzero(a[...,3]!=b[...,3]))
        dx=np.diff(y,axis=1);dy=np.diff(y,axis=0)
        gradient_sum+=float(np.abs(dx).sum()+np.abs(dy).sum());gradient_count+=dx.size+dy.size
        if previous is not None:gradient_sum+=float(np.abs(y[0]-previous).sum());gradient_count+=w
        previous=y[-1].copy()
    return {"rgbRmse":float(np.sqrt(rgb_sse/(w*h*3))),"lumaRmse":float(np.sqrt(y_sse/(w*h))),
            "lumaMaxAbs":max_y,"lumaGradientErrorMae":gradient_sum/gradient_count if gradient_count else 0.,
            "alphaChangedPixels":alpha_changes,"pixels":w*h,"gradientPairs":gradient_count}

def signal_gate(degraded, candidate):
    return bool(candidate["lumaRmse"] <= .9*degraded["lumaRmse"] and
                candidate["lumaGradientErrorMae"] <= degraded["lumaGradientErrorMae"])

def degrade(image, spec):
    if image.mode != "RGB":raise ValueError("Controlled batch expects RGB")
    if spec["id"]=="luma12":
        rng=np.random.default_rng(spec["seed"]);out=Image.new("RGB",image.size)
        for top in range(0,image.height,256):
            bottom=min(image.height,top+256);a=np.asarray(image.crop((0,top,image.width,bottom)),dtype=np.float64)
            noise=rng.normal(0,spec["sigmaCodeValues"],a.shape[:2])[...,None]
            out.paste(Image.fromarray(np.rint(np.clip(a+noise,0,255)).astype(np.uint8)),(0,top))
    elif spec["id"]=="jpeg12x30":
        first=io.BytesIO();image.save(first,"JPEG",quality=spec["quality"][0],subsampling=spec["subsampling"]);first.seek(0)
        with Image.open(first) as one:
            a=np.pad(np.asarray(one),((3,3),(3,3),(0,0)),mode="edge")
            expanded=Image.fromarray(a);second=io.BytesIO();expanded.save(second,"JPEG",quality=spec["quality"][1],subsampling=spec["subsampling"]);expanded.close();second.seek(0)
            with Image.open(second) as two:out=two.crop((3,3,3+image.width,3+image.height)).convert("RGB")
    else:raise ValueError("Unknown frozen degradation")
    out.info.update(image.info)
    return out
