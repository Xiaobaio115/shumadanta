from copy import deepcopy
from importlib.machinery import SourceFileLoader
from importlib.util import module_from_spec, spec_from_loader
from io import BytesIO
import json
from pathlib import Path

import numpy as np
from PIL import Image
import pytest

from conftest import make_task, output_image
from studio_worker.imaging import Decoded, render, prepared_mask
from studio_worker.recipe import DEFAULTS, PARAMS
from studio_worker.rendering import execute_task
from studio_worker.storage import file_hash
from r3_oracle import brush, stroke, color_layer, background, mask_image
from r4_oracle import layer, retouch as oracle, pipeline, direct_sum, convolution_sum
import studio_worker.retouch as implementation

EVIDENCE = Path(__file__).resolve().parents[1]/"verification/r4"


def source(h=23, w=31, channels=4, seed=72):
    data = np.random.default_rng(seed).integers(10, 240, (h, w, channels), dtype=np.uint8)
    if channels == 4:
        data[::3, ::4, 3] = 0
        data[1::3, 1::4, 3] = 255
    return data


def draw(data, nodes, bg=None, global_params=None, framing=None):
    r = deepcopy(DEFAULTS)
    r["localAdjustments"] = nodes
    if bg:
        r["background"] = bg
    if global_params:
        r["colorNodes"] = [{"enabled": True, "params": global_params}]
    if framing:
        r["framing"].update(framing)
    h, w = data.shape[:2]
    return np.asarray(render(Decoded(Image.fromarray(data), {"width": w, "height": h}), r))


def geometry(kind="RADIAL", **changes):
    return {"kind": kind, "x1": .1, "y1": .15, "x2": .9, "y2": .85,
            "feather": .4, "inverted": False, **changes}


MASKS = [brush([stroke([[.1, .2], [.9, .7]], radius=.3),
                stroke([[.4, .4], [.7, .5]], mode="ERASE", radius=.12)]),
         geometry(), geometry("LINEAR")]


@pytest.mark.parametrize("mask", MASKS)
@pytest.mark.parametrize("inverted", [False, True])
@pytest.mark.parametrize("channels", [3, 4])
def test_all_masks_invert_vs_float64_direct_oracle(mask, inverted, channels):
    data = source(channels=channels)
    node = layer(mask={**mask, "inverted": inverted})
    actual, expected = draw(data, [node]), oracle(data, node)
    assert np.array_equal(actual, expected)
    assert np.any(actual[..., :3] != data[..., :3])
    zero = mask_image(node["mask"], data.shape[1], data.shape[0]) == 0
    assert np.array_equal(actual[zero], data[zero])
    if channels == 4:
        assert np.array_equal(actual[..., 3], data[..., 3])
        assert np.array_equal(actual[data[..., 3] == 0], data[data[..., 3] == 0])


@pytest.mark.parametrize("amount,detail", [(1, 0), (1, 1), (.35, .65), (.0001, .2)])
def test_strength_detail_and_rounded_radius(amount, detail):
    data = source(53, 57)
    node = layer(amount=amount, radius=.029, detailProtection=detail)
    assert np.array_equal(draw(data, [node]), oracle(data, node))


@pytest.mark.parametrize("size", [(1, 1), (1, 19), (19, 1), (2, 2), (7, 9)])
def test_real_image_edges_truncated_and_degenerate_sizes(size):
    data = source(*size)
    node = layer(amount=1, detailProtection=0)
    assert np.array_equal(draw(data, [node]), oracle(data, node))


@pytest.mark.parametrize("radius,size,expected", [(.001, (1, 17), 1), (.03, (50, 80), 2),
    (.029999, (50, 80), 1), (.001, (1499, 2000), 1), (.001, (1500, 2000), 2),
    (.03, (6000, 4000), 64), (.001, (6000, 4000), 4)])
def test_radius_mapping(radius, size, expected):
    assert implementation.pixel_radius(radius, *size) == expected


@pytest.mark.parametrize("r", [1, 3, 64])
def test_box_sums_against_direct_truncated_windows(r):
    values = np.random.default_rng(5).random((13, 17))
    np.testing.assert_allclose(implementation.box_sum(values, r), direct_sum(values, r), atol=2e-12, rtol=0)


def test_transparent_hidden_rgb_does_not_contaminate_neighbours():
    data = source(39, 45)
    data[8:25, 9:30, 3] = 0
    other = data.copy()
    other[data[..., 3] == 0, :3] = (255, 0, 255)
    node = layer(amount=1, detailProtection=0)
    a, b = draw(data, [node]), draw(other, [node])
    visible = data[..., 3] > 0
    assert np.array_equal(a[visible], b[visible])
    assert np.array_equal(a[~visible], data[~visible])
    assert np.array_equal(b[~visible], other[~visible])
    assert np.array_equal(a, oracle(data, node))
    transparent = data.copy()
    transparent[..., 3] = 0
    assert np.array_equal(draw(transparent, [node]), transparent)


def test_constant_colour_with_variable_alpha_is_identity():
    data = source(21, 29)
    data[..., :3] = (21, 115, 227)
    assert np.array_equal(draw(data, [layer(amount=1)]), data)


NOOPS = [layer(enabled=False), layer(amount=0), layer(mask=brush([])),
         layer(mask=brush([stroke(opacity=0)])),
         layer(mask=brush([stroke(hardness=1, opacity=1), stroke(mode="ERASE", hardness=1, opacity=1)])),
         layer(mask=geometry(x1=0, y1=0, x2=.01, y2=.01, feather=0))]


@pytest.mark.parametrize("noop", NOOPS)
@pytest.mark.parametrize("old_kind", ["LOCAL_EXPOSURE", "LOCAL_COLOR"])
def test_noop_between_old_layers_never_inserts_rounding(monkeypatch, noop, old_kind):
    data = source(17, 23)
    old = [exposure("a", .37), exposure("b", -.31)]
    if old_kind == "LOCAL_COLOR":
        old = [color_layer(id="a", mask=brush([], True), exposureEv=.37),
               color_layer(id="b", mask=brush([], True), tint=.21)]
    expected = draw(data, old)
    if old_kind == "LOCAL_EXPOSURE":
        assert not np.array_equal(expected, draw(draw(data, old[:1]), old[1:]))
    def forbidden(*args, **kwargs):
        pytest.fail("Noop invoked the guided filter")
    monkeypatch.setattr(implementation, "retouch", forbidden)
    assert np.array_equal(draw(data, [old[0], noop, old[1]]), expected)
    assert np.array_equal(draw(data, [noop]), data)


def exposure(id="ev", value=.6):
    return {"id": id, "kind": "LOCAL_EXPOSURE", "version": 1, "enabled": True,
            "exposureEv": value, "mask": brush([], True)}


def test_small_tiles_with_double_halo_match_direct_oracle(monkeypatch):
    data = source(83, 91)
    node = layer(amount=.9, radius=.03, detailProtection=.1)
    monkeypatch.setattr(implementation, "TILE_EDGE", 7)
    assert np.array_equal(draw(data, [node]), oracle(data, node))


def test_maximum_radius_double_halo_vs_independent_convolution(monkeypatch):
    # Force the max kernel on a small fixture to exercise halo clipping on all edges.
    data = source(167, 179)
    node = layer(amount=1, detailProtection=.15)
    monkeypatch.setattr(implementation, "TILE_EDGE", 37)
    monkeypatch.setattr(implementation, "pixel_radius", lambda *args: 64)
    expected = oracle(data, node, sums=convolution_sum, radius_override=64)
    assert np.array_equal(draw(data, [node]), expected)


def test_production_tile_seams_immutable_input_and_reverse_order(monkeypatch):
    data = source(521, 1031)
    node = layer(amount=.8, radius=.03)
    allocations = []
    original_box = implementation.box_sum
    def checked(value, r):
        allocations.append(value.shape)
        assert value.shape[0] <= 768 and value.shape[1] <= 768
        return original_box(value, r)
    monkeypatch.setattr(implementation, "box_sum", checked)
    image = Image.fromarray(data)
    actual = np.asarray(implementation.retouch(image, node["params"], prepared_mask(node["mask"], *image.size)))
    assert np.array_equal(np.asarray(image), data)
    assert allocations
    original_tiles = implementation.tiles
    monkeypatch.setattr(implementation, "tiles", lambda w, h: iter(reversed(list(original_tiles(w, h)))))
    assert np.array_equal(actual, draw(data, [node]))
    monkeypatch.setattr(implementation, "box_sum", original_box)
    monkeypatch.setattr(implementation, "TILE_EDGE", 2048)
    assert np.array_equal(actual, draw(data, [node]))


def test_second_box_dependency_reaches_two_radii():
    data = np.full((51, 53, 3), 110, np.uint8)
    node = layer(amount=1, detailProtection=0, radius=.03)  # r=2, dependency radius=4
    changed = data.copy()
    changed[21:30, 30] = 210  # x=26 pixel sees this only through second box.
    a, b = draw(data, [node]), draw(changed, [node])
    assert np.any(a[25, 26] != b[25, 26])
    assert np.array_equal(b, oracle(changed, node))


def test_edge_protection_preserves_step_while_smoothing_texture():
    rng = np.random.default_rng(13)
    base = np.full((96, 96, 3), 92, np.int16)
    base[:, 48:] = 194
    data = np.clip(base+rng.integers(-9, 10, base.shape), 0, 255).astype(np.uint8)
    smooth = draw(data, [layer(amount=1, detailProtection=0)])
    protected = draw(data, [layer(amount=1, detailProtection=1)])
    assert smooth[8:-8, 8:40].std() < data[8:-8, 8:40].std()*.65
    assert protected[8:-8, 8:40].std() > smooth[8:-8, 8:40].std()
    step_before = data[:, 48].mean()-data[:, 47].mean()
    step_after = smooth[:, 48].mean()-smooth[:, 47].mean()
    assert step_after > step_before*.6


@pytest.mark.parametrize("permutation", [(0, 1, 2, 3), (1, 0, 2, 3), (3, 2, 1, 0)])
def test_global_ordered_local_and_background_against_independent_pipeline(permutation):
    data = source(25, 31)
    all_nodes = [exposure(), layer(id="soft", mask=MASKS[0]),
                 color_layer(id="color", exposureEv=-.2, tint=.1),
                 layer(id="detail", mask=MASKS[2], detailProtection=.9)]
    nodes = [all_nodes[i] for i in permutation]
    params = {**PARAMS, "temperatureOffset": .13, "contrast": .2}
    bg = background("SOLID", "soft")
    actual, expected = draw(data, nodes, bg, params), pipeline(data, nodes, bg, params)
    assert np.max(np.abs(actual.astype(int)-expected.astype(int))) <= 1
    assert not np.array_equal(draw(data, nodes), draw(data, list(reversed(nodes))))


@pytest.mark.parametrize("mode", ["TRANSPARENT", "SOLID"])
@pytest.mark.parametrize("enabled", [True, False])
def test_background_references_retouch_mask_independently_of_enabled(mode, enabled):
    data = source()
    node = layer(mask=MASKS[0], enabled=enabled)
    bg = background(mode, node["id"])
    actual, expected = draw(data, [node], bg), pipeline(data, [node], bg)
    assert np.max(np.abs(actual.astype(int)-expected.astype(int))) <= 1


@pytest.mark.parametrize("channels", [3, 4])
@pytest.mark.parametrize("seed", [3, 17, 89])
def test_r3_mixed_pipeline_byte_compatibility(channels, seed):
    name = "studio_worker.r3_snapshot"
    loader = SourceFileLoader(name, str(EVIDENCE/"r3-imaging.py.txt"))
    module = module_from_spec(spec_from_loader(name, loader))
    # dataclasses needs the module available for resolving annotations.
    import sys
    sys.modules[name] = module
    loader.exec_module(module)
    data = source(29, 37, channels, seed)
    r = deepcopy(DEFAULTS)
    r["localAdjustments"] = [exposure(), color_layer(tint=.23, contrast=.17), exposure("end", -.4)]
    r["background"] = background("SOLID", "r3")
    r["colorNodes"] = [{"enabled": True, "params": {**PARAMS, "saturation": .16}}]
    r["framing"].update(crop={"x": .1, "y": .2, "width": .7, "height": .6}, rotateQuarterTurns=1, flipX=True)
    decoded = Decoded(Image.fromarray(data), {"width": 37, "height": 29})
    assert np.array_equal(np.asarray(render(decoded, r)), np.asarray(module.render(decoded, r)))


def keep_artifact(data, task, result, label):
    artifact = result["outputs"][0]
    path = data/artifact["tempKey"]
    assert file_hash(path) == artifact["sha256"] and path.stat().st_size == artifact["size"]
    assert file_hash(data/task["input"]["storageKey"]) == task["input"]["sha256"]
    with Image.open(path) as image:
        assert image.info.get("icc_profile") and 274 not in image.getexif()
    directory = EVIDENCE/"artifacts"
    directory.mkdir(exist_ok=True)
    out = directory/(label+path.suffix)
    out.write_bytes(path.read_bytes())
    (directory/(label+".json")).write_text(json.dumps({"source": task["input"], "output": artifact,
        "retainedOutput": out.name, "recipe": task["job"]["request"]["recipe"]}, indent=2), encoding="utf8")


@pytest.mark.parametrize("orientation", [1, 2, 3, 4, 5, 6, 7, 8])
def test_real_png_exif_framing_after_retouch(data, limits, orientation):
    original = source(28, 36)
    task = make_task(data, original, orientation=orientation)
    recipe = task["job"]["request"]["recipe"]
    node = layer(mask=MASKS[0])
    recipe["localAdjustments"] = [node]
    recipe["background"] = background("TRANSPARENT", node["id"])
    recipe["framing"].update(crop={"x": .25, "y": .25, "width": .5, "height": .5},
                             rotateQuarterTurns=1, flipX=True, flipY=True)
    normalized = {1: lambda a: a, 2: lambda a: a[:, ::-1], 3: lambda a: a[::-1, ::-1],
        4: lambda a: a[::-1], 5: lambda a: a.transpose(1, 0, 2), 6: lambda a: np.rot90(a, -1),
        7: lambda a: a.transpose(1, 0, 2)[::-1, ::-1], 8: lambda a: np.rot90(a, 1)}[orientation](original)
    expected = pipeline(normalized, [node], recipe["background"])
    h, w = normalized.shape[:2]
    expected = np.rot90(expected[h//4:3*h//4, w//4:3*w//4], -1)[::-1, ::-1]
    result = execute_task(task, data, limits)
    assert np.max(np.abs(output_image(data, result).astype(int)-expected.astype(int))) <= 1
    keep_artifact(data, task, result, f"png-exif-{orientation}")


def test_real_jpeg_input_and_white_matte_export(data, limits):
    task = make_task(data, source(31, 41, 3), fmt="JPEG", orientation=6, image_format="JPEG")
    with Image.open(data/task["input"]["storageKey"]) as image:
        decoded = np.rot90(np.asarray(image), -1)
    node = layer(mask=MASKS[0])
    recipe = task["job"]["request"]["recipe"]
    recipe["localAdjustments"] = [node]
    recipe["background"] = background("TRANSPARENT", node["id"])
    rgba = pipeline(decoded, [node], recipe["background"])
    alpha = rgba[..., 3:4].astype(np.int32)
    white = ((rgba[..., :3].astype(np.int32)*alpha+255*(255-alpha)+127)//255).astype(np.uint8)
    buf = BytesIO()
    Image.fromarray(white).save(buf, format="JPEG", quality=100, subsampling=0)
    buf.seek(0)
    expected = np.asarray(Image.open(buf))
    result = execute_task(task, data, limits)
    assert np.max(np.abs(output_image(data, result).astype(int)-expected.astype(int))) <= 3
    keep_artifact(data, task, result, "jpeg-white-matte")


def test_preview_is_full_resolution_retouch_then_same_resize(data, limits):
    pixels = source(89, 131)
    tasks = [make_task(data, pixels, kind=kind) for kind in ("PREVIEW", "EXPORT")]
    images = []
    for task in tasks:
        task["job"]["request"]["recipe"]["localAdjustments"] = [layer(radius=.03)]
        task["job"]["request"]["maxEdge"] = 64
        result = execute_task(task, data, limits)
        images.append(output_image(data, result))
        keep_artifact(data, task, result, task["job"]["type"].lower())
    expected = Image.fromarray(images[1])
    expected.thumbnail((64, 64), Image.Resampling.LANCZOS)
    assert np.array_equal(images[0], np.asarray(expected))
    assert np.array_equal(images[1], oracle(pixels, layer(radius=.03)))
