from copy import deepcopy
from importlib.machinery import SourceFileLoader
from importlib.util import module_from_spec, spec_from_loader
from io import BytesIO
import json
from pathlib import Path
import time

import numpy as np
from PIL import Image, ImageOps
import pytest

from conftest import make_task, output_image
from studio_worker.config import Settings
from studio_worker.imaging import Decoded, render, decode_image
from studio_worker.process import ChildProcess
from studio_worker.recipe import DEFAULTS, PARAMS
from studio_worker.rendering import execute_task
from studio_worker.storage import file_hash
import studio_worker.geometry as implementation
from r5_oracle import point, reshape, sample_at
from r4_oracle import layer, pipeline
from r3_oracle import brush, stroke, color_layer, background

EVIDENCE = Path(__file__).resolve().parents[1]/"verification/r5"


def source(h=31, w=43, channels=4, seed=73):
    data = np.random.default_rng(seed).integers(0, 256, (h, w, channels), dtype=np.uint8)
    if channels == 4:
        data[::3, ::2, 3] = 0
        data[1::3, 1::2, 3] = 255
    return data


def draw(data, points, nodes=None, bg=None, framing=None, params=None):
    r = deepcopy(DEFAULTS)
    r["geometry"]["manualControlPoints"] = points
    r["localAdjustments"] = nodes or []
    if bg:
        r["background"] = bg
    if framing:
        r["framing"] = framing
    if params:
        r["colorNodes"] = [{"enabled": True, "params": params}]
    h, w = data.shape[:2]
    return np.asarray(render(Decoded(Image.fromarray(data), {"width": w, "height": h}), r))


@pytest.mark.parametrize("channels", [3, 4])
@pytest.mark.parametrize("p", [point(), point(x=0, y=0, dx=-.08, dy=-.04),
    point(x=1, y=1, dx=.07, dy=.1), point(dx=.15, dy=0, radius=.5, strength=1),
    point(dx=0, dy=-.01, radius=.02), point(x=.26, y=.71, strength=.001)])
def test_scalar_float64_reference(channels, p):
    data = source(channels=channels)
    np.testing.assert_array_equal(draw(data, [p]), reshape(data, [p]))


@pytest.mark.parametrize("size", [(1, 1), (1, 19), (19, 1), (2, 2), (3, 7)])
@pytest.mark.parametrize("channels", [3, 4])
def test_degenerate_sizes(size, channels):
    data = source(*size, channels=channels)
    points = [point(x=0, y=0, radius=.5), point(id="b", x=1, y=1, radius=.5, dx=-.1)]
    np.testing.assert_array_equal(draw(data, points), reshape(data, points))


@pytest.mark.parametrize("p", [point(enabled=False), point(strength=0), point(dx=0, dy=0),
    point(strength=1e-300), point(x=0, y=0, radius=.02, dx=.01, dy=0)])
def test_exact_noops_hidden_rgb(p):
    data = source(10, 10)
    data[..., 3] = 0
    np.testing.assert_array_equal(draw(data, [p]), data)


def test_zero_weight_boundary_and_clamped_unchanged_hidden_rgb():
    data = source(20, 20)
    data[..., 3] = 0
    p = point(x=8/19, y=10/19, dx=.1, dy=0, radius=.5, strength=1)
    actual = draw(data, [p])
    np.testing.assert_array_equal(actual, reshape(data, [p]))
    np.testing.assert_array_equal(actual[10, 0], data[10, 0])  # u == 1
    p = point(x=0, y=0, dx=.1, dy=.1, radius=.5, strength=1)
    actual = draw(data, [p])
    np.testing.assert_array_equal(actual[0, 0], data[0, 0])  # Q clamped exactly to P
    np.testing.assert_array_equal(actual, reshape(data, [p]))


def test_premultiplied_hidden_rgb_never_bleeds_and_quantized_alpha_zero():
    data = source(40, 40)
    data[..., 3] = 0
    data[20, 17] = [250, 80, 20, 1]
    other = data.copy()
    other[other[..., 3] == 0, :3] = [255, 0, 255]
    p = point(x=.45, y=.5, dx=.08, dy=.01, radius=.5, strength=1)
    actual, second = draw(data, [p]), draw(other, [p])
    np.testing.assert_array_equal(actual, reshape(data, [p]))
    affected = np.any(actual != data, axis=2)
    assert affected.any()
    np.testing.assert_array_equal(actual[affected], second[affected])
    assert np.count_nonzero(affected & (actual[..., 3] == 0)) > 0
    assert np.all(actual[affected & (actual[..., 3] == 0), :3] == 0)
    # Q exactly (17.5,20): interpolated alpha=0.5/255 must rint to zero.
    tie = point(x=17.5/39, y=20/39, dx=.0125, dy=0, radius=.5, strength=1)
    np.testing.assert_array_equal(draw(data, [tie])[20, 18], [0, 0, 0, 0])


@pytest.mark.parametrize("x,y,dx,dy", [(0, .5, .1, 0), (1, .5, -.1, 0),
    (.5, 0, 0, .1), (.5, 1, 0, -.1)])
def test_edge_clamp_does_not_wrap(x, y, dx, dy):
    data = source(32, 36, channels=3)
    data[:, 0] = (255, 0, 0)
    data[:, -1] = (0, 255, 0)
    p = point(x=x, y=y, dx=dx, dy=dy, radius=.5, strength=1)
    np.testing.assert_array_equal(draw(data, [p]), reshape(data, [p]))


def test_linear_light_midpoint_and_target_center():
    data = np.zeros((20, 20, 3), np.uint8)
    data[:, 9:] = 255
    p = point(x=8.5/19, y=10/19, dx=.025, dy=0, radius=.5, strength=1)
    result = draw(data, [p])
    np.testing.assert_array_equal(result[10, 9], [188, 188, 188])
    np.testing.assert_array_equal(result, reshape(data, [p]))


@pytest.mark.parametrize("channels", [3, 4])
def test_order_and_sixteen_immutable_inputs(channels):
    data = source(channels=channels)
    points = [point(id=str(i), x=.4+(i%3)*.08, dx=.1 if i%2 else -.1,
                    dy=.04, radius=.4, strength=.8) for i in range(16)]
    actual = draw(data, points)
    np.testing.assert_array_equal(actual, reshape(data, points))
    assert np.any(actual != draw(data, list(reversed(points))))
    np.testing.assert_array_equal(data, source(channels=channels))


@pytest.mark.parametrize("channels", [3, 4])
def test_real_tile_seams_bounded_samples_and_tile_independence(channels, monkeypatch):
    data = source(555, 561, channels=channels)
    p = point(radius=.5, dx=.14, dy=-.03, strength=1)
    seen = []
    original = implementation._sample
    def measured(image, qx, qy):
        seen.append(len(qx))
        return original(image, qx, qy)
    monkeypatch.setattr(implementation, "_sample", measured)
    actual = draw(data, [p])
    assert len(seen) > 4 and max(seen) <= 256**2
    monkeypatch.setattr(implementation, "TILE_SIZE", 31)
    np.testing.assert_array_equal(actual, draw(data, [p]))
    # Independently inspect both sides of the production tile seams and interior.
    s = min(data.shape[:2])
    left = max(0, int(np.floor(p['x']*(data.shape[1]-1)+p['dx']*s-p['radius']*s)))
    top = max(0, int(np.floor(p['y']*(data.shape[0]-1)+p['dy']*s-p['radius']*s)))
    xs = [0, 100, left+255, left+256, left+257, data.shape[1]-1]
    ys = [0, 100, top+255, top+256, top+257, data.shape[0]-1]
    for y in range(data.shape[0]):
        for x in xs:
            if x < data.shape[1]:
                np.testing.assert_array_equal(actual[y, x], sample_at(data, p, x, y))
    for y in ys:
        if y < data.shape[0]:
            for x in range(data.shape[1]):
                np.testing.assert_array_equal(actual[y, x], sample_at(data, p, x, y))


@pytest.mark.parametrize("mode", ["KEEP", "SOLID", "TRANSPARENT"])
def test_global_local_retouch_background_geometry_then_framing(mode):
    data = source(27, 33)
    nodes = [color_layer(exposureEv=.2), layer(mask=brush([stroke([[.2,.3],[.8,.7]], radius=.3)]))]
    bg = background(mode, id=nodes[1]["id"]) if mode != "KEEP" else background("KEEP")
    params = {**PARAMS, "exposureEv": .1, "temperatureOffset": .04}
    points = [point(radius=.5), point(id="second", x=.4, dx=-.05)]
    framing = {"crop": {"x": 0, "y": 0, "width": 1, "height": 1},
               "rotateQuarterTurns": 1, "flipX": True, "flipY": True}
    before = pipeline(data, nodes, bg, params)
    expected = np.flip(np.flip(np.rot90(reshape(before, points), -1), 1), 0)
    actual = draw(data, points, nodes, bg, framing, params)
    # Existing float32 background quantization differs from the old float64
    # oracle by one alpha byte at four pixels. Near transparent edges this
    # becomes up to three RGB bytes after unpremultiplication; keep an exact
    # geometry check from the identical stage input below.
    assert np.max(np.abs(actual.astype(int)-expected.astype(int))) <= (3 if mode == "TRANSPARENT" else 1)
    pre = draw(data, [], nodes, bg, params=params)
    assert np.max(np.abs(pre.astype(int)-before.astype(int))) <= 1
    same_input = np.flip(np.flip(np.rot90(reshape(pre, points), -1), 1), 0)
    np.testing.assert_array_equal(actual, same_input)
    # Exact stage-order check, including actual crop convention.
    pre = draw(data, [], nodes, bg, params=params)
    framing["crop"] = {"x": .1, "y": .1, "width": .8, "height": .8}
    warped = reshape(pre, points)[2:25, 3:30]
    expected = np.flip(np.flip(np.rot90(warped, -1), 1), 0)
    np.testing.assert_array_equal(draw(data, points, nodes, bg, framing, params), expected)


@pytest.mark.parametrize("channels", [3, 4])
@pytest.mark.parametrize("seed", [1, 7, 28])
def test_noop_pixel_compatibility_with_saved_r4(channels, seed):
    path = EVIDENCE/"r4-imaging.py.txt"
    loader = SourceFileLoader("studio_worker.r4_imaging", str(path))
    old = module_from_spec(spec_from_loader(loader.name, loader))
    import sys
    sys.modules[loader.name] = old
    loader.exec_module(old)
    data = source(channels=channels, seed=seed)
    r = deepcopy(DEFAULTS)
    r["localAdjustments"] = [color_layer(exposureEv=.3), layer()]
    decoded = Decoded(Image.fromarray(data), {"width": data.shape[1], "height": data.shape[0]})
    before = np.asarray(old.render(decoded, r))
    for points in ([], [point(enabled=False)], [point(strength=0)], [point(dx=0, dy=0)]):
        r["geometry"]["manualControlPoints"] = points
        np.testing.assert_array_equal(np.asarray(render(decoded, r)), before)


def save_evidence(name, data, result):
    folder = EVIDENCE/"artifacts"
    folder.mkdir(exist_ok=True)
    artifact = result["outputs"][0]
    path = data/artifact["tempKey"]
    (folder/(name+path.suffix)).write_bytes(path.read_bytes())
    (folder/(name+".json")).write_text(json.dumps(result, indent=2), encoding="utf8")


@pytest.mark.parametrize("orientation", range(1, 9))
def test_actual_png_orientation_geometry_and_crop(data, limits, orientation):
    pixels = source(28, 39)
    task = make_task(data, pixels, orientation=orientation)
    r = task["job"]["request"]["recipe"]
    r["geometry"]["manualControlPoints"] = [point(radius=.5)]
    r["framing"].update(rotateQuarterTurns=1, flipX=True, flipY=True)
    decoded = decode_image(data/task["input"]["storageKey"], limits)
    expected = np.flip(np.flip(np.rot90(reshape(np.asarray(decoded.image), [point(radius=.5)]), -1), 1), 0)
    result = execute_task(task, data, limits)
    np.testing.assert_array_equal(output_image(data, result), expected)
    assert file_hash(data/task["input"]["storageKey"]) == task["input"]["sha256"]
    with Image.open(data/result["outputs"][0]["tempKey"]) as output:
        assert output.info.get("icc_profile") and 274 not in output.getexif()
    if orientation == 6:
        save_evidence("png-exif6", data, result)


@pytest.mark.parametrize("input_format,channels", [("PNG", 4), ("JPEG", 3)])
@pytest.mark.parametrize("output_format", ["PNG", "JPEG"])
def test_actual_png_jpeg_input_output_and_white_matte(data, limits, input_format, channels, output_format):
    task = make_task(data, source(35, 41, channels=channels), image_format=input_format, fmt=output_format)
    task["job"]["request"]["recipe"]["geometry"]["manualControlPoints"] = [point()]
    decoded = decode_image(data/task["input"]["storageKey"], limits)
    expected = Image.fromarray(reshape(np.asarray(decoded.image), [point()]))
    if output_format == "JPEG":
        if channels == 4:
            matte = Image.new("RGB", expected.size, "white")
            matte.paste(expected, mask=expected.getchannel("A"))
            expected = matte
        buf = BytesIO()
        expected.save(buf, format="JPEG", quality=100, subsampling=0)
        buf.seek(0)
        expected = Image.open(buf)
    result = execute_task(task, data, limits)
    np.testing.assert_array_equal(output_image(data, result), np.asarray(expected))
    save_evidence(input_format.lower()+"-to-"+output_format.lower(), data, result)


@pytest.mark.parametrize("channels", [3, 4])
def test_actual_preview_after_full_resolution_warp(data, limits, channels):
    pixels = source(130, 179, channels=channels)
    task = make_task(data, pixels, kind="PREVIEW")
    task["job"]["request"]["maxEdge"] = 64
    task["job"]["request"]["recipe"]["geometry"]["manualControlPoints"] = [point()]
    expected = Image.fromarray(reshape(pixels, [point()]))
    expected.thumbnail((64, 64), Image.Resampling.LANCZOS)
    if channels == 3:
        buf = BytesIO()
        expected.save(buf, format="JPEG", quality=95, subsampling=0)
        buf.seek(0)
        expected = Image.open(buf)
    result = execute_task(task, data, limits)
    np.testing.assert_array_equal(output_image(data, result), np.asarray(expected))
    save_evidence("preview-"+str(channels), data, result)


@pytest.mark.parametrize("kind,fmt,channels", [("EXPORT", "PNG", 4), ("EXPORT", "JPEG", 3), ("PREVIEW", "PNG", 4)])
def test_production_child_process_route(data, limits, kind, fmt, channels):
    task = make_task(data, source(80, 92, channels=channels), kind=kind, fmt=fmt)
    task["job"]["request"]["recipe"]["geometry"]["manualControlPoints"] = [point()]
    task["job"]["request"]["maxEdge"] = 64
    settings = Settings(data, "http://127.0.0.1:1", "", "r5-test", limits)
    child = ChildProcess(task, settings, time.monotonic()+20)
    events = []
    try:
        child.process.wait(timeout=20)
        child.reader.join(timeout=2)
        events.extend(child.drain())
        assert not child.failure and child.process.returncode == 0
        assert not [e for e in events if e.get("event") == "error"]
        result = next(e for e in events if e.get("event") == "result")
        assert any(e.get("stage") == "GEOMETRY" for e in events)
        actual = output_image(data, result)
        assert actual.shape[:2] == ((56, 64) if kind == "PREVIEW" else (80, 92))
        assert file_hash(data/result["outputs"][0]["tempKey"]) == result["outputs"][0]["sha256"]
    finally:
        child.close()
