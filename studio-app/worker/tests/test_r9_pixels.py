"""R9 independent math, exact legacy identity and tile/alpha pixel invariants."""
from copy import deepcopy

import numpy as np
from PIL import Image
import pytest

import studio_worker.imaging as imaging
import studio_worker.masks as masks
import studio_worker.retouch as retouch_impl
from studio_worker.recipe import DEFAULTS
from r9_oracle import (protected, radial, layer, mask_image, core_image, point,
                       exposure as exposure_oracle, retouch as retouch_oracle,
                       background as background_oracle)

KINDS = ["LOCAL_EXPOSURE", "LOCAL_COLOR", "LOCAL_RETOUCH", "LOCAL_TINT", "LOCAL_BLUR", "LOCAL_HEAL"]


def source(width=79, height=67, channels=4):
    a = np.random.default_rng(9009).integers(15, 225, (height, width, channels), dtype=np.uint8)
    if channels == 4:
        a[::5, ::3, 3] = 0
        a[1::5, 1::3, 3] = 255
    return a


def draw(a, layers, background=None, global_ev=0):
    h, w = a.shape[:2]
    r = deepcopy(DEFAULTS)
    r["localAdjustments"] = layers
    if background:
        r["background"] = background
    if global_ev:
        r["colorNodes"] = [dict(enabled=True, params=dict(exposureEv=global_ev))]
    return np.array(imaging.render(imaging.Decoded(Image.fromarray(a), dict(width=w, height=h)), r))


@pytest.mark.parametrize("size", [(37, 23), (23, 37)])
@pytest.mark.parametrize("angle", [-180, -43, 0, 61, 180])
@pytest.mark.parametrize("feather", [0, .43, 1])
@pytest.mark.parametrize("inverted", [False, True])
def test_mask_against_independent_scalar_oracle(size, angle, feather, inverted):
    w, h = size
    m = protected(feather=feather, inverted=inverted, protection=.71)
    for i, f in enumerate(m["features"]):
        f.update(angle=angle, rx=.3, ry=.21, enabled=i != 1)
    actual = imaging.mask_weights(m, w, h, 0, h)
    assert actual.dtype == np.float32
    np.testing.assert_allclose(actual, mask_image(m, w, h), atol=8e-7, rtol=0)
    assert np.all((actual >= 0) & (actual <= 1))


@pytest.mark.parametrize("size", [(1, 1), (1, 73), (73, 1), (19, 11)])
@pytest.mark.parametrize("bounds", [(0, 0, 1, 1), (.99, .99, 1, 1), (.42, .36, .43, .37)])
def test_degenerate_images_minimum_boxes_and_image_edges(size, bounds):
    w, h = size
    m = protected(**dict(zip(("x1", "y1", "x2", "y2"), bounds)))
    m["features"][0].update(x=0, y=0, rx=1, ry=.01, angle=67)
    np.testing.assert_allclose(imaging.mask_weights(m, w, h, 0, h), mask_image(m, w, h), atol=1e-6, rtol=0)


@pytest.mark.parametrize("inverted", [False, True])
@pytest.mark.parametrize("feather", [0, 1e-9, .37, 1])
@pytest.mark.parametrize("disabled", [False, True])
@pytest.mark.parametrize("size", [(32, 32), (2059, 133)])
def test_zero_strength_or_all_disabled_bit_identical_to_radial(inverted, feather, disabled, size):
    w, h = size
    m = protected(x1=1/64, y1=1/64, x2=49/64, y2=49/64,
                  inverted=inverted, feather=feather, protection=1 if disabled else 0)
    for f in m["features"]:
        f.update(enabled=not disabled, angle=37, rx=1, ry=.01)
    old = radial(m)
    for l, t, r, b in masks.image_tiles(w, h):
        actual = imaging.mask_weights(m, w, h, t, b, l, r)
        expected = imaging.mask_weights(old, w, h, t, b, l, r)
        assert np.array_equal(actual, expected)


def test_closed_radial_boundary_is_unchanged_with_enabled_holes():
    m = protected(x1=1/64, y1=1/64, x2=49/64, y2=49/64, feather=0)
    actual = imaging.mask_weights(m, 32, 32, 0, 32)
    assert actual[12, 0] == actual[12, 24] == actual[0, 12] == actual[24, 12] == 1
    assert actual[12, 25] == actual[25, 12] == actual[0, 0] == 0
    np.testing.assert_allclose(actual, mask_image(m, 32, 32), atol=3e-8, rtol=0)


def test_hole_closed_core_and_feather_ramp():
    # Binary-exact local offsets sample r=0, .5, .65, .75, 1 and beyond.
    m = protected(x1=0, y1=0, x2=1, y2=1, feather=0)
    m["features"][0].update(x=.5, y=.5, rx=.3125, ry=.25)
    for f in m["features"][1:]:
        f["enabled"] = False
    actual = imaging.mask_weights(m, 321, 1, 0, 1)[0]
    expected = mask_image(m, 321, 1)[0]
    np.testing.assert_allclose(actual, expected, atol=6e-8, rtol=0)
    core = core_image(m, 321, 1)[0]
    assert core.sum() > 100 and np.all(actual[core] == 0)
    ramp = actual[160:261]
    assert np.all(np.diff(ramp) >= 0) and np.any((ramp > 0) & (ramp < 1))
    assert np.max(np.diff(ramp)) < .03
    # Pixel 45 is 91/128; center 65/128 gives dx=26/128, r=26/40=.65.
    m["features"][0]["x"] = 65/128
    edge = imaging.mask_weights(m, 64, 1, 0, 1)[0]
    assert edge[45] == 0 and edge[46] > 0


def test_overlapping_holes_multiply_and_invert_only_at_end():
    m = protected(x1=0, y1=0, x2=1, y2=1, feather=0, protection=.4)
    for f in m["features"]:
        f.update(x=.5, y=.5, rx=.3, ry=.3)
    a = imaging.mask_weights(m, 9, 9, 0, 9)
    assert a[4, 4] == pytest.approx(.6**3)
    inverse = imaging.mask_weights(dict(m, inverted=True), 9, 9, 0, 9)
    assert np.array_equal(inverse, 1-a)
    assert a[0, 0] == 0 and inverse[0, 0] == 1


def test_holes_outside_outer_ellipse_are_clipped_by_base():
    m = protected(feather=0)
    for f in m["features"]:
        f.update(x=0, y=0, rx=1, ry=1, angle=-31)
    a = imaging.mask_weights(m, 101, 67, 0, 67)
    base = imaging.mask_weights(radial(m), 101, 67, 0, 67)
    np.testing.assert_allclose(a, mask_image(m, 101, 67), atol=2e-7, rtol=0)
    assert np.all(a[base == 0] == 0)


def test_local_rotation_on_nonsquare_box_does_not_rotate_in_image_pixels():
    m = protected(x1=.1, y1=.05, x2=.9, y2=.95, feather=.2)
    m["features"][0].update(x=.5, y=.5, rx=.4, ry=.08, angle=57)
    for f in m["features"][1:]:
        f["enabled"] = False
    a = imaging.mask_weights(m, 193, 37, 0, 37)
    np.testing.assert_allclose(a, mask_image(m, 193, 37), atol=1e-6, rtol=0)
    assert np.any(a == 0) and np.any(a > .5)


def test_outer_move_and_scale_preserve_feature_local_coordinates():
    m = protected()
    moved = deepcopy(m)
    moved.update(x1=.22, y1=.19, x2=.72, y2=.79)
    assert moved["features"] == m["features"]
    for u, v in [(.3, .32), (.5, .4), (.8, .6), (.5, .74)]:
        a = point(m, m["x1"]+u*(m["x2"]-m["x1"]), m["y1"]+v*(m["y2"]-m["y1"]))[0]
        b = point(moved, moved["x1"]+u*(moved["x2"]-moved["x1"]), moved["y1"]+v*(moved["y2"]-moved["y1"]))[0]
        assert a == pytest.approx(b, abs=1e-14)
    np.testing.assert_allclose(imaging.mask_weights(moved, 137, 91, 0, 91), mask_image(moved, 137, 91), atol=1e-6, rtol=0)


def test_mask_tiles_equal_whole_raster_at_both_real_tile_boundaries():
    w, h = 4103, 263
    m = protected(protection=.84)
    for f in m["features"]:
        f.update(angle=-67, rx=.4, ry=.2)
    expected = imaging.mask_weights(m, w, h, 0, h)
    assembled = np.empty_like(expected)
    for l, t, r, b in masks.image_tiles(w, h):
        assembled[t:b, l:r] = imaging.mask_weights(m, w, h, t, b, l, r)
    assert np.array_equal(assembled, expected)
    for x, y in [(2047, 127), (2048, 128), (4096, 256), (512, 129)]:
        assert assembled[y, x] == pytest.approx(point(m, (x+.5)/w, (y+.5)/h)[0], abs=1e-6)


@pytest.mark.parametrize("kind", KINDS)
@pytest.mark.parametrize("channels", [3, 4])
def test_all_local_kinds_preserve_core_outside_and_alpha(kind, channels):
    a = source(channels=channels)
    m = protected()
    m["features"][0]["angle"] = 34
    w, h = a.shape[1], a.shape[0]
    core = core_image(m, w, h)
    weight = imaging.mask_weights(m, w, h, 0, h)
    assert core.any() and np.all(weight[core] == 0)
    out = draw(a, [layer(kind, mask=m)])
    assert np.array_equal(out[core], a[core])
    assert np.array_equal(out[weight == 0], a[weight == 0])
    assert np.any(out[..., :3] != a[..., :3])
    if channels == 4:
        assert np.array_equal(out[..., 3], a[..., 3])
        if kind in {"LOCAL_RETOUCH", "LOCAL_BLUR", "LOCAL_HEAL", "LOCAL_TINT"}:
            assert np.array_equal(out[a[..., 3] == 0], a[a[..., 3] == 0])


@pytest.mark.parametrize("kind", KINDS)
@pytest.mark.parametrize("disabled", [False, True])
def test_rendered_zero_protection_or_disabled_holes_equals_radial(kind, disabled):
    a = source(93, 71)
    m = protected(protection=1 if disabled else 0, inverted=True)
    for f in m["features"]:
        f["enabled"] = not disabled
    assert np.array_equal(draw(a, [layer(kind, mask=m)]), draw(a, [layer(kind, mask=radial(m))]))


@pytest.mark.parametrize("kind", ["LOCAL_EXPOSURE", "LOCAL_RETOUCH"])
@pytest.mark.parametrize("inverted", [False, True])
def test_pixel_values_against_independent_direct_oracle(kind, inverted):
    a = source(43, 37)
    node = layer(kind, mask=protected(protection=.63, inverted=inverted))
    for f in node["mask"]["features"]:
        f["angle"] = 28
    expected = (exposure_oracle if kind == "LOCAL_EXPOSURE" else retouch_oracle)(a, node)
    np.testing.assert_array_equal(draw(a, [node]), expected)


@pytest.mark.parametrize("mode", ["TRANSPARENT", "SOLID"])
@pytest.mark.parametrize("inverted", [False, True])
def test_disabled_layer_still_supplies_background_mask(mode, inverted):
    a = source()
    m = protected(inverted=inverted)
    bg = dict(mode=mode, foregroundMaskId="local", backgroundBlobId=None)
    if mode == "SOLID":
        bg["color"] = "#123456"
    expected = background_oracle(a, m, mode)
    actual = draw(a, [layer(mask=m, enabled=False)], bg)
    # Existing float32 linear-light compositing can round one code value away
    # from the independent float64 oracle; alpha still matches exactly.
    np.testing.assert_allclose(actual, expected, atol=1, rtol=0)
    if mode == "TRANSPARENT":
        np.testing.assert_array_equal(actual[..., 3], expected[..., 3])


@pytest.mark.parametrize("kind", KINDS)
def test_render_tile_size_does_not_change_pixels(monkeypatch, kind):
    a = source(119, 83)
    node = layer(kind)
    expected = draw(a, [node])
    def tiny_tiles(w, h):
        for t in range(0, h, 17):
            for l in range(0, w, 31):
                yield l, t, min(l+31, w), min(t+17, h)
    monkeypatch.setattr(imaging, "image_tiles", tiny_tiles)
    monkeypatch.setattr(retouch_impl, "TILE_EDGE", 29)
    np.testing.assert_array_equal(draw(a, [node]), expected)


def test_retouch_real_512_tile_seams_and_bounded_mask_allocations(monkeypatch):
    a = source(541, 523)
    node = layer()
    for f in node["mask"]["features"]:
        f.update(x=.94, y=.94, rx=.3, ry=.2, angle=42)
    seen = []
    real = masks.protect_radial
    def checked(weight, mask, width, height, top, bottom, left, right):
        seen.append(weight.shape)
        assert weight.shape == (bottom-top, right-left)
        assert weight.size <= 512*512
        return real(weight, mask, width, height, top, bottom, left, right)
    monkeypatch.setattr(imaging, "protect_radial", checked)
    expected = draw(a, [node])
    assert (512, 512) in seen and len(seen) >= 4
    monkeypatch.setattr(retouch_impl, "TILE_EDGE", 97)
    np.testing.assert_array_equal(draw(a, [node]), expected)


def test_extremely_wide_image_keeps_protection_work_to_tile(monkeypatch):
    seen = []
    real = masks.protect_radial
    def checked(weight, mask, width, height, top, bottom, left, right):
        assert weight.shape[0] <= 128 and weight.shape[1] <= 2048
        seen.append(weight.shape)
        return real(weight, mask, width, height, top, bottom, left, right)
    monkeypatch.setattr(imaging, "protect_radial", checked)
    a = source(100_003, 3, channels=3)
    out = draw(a, [layer("LOCAL_EXPOSURE")])
    assert out.shape == a.shape and len(seen) == 49 and seen[-1][1] == 1699


def test_other_layers_and_global_edits_remain_effective_inside_protection():
    a = source()
    m = protected()
    core = core_image(m, a.shape[1], a.shape[0])
    protected_layer = layer(mask=m)
    global_out = draw(a, [protected_layer], global_ev=.5)
    baseline = draw(a, [], global_ev=.5)
    np.testing.assert_array_equal(global_out[core], baseline[core])
    assert np.any(global_out[core, :3] != a[core, :3])
    other = layer("LOCAL_EXPOSURE", mask=radial(m), id="other")
    combined = draw(a, [other, protected_layer])
    np.testing.assert_array_equal(combined[core], draw(a, [other])[core])
