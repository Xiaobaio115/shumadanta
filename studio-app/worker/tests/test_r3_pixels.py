from copy import deepcopy
from io import BytesIO
from pathlib import Path

import numpy as np
from PIL import Image
import pytest

from conftest import make_task, output_image
from studio_worker.config import Limits
from studio_worker.errors import WorkerError
from studio_worker.imaging import Decoded, mask_weights, render
from studio_worker.masks import BrushMask, image_tiles
from studio_worker.recipe import DEFAULTS
from studio_worker.rendering import execute_task
from studio_worker.storage import file_hash
from r3_oracle import PARAMETERS, background, brush, color_layer, mask_image, pixels, stroke, weight_at


def do_render(source, layers, bg=None, global_params=None):
    r = deepcopy(DEFAULTS)
    r["localAdjustments"] = layers
    r["background"] = background("KEEP") if bg is None else bg
    if global_params is not None:
        r["colorNodes"] = [{"enabled": True, "params": global_params}]
    h, w = source.shape[:2]
    return np.asarray(render(Decoded(Image.fromarray(source), {"width": w, "height": h}), r))


MASK_CASES = [
    brush([]), brush([], True), brush([stroke([[.5, .5]], hardness=1)]),
    brush([stroke([[.5, .5]]*4)]),
    brush([stroke([[0, 0], [1, 1]], radius=.002)]),
    brush([stroke([[0, 1], [1, 0]], radius=.5, hardness=0)]),
    brush([stroke([[0, 0], [1, 1], [0, 1], [1, 0]], hardness=.7)]),
    brush([stroke([[0, .5], [1, .5], [0, .5]], opacity=.3)]),
    brush([stroke(mode="ERASE"), stroke(opacity=.3), stroke(mode="ERASE", opacity=.4), stroke(opacity=.2)]),
    brush([stroke(), stroke(mode="ERASE", radius=.1)], True),
    brush([stroke([[0, 0]], radius=.5), stroke([[1, 1]], radius=.5)]),
    brush([stroke([[.5, 0], [.5, 1]], hardness=1, opacity=0)]),
]


@pytest.mark.parametrize("mask", MASK_CASES)
@pytest.mark.parametrize("size", [(23, 13), (13, 23), (1, 17), (17, 1)])
def test_brush_vs_independent_shortest_polyline_distance(mask, size):
    w, h = size
    actual = mask_weights(mask, w, h, 0, h)
    expected = mask_image(mask, w, h)
    assert np.all(np.isfinite(actual))
    np.testing.assert_allclose(actual, expected, atol=2e-7, rtol=0)
    # Repartitioning must not change weights, including inverted empty masks.
    partial = np.vstack([mask_weights(mask, w, h, y, y+1) for y in range(h)])
    assert np.array_equal(actual, partial)


def test_self_overlap_is_one_stroke_but_distinct_strokes_accumulate():
    s = stroke([[.1, .5], [.9, .5]], radius=.5, hardness=1, opacity=.5)
    retrace = {**s, "points": s["points"]+s["points"][::-1]+s["points"]}
    one = mask_weights(brush([s]), 20, 20, 0, 20)
    assert np.array_equal(one, mask_weights(brush([retrace]), 20, 20, 0, 20))
    two = mask_weights(brush([s, s]), 20, 20, 0, 20)
    assert one[10, 10] == .5 and two[10, 10] == .75
    erased = mask_weights(brush([{**s, "mode": "ERASE"}, s]), 20, 20, 0, 20)
    assert np.array_equal(one, erased)


def test_hard_brush_includes_exact_radius_and_physical_short_side():
    m = brush([stroke([[.5, .5]], radius=.125, hardness=1, opacity=1)])
    # 8 x 4, radius .5 px, center (4, 2); nearest pixel has distance sqrt(.5).
    assert not mask_weights(m, 8, 4, 0, 4).any()
    m = brush([stroke([[.5, .375]], radius=.125, hardness=1, opacity=1)])
    actual = mask_weights(m, 8, 4, 0, 4)
    assert actual[1, 3] == actual[1, 4] == 1  # Exact .5px boundary included.
    assert actual.sum() == 2


def test_roi_and_both_tile_seams_have_no_coordinate_shift(monkeypatch):
    w, h = 4103, 261
    m = brush([stroke([[0, .8], [1, .2]], radius=.03),
               stroke([[.5, 0], [.5, 1]], mode="ERASE", radius=.02)], True)
    compiled = BrushMask(m, w, h)
    actual = np.empty((h, w), np.float32)
    allocated = []
    original_full = np.full
    def record(shape, *args, **kwargs):
        allocated.append(shape)
        return original_full(shape, *args, **kwargs)
    monkeypatch.setattr("studio_worker.masks.np.full", record)
    for left, top, right, bottom in image_tiles(w, h):
        actual[top:bottom, left:right] = compiled.weights(w, h, top, bottom, left, right)
    for x in [0, 2000, 2047, 2048, 2049, 4095, 4096, 4102]:
        for y in [0, 52, 127, 128, 129, 255, 256, 260]:
            assert actual[y, x] == pytest.approx(weight_at(m, w, h, x, y), abs=2e-7)
    assert allocated and max(a*b for a, b in allocated) <= 262144
    assert sum(a*b for a, b in allocated) < w*h  # Narrow strokes stay within their ROI.


@pytest.mark.parametrize("name", list(PARAMETERS))
def test_each_local_color_parameter_vs_scalar_oracle(name):
    source = np.random.default_rng(77).integers(15, 240, (13, 19, 4), dtype=np.uint8)
    layers = [color_layer(**{name: .65 if name != "exposureEv" else 1.3})]
    actual = do_render(source, layers)
    expected = pixels(source, layers)
    assert np.max(np.abs(actual.astype(int)-expected.astype(int))) <= 1
    assert np.array_equal(actual[..., 3], source[..., 3])
    assert np.any(actual[..., :3] != source[..., :3])
    zero = mask_image(layers[0]["mask"], 19, 13) == 0
    assert np.array_equal(actual[zero], source[zero])


@pytest.mark.parametrize("kind", ["RADIAL", "LINEAR", "BRUSH"])
def test_all_seven_params_global_and_mixed_layers_linear_accumulation(kind):
    source = np.random.default_rng(91).integers(10, 245, (17, 21, 4), dtype=np.uint8)
    mask = brush() if kind == "BRUSH" else {"kind": kind, "x1": .1, "y1": .2, "x2": .9,
                                         "y2": .8, "feather": .7, "inverted": True}
    old = {"id": "old", "kind": "LOCAL_EXPOSURE", "version": 1, "enabled": True,
           "exposureEv": .75, "mask": mask}
    p = dict(exposureEv=-.6, temperatureOffset=.3, tint=-.25, contrast=.2,
             highlights=-.3, shadows=.4, saturation=.5)
    layers = [old, color_layer(mask=mask, **p), {**old, "id": "old2", "exposureEv": -.4},
              color_layer(id="last", temperatureOffset=-.2, contrast=-.3)]
    global_params = {**PARAMETERS, "saturation": -.2, "shadows": .15}
    actual = do_render(source, layers, global_params=global_params)
    expected = pixels(source, layers, global_params=global_params)
    assert np.max(np.abs(actual.astype(int)-expected.astype(int))) <= 1
    assert np.any(actual != do_render(source, list(reversed(layers)), global_params=global_params))


@pytest.mark.parametrize("layers", [[], [color_layer()], [color_layer(enabled=False, exposureEv=3)],
                                    [color_layer(mask=brush([]), exposureEv=3)]])
def test_exact_identity_when_no_local_modification(layers):
    source = np.arange(256, dtype=np.uint8).reshape(16, 16)
    source = np.stack((source, source[::-1], source.T, source), axis=-1)
    assert np.array_equal(do_render(source, layers), source)


@pytest.mark.parametrize("mode", ["KEEP", "TRANSPARENT", "SOLID"])
@pytest.mark.parametrize("channels", [3, 4])
@pytest.mark.parametrize("inverted", [False, True])
def test_background_alpha_linear_composition_and_disabled_reference(mode, channels, inverted):
    source = np.random.default_rng(48).integers(0, 256, (13, 19, channels), dtype=np.uint8)
    mask = brush([stroke(), stroke(mode="ERASE", radius=.1)], inverted)
    layers = [color_layer(mask=mask, enabled=False, exposureEv=4)]
    bg = background(mode, color="#137EcB")
    actual = do_render(source, layers, bg)
    expected = pixels(source, layers, bg)
    assert np.max(np.abs(actual.astype(int)-expected.astype(int))) <= 1
    if mode == "TRANSPARENT":
        assert np.array_equal(actual[..., :3], source[..., :3])
    if mode == "KEEP":
        assert np.array_equal(actual, source)
    if mode == "SOLID":
        assert actual.shape[2] == 3


def test_solid_half_white_black_is_linear_188_and_alpha_multiplies():
    source = np.full((4, 4, 4), (255, 255, 255, 128), np.uint8)
    m = brush([], True)
    layers = [color_layer(mask=m)]
    assert np.all(do_render(source, layers, background("SOLID", color="#000000")) == 188)
    layers[0]["mask"] = brush([stroke([[0, .5], [1, .5]], radius=.5, hardness=1, opacity=.5)])
    output = do_render(source, layers, background("TRANSPARENT"))
    assert np.all(output[..., 3] == 64)
    assert np.all(output[..., :3] == 255)


@pytest.mark.parametrize("seed", [21, 72, 93])
@pytest.mark.parametrize("channels", [3, 4])
def test_old_exposure_exact_pixels_against_frozen_pre_r3_source(seed, channels):
    # Snapshot captured before edits; checks legacy byte identity including new tile seams.
    path = Path(__file__).parents[1]/"verification/r3/legacy-imaging.py.txt"
    namespace = {"__name__": "studio_worker.r3_legacy", "__package__": "studio_worker"}
    exec(compile(path.read_text(encoding="utf8"), str(path), "exec"), namespace)
    source = np.random.default_rng(seed).integers(0, 256, (133, 2061, channels), dtype=np.uint8)
    layers = []
    for i, ev in enumerate([.123, -.72, 1.35, -2.1, 0, .25, -.35, .8]):
        layers.append({"id": str(i), "kind": "LOCAL_EXPOSURE", "version": 1, "enabled": i != 5,
                       "exposureEv": ev, "mask": {"kind": "RADIAL" if i%2 else "LINEAR",
                       "x1": .13, "y1": .19, "x2": .87, "y2": .79,
                       "feather": (i%3)*.4, "inverted": bool(i%2)}})
    old = namespace["local_exposure"](Image.fromarray(source), layers, lambda *a: None)
    assert np.array_equal(do_render(source, layers), np.asarray(old))


def orient(source, orientation):
    return {1: lambda: source, 2: lambda: source[:, ::-1], 3: lambda: source[::-1, ::-1],
            4: lambda: source[::-1], 5: lambda: source.transpose(1, 0, 2),
            6: lambda: np.rot90(source, -1), 7: lambda: source.transpose(1, 0, 2)[::-1, ::-1],
            8: lambda: np.rot90(source, 1)}[orientation]()


@pytest.mark.parametrize("orientation", range(1, 9))
@pytest.mark.parametrize("mode", ["TRANSPARENT", "SOLID"])
def test_real_png_exif_then_brush_color_background_crop_rotate_flip(data, limits, orientation, mode):
    source = np.random.default_rng(68).integers(0, 256, (16, 24, 4), dtype=np.uint8)
    task = make_task(data, source, orientation=orientation)
    r = task["job"]["request"]["recipe"]
    r["localAdjustments"] = [color_layer(exposureEv=.7, temperatureOffset=.2, tint=-.15,
        contrast=.1, highlights=-.3, shadows=.25, saturation=-.2)]
    r["background"] = background(mode, color="#7246AB")
    r["framing"].update(crop={"x": .125, "y": .25, "width": .75, "height": .5},
                         rotateQuarterTurns=1, flipX=True, flipY=True)
    normalized = orient(source, orientation)
    expected = pixels(normalized, r["localAdjustments"], r["background"])
    h, w = expected.shape[:2]
    expected = np.rot90(expected[h//4:3*h//4, w//8:7*w//8], -1)[::-1, ::-1]
    original = data/task["input"]["storageKey"]
    before = original.read_bytes()
    result = execute_task(task, data, limits)
    actual = output_image(data, result)
    assert np.max(np.abs(actual.astype(int)-expected.astype(int))) <= 1
    entry = result["outputs"][0]
    path = data/entry["tempKey"]
    assert path.stat().st_size == entry["size"] and file_hash(path) == entry["sha256"]
    with Image.open(path) as image:
        assert image.format == "PNG" and image.info.get("icc_profile")
        assert 274 not in image.getexif()
    assert original.read_bytes() == before and file_hash(original) == task["input"]["sha256"]


def test_real_exif6_jpeg_input_solid_png_output(data, limits):
    source = np.random.default_rng(61).integers(0, 256, (16, 24, 3), dtype=np.uint8)
    task = make_task(data, source, orientation=6, image_format="JPEG")
    original = data/task["input"]["storageKey"]
    before = original.read_bytes()
    with Image.open(original) as image:
        decoded = np.asarray(image).copy()
    r = task["job"]["request"]["recipe"]
    r["localAdjustments"] = [color_layer(exposureEv=.3, contrast=.1, saturation=.4)]
    r["background"] = background("SOLID")
    r["framing"].update(crop={"x": .125, "y": .25, "width": .75, "height": .5},
                         rotateQuarterTurns=1, flipX=True)
    expected = pixels(np.rot90(decoded, -1), r["localAdjustments"], r["background"])
    expected = np.rot90(expected[6:18, 2:14], -1)[:, ::-1]
    actual = output_image(data, execute_task(task, data, limits))
    assert np.max(np.abs(actual.astype(int)-expected.astype(int))) <= 1
    assert original.read_bytes() == before


def test_preview_and_export_share_transparent_png_pixels(data, limits):
    source = np.full((27, 39, 4), (90, 120, 180, 193), np.uint8)
    outputs = []
    for kind in ("PREVIEW", "EXPORT"):
        task = make_task(data, source, kind=kind)
        r = task["job"]["request"]["recipe"]
        r["localAdjustments"] = [color_layer(exposureEv=.4, tint=.2)]
        r["background"] = background("TRANSPARENT")
        result = execute_task(task, data, limits)
        assert result["outputs"][0]["mime"] == "image/png"
        outputs.append(output_image(data, result))
    assert np.array_equal(*outputs)


def test_transparent_png_and_real_jpeg_white_composite(data, limits):
    source = np.full((20, 30, 4), (70, 130, 190, 173), np.uint8)
    task = make_task(data, source, fmt="JPEG")
    r = task["job"]["request"]["recipe"]
    r["localAdjustments"] = [color_layer(exposureEv=.3)]
    r["background"] = background("TRANSPARENT")
    rgba = pixels(source, r["localAdjustments"], r["background"])
    # Existing JPEG policy is rounded 8-bit white matting before JPEG encoding.
    a = rgba[..., 3:4].astype(np.int32)
    white = ((rgba[..., :3].astype(np.int32)*a+255*(255-a)+127)//255).astype(np.uint8)
    buffer = BytesIO()
    Image.fromarray(white).save(buffer, format="JPEG", quality=100, subsampling=0)
    buffer.seek(0)
    expected = np.asarray(Image.open(buffer))
    actual = output_image(data, execute_task(task, data, limits))
    assert actual.shape[2] == 3
    assert np.max(np.abs(actual.astype(int)-expected.astype(int))) <= 2
    assert np.all(actual[0, -1] == 255)


def test_bad_recipe_fails_before_source_read_or_output(data, limits):
    task = make_task(data)
    task["job"]["request"]["recipe"]["localAdjustments"] = [color_layer()]
    task["job"]["request"]["recipe"]["background"] = background("TRANSPARENT", "dangling")
    task["input"]["storageKey"] = "originals/missing.png"
    with pytest.raises(WorkerError, match="INVALID_BACKGROUND"):
        execute_task(task, data, limits)
    assert not (data/"tmp").exists()


def test_new_pipeline_respects_dimension_preflight(data):
    task = make_task(data, np.full((100, 100, 4), 140, np.uint8))
    r = task["job"]["request"]["recipe"]
    r["localAdjustments"] = [color_layer(exposureEv=.3)]
    r["background"] = background("SOLID")
    with pytest.raises(WorkerError, match="IMAGE_TOO_LARGE"):
        execute_task(task, data, Limits(max_pixels=9999))
    assert not (data/"tmp").exists()


def test_all_8192_points_and_eight_active_layers_render_on_bounded_sample():
    source = np.full((3, 5, 4), (57, 113, 172, 183), np.uint8)
    path = [[(i%7)/6, ((i*3)%11)/10] for i in range(256)]
    m = brush([stroke(path, radius=.5, hardness=.3, opacity=.3),
               stroke(path[::-1], mode="ERASE", radius=.4, hardness=.6, opacity=.4),
               stroke(path, radius=.2, hardness=1, opacity=.5),
               stroke(path[::-1], radius=.3, hardness=0, opacity=.2)])
    layers = [color_layer(id=str(i), mask=deepcopy(m), exposureEv=.2*(-1)**i,
                          temperatureOffset=.1, tint=-.1, contrast=.1, highlights=-.1,
                          shadows=.1, saturation=.1) for i in range(8)]
    assert sum(len(s["points"]) for n in layers for s in n["mask"]["strokes"]) == 8192
    bg = background("SOLID", "0")
    actual = do_render(source, layers, bg)
    expected = pixels(source, layers, bg)
    assert np.max(np.abs(actual.astype(int)-expected.astype(int))) <= 1


def test_64_strokes_2048_points_soft_overlaps_against_scalar():
    source = np.full((5, 7, 4), (69, 131, 197, 127), np.uint8)
    path = [[i/31, .2+((i*7)%13)/24] for i in range(32)]
    m = brush([stroke(path if i%2 else path[::-1], mode="ERASE" if i%3 == 0 else "ADD",
                       radius=.3, hardness=(i%5)/4, opacity=.15) for i in range(64)], True)
    actual = mask_weights(m, 7, 5, 0, 5)
    np.testing.assert_allclose(actual, mask_image(m, 7, 5), atol=3e-7, rtol=0)


@pytest.mark.parametrize("seed", range(5))
def test_random_polylines_vs_scalar_in_offset_tiles(seed):
    rng = np.random.default_rng(seed)
    m = brush([stroke(rng.uniform(0, 1, (8, 2)).tolist(), mode="ADD" if i%2 == 0 else "ERASE",
                       radius=float(rng.uniform(.002, .5)), hardness=float(rng.uniform(0, 1)),
                       opacity=float(rng.uniform(0, 1))) for i in range(5)], bool(seed%2))
    w, h = 31, 19
    expected = mask_image(m, w, h)
    for top in range(0, h, 4):
        for left in range(0, w, 6):
            right, bottom = min(w, left+6), min(h, top+4)
            actual = mask_weights(m, w, h, top, bottom, left, right)
            np.testing.assert_allclose(actual, expected[top:bottom, left:right], atol=3e-7, rtol=0)
