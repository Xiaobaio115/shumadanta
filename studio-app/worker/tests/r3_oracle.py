"""Independent scalar R3 expectations. No production pixel helpers/main-agent oracle."""
import math

import numpy as np

PARAMETERS = {k: 0 for k in ("exposureEv", "temperatureOffset", "tint", "contrast",
                             "highlights", "shadows", "saturation")}


def stroke(points=None, **changes):
    return {"mode": "ADD", "radius": .22, "hardness": .4, "opacity": .7,
            "points": [[.15, .3], [.7, .7]] if points is None else points, **changes}


def brush(strokes=None, inverted=False):
    return {"kind": "BRUSH", "version": 1, "inverted": inverted,
            "strokes": [stroke()] if strokes is None else strokes}


def color_layer(mask=None, id="r3", enabled=True, **params):
    return {"id": id, "kind": "LOCAL_COLOR", "version": 1, "enabled": enabled,
            "params": {**PARAMETERS, **params}, "mask": brush() if mask is None else mask}


def background(mode, id="r3", color="#336699"):
    result = {"mode": mode, "foregroundMaskId": None if mode == "KEEP" else id,
              "backgroundBlobId": None}
    if mode == "SOLID":
        result["color"] = color
    return result


def clip(x):
    return min(1., max(0., x))


def decode(v):
    return v/12.92 if v <= .04045 else ((v+.055)/1.055)**2.4


def encode(v):
    v = clip(v)
    return 12.92*v if v <= .0031308 else 1.055*v**(1/2.4)-.055


def basic(rgb, p):
    linear = [decode(v/255)*2**p["exposureEv"] for v in rgb]
    temperature, tint = p["temperatureOffset"], p["tint"]
    gains = [.5*temperature+.25*tint, -.25*tint, -.5*temperature+.25*tint]
    linear = [v*2**g for v, g in zip(linear, gains)]
    lum = clip(sum(v*c for v, c in zip(linear, (.2126, .7152, .0722))))
    gain = 2**(p["shadows"]*(1-lum)**2+p["highlights"]*lum**2)
    linear = [v*gain for v in linear]
    lum = sum(v*c for v, c in zip(linear, (.2126, .7152, .0722)))
    linear = [lum+(v-lum)*(1+p["saturation"]) for v in linear]
    return [round(255*clip((encode(v)-.5)*2**p["contrast"]+.5)) for v in linear]


def weight_at(mask, width, height, x, y):
    px, py = x+.5, y+.5
    if mask["kind"] == "BRUSH":
        w = 0.
        for s in mask["strokes"]:
            points = [(p[0]*width, p[1]*height) for p in s["points"]]
            d = float("inf")
            segments = zip(points, points[1:]) if len(points) > 1 else [(points[0], points[0])]
            for (ax, ay), (bx, by) in segments:
                dx, dy = bx-ax, by-ay
                length = dx*dx+dy*dy
                t = clip(((px-ax)*dx+(py-ay)*dy)/length) if length else 0
                d = min(d, math.hypot(px-ax-t*dx, py-ay-t*dy))
            radius = s["radius"]*min(width, height)
            coverage = float(d <= radius) if s["hardness"] == 1 else clip((1-d/radius)/(1-s["hardness"]))
            a = coverage*s["opacity"]
            w = w+(1-w)*a if s["mode"] == "ADD" else w*(1-a)
    else:
        x, y = px/width, py/height
        dx, dy, f = mask["x2"]-mask["x1"], mask["y2"]-mask["y1"], mask["feather"]
        if mask["kind"] == "RADIAL":
            d = math.hypot((x-mask["x1"]-dx/2)/(dx/2), (y-mask["y1"]-dy/2)/(dy/2))
            w = clip((1-d)/f) if f else float(d <= 1)
        else:
            t = ((x-mask["x1"])*dx+(y-mask["y1"])*dy)/(dx*dx+dy*dy)
            w = clip((.5+f/2-t)/f) if f else float(t <= .5)
    return 1-w if mask["inverted"] else w


def mask_image(mask, width, height):
    return np.array([[weight_at(mask, width, height, x, y) for x in range(width)]
                     for y in range(height)])


def pixels(source, layers, bg=None, global_params=None):
    """Scalar double-precision reference, one final quantization of local accumulation."""
    height, width = source.shape[:2]
    bg = background("KEEP") if bg is None else bg
    mode = bg["mode"]
    channels = 4 if mode == "TRANSPARENT" else (3 if mode == "SOLID" else source.shape[2])
    result = np.empty((height, width, channels), dtype=np.uint8)
    for y in range(height):
        for x in range(width):
            original = source[y, x]
            rgb = original[:3].tolist()
            if global_params and any(global_params.values()):
                rgb = basic(rgb, global_params)
            linear = [decode(v/255) for v in rgb]
            active = False
            for layer in layers:
                if not layer["enabled"]:
                    continue
                p = layer.get("params")
                if (p is not None and not any(p.values())) or (p is None and not layer["exposureEv"]):
                    continue
                active = True
                w = weight_at(layer["mask"], width, height, x, y)
                if layer["kind"] == "LOCAL_EXPOSURE":
                    linear = [clip(v*(1+w*(2**layer["exposureEv"]-1))) for v in linear]
                else:
                    target = basic([round(encode(v)*255) for v in linear], p)
                    linear = [v*(1-w)+decode(t/255)*w for v, t in zip(linear, target)]
            if active:
                rgb = [round(encode(v)*255) for v in linear]
            alpha = int(original[3]) if len(original) == 4 else 255
            if mode != "KEEP":
                layer = next(n for n in layers if n["id"] == bg["foregroundMaskId"])
                a = alpha/255*weight_at(layer["mask"], width, height, x, y)
                if mode == "TRANSPARENT":
                    alpha = round(a*255)
                else:
                    back = [int(bg["color"][i:i+2], 16) for i in (1, 3, 5)]
                    rgb = [round(255*encode(decode(v/255)*a+decode(b/255)*(1-a)))
                           for v, b in zip(rgb, back)]
            result[y, x] = rgb+[alpha] if channels == 4 else rgb
    return result
