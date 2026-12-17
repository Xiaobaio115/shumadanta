"""Bounded CPU mask rasterization in EXIF-normalized source pixel coordinates.

Only one output tile and one stroke's distance tile exist at a time. Segment
bounds are further clipped to the tile's y slab (plus radius), so a long diagonal
does not evaluate its full image-wide bounding rectangle in every row band.
"""
import math

import numpy as np


class BrushMask:
    def __init__(self, mask, width, height):
        self.inverted = mask["inverted"]
        self.strokes = []
        for stroke in mask["strokes"]:
            if stroke["opacity"] == 0:
                continue  # Validation/budget accounting already included these points.
            points = []
            for x, y in stroke["points"]:
                p = (x * width, y * height)
                if not points or p != points[-1]:
                    points.append(p)
            segments = list(zip(points, points[1:])) if len(points) > 1 else [(points[0], points[0])]
            radius = stroke["radius"] * min(width, height)
            xs, ys = zip(*points)
            bounds = (math.floor(min(xs)-radius), math.floor(min(ys)-radius),
                      math.ceil(max(xs)+radius), math.ceil(max(ys)+radius))
            self.strokes.append((stroke["mode"], radius, stroke["hardness"],
                                 stroke["opacity"], bounds, segments))

    def weights(self, width, height, top, bottom, left=0, right=None, seed=None):
        right = width if right is None else right
        weight = (np.zeros((bottom-top, right-left), dtype=np.float32)
                  if seed is None else seed.copy())
        for mode, radius, hardness, opacity, bounds, segments in self.strokes:
            x0, y0, x1, y1 = (max(left, bounds[0]), max(top, bounds[1]),
                              min(right, bounds[2]), min(bottom, bounds[3]))
            if x0 >= x1 or y0 >= y1:
                continue
            target = weight[y0-top:y1-top, x0-left:x1-left]
            if mode == "ERASE" and not np.any(target):
                continue
            distance2 = np.full(target.shape, np.inf, dtype=np.float64)
            for (ax, ay), (bx, by) in segments:
                dx, dy = bx-ax, by-ay
                sy0 = max(y0, math.floor(min(ay, by)-radius))
                sy1 = min(y1, math.ceil(max(ay, by)+radius))
                if sy0 >= sy1:
                    continue
                # Only the segment portion within the expanded y slab can touch it.
                if dy:
                    ta, tb = (sy0+.5-radius-ay)/dy, (sy1-.5+radius-ay)/dy
                    lo, hi = max(0., min(ta, tb)), min(1., max(ta, tb))
                    if lo > hi:
                        continue
                    xa, xb = ax+lo*dx, ax+hi*dx
                else:
                    xa, xb = ax, bx
                sx0 = max(x0, math.floor(min(xa, xb)-radius))
                sx1 = min(x1, math.ceil(max(xa, xb)+radius))
                if sx0 >= sx1:
                    continue
                x = np.arange(sx0, sx1, dtype=np.float64)[None, :] + .5-ax
                y = np.arange(sy0, sy1, dtype=np.float64)[:, None] + .5-ay
                length2 = dx*dx+dy*dy
                if length2:
                    t = np.clip((x*dx+y*dy)/length2, 0, 1)
                    d2 = (x-t*dx)**2+(y-t*dy)**2
                else:
                    d2 = x*x+y*y
                region = distance2[sy0-y0:sy1-y0, sx0-x0:sx1-x0]
                np.minimum(region, d2, out=region)
            if hardness == 1:
                coverage = (distance2 <= radius*radius).astype(np.float32)
            else:
                np.sqrt(distance2, out=distance2)
                coverage = np.clip((1-distance2/radius)/(1-hardness), 0, 1).astype(np.float32)
            coverage *= opacity
            if mode == "ADD":
                target += (1-target)*coverage
            else:
                target *= 1-coverage
        return 1-weight if self.inverted else weight


def image_tiles(width, height):
    """At most 2048 x 128 pixels, including extremely wide/short valid inputs."""
    for top in range(0, height, 128):
        for left in range(0, width, 2048):
            yield left, top, min(left+2048, width), min(top+128, height)


def protect_radial(weight, mask, width, height, top, bottom, left, right):
    """Multiply a legacy RADIAL tile by the three local-coordinate hole factors.

    Leave zero-strength/all-disabled masks bit-identical to RADIAL. Float64
    hole coordinates avoid magnifying float32 cancellation in minimum-size
    boxes; all two-dimensional temporaries stay within this output tile.
    Inversion remains the caller's final operation, after this product.
    """
    protection = mask["protection"]
    features = [feature for feature in mask["features"] if feature["enabled"]]
    if protection == 0 or not features:
        return
    u = (((np.arange(left, right, dtype=np.float64)[None, :] + .5) / width
          - mask["x1"]) / (mask["x2"] - mask["x1"]))
    v = (((np.arange(top, bottom, dtype=np.float64)[:, None] + .5) / height
          - mask["y1"]) / (mask["y2"] - mask["y1"]))
    factor = np.ones(weight.shape, dtype=np.float64)
    for feature in features:
        angle = math.radians(feature["angle"])
        c, s = math.cos(angle), math.sin(angle)
        dx, dy = u - feature["x"], v - feature["y"]
        radius = np.hypot((c*dx + s*dy) / feature["rx"],
                          (-s*dx + c*dy) / feature["ry"])
        hole = np.clip((1-radius) / .35, 0, 1)
        # Make the closed core exact even at the floating-point .65 endpoint.
        hole[radius <= .65] = 1
        factor *= 1 - protection*hole
    weight *= factor.astype(np.float32)
