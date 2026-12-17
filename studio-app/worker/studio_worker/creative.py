"""R6 deterministic CPU edits with immutable input and bounded float tiles."""
import math
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw, ImageFont
from .errors import WorkerError

TILE = 256


def tiles(w, h):
    for y in range(0, h, TILE):
        for x in range(0, w, TILE):
            yield x, y, min(x+TILE, w), min(y+TILE, h)


def _linear(v):
    from .imaging import srgb_to_linear
    return srgb_to_linear(v.astype(np.float64)/255)


def _encode(v):
    from .imaging import linear_to_srgb
    return np.rint(np.clip(linear_to_srgb(np.clip(v, 0, 1)), 0, 1)*255).astype(np.uint8)


def _alpha(a):
    return a[..., 3].astype(np.float64)/255 if a.shape[2] == 4 else np.ones(a.shape[:2])


def _box(v, radius):
    """Separable mean with repeated image edge, one scalar channel at a time."""
    size = 2*radius+1
    a = np.pad(v, ((0, 0), (radius, radius)), mode="edge")
    cs = np.pad(np.cumsum(a, axis=1, dtype=np.float64), ((0, 0), (1, 0)))
    a = (cs[:, size:]-cs[:, :-size])/size
    a = np.pad(a, ((radius, radius), (0, 0)), mode="edge")
    cs = np.pad(np.cumsum(a, axis=0, dtype=np.float64), ((1, 0), (0, 0)))
    return (cs[size:]-cs[:-size])/size


def _smooth(v, radius):
    for _ in range(3):
        v = _box(v, radius)
    return v


def _filtered(image, box, radius, median=False):
    l,t,r,b = box
    halo = 1 if median else radius*3
    x0,y0,x1,y1 = max(0,l-halo),max(0,t-halo),min(image.width,r+halo),min(image.height,b+halo)
    block = np.asarray(image.crop((x0,y0,x1,y1)))
    a = _alpha(block)
    core = np.s_[t-y0:b-y0,l-x0:r-x0]
    def filter_channel(v):
        if median:
            padded = np.pad(v, 1, mode="edge")
            return np.median(np.lib.stride_tricks.sliding_window_view(padded,(3,3)),axis=(-1,-2))
        return _smooth(v, radius)
    denominator = filter_channel(a)[core]
    output = np.empty((b-t,r-l,3), dtype=np.float64)
    for c in range(3):
        intensity = _linear(block[...,c])
        output[...,c] = np.divide(filter_channel(intensity*a)[core], denominator,
                out=intensity[core].copy(), where=denominator>1e-12)
    return output


def _sample(image, box, dx, dy):
    l,t,r,b = box
    x = np.clip(np.arange(l,r,dtype=np.float64)+dx,0,image.width-1)
    y = np.clip(np.arange(t,b,dtype=np.float64)+dy,0,image.height-1)
    x0,y0 = np.floor(x).astype(int),np.floor(y).astype(int)
    x1,y1 = np.minimum(x0+1,image.width-1),np.minimum(y0+1,image.height-1)
    left,top,right,bottom = int(x0.min()),int(y0.min()),int(x1.max())+1,int(y1.max())+1
    src = np.asarray(image.crop((left,top,right,bottom)))
    alpha = np.zeros((b-t,r-l),dtype=np.float64)
    rgb = np.zeros((b-t,r-l,3),dtype=np.float64)
    for xi, wx in ((x0,1-(x-x0)),(x1,x-x0)):
        for yi, wy in ((y0,1-(y-y0)),(y1,y-y0)):
            values = src[(yi-top)[:,None],(xi-left)[None,:]]
            weight = wy[:,None]*wx[None,:]
            a = _alpha(values)*weight
            alpha += a
            rgb += _linear(values[...,:3])*a[...,None]
    rgb = np.divide(rgb,alpha[...,None],out=np.zeros_like(rgb),where=alpha[...,None]>1e-12)
    return rgb,alpha


def _texture_sample(image, box, dx, dy):
    """Transfer source detail while retaining local target tone (explicit v1).

    Both filters read the immutable layer input. Three box passes use complete
    halos, so changing the processing tile size cannot introduce repair seams.
    Alpha-weighted filtering excludes hidden RGB from both frequency bands.
    """
    radius = min(32, max(1, math.floor(min(image.size)*.0035+.5)))
    halo = 3*radius
    l,t,r,b = box
    sampled, alpha = _sample(image, (l-halo,t-halo,r+halo,b+halo), dx, dy)
    core = np.s_[halo:halo+b-t,halo:halo+r-l]
    denominator = _smooth(alpha, radius)[core]
    target = _filtered(image, box, radius)
    for channel in range(3):
        low = np.divide(_smooth(sampled[...,channel]*alpha, radius)[core], denominator,
                        out=sampled[core][...,channel].copy(), where=denominator>1e-12)
        target[...,channel] += sampled[core][...,channel]-low
    return np.clip(target, 0, 1), alpha[core]


def _boundary_sample(image, box, dx, dy, mask):
    """Explicit boundary-tone repair; exclude the selected blemish from tone fit.

    Estimate a smooth source-to-target colour difference from unselected visible
    pixels. Preserve sampled texture, target alpha and the original v1 renderer.
    Where a broad mask leaves no known neighbours within the bounded halo, fall
    back to TEXTURE_V1. Every read uses immutable input and a complete halo.
    """
    from .imaging import mask_weights
    radius = min(64, max(1, math.floor(min(image.size)*.015+.5)))
    halo = 3*radius
    l,t,r,b = box
    x0,y0,x1,y1 = max(0,l-halo),max(0,t-halo),min(image.width,r+halo),min(image.height,b+halo)
    block = np.asarray(image.crop((x0,y0,x1,y1)))
    source, source_alpha = _sample(image, (x0,y0,x1,y1), dx, dy)
    core = np.s_[t-y0:b-y0,l-x0:r-x0]
    support = mask_weights(mask,image.width,image.height,y0,y1,x0,x1)
    known = (support == 0)*_alpha(block)*source_alpha
    denominator = _smooth(known,radius)[core]
    usable = denominator > 1e-8
    result = source[core].copy()
    for channel in range(3):
        difference = (_linear(block[...,channel])-source[...,channel])*known
        correction = np.divide(_smooth(difference,radius)[core],denominator,
                               out=np.zeros_like(denominator),where=usable)
        result[...,channel] += correction
    if not np.all(usable):
        fallback,_ = _texture_sample(image,box,dx,dy)
        result[~usable] = fallback[~usable]
    return np.clip(result,0,1),source_alpha[core]


# V2 replay policy: full boundary confidence at 1/256 of the normalized
# smoothing kernel's mass in jointly visible, unselected source/target pixels.
# Below 0.390625% support, cubic smoothstep fades to TEXTURE_V2. This is a fixed
# reliability policy, not a learned/photo-quality threshold. Changing it changes
# V2 pixels and requires a new explicit method version.
_BOUNDARY_V2_FULL_SUPPORT = 1 / 256


def _texture_sample_v2(image, box, dx, dy):
    """Matched full halos for both low bands, including physical image edges.

    Zero-offset target sampling and displaced source sampling use the same
    clamping, premultiplied-alpha interpolation and three-pass filter. Therefore
    identical sampled content cancels exactly even at a photo edge. V1 is kept
    separate because its original edge-extension pixels are a replay contract.
    """
    radius = min(32, max(1, math.floor(min(image.size)*.0035+.5)))
    halo = 3*radius
    l,t,r,b = box
    expanded = (l-halo,t-halo,r+halo,b+halo)
    source, source_alpha = _sample(image, expanded, dx, dy)
    target, target_alpha = _sample(image, expanded, 0, 0)
    core = np.s_[halo:halo+b-t,halo:halo+r-l]
    source_denominator = _smooth(source_alpha, radius)[core]
    target_denominator = _smooth(target_alpha, radius)[core]
    result = source[core].copy()
    for channel in range(3):
        source_low = np.divide(_smooth(source[...,channel]*source_alpha, radius)[core],
                               source_denominator, out=source[core][...,channel].copy(),
                               where=source_denominator>1e-12)
        target_low = np.divide(_smooth(target[...,channel]*target_alpha, radius)[core],
                               target_denominator, out=target[core][...,channel].copy(),
                               where=target_denominator>1e-12)
        result[...,channel] += target_low-source_low
    return np.clip(result, 0, 1), source_alpha[core]


def _boundary_sample_v2(image, box, dx, dy, mask):
    """Boundary tone with continuous weak-support fallback to TEXTURE_V2.

    Support is the normalized convolution of unselected target alpha times
    sampled source alpha. Smoothstep has zero slope at zero and full support.
    Its correction multiplier is evaluated without dividing by tiny support,
    preventing an abrupt normalized-colour correction at the fallback frontier.
    All reads use immutable input with full halos; no tile-local statistics.
    """
    from .imaging import mask_weights
    radius = min(64, max(1, math.floor(min(image.size)*.015+.5)))
    halo = 3*radius
    l,t,r,b = box
    x0,y0,x1,y1 = max(0,l-halo),max(0,t-halo),min(image.width,r+halo),min(image.height,b+halo)
    block = np.asarray(image.crop((x0,y0,x1,y1)))
    source, source_alpha = _sample(image, (x0,y0,x1,y1), dx, dy)
    core = np.s_[t-y0:b-y0,l-x0:r-x0]
    support = mask_weights(mask,image.width,image.height,y0,y1,x0,x1)
    known = (support == 0)*_alpha(block)*source_alpha
    denominator = _smooth(known,radius)[core]
    t_support = np.clip(denominator/_BOUNDARY_V2_FULL_SUPPORT, 0, 1)
    confidence = t_support*t_support*(3-2*t_support)
    # confidence / denominator, cancelling the weak branch analytically.
    correction_scale = t_support*(3-2*t_support)/_BOUNDARY_V2_FULL_SUPPORT
    np.divide(1, denominator, out=correction_scale,
              where=denominator>=_BOUNDARY_V2_FULL_SUPPORT)
    fallback,_ = _texture_sample_v2(image,box,dx,dy)
    result = fallback*(1-confidence[...,None])+source[core]*confidence[...,None]
    for channel in range(3):
        difference = (_linear(block[...,channel])-source[...,channel])*known
        result[...,channel] += _smooth(difference,radius)[core]*correction_scale
    return np.clip(result,0,1),source_alpha[core]


def is_effective(layer):
    if not layer["enabled"] or layer["params"]["amount"] == 0:
        return False
    p = layer["params"]
    return layer["kind"] != "LOCAL_HEAL" or p["sourceOffsetX"] != 0 or p["sourceOffsetY"] != 0


def local_edit(image, layer, mask, progress=lambda stage,value:None):
    from .imaging import mask_weights
    p,kind = layer["params"],layer["kind"]
    w,h = image.size
    result = image.copy()
    for box in tiles(w,h):
        l,t,r,b = box
        weight = mask_weights(mask,w,h,t,b,l,r).astype(np.float64)*p["amount"]
        if not np.any(weight):
            continue
        original = np.asarray(image.crop(box))
        a = _alpha(original)
        current = _linear(original[...,:3])
        if kind == "LOCAL_TINT":
            target = _linear(np.array([int(p["color"][i:i+2],16) for i in (1,3,5)],dtype=np.uint8))
            if p["preserveLuminance"]:
                lum = current @ np.array([.2126,.7152,.0722])
                target_lum = float(target @ np.array([.2126,.7152,.0722]))
                target = np.clip(lum[...,None]*(target/max(target_lum,1e-12)),0,1)
        elif kind == "LOCAL_BLUR":
            radius = min(64,max(1,math.floor(p["radius"]*min(w,h)+.5)))
            target = _filtered(image,box,radius)
        else:
            dx,dy = p["sourceOffsetX"]*w,p["sourceOffsetY"]*h
            if p.get("method") == "BOUNDARY_V2":
                target,source_alpha = _boundary_sample_v2(image,box,dx,dy,mask)
            elif p.get("method") == "TEXTURE_V2":
                target,source_alpha = _texture_sample_v2(image,box,dx,dy)
            elif p.get("method") == "BOUNDARY_V1":
                target,source_alpha = _boundary_sample(image,box,dx,dy,mask)
            else:
                sample = _texture_sample if p.get("method") == "TEXTURE_V1" else _sample
                target,source_alpha = sample(image,box,dx,dy)
            weight *= source_alpha
        selected = (weight>0)&(a>0)
        output = original.copy()
        encoded = _encode(current*(1-weight[...,None])+target*weight[...,None])
        np.copyto(output[...,:3],encoded,where=selected[...,None])
        result.paste(Image.fromarray(output),(l,t))
        progress("LOCAL_ADJUSTMENTS",.7+.04*b/h)
    return result


def apply_detail(image, params, progress=lambda stage,value:None):
    color_denoise = params.get("colorDenoise", {})
    if color_denoise.get("amount", 0):
        from .chroma_denoise import apply
        image = apply(image, color_denoise["amount"], progress)
    for name in ("denoise","clarity"):
        amount = params.get(name,0)
        if not amount:
            continue
        if name == "clarity" and params.get("clarityMethod") == "CLARITY_PROTECTED_V1":
            from .clarity_protected import apply
            image = apply(image, amount, progress)
            continue
        result = image.copy()
        radius = min(16,max(1,math.floor(min(image.size)*.003+.5)))
        for box in tiles(*image.size):
            l,t,r,b = box
            original = np.asarray(image.crop(box))
            current = _linear(original[...,:3])
            filtered = _filtered(image,box,radius,median=name=="denoise")
            target = filtered if name=="denoise" else np.clip(current+(current-filtered),0,1)
            output = original.copy()
            np.copyto(output[...,:3],_encode(current*(1-amount)+target*amount),where=(_alpha(original)>0)[...,None])
            result.paste(Image.fromarray(output),(l,t))
            progress("DETAIL",.749+.001*b/image.height)
        image = result
    return image


def _font(size):
    # Fixed installed font, never accept a path/URL from the recipe.
    file = Path("C:/Windows/Fonts/msyh.ttc")
    if not file.is_file():
        raise WorkerError("SYSTEM_FONT_UNAVAILABLE")
    try:
        return ImageFont.truetype(str(file),size)
    except OSError:
        raise WorkerError("SYSTEM_FONT_UNAVAILABLE") from None


def _overlay(item, short):
    width = max(4,round(item["size"]*short))
    # Render vectors/text at bounded resolution, then resize to output dimensions.
    edge = min(1024,width)
    height = max(2,round(edge*.4)) if item["kind"]=="TEXT" else edge
    layer = Image.new("RGBA",(edge,height))
    draw = ImageDraw.Draw(layer)
    color = tuple(int(item["color"][i:i+2],16) for i in (1,3,5))+(round(item["opacity"]*255),)
    if item["kind"]=="TEXT":
        low,high,best = 1,min(512,height),1
        while low<=high:
            size=(low+high)//2
            font=_font(size)
            bounds=draw.multiline_textbbox((0,0),item["text"],font=font,spacing=2)
            if bounds[2]-bounds[0] <= edge-2 and bounds[3]-bounds[1] <= height-2:
                best,low=size,size+1
            else:
                high=size-1
        font=_font(best)
        bounds=draw.multiline_textbbox((0,0),item["text"],font=font,spacing=2)
        draw.multiline_text(((edge-(bounds[2]-bounds[0]))/2-bounds[0],(height-(bounds[3]-bounds[1]))/2-bounds[1]),item["text"],font=font,fill=color,align="center",spacing=2)
    elif item["shape"] in ("CIRCLE","RING"):
        inset=max(1,edge//50)
        if item["shape"]=="CIRCLE": draw.ellipse((inset,inset,edge-inset-1,edge-inset-1),fill=color)
        else: draw.ellipse((inset,inset,edge-inset-1,edge-inset-1),outline=color,width=max(1,round(edge*.08)))
    elif item["shape"]=="STAR":
        points=[]
        for i in range(10):
            angle=-math.pi/2+i*math.pi/5
            radius=edge*(.47 if i%2==0 else .21)
            points.append((edge/2+math.cos(angle)*radius,edge/2+math.sin(angle)*radius))
        draw.polygon(points,fill=color)
    else:
        points=[]
        for angle in np.linspace(0,2*math.pi,180):
            x=16*math.sin(angle)**3
            y=13*math.cos(angle)-5*math.cos(2*angle)-2*math.cos(3*angle)-math.cos(4*angle)
            points.append((edge*(.5+x/36),edge*(.48-y/36)))
        draw.polygon(points,fill=color)
    if width!=edge:
        layer=layer.resize((width,max(2,round(height*width/edge))),Image.Resampling.LANCZOS)
    if item["rotation"]:
        layer=layer.rotate(-item["rotation"],Image.Resampling.BICUBIC,expand=True)
    return layer


def apply_overlays(image, overlays, progress=lambda stage,value:None, *, full_size=None, origin=(0, 0)):
    # Lay out and round in export coordinates before translating to a detail window.
    width, height = full_size or image.size
    result=None
    for index,item in enumerate(overlays):
        if not item["enabled"] or item["opacity"]==0:
            continue
        layer=_overlay(item,min(width, height))
        left=round(item["x"]*(width-1)-layer.width/2) - origin[0]
        top=round(item["y"]*(height-1)-layer.height/2) - origin[1]
        x0,y0,x1,y1=max(0,left),max(0,top),min(image.width,left+layer.width),min(image.height,top+layer.height)
        if x1<=x0 or y1<=y0:
            continue
        if result is None: result=image.copy()
        patch=layer.crop((x0-left,y0-top,x1-left,y1-top))
        original=result.crop((x0,y0,x1,y1))
        merged=Image.alpha_composite(original.convert("RGBA"),patch)
        if result.mode=="RGB": merged=merged.convert("RGB")
        # Retain hidden RGB and all original bytes where overlay alpha is zero.
        values=np.array(merged)
        np.copyto(values,np.asarray(original),where=(np.asarray(patch)[...,3]==0)[...,None])
        result.paste(Image.fromarray(values),(x0,y0))
        progress("OVERLAYS",.76+.02*(index+1)/len(overlays))
    return image if result is None else result
