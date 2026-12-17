"""Mixed source alpha must not promote a colour selection to a hard silhouette.

Synthetic fixtures are independent of the licensed audit photo. Dimensions,
alpha strengths, highlight locations and agreement floors are fixed before the
product edit. Tests exercise the real CPU colour path, not a replacement mask.
"""
from contextlib import closing

import cv2
import numpy as np
from PIL import Image
import pytest

from studio_worker import object_refine
from studio_worker.errors import WorkerError


SIZE = (192, 160)
POINTS = [[16/191, 12/159], [176/191, 12/159],
          [176/191, 148/159], [16/191, 148/159]]


@pytest.fixture(autouse=True)
def bounded_opencv():
    previous = cv2.getNumThreads()
    cv2.setNumThreads(1)
    yield
    cv2.setNumThreads(previous)


def shape_mask(kind, scale=1):
    width, height = SIZE
    mask = np.zeros((height*scale, width*scale), np.uint8)
    if kind == "circle":
        cv2.circle(mask, (96*scale, 80*scale), 44*scale, 255, -1)
    elif kind == "rectangle":
        cv2.rectangle(mask, (48*scale, 36*scale), (144*scale, 124*scale), 255, -1)
    elif kind == "concave":
        coords = np.array([[44, 32], [146, 32], [146, 68],
                           [90, 68], [90, 128], [44, 128]], np.int32)*scale
        cv2.fillPoly(mask, [coords], 255)
    elif kind == "ring":
        cv2.circle(mask, (96*scale, 80*scale), 44*scale, 255, -1)
        cv2.circle(mask, (96*scale, 80*scale), 18*scale, 0, -1)
    else:
        raise AssertionError(kind)
    return mask


def rgba(alpha, rgb=(30, 80, 160)):
    pixels = np.empty((*alpha.shape, 4), np.uint8)
    pixels[..., :3] = rgb
    pixels[..., 3] = alpha
    return pixels


def select(pixels, *, reference_area=None):
    cv2.setRNGSeed(0)
    before = pixels.copy()
    with Image.fromarray(pixels) as image:
        result = object_refine._refine_work(image, POINTS, reference_area=reference_area)
    np.testing.assert_array_equal(pixels, before)
    return result


def composite(pixels):
    with Image.fromarray(pixels) as image, Image.new("RGB", SIZE, "white") as rgb:
        with closing(image.getchannel("A")) as alpha:
            rgb.paste(image, mask=alpha)
        return np.array(rgb)


def assert_silhouette(pixels):
    points, _ = select(pixels)
    expected = np.zeros(pixels.shape[:2], np.uint8)
    contours, _ = cv2.findContours((pixels[..., 3] >= 128).astype(np.uint8),
                                  cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    cv2.drawContours(expected, contours, -1, 1, -1)
    actual = np.zeros_like(expected)
    cv2.fillPoly(actual, [np.rint(np.array(points)*[191, 159]).astype(np.int32)], 1)
    iou = np.count_nonzero(actual & expected) / np.count_nonzero(actual | expected)
    assert iou >= .97, iou


@pytest.mark.parametrize("kind", ["circle", "rectangle", "concave", "ring"])
@pytest.mark.parametrize("edge", ["crisp", "one-pixel", "three-pixel", "lanczos"])
def test_white_opaque_shapes_keep_silhouette_with_boundary_antialias(kind, edge):
    alpha = shape_mask(kind)
    if edge == "lanczos":
        with Image.fromarray(shape_mask(kind, 4)) as high:
            with high.resize(SIZE, Image.Resampling.LANCZOS) as low:
                alpha = np.array(low)
    elif edge != "crisp":
        original = alpha.copy()
        levels = [128] if edge == "one-pixel" else [224, 128, 32]
        for distance, value in enumerate(levels, 1):
            expanded = cv2.dilate(original, np.ones((2*distance+1,)*2, np.uint8))
            alpha[(expanded > 0) & (alpha == 0)] = value
    assert_silhouette(rgba(alpha, (255, 255, 255)))


@pytest.mark.parametrize("kind", ["circle", "rectangle", "concave"])
@pytest.mark.parametrize("strength", [32, 100, 127, 128, 192, 254])
def test_one_opaque_pixel_cannot_switch_translucent_colour_selection(kind, strength):
    alpha = np.where(shape_mask(kind) > 0, strength, 0).astype(np.uint8)
    pixels = rgba(alpha)
    # This point lies inside all three independently constructed shapes. Its
    # white RGB makes 254 -> 255 exactly invisible on the white composite.
    pixels[50, 70, :3] = 255
    pixels[50, 70, 3] = 254
    perturbed = pixels.copy()
    perturbed[50, 70, 3] = 255
    np.testing.assert_array_equal(composite(pixels), composite(perturbed))
    expected = select(composite(pixels))
    assert select(pixels) == expected
    assert select(perturbed) == expected


@pytest.mark.parametrize("kind", ["circle", "rectangle", "concave"])
@pytest.mark.parametrize("strength", [64, 128, 254])
def test_opaque_highlight_does_not_hide_broad_translucent_interior(kind, strength):
    alpha = np.where(shape_mask(kind) > 0, strength, 0).astype(np.uint8)
    pixels = rgba(alpha)
    # A substantial saturated highlight, not just a one-pixel exception.
    pixels[60:72, 70:82, :3] = 255
    pixels[60:72, 70:82, 3] = 255
    assert select(pixels) == select(composite(pixels))


@pytest.mark.parametrize("strength", [100, 128, 254])
def test_thin_translucent_stem_attached_to_opaque_body_uses_colour(strength):
    alpha = np.zeros((160, 192), np.uint8)
    alpha[34:82, 64:128] = 255
    alpha[82:128, 94:99] = strength
    pixels = rgba(alpha)
    assert select(pixels) == select(composite(pixels))


@pytest.mark.parametrize("strength", [128, 254])
def test_white_translucent_interior_does_not_fabricate_a_colour_edge(strength):
    pixels = rgba(np.where(shape_mask("circle") > 0, strength, 0).astype(np.uint8),
                  (255, 255, 255))
    pixels[70:90, 86:106, 3] = 255
    with pytest.raises(WorkerError, match="OBJECT_NOT_FOUND"):
        select(pixels)


@pytest.mark.parametrize("defect_size", [1, 2])
def test_isolated_partial_alpha_does_not_discard_white_opaque_silhouette(defect_size):
    pixels = rgba(shape_mask("circle"), (255, 255, 255))
    pixels[80:80+defect_size, 96:96+defect_size, 3] = 254
    assert_silhouette(pixels)


def test_broad_translucent_collar_uses_original_colour_fallback():
    alpha = shape_mask("rectangle")
    expanded = cv2.dilate(alpha, np.ones((17, 17), np.uint8))
    alpha[(expanded > 0) & (alpha == 0)] = 100
    pixels = rgba(alpha)
    assert select(pixels) == select(composite(pixels))


def test_colour_fallback_preserves_original_reference_area_guard():
    alpha = np.where(shape_mask("circle") > 0, 100, 0).astype(np.uint8)
    alpha[50, 70] = 255
    pixels = rgba(alpha)
    for candidate in (pixels, composite(pixels)):
        with pytest.raises(WorkerError, match="OBJECT_NOT_FOUND"):
            select(candidate, reference_area=100_000_000)


@pytest.mark.parametrize("strength", [128, 254])
@pytest.mark.parametrize("side", [8, 9])
def test_interior_patch_boundary_is_a_full_three_by_three_after_edge_allowance(strength, side):
    # Three pixels next to opaque support on each side are the allowance.
    # An 8x8 patch leaves only 2x2; 9x9 leaves a full 3x3 translucent interior.
    alpha = shape_mask("rectangle")
    alpha[76:76+side, 92:92+side] = strength
    pixels = rgba(alpha, (255, 255, 255))
    if side == 8:
        assert_silhouette(pixels)
    else:
        with pytest.raises(WorkerError, match="OBJECT_NOT_FOUND"):
            select(pixels)


@pytest.mark.parametrize("width", [5, 6])
def test_collar_boundary_is_conservative_about_narrow_translucency(width):
    # A long collar needs 3 pixels beyond the 3-pixel allowance to qualify.
    # These cases explicitly retain the known ambiguity below that scale.
    alpha = shape_mask("rectangle")
    expanded = cv2.dilate(alpha, np.ones((2*width+1,)*2, np.uint8))
    alpha[(expanded > 0) & (alpha == 0)] = 100
    pixels = rgba(alpha, (255, 255, 255))
    if width == 5:
        assert_silhouette(pixels)
    else:
        with pytest.raises(WorkerError, match="OBJECT_NOT_FOUND"):
            select(pixels)
