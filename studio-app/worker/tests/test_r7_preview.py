"""R7 preview transport, pre-render sizing and pixel/precision regressions."""
from copy import deepcopy
import time
import uuid
from types import SimpleNamespace

import numpy as np
from PIL import Image
import pytest

from conftest import make_task, output_image
import studio_worker.creative as creative
import studio_worker.imaging as imaging
import studio_worker.rendering as rendering
from studio_worker.config import Limits, Settings
from studio_worker.errors import WorkerError
from studio_worker.process import ChildProcess
from studio_worker.recipe import validate_recipe
from studio_worker.storage import Storage, file_hash

QUALITY_METRICS = {"requestedPreviewQuality", "effectivePreviewQuality", "workingWidth",
                   "workingHeight", "sourceWidth", "sourceHeight"}


def fresh(task):
    task = deepcopy(task)
    task["attemptId"] = str(uuid.uuid4())
    task["outputPrefix"] = f"tmp/{task['job']['id']}/{task['attemptId']}/"
    return task


def pixels(width=384, height=256, channels=4):
    a = np.random.default_rng(707).integers(0, 256, (height, width, channels), dtype=np.uint8)
    if channels == 4:
        a[:height//4, :, 3] = 0
        a[height//2:, :, 3] = 255
    return a


def configure(task, quality="FAST", edge=128):
    task["job"]["request"].update(previewQuality=quality, maxEdge=edge)
    return task


def mixed(task):
    recipe = task["job"]["request"]["recipe"]
    recipe["colorNodes"][0]["params"].update(exposureEv=.25, saturation=.2)
    recipe["localAdjustments"] = [dict(id="local", kind="LOCAL_TINT", version=1,
        enabled=True, mask=dict(kind="RADIAL", x1=.1, y1=.1, x2=.9, y2=.9,
        feather=.2, inverted=False), params=dict(amount=.3, color="#CC5533", preserveLuminance=True))]
    recipe["background"] = dict(mode="TRANSPARENT", foregroundMaskId="local", backgroundBlobId=None)
    recipe["geometry"]["manualControlPoints"] = [dict(id="warp", kind="TRANSLATE", version=1,
        enabled=True, x=.5, y=.5, dx=.04, dy=-.03, radius=.2, strength=.4)]
    recipe["detail"].update(denoise=.4, clarity=.6)
    recipe["framing"].update(crop=dict(x=.1, y=.2, width=.8, height=.6), rotateQuarterTurns=1, flipX=True)
    recipe["overlays"] = [dict(id="star", kind="STICKER", version=1, enabled=True,
        shape="STAR", x=.7, y=.3, size=.3, rotation=23, opacity=.8, color="#FFCC88")]
    return task


def observe(monkeypatch):
    seen = {}
    decode, render = rendering.decode_image, rendering.render
    def wrapped_decode(*args):
        decoded = decode(*args)
        decoded.metadata["testNested"] = {"unchanged": [1, 2]}
        seen.update(source=decoded, before=deepcopy(decoded.metadata),
                    sourcePixels=np.array(decoded.image, copy=True))
        return decoded
    def wrapped_render(decoded, *args):
        seen.update(working=decoded, workingPixels=np.array(decoded.image, copy=True))
        return render(decoded, *args)
    monkeypatch.setattr(rendering, "decode_image", wrapped_decode)
    monkeypatch.setattr(rendering, "render", wrapped_render)
    return seen


@pytest.mark.parametrize("quality", [None, True, False, 0, 1, 1.0, [], ["FAST"], {},
    {"quality": "FAST"}, "", "fast", "exact", " FAST", "FAST ", "DRAFT"])
def test_invalid_quality_is_validation_error_before_input_decode(data, limits, monkeypatch, quality):
    task = configure(make_task(data, kind="PREVIEW"), quality)
    def forbidden(*args):
        pytest.fail("invalid quality reached input/decode")
    monkeypatch.setattr(rendering, "decode_image", forbidden)
    monkeypatch.setattr(Storage, "verify_input", forbidden)
    with pytest.raises(WorkerError, match="^INVALID_PREVIEW_QUALITY$"):
        rendering.execute_task(task, data, limits)
    assert not (data / "tmp").exists()


@pytest.mark.parametrize("quality", ["EXACT", "FAST"])
@pytest.mark.parametrize("edge", [None, True, 63, 1601, 64.0, "64", [], {}])
def test_preview_edge_validation_remains_strict(data, limits, monkeypatch, quality, edge):
    task = configure(make_task(data, kind="PREVIEW"), quality, edge)
    monkeypatch.setattr(rendering, "decode_image", lambda *args: pytest.fail("decoded invalid edge"))
    with pytest.raises(WorkerError, match="^INVALID_PREVIEW_SIZE$"):
        rendering.execute_task(task, data, limits)


@pytest.mark.parametrize("fmt", ["PNG", "JPEG"])
@pytest.mark.parametrize("orientation", [1, 6])
@pytest.mark.parametrize("edge", [64, 150, 1600])
def test_fast_normalizes_then_copies_and_reduces_before_render(data, limits, monkeypatch, fmt, orientation, edge):
    task = configure(make_task(data, pixels(channels=4 if fmt == "PNG" else 3),
        kind="PREVIEW", image_format=fmt, orientation=orientation), edge=edge)
    source_path = data / task["input"]["storageKey"]
    # Exercise embedded ICC normalization, including alpha and orientation.
    with Image.open(source_path) as image:
        image.load()
        image.save(source_path, format=fmt, icc_profile=imaging.SRGB_PROFILE, exif=image.getexif())
    task["input"].update(sha256=file_hash(source_path), size=source_path.stat().st_size)
    task["job"]["request"]["recipe"]["source"]["originalSha256"] = task["input"]["sha256"]
    unchanged = (source_path.read_bytes(), source_path.stat().st_mtime_ns, deepcopy(task))
    seen = observe(monkeypatch)
    result = rendering.execute_task(task, data, limits)
    source, working = seen["source"], seen["working"]
    sw, sh = (384, 256) if orientation == 1 else (256, 384)
    expected = source.image.copy()
    expected.thumbnail((edge, edge), Image.Resampling.LANCZOS)
    assert working is not source and working.image is not source.image
    assert working.metadata is not source.metadata
    assert working.metadata["testNested"] is not source.metadata["testNested"]
    assert working.metadata["colorPolicy"] == "embedded-icc-to-srgb"
    assert source.metadata == seen["before"] and source.image.size == (sw, sh)
    np.testing.assert_array_equal(source.image, seen["sourcePixels"])
    np.testing.assert_array_equal(seen["workingPixels"], expected)
    assert working.image.size == expected.size
    assert (working.metadata["width"], working.metadata["height"]) == expected.size
    assert {k: result["metrics"][k] for k in QUALITY_METRICS} == dict(
        requestedPreviewQuality="FAST", effectivePreviewQuality="FAST", sourceWidth=sw, sourceHeight=sh,
        workingWidth=expected.width, workingHeight=expected.height)
    assert (source_path.read_bytes(), source_path.stat().st_mtime_ns, task) == unchanged


@pytest.mark.parametrize("channels", [3, 4])
@pytest.mark.parametrize("quality", [None, "EXACT"])
def test_default_and_explicit_exact_match_legacy_full_render_then_resize(data, limits, monkeypatch, channels, quality):
    task = mixed(configure(make_task(data, pixels(channels=channels), kind="PREVIEW"), edge=64))
    if quality is None:
        task["job"]["request"].pop("previewQuality")
    else:
        task["job"]["request"]["previewQuality"] = quality
    decoded = imaging.decode_image(data/task["input"]["storageKey"], limits)
    recipe = validate_recipe(task["job"]["request"]["recipe"], task["job"]["photoId"], task["input"]["sha256"])
    expected = imaging.render(decoded, recipe)
    expected.thumbnail((64, 64), Image.Resampling.LANCZOS)
    reference = rendering.encode(Storage(data), fresh(task)["outputPrefix"], "PREVIEW", expected,
        "PNG" if expected.mode == "RGBA" else "JPEG")
    seen = observe(monkeypatch)
    result = rendering.execute_task(task, data, limits)
    assert seen["working"] is seen["source"]
    assert (data/result["outputs"][0]["tempKey"]).read_bytes() == (data/reference["tempKey"]).read_bytes()
    assert {k: result["metrics"][k] for k in QUALITY_METRICS} == dict(
        requestedPreviewQuality="EXACT", effectivePreviewQuality="EXACT", workingWidth=384,
        workingHeight=256, sourceWidth=384, sourceHeight=256)


@pytest.mark.parametrize("quality", ["EXACT", "FAST"])
def test_default_edge_and_upper_boundary(data, limits, quality):
    task = configure(make_task(data, np.full((160, 1700, 3), 100, np.uint8), kind="PREVIEW"), quality)
    task["job"]["request"].pop("maxEdge")
    result = rendering.execute_task(task, data, limits)
    assert result["outputs"][0]["width"] == 1600
    assert result["metrics"]["workingWidth"] == (1600 if quality == "FAST" else 1700)


@pytest.mark.parametrize("channels", [3, 4])
def test_small_fast_is_pixel_identical_to_exact_including_hidden_rgb(data, limits, channels):
    task = configure(make_task(data, pixels(61, 39, channels), kind="PREVIEW"), edge=64)
    fast = rendering.execute_task(task, data, limits)
    exact_task = configure(fresh(task), "EXACT", 64)
    exact = rendering.execute_task(exact_task, data, limits)
    assert (data/fast["outputs"][0]["tempKey"]).read_bytes() == (data/exact["outputs"][0]["tempKey"]).read_bytes()
    if channels == 4:
        np.testing.assert_array_equal(output_image(data, fast), pixels(61, 39, channels))


@pytest.mark.parametrize("detail", [False, True])
def test_reduction_preserves_alpha_coverage_and_hidden_rgb_cannot_bleed(data, limits, detail):
    a = np.full((200, 400, 4), [80, 120, 160, 255], np.uint8)
    a[:, :200, 3] = 0
    a[:, :200, :3] = [255, 0, 0]
    b = a.copy()
    b[:, :200, :3] = [0, 255, 0]
    results = []
    for source in (a, b):
        task = configure(make_task(data, source, kind="PREVIEW"), edge=100)
        if detail:
            task["job"]["request"]["recipe"]["detail"].update(denoise=.5, clarity=.6)
        results.append(output_image(data, rendering.execute_task(task, data, limits)))
    # Independent single-channel alpha resampling; edits must not change alpha.
    alpha = Image.fromarray(a[..., 3])
    # RGBA resizes in premultiplied mode without the L-thumbnail reduce optimization.
    alpha = alpha.resize((100, 50), Image.Resampling.LANCZOS)
    np.testing.assert_array_equal(results[0][..., 3], alpha)
    np.testing.assert_array_equal(results[0], results[1])
    assert np.any((results[0][..., 3] > 0) & (results[0][..., 3] < 255))
    # No red/green fringe on the first sufficiently covered pixels.
    visible = results[0][..., 3] > 64
    assert np.max(np.abs(results[0][..., :3][visible].astype(int)-[80, 120, 160])) <= 4


@pytest.mark.parametrize("turns", range(4))
@pytest.mark.parametrize("flip", [False, True])
def test_normalized_local_crop_and_final_canvas_overlay(data, limits, turns, flip):
    task = configure(make_task(data, np.full((200, 400, 4), [100, 100, 100, 255], np.uint8), kind="PREVIEW"), edge=200)
    recipe = task["job"]["request"]["recipe"]
    recipe["localAdjustments"] = [dict(id="left", kind="LOCAL_EXPOSURE", version=1, enabled=True,
        exposureEv=1, mask=dict(kind="LINEAR", x1=0, y1=0, x2=1, y2=0, feather=0, inverted=False))]
    recipe["framing"].update(crop=dict(x=.25, y=0, width=.5, height=1), rotateQuarterTurns=turns, flipX=flip)
    base = output_image(data, rendering.execute_task(task, data, limits))
    # Independent normalized half-plane and crop/rotation oracle.
    linear = ((100/255+.055)/1.055)**2.4 * 2
    bright = round((1.055*linear**(1/2.4)-.055)*255)
    expected = np.full((100, 100, 4), [100, 100, 100, 255], np.uint8)
    expected[:, :50, :3] = bright
    expected = np.rot90(expected, -turns)
    if flip:
        expected = expected[:, ::-1]
    np.testing.assert_array_equal(base, expected)
    recipe["overlays"] = [dict(id="dot", kind="STICKER", version=1, enabled=True, shape="CIRCLE",
        x=.75, y=.25, size=.2, rotation=0, opacity=1, color="#FF0000")]
    out = output_image(data, rendering.execute_task(fresh(task), data, limits))
    selected = (out[..., 0] == 255) & (out[..., 1] == 0) & (out[..., 2] == 0)
    yy, xx = np.nonzero(selected)
    assert 73 <= xx.mean() <= 75 and 23 <= yy.mean() <= 25
    assert 15 <= xx.max()-xx.min() <= 20 and 15 <= yy.max()-yy.min() <= 20
    np.testing.assert_array_equal(out[~selected], base[~selected])
    assert out.shape == (100, 100, 4)  # Crop stays smaller than maxEdge, no upscale.


def test_fast_retains_complete_edit_order_and_final_resize(data, limits, monkeypatch):
    task = mixed(configure(make_task(data, pixels(channels=3), kind="PREVIEW"), edge=128))
    order, progress_stages = [], []
    for module, name in [(imaging, "local_adjustments"), (imaging, "apply_background"),
                         (imaging, "apply_geometry"), (creative, "apply_detail"), (creative, "apply_overlays")]:
        original = getattr(module, name)
        def wrapped(*args, _name=name, _fn=original, **kwargs):
            order.append(_name)
            return _fn(*args, **kwargs)
        monkeypatch.setattr(module, name, wrapped)
    resize = rendering.resized
    def tracked_resize(image, edge):
        order.append("resize")
        return resize(image, edge)
    monkeypatch.setattr(rendering, "resized", tracked_resize)
    result = rendering.execute_task(task, data, limits, lambda stage, value: progress_stages.append(stage))
    assert order == ["resize", "local_adjustments", "apply_background", "apply_geometry",
                     "apply_detail", "apply_overlays", "resize"]
    for stage in ["COLOR", "LOCAL_ADJUSTMENTS", "BACKGROUND", "DETAIL", "FRAMING"]:
        assert stage in progress_stages
    assert progress_stages.index("COLOR") < progress_stages.index("LOCAL_ADJUSTMENTS")
    assert progress_stages.index("DETAIL") < progress_stages.index("FRAMING")
    assert max(result["outputs"][0]["width"], result["outputs"][0]["height"]) < 128


@pytest.mark.parametrize("orientation_flip", [0, 6])
def test_raw_fast_falls_back_without_losing_linear_16bit(data, limits, monkeypatch, orientation_flip):
    # Real decode_raw path with a synthetic LibRaw adapter; not a camera acceptance test.
    import rawpy
    sensor = np.random.default_rng(708).integers(0, 65536, (256, 384, 3), dtype=np.uint16)
    sensor_before = sensor.copy()
    calls = []
    class FakeRaw:
        sizes = SimpleNamespace(raw_width=384, raw_height=256, width=384, height=256, flip=orientation_flip)
        camera_whitebalance = [2, 1, 1.5, 1]
        def __enter__(self): return self
        def __exit__(self, *args): pass
        def open_file(self, path): pass
        def unpack(self): pass
        def postprocess(self, **kwargs):
            calls.append(kwargs)
            return sensor
    monkeypatch.setattr(rawpy, "RawPy", FakeRaw)
    orientation = 1 if orientation_flip == 0 else 6
    task = configure(make_task(data, kind="PREVIEW", orientation=orientation), edge=64)
    source = data/task["input"]["storageKey"]
    source.write_bytes(b"synthetic RAW adapter input")
    task["input"].update(sha256=file_hash(source), size=source.stat().st_size)
    task["job"]["request"]["recipe"]["source"]["originalSha256"] = task["input"]["sha256"]
    task["job"]["request"]["recipe"]["colorNodes"][0]["params"]["exposureEv"] = -.2
    seen = observe(monkeypatch)
    fast = rendering.execute_task(task, data, limits)
    assert seen["working"] is seen["source"] and seen["working"].raw_linear
    assert seen["workingPixels"].dtype == np.uint16
    np.testing.assert_array_equal(seen["workingPixels"], sensor if orientation == 1 else np.rot90(sensor, -1))
    exact = rendering.execute_task(configure(fresh(task), "EXACT", 64), data, limits)
    assert (data/fast["outputs"][0]["tempKey"]).read_bytes() == (data/exact["outputs"][0]["tempKey"]).read_bytes()
    m = fast["metrics"]
    assert m["requestedPreviewQuality"] == "FAST" and m["effectivePreviewQuality"] == "EXACT"
    assert (m["workingWidth"], m["workingHeight"]) == ((384, 256) if orientation == 1 else (256, 384))
    assert (m["sourceWidth"], m["sourceHeight"]) == (m["workingWidth"], m["workingHeight"])
    assert all(c["output_bps"] == 16 and c["gamma"] == (1, 1) and c["user_flip"] == 0 for c in calls)
    np.testing.assert_array_equal(sensor, sensor_before)


@pytest.mark.parametrize("kind", ["EXPORT", "INGEST", "ANALYZE"])
def test_nonpreview_does_not_take_fast_shortcut_or_add_metrics(data, limits, monkeypatch, kind):
    task = make_task(data, pixels(320, 200), kind=kind)
    if kind == "EXPORT":
        mixed(task)
    original = rendering.execute_task(task, data, limits)
    injected = fresh(task)
    injected["job"]["request"].update(previewQuality="FAST", maxEdge=64)
    seen = observe(monkeypatch)
    if kind == "ANALYZE":
        with pytest.raises(WorkerError, match="^INVALID_ANALYSIS_REQUEST$"):
            rendering.execute_task(injected, data, limits)
        result = rendering.execute_task(fresh(task), data, limits)
    else:
        result = rendering.execute_task(injected, data, limits)
    assert not QUALITY_METRICS.intersection(result["metrics"])
    if kind != "ANALYZE":
        assert seen["working"] is seen["source"] and seen["working"].image.size == (320, 200)
        for before, after in zip(original["outputs"], result["outputs"], strict=True):
            assert (data/before["tempKey"]).read_bytes() == (data/after["tempKey"]).read_bytes()
            assert (before["width"], before["height"]) == (after["width"], after["height"])
    else:
        assert result["outputs"] == [] and result["metrics"]["analysis"] == original["metrics"]["analysis"]


def test_fast_cannot_bypass_source_dimension_limits(data, monkeypatch):
    task = configure(make_task(data, pixels(), kind="PREVIEW"), edge=64)
    monkeypatch.setattr(rendering, "render", lambda *args: pytest.fail("rendered oversized source"))
    with pytest.raises(WorkerError, match="^IMAGE_TOO_LARGE$"):
        rendering.execute_task(task, data, Limits(max_pixels=10000))


@pytest.mark.parametrize("quality", [None, [], {}, "FAST", "EXACT"])
def test_quality_through_production_child_protocol(data, quality):
    task = configure(make_task(data, pixels(128, 96), kind="PREVIEW"), quality, 64)
    limits = Limits(memory_bytes=1024**3, max_seconds=20)
    settings = Settings(data, "http://127.0.0.1:1", "", "r7-test", limits)
    child = ChildProcess(task, settings, time.monotonic()+25)
    try:
        child.process.wait(timeout=25)
        child.reader.join(timeout=2)
        events = child.drain()
        assert child.process.returncode == 0 and child.failure is None
        errors = [e for e in events if e.get("event") == "error"]
        if type(quality) is not str:
            assert errors == [dict(event="error", errorCode="INVALID_PREVIEW_QUALITY", retryable=False)]
            assert not (data/"tmp").exists()
        else:
            assert errors == []
            result = next(e for e in events if e.get("event") == "result")
            assert result["metrics"]["requestedPreviewQuality"] == quality
            assert result["metrics"]["workingWidth"] == (64 if quality == "FAST" else 128)
    finally:
        child.close()
