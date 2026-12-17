"""Boundary and interaction tests for R12 polygon masks.

Complements test_polygon.py and test_polygon_render.py. These cases focus on
real tile stitching for images whose dimensions are not multiples of the
128-pixel tile height, maximum feather, inversion, degenerate-but-legal thin
slivers, winding order, and alpha preservation on transparent sources.
"""
import numpy as np
import pytest

from conftest import make_task, output_image
from studio_worker.masks import image_tiles
from studio_worker.polygon import PolygonMask
from studio_worker.recipe import validate_recipe
from studio_worker.rendering import execute_task


def _polygon(points, feather=0.0, inverted=False):
    return {"kind": "POLYGON", "version": 1, "inverted": inverted,
            "feather": feather, "points": [list(point) for point in points]}


def _full_and_tiled(mask, width, height):
    """Rasterize once for the whole image, then tile by tile, and return both."""
    full = PolygonMask(mask, width, height).weights(width, height, 0, height)
    assembled = np.empty_like(full)
    tiles = list(image_tiles(width, height))
    for left, top, right, bottom in tiles:
        tile = PolygonMask(mask, width, height).weights(
            width, height, top, bottom, left, right)
        assembled[top:bottom, left:right] = tile
    return full, assembled, tiles


def _twice_area(points):
    return sum(x0 * y1 - x1 * y0
               for (x0, y0), (x1, y1) in zip(points, points[1:] + points[:1]))


@pytest.mark.parametrize("width,height", [(613, 379), (1001, 77), (2113, 379)])
def test_non_128_aligned_tiles_stitch_without_seams(width, height):
    # Concave L-shape with a horizontal edge at y=0.34, i.e. one pixel below
    # the y=128 tile boundary on the 379px-tall cases.
    points = [[.05, .05], [.95, .05], [.95, .34],
              [.55, .34], [.55, .9], [.05, .9]]
    mask = _polygon(points, feather=.01)
    full, assembled, tiles = _full_and_tiled(mask, width, height)

    assert width % 128 and height % 128
    assert np.isfinite(full).all() and np.isfinite(assembled).all()
    diff = np.abs(full.astype(np.float64) - assembled.astype(np.float64))
    worst = float(diff.max())
    assert worst <= 1e-6, (
        f"tile seam mismatch for {width}x{height}: max |full-tiled|={worst!r}, "
        f"tiles={tiles}")


def test_max_feather_crossing_a_tile_seam_has_no_discontinuity():
    width, height = 2113, 379
    # Short side 379 => feather radius ceil(0.05*379) = 19px. The right edge
    # passes within a few pixels of the x=2048 tile boundary.
    points = [[.2, .1], [.975, .15], [.97, .9], [.25, .85]]
    mask = _polygon(points, feather=.05)
    assert mask["feather"] == .05
    full, assembled, tiles = _full_and_tiled(mask, width, height)

    assert any(left == 0 and right == 2048 for left, top, right, bottom in tiles)
    assert any(left == 2048 and right == width for left, top, right, bottom in tiles)
    diff = np.abs(full.astype(np.float64) - assembled.astype(np.float64))
    worst = float(diff.max())
    assert worst <= 1e-6, f"max-feather seam mismatch: {worst!r}"

    # The feather must actually produce intermediate coverage, otherwise the
    # seam assertion above would be vacuous.
    assert np.any((assembled > 1e-4) & (assembled < 1 - 1e-4))
    row = height // 2
    steps = np.abs(np.diff(assembled[row, 2036:2068].astype(np.float64)))
    assert steps.max() < .2, f"visible step across x=2048 seam: {steps.max()!r}"


def test_inverted_max_feather_is_complementary_and_seam_free():
    width, height = 2113, 379
    # Vertical right edge at 0.97*2113 ~= 2050, one pixel past the x=2048
    # tile boundary, so the 19px feather band spans that seam.
    points = [[.2, .2], [.97, .2], [.97, .8], [.2, .8]]
    mask = _polygon(points, feather=.05, inverted=True)
    full, assembled, tiles = _full_and_tiled(mask, width, height)

    diff = np.abs(full.astype(np.float64) - assembled.astype(np.float64))
    worst = float(diff.max())
    assert worst <= 1e-6, f"inverted feather seam mismatch: {worst!r}"

    assert assembled[5, 5] > 1 - 1e-3, "far outside polygon should be ~1 when inverted"
    center_y, center_x = height // 2, width // 2
    assert assembled[center_y, center_x] < 1e-3, (
        "well inside polygon should be ~0 when inverted")
    boundary = int(.2 * width)
    sample = assembled[center_y, boundary - 5:boundary + 6]
    assert 0 < float(sample.min()) and float(sample.max()) < 1, (
        f"inverted feather should be fractional at the boundary, got {sample}")


def test_thin_but_legal_sliver_is_finite_and_in_unit_range(data):
    width, height = 613, 379
    # 0.002 x 0.6 => shoelace area 0.0012, above the 1e-6 validity floor.
    points = [[.5, .2], [.502, .2], [.502, .8], [.5, .8]]
    assert abs(_twice_area(points)) / 2 == pytest.approx(.0012)
    mask = _polygon(points, feather=.05)
    weights = PolygonMask(mask, width, height).weights(width, height, 0, height)

    assert np.isfinite(weights).all(), "thin sliver produced NaN/Inf"
    assert float(weights.min()) >= 0 and float(weights.max()) <= 1
    assert float(weights.max()) > 0, "thin sliver rasterized to empty coverage"

    recipe = make_task(data, np.zeros((8, 8, 3), np.uint8))["job"]["request"]["recipe"]
    recipe["localAdjustments"] = [{
        "id": "thin-sliver", "kind": "LOCAL_EXPOSURE", "version": 1,
        "enabled": True, "exposureEv": 1, "mask": mask,
    }]
    validated = validate_recipe(recipe, recipe["source"]["photoId"],
                                recipe["source"]["originalSha256"])
    assert len(validated["localAdjustments"]) == 1


def test_clockwise_and_counter_clockwise_winding_are_equivalent():
    width, height = 1001, 77
    points = [[.2, .2], [.8, .2], [.8, .5], [.5, .5], [.5, .8], [.2, .8]]
    reversed_points = list(reversed(points))
    assert _twice_area(points) * _twice_area(reversed_points) < 0, (
        "fixture must use opposite winding orders")

    forward = PolygonMask(_polygon(points, feather=.02), width, height).weights(
        width, height, 0, height)
    backward = PolygonMask(_polygon(reversed_points, feather=.02), width, height).weights(
        width, height, 0, height)

    assert np.isfinite(forward).all() and np.isfinite(backward).all()
    assert np.allclose(forward, backward, atol=1e-7), (
        f"winding order changed the mask; max diff="
        f"{np.abs(forward.astype(np.float64) - backward.astype(np.float64)).max()!r}")


def test_transparent_source_alpha_outside_polygon_is_byte_preserved(data, limits):
    width, height = 613, 379
    rng = np.random.default_rng(1206)
    rgb = rng.integers(0, 256, (height, width, 3), dtype=np.uint8)
    alpha = ((np.arange(width * height, dtype=np.int64).reshape(height, width) * 37) % 256)
    pixels = np.dstack((rgb, alpha.astype(np.uint8)))

    mask = _polygon([[.25, .25], [.75, .25], [.75, .75], [.25, .75]], feather=.03)
    task = make_task(data, pixels)
    task["job"]["request"]["recipe"]["localAdjustments"] = [{
        "id": "alpha-lasso", "kind": "LOCAL_EXPOSURE", "version": 1,
        "enabled": True, "exposureEv": 1, "mask": mask,
    }]
    result = output_image(data, execute_task(task, data, limits))

    assert result.shape == pixels.shape
    assert np.array_equal(result[..., 3], pixels[..., 3]), (
        "alpha channel changed outside/inside the polygon")
    outside = PolygonMask(mask, width, height).weights(
        width, height, 0, height) == 0
    assert outside.any()
    assert np.array_equal(result[..., :3][outside], pixels[..., :3][outside]), (
        "RGB changed outside the polygon on a transparent source")
