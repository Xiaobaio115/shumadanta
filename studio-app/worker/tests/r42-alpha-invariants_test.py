"""R42: affine manual repairs, untouched RGBA, and legacy feather compatibility.

All images/model confidences are synthetic; no services or on-disk image fixtures.
"""
from copy import deepcopy
import math

import numpy as np
import pytest
from PIL import Image, ImageFilter

from studio_worker import segment
from studio_worker.imaging import Decoded, mask_weights, render
from studio_worker.recipe import DEFAULTS, validate_recipe


def recipe(mask):
    result = deepcopy(DEFAULTS)
    result["source"] = {"photoId": "r42-alpha", "originalSha256": "r42-alpha-synthetic", "orientation": 1}
    result["localAdjustments"] = [dict(id="subject", kind="LOCAL_EXPOSURE", version=1,
                                       enabled=False, exposureEv=0, mask=deepcopy(mask))]
    result["background"] = dict(mode="TRANSPARENT", foregroundMaskId="subject", backgroundBlobId=None)
    return result


def alpha(version=4, **patch):
    result = dict(kind="ALPHA", version=version, classes=[], feather=.01, inverted=False)
    if version >= 2:
        result["strokes"] = []
    if version >= 3:
        result.update(offsetX=0., offsetY=0.)
    if version == 4:
        result.update(scale=1., rotation=0.)
    result.update(patch)
    return result


def ring(width=128, height=128):
    y, x = np.mgrid[:height, :width]
    distance = np.hypot((x + .5) / width - .5, (y + .5) / height - .5)
    return np.rint(np.clip(np.minimum((distance - .13) / .04, (.42 - distance) / .04), 0, 1) * 255).astype(np.uint8)


def render_pixels(decoded, mask):
    current = recipe(mask)
    validate_recipe(current, "r42-alpha", "r42-alpha-synthetic")
    with render(decoded, current, lambda *_: None) as output:
        return np.array(output)


def support(mask, stroke, width, height):
    # Independent physical-pixel transform and point-to-segment distance oracle.
    angle = math.radians(mask["rotation"])
    cosine, sine, scale = math.cos(angle), math.sin(angle), mask["scale"]
    points = []
    for x, y in stroke["points"]:
        px, py = (x - .5) * width, (y - .5) * height
        points.append(((.5 + mask["offsetX"]) * width + scale * (cosine * px - sine * py),
                       (.5 + mask["offsetY"]) * height + scale * (sine * px + cosine * py)))
    y, x = np.mgrid[:height, :width].astype(np.float64)
    x += .5
    y += .5
    distance = np.full((height, width), np.inf)
    for first, last in zip(points, points[1:] or points):
        dx, dy = last[0] - first[0], last[1] - first[1]
        fraction = np.clip(((x - first[0]) * dx + (y - first[1]) * dy) / max(dx * dx + dy * dy, 1e-30), 0, 1)
        distance = np.minimum(distance, np.hypot(x - first[0] - fraction * dx, y - first[1] - fraction * dy))
    return distance <= stroke["radius"] * min(width, height) * scale + 1e-5


@pytest.mark.parametrize("width,height,rotation", [(160, 96, 37), (61, 257, 90), (2053, 37, -90)])
@pytest.mark.parametrize("inverted", [False, True])
@pytest.mark.parametrize("mode", ["ADD", "ERASE"])
def test_affine_repairs_leave_rgba_outside_support_identical(monkeypatch, width, height, rotation, inverted, mode):
    table = ring()
    monkeypatch.setattr(segment, "alpha_table", lambda *args, **kwargs: table)
    y, x = np.mgrid[:height, :width]
    pixels = np.stack(((x * 7 + y * 3) % 256, (x * 3 + y * 5) % 256,
                       (x + y * 11) % 256, np.full_like(x, 255)), axis=-1).astype(np.uint8)
    pixels[:max(1, height // 8), :, 3] = 0
    pixels[max(1, height // 8):height // 3, :, 3] = 128
    image = Image.fromarray(pixels)
    decoded = Decoded(image, {"width": width, "height": height})
    base = alpha(scale=.72, rotation=rotation, offsetX=.03, offsetY=-.02, inverted=inverted)
    # A short line crosses the model hole (ADD) or its foreground ring (ERASE).
    points = [[.49, .49], [.51, .51]] if mode == "ADD" else [[.49, .25], [.51, .27]]
    # Keep the rotated foreground repair in frame by using its shorter axis.
    if mode == "ERASE":
        points = [[.25, .5], [.27, .5]] if height > width else [[.5, .25], [.5, .27]]
    stroke = dict(mode=mode, radius=.16, hardness=.35, opacity=.65, points=points)
    try:
        before = render_pixels(decoded, base)
        after = render_pixels(decoded, {**base, "strokes": [stroke]})
        footprint = support(base, stroke, width, height)
        assert footprint.any() and (~footprint).any()
        assert np.any(before[footprint, 3] != after[footprint, 3])
        np.testing.assert_array_equal(before[~footprint], after[~footprint])
        np.testing.assert_array_equal(after[:, :, :3], before[:, :, :3])
        assert not after[pixels[:, :, 3] == 0, 3].any()
        assert np.all(after[:, :, 3] <= pixels[:, :, 3])
        assert base["feather"] == .01 and base["strokes"] == []
        np.testing.assert_array_equal(table, ring())
    finally:
        image.close()


def test_affine_hole_survives_unrelated_repair_and_return_from_clipped_position():
    table = ring(160, 96)
    base = alpha(alphaTable=table)
    expected = mask_weights(base, 160, 96, 0, 96)
    moved = {**base, "offsetX": .7, "scale": .8, "rotation": 37}
    assert not np.array_equal(mask_weights(moved, 160, 96, 0, 96), expected)
    np.testing.assert_array_equal(mask_weights(base, 160, 96, 0, 96), expected)
    repaired = {**base, "strokes": [dict(mode="ERASE", radius=.05, hardness=1, opacity=1, points=[[.25, .5]])]}
    result = mask_weights(repaired, 160, 96, 0, 96)
    assert result[48, 80] == expected[48, 80] == 0
    assert result[48, 40] == 0 and expected[48, 40] > .9
    np.testing.assert_array_equal(table, ring(160, 96))


def test_legacy_feather_point01_is_exact_for_v1_through_v4(monkeypatch):
    # Exercise the real ramp, Gaussian softening, cache and render pipeline.
    confidence = np.zeros((256, 256, 6), dtype=np.float32)
    confidence[:, :, 0] = 1 - ring(256, 256).astype(np.float32) / 255
    monkeypatch.setattr(segment, "_confidence", lambda image: confidence)
    segment.reset_cache()
    keep = np.clip(((1 - confidence[:, :, 0]) - segment.FLOOR) / (segment.CEILING - segment.FLOOR), 0, 1)
    original = Image.fromarray(np.rint(keep * 255).astype(np.uint8))
    with original.filter(ImageFilter.GaussianBlur(2.56)) as softened:
        legacy = np.array(softened)
    original.close()
    image = Image.new("RGBA", (256, 256), (91, 123, 187, 255))
    decoded = Decoded(image, {"width": 256, "height": 256})
    try:
        outputs = []
        for version in (1, 2, 3, 4):
            mask = alpha(version)
            output = render_pixels(decoded, mask)
            np.testing.assert_array_equal(output[:, :, 3], legacy)
            assert mask["feather"] == .01
            outputs.append(output)
        for output in outputs[1:]:
            np.testing.assert_array_equal(output, outputs[0])
        current = render_pixels(decoded, alpha(feather=0))
        assert np.any(current[:, :, 3] != legacy)
        np.testing.assert_array_equal(render_pixels(decoded, alpha())[:, :, 3], legacy)
    finally:
        image.close()
        segment.reset_cache()
