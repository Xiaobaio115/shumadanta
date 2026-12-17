import numpy as np
import pytest

from studio_worker.masks import image_tiles
from studio_worker.polygon import PolygonMask


def square(feather=0.0, inverted=False, points=None):
    return {"kind": "POLYGON", "version": 1, "inverted": inverted, "feather": feather,
            "points": points or [[.25, .25], [.75, .25], [.75, .75], [.25, .75]]}


def test_exact_square_area_and_centres():
    weights = PolygonMask(square(), 100, 100).weights(100, 100, 0, 100)
    assert weights.shape == (100, 100)
    assert weights[50, 50] == 1.0
    assert weights[24, 50] == 0.0
    assert weights.sum() == pytest.approx(2500, abs=2)


def test_tiles_match_the_full_raster_without_seams():
    width, height = 3000, 600
    mask = square(.02, points=[[.05, .1], [.9, .05], [.95, .85], [.4, .95], [.1, .6]])
    full = PolygonMask(mask, width, height).weights(width, height, 0, height)
    for left, top, right, bottom in image_tiles(width, height):
        tile = PolygonMask(mask, width, height).weights(width, height, top, bottom, left, right)
        assert np.allclose(tile, full[top:bottom, left:right], atol=1e-6), (left, top)


def test_concave_shape_uses_even_odd_fill():
    # L-shape: full square minus its top-right quadrant.
    points = [[.2, .2], [.8, .2], [.8, .5], [.5, .5], [.5, .8], [.2, .8]]
    weights = PolygonMask(square(points=points), 100, 100).weights(100, 100, 0, 100)
    assert weights[60, 30] == 1.0
    assert weights[30, 60] == 1.0
    assert weights[65, 65] == 0.0


def test_feather_is_smooth_and_inversion_is_exact():
    soft = PolygonMask(square(.05), 100, 100).weights(100, 100, 0, 100)
    assert soft[50, 50] > .99
    assert soft[10, 50] < .01
    assert 0 < soft[25, 50] < 1
    inverse = PolygonMask(square(.05, True), 100, 100).weights(100, 100, 0, 100)
    assert np.allclose(inverse, 1 - soft)


def test_zero_feather_edges_are_binary():
    hard = PolygonMask(square(), 100, 100).weights(100, 100, 0, 100)
    assert set(np.unique(hard)) <= {0.0, 1.0}
