import numpy as np
from PIL import Image, PngImagePlugin
import pytest
from conftest import make_task, output_image
from studio_worker.config import Limits
from studio_worker.errors import WorkerError
from studio_worker.imaging import decode_image, decode_raw, SRGB_PROFILE
from studio_worker.rendering import execute_task
from studio_worker.storage import file_hash

def recipe(task): return task["job"]["request"]["recipe"]

def refresh(data, task):
    path = data / task["input"]["storageKey"]
    task["input"].update(sha256=file_hash(path), size=path.stat().st_size)
    if "recipe" in task["job"]["request"]:
        recipe(task)["source"]["originalSha256"] = task["input"]["sha256"]

@pytest.mark.parametrize("channels", [3, 4])
def test_default_export_exact(data, limits, channels):
    pixels = np.random.default_rng(21).integers(0, 256, (17, 31, channels), dtype=np.uint8)
    if channels == 4: pixels[0, :, 3] = 0
    result = execute_task(make_task(data, pixels), data, limits)
    assert np.array_equal(output_image(data, result), pixels)
    artifact = result["outputs"][0]
    assert artifact["sha256"] == file_hash(data / artifact["tempKey"])
    assert artifact["size"] == (data / artifact["tempKey"]).stat().st_size
    assert artifact["role"] == "EXPORT"
    with Image.open(data / artifact["tempKey"]) as im:
        assert im.info["icc_profile"] == SRGB_PROFILE
        assert not im.getexif()

def test_exposure_one_stop_is_linear_light(data, limits):
    task = make_task(data, np.full((3, 5, 3), 128, np.uint8))
    recipe(task)["colorNodes"][0]["params"]["exposureEv"] = 1
    result = output_image(data, execute_task(task, data, limits))
    assert np.all(result == 176)  # 128 -> .21586 linear -> .43172 -> 175.55 sRGB8

@pytest.mark.parametrize("param,value", [("exposureEv", 1), ("temperatureOffset", .8), ("tint", -.6),
    ("contrast", .5), ("highlights", -.8), ("shadows", .5), ("saturation", -.8)])
def test_each_control_changes_rgb_preserves_alpha(data, limits, param, value):
    pixels = np.empty((6, 8, 4), np.uint8)
    pixels[..., :3] = [90, 130, 160]
    pixels[..., 3] = np.arange(48).reshape(6, 8)*5
    task = make_task(data, pixels)
    recipe(task)["colorNodes"][0]["params"][param] = value
    result = output_image(data, execute_task(task, data, limits))
    assert not np.array_equal(result[..., :3], pixels[..., :3])
    assert np.array_equal(result[..., 3], pixels[..., 3])

def test_jpeg_white_background(data, limits):
    task = make_task(data, np.zeros((12, 12, 4), np.uint8), fmt="JPEG")
    assert np.all(output_image(data, execute_task(task, data, limits)) == 255)

@pytest.mark.parametrize("orientation", range(1, 9))
def test_exif_orientation_before_framing(data, limits, orientation):
    pixels = np.arange(4*6*3, dtype=np.uint8).reshape(4, 6, 3)
    task = make_task(data, pixels, orientation=orientation)
    expected = {1: pixels, 2: pixels[:, ::-1], 3: pixels[::-1, ::-1], 4: pixels[::-1],
                5: pixels.transpose(1, 0, 2), 6: np.rot90(pixels, -1),
                7: pixels.transpose(1, 0, 2)[::-1, ::-1], 8: np.rot90(pixels, 1)}[orientation]
    assert np.array_equal(output_image(data, execute_task(task, data, limits)), expected)

def test_crop_then_clockwise_rotation_then_flip(data, limits):
    pixels = np.arange(5*7*3, dtype=np.uint8).reshape(5, 7, 3)
    task = make_task(data, pixels)
    recipe(task)["framing"] = {"crop": {"x": .2, "y": .25, "width": .5, "height": .5},
                              "rotateQuarterTurns": 1, "flipX": True, "flipY": False}
    out = output_image(data, execute_task(task, data, limits))
    assert out.shape == (4, 3, 3)
    assert np.array_equal(out, np.rot90(pixels[1:4, 1:5], -1)[:, ::-1])

@pytest.mark.parametrize("turns", range(4))
@pytest.mark.parametrize("flipx,flipy", [(False, False), (True, False), (False, True), (True, True)])
def test_all_framing_combinations(data, limits, turns, flipx, flipy):
    pixels = np.arange(3*5*3, dtype=np.uint8).reshape(3, 5, 3)
    task = make_task(data, pixels)
    recipe(task)["framing"].update(rotateQuarterTurns=turns, flipX=flipx, flipY=flipy)
    expected = np.rot90(pixels, -turns)
    if flipx: expected = expected[:, ::-1]
    if flipy: expected = expected[::-1]
    assert np.array_equal(output_image(data, execute_task(task, data, limits)), expected)

def test_ingest_no_upscale_transparent_and_metadata(data, limits):
    task = make_task(data, np.zeros((60, 80, 4), np.uint8), kind="INGEST", orientation=6)
    result = execute_task(task, data, limits)
    assert [(o["role"], o["width"], o["height"], o["mime"]) for o in result["outputs"]] == [
        ("THUMBNAIL", 60, 80, "image/png"), ("PROXY", 60, 80, "image/png")]
    assert result["metrics"]["metadata"]["orientation"] == 6
    assert result["metrics"]["metadata"]["width"] == 60

def test_ingest_large_proxy_and_preview_size(data, limits):
    pixels = np.full((1200, 1800, 3), 80, np.uint8)
    result = execute_task(make_task(data, pixels, kind="INGEST"), data, limits)
    assert max(result["outputs"][0]["width"], result["outputs"][0]["height"]) == 320
    assert max(result["outputs"][1]["width"], result["outputs"][1]["height"]) == 1600
    task = make_task(data, pixels, kind="PREVIEW")
    task["job"]["request"]["maxEdge"] = 64
    result = execute_task(task, data, limits)
    assert max(result["outputs"][0]["width"], result["outputs"][0]["height"]) == 64

def test_preview_export_share_pixels_for_small_image(data, limits):
    pixels = np.full((10, 20, 4), (80, 125, 165, 187), np.uint8)
    images = []
    for kind in ("PREVIEW", "EXPORT"):
        task = make_task(data, pixels, kind=kind)
        recipe(task)["colorNodes"][0]["params"].update(exposureEv=.6, contrast=.25, saturation=-.3)
        recipe(task)["framing"].update(rotateQuarterTurns=3, flipY=True)
        images.append(output_image(data, execute_task(task, data, limits)))
    assert np.array_equal(*images)

@pytest.mark.parametrize("change,code", [
    ({"schemaVersion": 1}, "UNSUPPORTED_RECIPE_VERSION"),
    ({"pipelineVersion": "future"}, "UNSUPPORTED_PIPELINE"),
    ({"future": True}, "INVALID_RECIPE"),
    ({"decode": {"decoderVersion": "new"}}, "UNSUPPORTED_DECODER"),
    ({"detail": {"superResolution": {"enabled": True}}}, "INVALID_RECIPE_PARAMETER"),
    ({"overlays": [{"text": "hello"}]}, "INVALID_RECIPE"),
    ({"background": {"mode": "REPLACE"}}, "UNSUPPORTED_FEATURE"),
    ({"colorNodes": [{"id": "n", "kind": "UNKNOWN", "version": 1, "enabled": False}]}, "UNSUPPORTED_COLOR_NODE"),
    ({"framing": {"crop": {"x": .9, "width": .2}}}, "INVALID_CROP"),
    ({"framing": {"flipX": 1}}, "INVALID_RECIPE_PARAMETER"),
])
def test_reject_unsupported_recipe(data, limits, change, code):
    task = make_task(data)
    recipe(task).update(change)
    with pytest.raises(WorkerError, match=code): execute_task(task, data, limits)

@pytest.mark.parametrize("value", [True, "1", float("nan"), float("inf"), 5.01, -5.01])
def test_reject_invalid_parameter(data, limits, value):
    task = make_task(data)
    recipe(task)["colorNodes"][0]["params"]["exposureEv"] = value
    with pytest.raises(WorkerError, match="INVALID_RECIPE_PARAMETER"): execute_task(task, data, limits)

def test_reject_oversize_corrupt_and_integrity(data):
    task = make_task(data)
    with pytest.raises(WorkerError, match="IMAGE_TOO_LARGE"): execute_task(task, data, Limits(max_pixels=20))
    path = data / task["input"]["storageKey"]
    path.write_bytes(b"\xff\xd8\xffbroken")
    with pytest.raises(WorkerError, match="INPUT_INTEGRITY_FAILED"): execute_task(task, data, Limits())
    refresh(data, task)
    with pytest.raises(WorkerError, match="IMAGE_DECODE_FAILED"): execute_task(task, data, Limits())
    with pytest.raises(WorkerError, match="INPUT_TOO_LARGE"): execute_task(task, data, Limits(max_file_bytes=1))

def test_memory_preflight(data):
    with pytest.raises(WorkerError, match="MEMORY_BUDGET_EXCEEDED"):
        execute_task(make_task(data), data, Limits(memory_bytes=100))

def test_icc_srgb_and_invalid_profile(data, limits):
    task = make_task(data)
    path = data / task["input"]["storageKey"]
    Image.new("RGB", (8, 6), (100, 140, 190)).save(path, icc_profile=SRGB_PROFILE)
    refresh(data, task)
    assert np.all(output_image(data, execute_task(task, data, limits)) == [100, 140, 190])
    task = make_task(data)
    path = data / task["input"]["storageKey"]
    Image.new("RGB", (8, 6)).save(path, icc_profile=b"not-an-icc-profile")
    refresh(data, task)
    with pytest.raises(WorkerError, match="UNSUPPORTED_COLOR_PROFILE"): execute_task(task, data, limits)

def test_gamma_and_16bit_png_rejected(data, limits):
    task = make_task(data)
    path = data / task["input"]["storageKey"]
    info = PngImagePlugin.PngInfo()
    info.add(b"gAMA", (100000).to_bytes(4, "big"))
    Image.new("RGB", (8, 6)).save(path, pnginfo=info)
    refresh(data, task)
    with pytest.raises(WorkerError, match="UNSUPPORTED_COLOR_PROFILE"): execute_task(task, data, limits)
    Image.fromarray(np.zeros((6, 8), np.uint16)).save(path)
    refresh(data, task)
    with pytest.raises(WorkerError, match="UNSUPPORTED_PNG_BIT_DEPTH"): execute_task(task, data, limits)

def test_cmyk_without_profile_rejected(data, limits):
    path = data / "originals/cmyk.jpg"
    Image.new("CMYK", (8, 6)).save(path)
    with pytest.raises(WorkerError, match="UNSUPPORTED_COLOR_PROFILE"): decode_image(path, limits)

def test_raw_adapter_uses_full_linear_sensor_decode(data, limits, monkeypatch):
    # Synthetic adapter test is NOT camera RAW acceptance.
    import rawpy
    from types import SimpleNamespace
    calls = []
    sensor = np.full((3, 5, 3), 16384, np.uint16)
    class FakeRaw:
        sizes = SimpleNamespace(raw_width=5, raw_height=3, width=5, height=3, flip=6)
        camera_whitebalance = [2, 1, 1.5, 1]
        def __enter__(self): return self
        def __exit__(self, *args): pass
        def open_file(self, path): calls.append("open")
        def unpack(self): calls.append("unpack")
        def postprocess(self, **kwargs):
            calls.append(kwargs)
            return sensor
    monkeypatch.setattr(rawpy, "RawPy", FakeRaw)
    decoded = decode_raw(data / "unused.raw", limits)
    assert calls[:2] == ["open", "unpack"]
    assert calls[2]["user_flip"] == 0 and calls[2]["gamma"] == (1, 1)
    assert calls[2]["output_bps"] == 16 and calls[2]["use_camera_wb"] is True
    assert decoded.raw_linear and decoded.metadata["width"] == 3 and decoded.metadata["height"] == 5
    assert np.array_equal(decoded.image, np.rot90(sensor, -1))

def test_real_raw_decoder_rejects_corrupt_file(data, limits):
    path = data / "originals/bad.nef"
    path.write_bytes(b"not a raw file")
    with pytest.raises(WorkerError, match="RAW_DECODE_FAILED"): decode_raw(path, limits)


def test_raw_lazy_whitebalance_does_not_unpack_twice(data, limits, monkeypatch):
    # Match rawpy's lazy property semantics: reading WB may unpack the sensor.
    # A permissive mock hid the real LibRawOutOfOrderCallError until R23 NEF QA.
    import rawpy
    from types import SimpleNamespace
    calls = []
    class LazyRaw:
        sizes = SimpleNamespace(raw_width=5, raw_height=3, width=5, height=3, flip=0)
        unpacked = False
        def __enter__(self): return self
        def __exit__(self, *args): pass
        def open_file(self, path): calls.append("open")
        def unpack(self):
            if self.unpacked:
                raise rawpy.LibRawOutOfOrderCallError(b"Out of order call")
            self.unpacked = True
            calls.append("unpack")
        @property
        def camera_whitebalance(self):
            if not self.unpacked: self.unpack()
            calls.append("whitebalance")
            return [2, 1, 1.5, 1]
        def postprocess(self, **kwargs):
            assert self.unpacked
            calls.append("postprocess")
            return np.full((3, 5, 3), 16384, np.uint16)
    monkeypatch.setattr(rawpy, "RawPy", LazyRaw)
    decoded = decode_raw(data / "lazy.nef", limits)
    assert decoded.raw_linear
    assert calls == ["open", "unpack", "whitebalance", "postprocess"]


def test_raw_sensor_budget_rejected_before_lazy_properties(data, monkeypatch):
    import rawpy
    from types import SimpleNamespace
    from studio_worker.config import Limits
    class HeaderOnly:
        sizes = SimpleNamespace(raw_width=8000, raw_height=6000, width=8000, height=6000, flip=0)
        def __enter__(self): return self
        def __exit__(self, *args): pass
        def open_file(self, path): pass
        def unpack(self): raise AssertionError("Allocated sensor before budget check")
        @property
        def camera_whitebalance(self): raise AssertionError("Lazy property before budget check")
    monkeypatch.setattr(rawpy, "RawPy", HeaderOnly)
    with pytest.raises(WorkerError, match="IMAGE_TOO_LARGE"):
        decode_raw(data / "large.nef", Limits())
