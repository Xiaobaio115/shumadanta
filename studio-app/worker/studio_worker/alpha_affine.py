"""Version 4 alpha transforms, about the source centre in physical pixel space.

Only output tiles are allocated. The immutable model table and mask-local repairs
are never cropped/destructively resampled when the user changes the transform.
"""
import math
import numpy as np


def coefficients(mask):
    radians = math.radians(mask["rotation"])
    return math.cos(radians), math.sin(radians), mask["scale"]


def sample(table, mask, width, height, top, bottom, left, right):
    c, s, scale = coefficients(mask)
    rows, columns = table.shape
    x = (np.arange(left, right, dtype=np.float64)[None, :] + .5 - (.5 + mask["offsetX"]) * width) / scale
    y = (np.arange(top, bottom, dtype=np.float64)[:, None] + .5 - (.5 + mask["offsetY"]) * height) / scale
    # Snap round-off at the source-frame boundaries before the half-open test.
    # Exact quarter turns can otherwise randomly include/exclude an edge row.
    u = (c*x + s*y) / width + .5
    v = (-s*x + c*y) / height + .5
    def boundary(values):
        return np.where(np.abs(values) < 1e-12, 0.,
                        np.where(np.abs(values-1) < 1e-12, 1., values))
    xs = boundary(u) * columns - .5
    ys = boundary(v) * rows - .5
    inside = (xs >= -.5) & (xs < columns-.5) & (ys >= -.5) & (ys < rows-.5)
    x0 = np.clip(np.floor(xs), 0, columns-1).astype(np.int64)
    y0 = np.clip(np.floor(ys), 0, rows-1).astype(np.int64)
    x1, y1 = np.minimum(x0+1, columns-1), np.minimum(y0+1, rows-1)
    fx, fy = np.clip(xs-x0, 0, 1), np.clip(ys-y0, 0, 1)
    result = ((table[y0,x0]*(1-fx) + table[y0,x1]*fx)*(1-fy)
              + (table[y1,x0]*(1-fx) + table[y1,x1]*fx)*fy) / 255
    return (result*inside).astype(np.float32)


def strokes(mask, width, height):
    c, s, scale = coefficients(mask)
    def point(x,y):
        px, py = (x-.5)*width, (y-.5)*height
        return [.5+mask["offsetX"]+scale*(c*px-s*py)/width,
                .5+mask["offsetY"]+scale*(s*px+c*py)/height]
    return [{**stroke, "radius": stroke["radius"]*scale,
             "points": [point(x,y) for x,y in stroke["points"]]} for stroke in mask["strokes"]]
