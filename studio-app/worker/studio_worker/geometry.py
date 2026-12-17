"""Ordered manual translation in linear sRGB with bounded, local float64 tiles.

Each point reads the previous immutable Pillow image and writes a separate byte
image. Only the point's destination rectangle is visited; sampling float arrays
contain at most TILE_SIZE**2 pixels, never a full-resolution displacement grid.
"""
from copy import deepcopy
import math

import numpy as np
from PIL import Image

from .errors import WorkerError
from .parametric_geometry import validate_targets, control_points

TILE_SIZE = 256
POINT_FIELDS = {"id", "kind", "version", "enabled", "x", "y", "dx", "dy", "radius", "strength"}
_BOUNDS = {"x": (0, 1), "y": (0, 1), "dx": (-.15, .15), "dy": (-.15, .15),
           "radius": (.02, .5), "strength": (0, 1)}
_srgb = np.arange(256, dtype=np.float64) / 255
_LINEAR = np.where(_srgb <= .04045, _srgb / 12.92, ((_srgb + .055) / 1.055)**2.4)


def validate_geometry(value):
    if (not isinstance(value, dict) or set(value) != {"targets", "manualControlPoints"}
            or not isinstance(value["targets"], list)
            or not isinstance(value["manualControlPoints"], list)):
        raise WorkerError("INVALID_RECIPE")
    validate_targets(value["targets"])
    points = value["manualControlPoints"]
    if len(points) > 16:
        raise WorkerError("INVALID_RECIPE_PARAMETER")
    ids = set()
    for point in points:
        if not isinstance(point, dict) or set(point) != POINT_FIELDS:
            raise WorkerError("INVALID_RECIPE")
        if (not isinstance(point["id"], str) or not point["id"].strip()
                or len(point["id"]) > 100 or point["id"] in ids
                or point["kind"] != "TRANSLATE"
                or type(point["version"]) is not int or point["version"] != 1
                or type(point["enabled"]) is not bool):
            raise WorkerError("INVALID_RECIPE_PARAMETER")
        ids.add(point["id"])
        for key, (low, high) in _BOUNDS.items():
            v = point[key]
            if type(v) not in (int, float) or not low <= v <= high or not math.isfinite(v):
                raise WorkerError("INVALID_RECIPE_PARAMETER")
        if math.hypot(point["dx"], point["dy"]) > min(point["radius"] / 2, .15) + 1e-12:
            raise WorkerError("INVALID_RECIPE_PARAMETER")
    return deepcopy(value)


def _to_bytes(linear):
    linear = np.clip(linear, 0, 1)
    srgb = np.where(linear <= .0031308, linear * 12.92,
                    1.055 * linear**(1 / 2.4) - .055)
    return np.rint(np.clip(srgb, 0, 1) * 255).astype(np.uint8)


def _sample(image, qx, qy):
    """Gather four byte neighbours, converting only the affected tile samples."""
    x0, y0 = np.floor(qx).astype(np.intp), np.floor(qy).astype(np.intp)
    x1, y1 = np.minimum(x0 + 1, image.width - 1), np.minimum(y0 + 1, image.height - 1)
    left, top, right, bottom = int(x0.min()), int(y0.min()), int(x1.max()) + 1, int(y1.max()) + 1
    source = np.asarray(image.crop((left, top, right, bottom)))
    fx, fy = qx - x0, qy - y0
    rgb = np.zeros((len(qx), 3), dtype=np.float64)
    alpha = np.zeros(len(qx), dtype=np.float64) if image.mode == "RGBA" else None
    for x, y, weight in ((x0, y0, (1-fx)*(1-fy)), (x1, y0, fx*(1-fy)),
                         (x0, y1, (1-fx)*fy), (x1, y1, fx*fy)):
        pixel = source[y-top, x-left]
        contribution = weight
        if alpha is not None:
            contribution = weight * (pixel[:, 3].astype(np.float64) / 255)
            alpha += contribution
        rgb += _LINEAR[pixel[:, :3]] * contribution[:, None]
    if alpha is None:
        return _to_bytes(rgb)
    rgb = np.divide(rgb, alpha[:, None], out=np.zeros_like(rgb), where=alpha[:, None] > 0)
    out = np.empty((len(qx), 4), dtype=np.uint8)
    out[:, :3] = _to_bytes(rgb)
    out[:, 3] = np.rint(np.clip(alpha, 0, 1) * 255).astype(np.uint8)
    # A positive interpolated alpha can still quantize to zero.
    out[out[:, 3] == 0, :3] = 0
    return out


def translate(image, point):
    if not point["enabled"] or point["strength"] == 0 or (point["dx"] == 0 and point["dy"] == 0):
        return image
    width, height = image.size
    short = min(width, height)
    dx, dy = point["dx"] * short * point["strength"], point["dy"] * short * point["strength"]
    tx, ty = point["x"] * (width-1) + dx, point["y"] * (height-1) + dy
    radius = point["radius"] * short
    left, right = max(0, math.floor(tx-radius)), min(width, math.ceil(tx+radius)+1)
    top, bottom = max(0, math.floor(ty-radius)), min(height, math.ceil(ty+radius)+1)
    result = None
    for y in range(top, bottom, TILE_SIZE):
        for x in range(left, right, TILE_SIZE):
            box = (x, y, min(x+TILE_SIZE, right), min(y+TILE_SIZE, bottom))
            px = np.arange(x, box[2], dtype=np.float64)[None, :]
            py = np.arange(y, box[3], dtype=np.float64)[:, None]
            u = np.hypot(px-tx, py-ty) / radius
            weight = np.maximum(1-u*u, 0)**2
            qx = np.clip(px-dx*weight, 0, width-1)
            qy = np.clip(py-dy*weight, 0, height-1)
            changed = (u < 1) & (weight > 0) & ((qx != px) | (qy != py))
            if not np.any(changed):
                continue
            if result is None:
                result = image.copy()
            tile = np.array(image.crop(box))
            tile[changed] = _sample(image, qx[changed], qy[changed])
            result.paste(Image.fromarray(tile), (x, y))
    return image if result is None else result


def apply_geometry(image, geometry, progress=lambda stage, value: None):
    points = list(control_points(geometry.get("targets", []), image.width, image.height)) + geometry["manualControlPoints"]
    for i, point in enumerate(points):
        image = translate(image, point)
        progress("GEOMETRY", .745 + .004 * (i+1) / len(points))
    return image
