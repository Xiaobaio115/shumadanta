"""Even-odd polygon mask rasterization, one bounded tile at a time.

Feathering is a two-pass box blur evaluated on the tile plus a padding band so
tiles cannot show seams. Nothing here allocates a full-image float mask.
"""
import math

import numpy as np


class PolygonMask:
    def __init__(self, mask, width, height):
        self.inverted = mask["inverted"]
        self.feather = float(mask["feather"]) * min(width, height)
        self.points = np.array([(x * width, y * height) for x, y in mask["points"]],
                               dtype=np.float64)
        rings = [self.points] + [np.array([(x*width, y*height) for x, y in hole],
                                         dtype=np.float64) for hole in mask.get("holes", [])]
        # Close every ring separately; concatenating vertices would add false
        # edges between the outer contour and its holes.
        self.edge_start = np.concatenate(rings)
        self.edge_end = np.concatenate([np.roll(ring, -1, axis=0) for ring in rings])

    def weights(self, width, height, top, bottom, left=0, right=None):
        right = width if right is None else right
        radius = int(math.ceil(self.feather))
        pad = radius * 2 + 2
        y0, y1 = max(0, top - pad), min(height, bottom + pad)
        x0, x1 = max(0, left - pad), min(width, right + pad)
        region = self._coverage(x0, y0, x1, y1)
        if radius >= 1:
            region = _box(region, radius)
            region = _box(region, radius)
        cropped = region[top - y0:bottom - y0, left - x0:right - x0]
        return 1 - cropped if self.inverted else cropped

    def _coverage(self, x0, y0, x1, y1):
        width, height = x1 - x0, y1 - y0
        if width <= 0 or height <= 0:
            return np.zeros((max(0, height), max(0, width)), dtype=np.float32)
        # Fixed 2x2 supersampling: every tile, including the smaller right/bottom
        # edge tiles, must use identical sampling or seams appear.
        supersample = 2
        rows, columns = height * supersample, width * supersample
        ys = y0 + (np.arange(rows, dtype=np.float64) + .5) / supersample
        ax, ay = self.edge_start[:, 0], self.edge_start[:, 1]
        bx, by = self.edge_end[:, 0], self.edge_end[:, 1]
        dy = np.where(by != ay, by - ay, 1.0)
        yy = ys[:, None]
        crossing = (ay[None, :] > yy) != (by[None, :] > yy)
        crossings = ax[None, :] + (yy - ay[None, :]) * (bx - ax)[None, :] / dy[None, :]
        crossings = np.where(crossing, crossings, np.inf)
        if crossings.shape[1] % 2:
            crossings = np.concatenate([crossings, np.full((rows, 1), np.inf)], axis=1)
        crossings.sort(axis=1)
        starts, ends = crossings[:, 0::2], crossings[:, 1::2]
        valid = np.isfinite(starts) & np.isfinite(ends)
        diff = np.zeros((rows, columns + 1), dtype=np.int16)
        if valid.any():
            row_index = np.broadcast_to(np.arange(rows)[:, None], starts.shape)[valid]
            begin = np.clip(np.ceil((starts[valid] - x0) * supersample - .5), 0, columns).astype(np.int64)
            finish = np.clip(np.ceil((ends[valid] - x0) * supersample - .5), 0, columns).astype(np.int64)
            np.add.at(diff, (row_index, begin), 1)
            np.add.at(diff, (row_index, finish), -1)
        covered = (np.cumsum(diff[:, :columns], axis=1) > 0).astype(np.float32)
        return covered.reshape(height, supersample, width, supersample).mean(axis=(1, 3))


def _box(region, radius):
    """Separable box blur with edge padding; two calls approximate a feather."""
    if radius < 1 or not region.size:
        return region
    height, width = region.shape
    padded = np.pad(region, ((0, 0), (radius, radius)), mode="edge")
    cumulative = np.zeros((height, padded.shape[1] + 1), dtype=np.float64)
    np.cumsum(padded, axis=1, out=cumulative[:, 1:])
    horizontal = (cumulative[:, 2 * radius + 1:] - cumulative[:, :-(2 * radius + 1)]) / (2 * radius + 1)
    padded = np.pad(horizontal, ((radius, radius), (0, 0)), mode="edge")
    cumulative = np.zeros((padded.shape[0] + 1, width), dtype=np.float64)
    np.cumsum(padded, axis=0, out=cumulative[1:, :])
    vertical = (cumulative[2 * radius + 1:, :] - cumulative[:-(2 * radius + 1), :]) / (2 * radius + 1)
    return vertical.astype(np.float32)
