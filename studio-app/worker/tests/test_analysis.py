"""R2 analysis regressions: actual pixels, formulas, source integrity and bounds."""
import hashlib
import json
import math
import struct
import uuid

import numpy as np
from PIL import Image, ImageFilter, PngImagePlugin
import pytest

from conftest import make_task
from studio_worker import analysis as module
from studio_worker.analysis import VERSION, describe_sample
from studio_worker.config import Limits
from studio_worker.errors import WorkerError
from studio_worker.imaging import Decoded, SRGB_PROFILE
from studio_worker.rendering import execute_task
from studio_worker.storage import file_hash

FIELDS = {"version", "sourceSha256", "sourcePixelHash", "width", "height", "sampleWidth", "sampleHeight",
          "dHash", "histogram", "meanLuma", "lumaStd", "darkFraction", "brightFraction", "sharpness", "score", "flags"}
FLAGS = {"LOW_DETAIL", "LOW_SHARPNESS", "DARK", "BRIGHT", "CLIPPED_SHADOWS", "CLIPPED_HIGHLIGHTS", "TRANSPARENCY"}


def analyze(data, pixels=None, **kwargs):
    task = make_task(data, pixels, kind="ANALYZE", **kwargs)
    return execute_task(task, data, Limits())["metrics"]["analysis"]


def respec(task, path):
    task["input"].update(sha256=file_hash(path), size=path.stat().st_size)


def exact_hash(pixels):
    height, width, channels = pixels.shape
    mode = b"RGBA" if channels == 4 else b"RGB"
    return hashlib.sha256(b"cpu-cull-v1\0" + mode + b"\0" + struct.pack(">II", width, height)
                          + pixels.tobytes()).hexdigest()


def assert_schema(result):
    assert set(result) == FIELDS
    assert result["version"] == VERSION
    for key, length in (("sourceSha256", 64), ("sourcePixelHash", 64), ("dHash", 16)):
        assert len(result[key]) == length
        assert set(result[key]) <= set("0123456789abcdef")
    for key in ("width", "height", "sampleWidth", "sampleHeight"):
        assert type(result[key]) is int and result[key] > 0
    assert max(result["sampleWidth"], result["sampleHeight"]) <= 512
    assert len(result["histogram"]) == 48
    for i in range(3):
        assert sum(result["histogram"][i*16:(i+1)*16]) == pytest.approx(1/3, abs=1e-12)
    assert sum(result["histogram"]) == pytest.approx(1, abs=1e-12)
    for key in ("meanLuma", "lumaStd", "darkFraction", "brightFraction"):
        assert math.isfinite(result[key]) and 0 <= result[key] <= 1
    assert all(math.isfinite(n) and 0 <= n <= 1 for n in result["histogram"])
    for key in ("sharpness", "score"):
        assert math.isfinite(result[key]) and 0 <= result[key] <= 100
    assert set(result["flags"]) <= FLAGS and len(result["flags"]) == len(set(result["flags"]))
    json.dumps(result, allow_nan=False)


def test_only_metrics_no_render_no_files_deterministic(data, monkeypatch):
    from studio_worker import imaging, rendering
    def forbidden(*args, **kwargs):
        pytest.fail("ANALYZE called an editing or encoding function")
    monkeypatch.setattr(rendering, "render", forbidden)
    monkeypatch.setattr(rendering, "encode", forbidden)
    monkeypatch.setattr(imaging, "render", forbidden)
    monkeypatch.setattr(imaging, "color_block", forbidden)
    task = make_task(data, np.arange(120*80*3, dtype=np.uint8).reshape(120, 80, 3), kind="ANALYZE")
    path = data / task["input"]["storageKey"]
    snapshot = (path.read_bytes(), path.stat().st_mtime_ns, sorted(data.rglob("*")))
    stages = []
    result = execute_task(task, data, Limits(), lambda stage, value: stages.append((stage, value)))
    other = execute_task(task, data, Limits())
    assert result["outputs"] == []
    assert set(result) == {"outputs", "metrics"}
    assert set(result["metrics"]) == {"analysis", "analysisMs", "decoderVersion"}
    assert result["metrics"]["decoderVersion"] == "cpu-m1"
    assert type(result["metrics"]["analysisMs"]) is int and result["metrics"]["analysisMs"] >= 0
    assert result["metrics"]["analysis"] == other["metrics"]["analysis"]
    assert result["metrics"]["analysis"]["sourceSha256"] == task["input"]["sha256"]
    assert_schema(result["metrics"]["analysis"])
    assert snapshot == (path.read_bytes(), path.stat().st_mtime_ns, sorted(data.rglob("*")))
    assert [value for _, value in stages] == sorted(value for _, value in stages)
    assert stages[-1] == ("ANALYSIS_READY", .98)


def test_sharp_blurred_order_and_flags(data):
    y, x = np.indices((256, 256))
    pixels = np.repeat(np.where((x // 16 + y // 16) % 2, 210, 40)[..., None], 3, axis=2).astype(np.uint8)
    with Image.fromarray(pixels) as image:
        blurred = np.asarray(image.filter(ImageFilter.GaussianBlur(4)))
    sharp, blur = analyze(data, pixels), analyze(data, blurred)
    assert sharp["sharpness"] > 75 and blur["sharpness"] < 25
    assert sharp["score"] > blur["score"] + 30
    assert "LOW_SHARPNESS" not in sharp["flags"]
    assert "LOW_SHARPNESS" in blur["flags"] and "LOW_DETAIL" not in blur["flags"]


@pytest.mark.parametrize("value,required,absent", [
    (0, {"LOW_DETAIL", "DARK", "CLIPPED_SHADOWS"}, {"LOW_SHARPNESS", "BRIGHT"}),
    (255, {"LOW_DETAIL", "BRIGHT", "CLIPPED_HIGHLIGHTS"}, {"LOW_SHARPNESS", "DARK"}),
    (128, {"LOW_DETAIL"}, {"DARK", "BRIGHT", "CLIPPED_SHADOWS", "CLIPPED_HIGHLIGHTS", "LOW_SHARPNESS"}),
    (30, {"LOW_DETAIL", "DARK"}, {"CLIPPED_SHADOWS"}),
    (230, {"LOW_DETAIL", "BRIGHT"}, {"CLIPPED_HIGHLIGHTS"}),
])
def test_exposure_and_low_texture(data, value, required, absent):
    result = analyze(data, np.full((32, 32, 3), value, np.uint8))
    assert required <= set(result["flags"]) and not absent & set(result["flags"])
    assert result["meanLuma"] == pytest.approx(value / 255)
    assert result["lumaStd"] < 1e-14 and result["sharpness"] == 0
    assert_schema(result)


def test_exact_statistics_score_and_threshold_rules():
    levels = np.array([[0, 12, 13, 51, 52], [64, 90, 128, 204, 205],
                       [230, 242, 243, 254, 255], [51, 128, 204, 0, 255]], np.uint8)
    pixels = np.repeat(levels[..., None], 3, axis=2)
    with Image.fromarray(pixels) as sample:
        a = describe_sample(sample, False)
    luma = levels.astype(np.float64) / 255
    lap = luma[:-2, 1:-1] + luma[2:, 1:-1] + luma[1:-1, :-2] + luma[1:-1, 2:] - 4*luma[1:-1, 1:-1]
    expected_sharp = 100 * lap.var() / (lap.var() + .0025)
    dark, bright = np.mean(levels <= 12), np.mean(levels >= 243)
    exposure = 100 * (1 - 2*abs(luma.mean()-.5)) * (1-dark-bright)
    assert a["darkFraction"] == dark and a["brightFraction"] == bright
    assert a["sharpness"] == pytest.approx(expected_sharp)
    assert a["score"] == pytest.approx(.7*expected_sharp + .3*exposure)
    assert a["lumaStd"] == pytest.approx(luma.std())
    assert ("CLIPPED_HIGHLIGHTS" in a["flags"]) == (bright >= .20)
    assert ("CLIPPED_SHADOWS" in a["flags"]) == (dark >= .20)


@pytest.mark.parametrize("values,low_detail", [((100, 110), True), ((100, 111), False)])
def test_low_detail_std_boundary(values, low_detail):
    pixels = np.empty((10, 10, 3), np.uint8)
    pixels[:, :5], pixels[:, 5:] = values
    with Image.fromarray(pixels) as sample:
        result = describe_sample(sample, False)
    assert ("LOW_DETAIL" in result["flags"]) is low_detail


@pytest.mark.parametrize("shape", [(1, 1), (1, 2), (2, 1), (2, 2), (1, 10000), (10000, 1),
                                    (513, 1), (512, 512), (769, 1025), (40, 1200)])
def test_tiny_thin_and_bounded_sample(data, shape, monkeypatch):
    observed = []
    describe = module.describe_sample
    def bounded(sample, transparent):
        observed.append(sample.size)
        assert max(sample.size) <= 512
        return describe(sample, transparent)
    monkeypatch.setattr(module, "describe_sample", bounded)
    result = analyze(data, np.full((*shape, 3), 100, np.uint8))
    assert_schema(result)
    height, width = shape
    assert result["width"] == width and result["height"] == height
    if max(shape) <= 512:
        assert observed == [(width, height)]
    else:
        assert max(observed[0]) == 512
    if min(shape) < 3:
        assert "LOW_DETAIL" in result["flags"] and result["sharpness"] == 0


def test_dhash_64bit_row_major_high_bit_order_and_ties():
    pixels = np.zeros((8, 9, 3), np.uint8)
    pixels[0, 0] = 255
    pixels[7, 7] = 255
    with Image.fromarray(pixels) as sample:
        assert describe_sample(sample, False)["dHash"] == "8000000000000001"
    descending = np.tile(np.arange(240, -1, -30, dtype=np.uint8)[None, :, None], (8, 1, 3))
    with Image.fromarray(descending) as sample:
        assert describe_sample(sample, False)["dHash"] == "ffffffffffffffff"
    with Image.fromarray(descending[:, ::-1]) as sample:
        assert describe_sample(sample, False)["dHash"] == "0000000000000000"


def test_rgb_histogram_channel_order_bin_edges_and_normalization():
    pixels = np.array([[[0, 16, 255], [15, 31, 240]], [[16, 32, 239], [255, 0, 0]]], np.uint8)
    expected = np.zeros(48)
    for pixel in pixels.reshape(-1, 3):
        for c, value in enumerate(pixel):
            expected[c*16 + int(value)//16] += 1/12
    with Image.fromarray(pixels) as sample:
        a = describe_sample(sample, False)
    assert a["histogram"] == pytest.approx(expected)


def test_distinct_content_descriptors_reject_false_similarity(data):
    y, x = np.indices((128, 128))
    colors = np.repeat(np.where(x % 32 < 16, 190, 40)[..., None], 3, axis=2).astype(np.uint8)
    red, blue = colors.copy(), colors.copy()
    red[..., 0], blue[..., 2] = 250, 250
    a, b = analyze(data, red), analyze(data, blue)
    assert a["lumaStd"] >= .02 and b["lumaStd"] >= .02
    assert sum(abs(x-y) for x, y in zip(a["histogram"], b["histogram"])) > .25
    ascending = np.tile(np.arange(0, 256, 2, dtype=np.uint8)[None, :, None], (128, 1, 3))
    c, d = analyze(data, ascending), analyze(data, ascending[:, ::-1])
    assert (int(c["dHash"], 16) ^ int(d["dHash"], 16)).bit_count() > 8


@pytest.mark.parametrize("orientation", range(1, 9))
def test_exif_normalization_matches_canonical_hash(data, orientation):
    pixels = np.arange(5*7*3, dtype=np.uint8).reshape(5, 7, 3)
    expected = {1: pixels, 2: pixels[:, ::-1], 3: pixels[::-1, ::-1], 4: pixels[::-1],
                5: pixels.transpose(1, 0, 2), 6: np.rot90(pixels, -1),
                7: pixels.transpose(1, 0, 2)[::-1, ::-1], 8: np.rot90(pixels, 1)}[orientation]
    a, b = analyze(data, pixels, orientation=orientation), analyze(data, expected)
    assert a["sourcePixelHash"] == b["sourcePixelHash"] == exact_hash(expected)
    assert a["width"] == expected.shape[1] and a["height"] == expected.shape[0]
    assert {k: v for k, v in a.items() if k != "sourceSha256"} == {k: v for k, v in b.items() if k != "sourceSha256"}


def test_same_pixels_different_png_encodings_metadata_icc(data):
    pixels = np.arange(100*80*3, dtype=np.uint8).reshape(100, 80, 3)
    results = []
    for compression, profile in ((0, None), (9, SRGB_PROFILE)):
        task = make_task(data, pixels, kind="ANALYZE")
        path = data / task["input"]["storageKey"]
        metadata = PngImagePlugin.PngInfo()
        metadata.add_text("comment", "private-location-never-returned")
        with Image.fromarray(pixels) as image:
            image.save(path, compress_level=compression, icc_profile=profile, pnginfo=metadata)
        respec(task, path)
        results.append(execute_task(task, data, Limits())["metrics"]["analysis"])
    a, b = results
    assert a["sourceSha256"] != b["sourceSha256"]
    assert a["sourcePixelHash"] == b["sourcePixelHash"] == exact_hash(pixels)
    assert {k: v for k, v in a.items() if k != "sourceSha256"} == {k: v for k, v in b.items() if k != "sourceSha256"}
    assert "private-location" not in json.dumps(results)


def test_jpeg_orientation_and_lossless_reencoding_of_decoded_pixels(data):
    from PIL import ImageOps
    pixels = np.arange(80*120*3, dtype=np.uint8).reshape(80, 120, 3)
    task = make_task(data, pixels, kind="ANALYZE", image_format="JPEG", orientation=6)
    with Image.open(data / task["input"]["storageKey"]) as image:
        canonical = np.asarray(ImageOps.exif_transpose(image).convert("RGB"))
    a, b = execute_task(task, data, Limits())["metrics"]["analysis"], analyze(data, canonical)
    assert a["sourceSha256"] != b["sourceSha256"]
    assert a["sourcePixelHash"] == b["sourcePixelHash"] == exact_hash(canonical)


@pytest.mark.parametrize("mode", ["L", "P"])
def test_normalized_modes_match_rgb(data, mode):
    levels = np.arange(8*8, dtype=np.uint8).reshape(8, 8)
    pixels = np.repeat(levels[..., None], 3, axis=2)
    task = make_task(data, pixels, kind="ANALYZE")
    path = data / task["input"]["storageKey"]
    with Image.fromarray(levels) as gray:
        gray.convert(mode).save(path)
    respec(task, path)
    assert execute_task(task, data, Limits())["metrics"]["analysis"]["sourcePixelHash"] == exact_hash(pixels)


def test_transparency_hash_keeps_alpha_and_hidden_rgb_but_descriptors_use_white(data):
    a = np.zeros((20, 30, 4), np.uint8)
    b = a.copy()
    b[..., :3] = [20, 130, 200]
    white_zero = np.full((20, 30, 4), 255, np.uint8)
    white_zero[..., 3] = 0
    white_half = white_zero.copy()
    white_half[..., 3] = 128
    results = [analyze(data, pixels) for pixels in (a, b, white_zero, white_half)]
    assert len({r["sourcePixelHash"] for r in results}) == 4
    for result, pixels in zip(results, (a, b, white_zero, white_half)):
        assert result["sourcePixelHash"] == exact_hash(pixels)
        assert "TRANSPARENCY" in result["flags"]
        assert result["meanLuma"] == 1 and result["brightFraction"] == 1
        assert_schema(result)
    keys = FIELDS - {"sourceSha256", "sourcePixelHash"}
    assert all({k: r[k] for k in keys} == {k: results[0][k] for k in keys} for r in results)
    opaque = analyze(data, np.full((20, 30, 4), 255, np.uint8))
    assert "TRANSPARENCY" not in opaque["flags"]


def test_composite_precedes_resize_including_hidden_rgb(data):
    y, x = np.indices((600, 700))
    pixels = np.empty((600, 700, 4), np.uint8)
    pixels[..., :3] = np.stack((x % 256, y % 256, (x+y) % 256), axis=-1)
    pixels[..., 3] = (x * 5 + y * 3) % 256
    with Image.fromarray(pixels) as image, Image.new("RGB", (700, 600), "white") as flat:
        flat.paste(image, mask=image.getchannel("A"))
        rgb = np.asarray(flat).copy()
    a, b = analyze(data, pixels), analyze(data, rgb)
    for key in ("dHash", "histogram", "meanLuma", "lumaStd", "darkFraction", "brightFraction", "sharpness", "score"):
        assert a[key] == b[key]


def test_palette_transparency(data):
    task = make_task(data, kind="ANALYZE")
    path = data / task["input"]["storageKey"]
    with Image.new("P", (8, 6), 0) as image:
        image.putpalette([255, 0, 0] + [0, 0, 0] * 255)
        image.save(path, transparency=0)
    respec(task, path)
    result = execute_task(task, data, Limits())["metrics"]["analysis"]
    expected = np.full((6, 8, 4), [255, 0, 0, 0], dtype=np.uint8)
    assert result["sourcePixelHash"] == exact_hash(expected)
    assert "TRANSPARENCY" in result["flags"] and result["meanLuma"] == 1


def test_pixel_hash_chunk_bound_even_for_extremely_wide_image(data, monkeypatch):
    pixels = np.zeros((1, module.BLOCK_PIXELS + 7, 4), np.uint8)
    pixels[..., 3] = 255
    pixels[0, -1, 3] = 254  # Transparency in the final chunk must be observed.
    original = Image.Image.tobytes
    calls = []
    def checked(image, *args, **kwargs):
        calls.append(image.size)
        assert image.width * image.height <= module.BLOCK_PIXELS
        return original(image, *args, **kwargs)
    monkeypatch.setattr(Image.Image, "tobytes", checked)
    result = analyze(data, pixels)
    assert result["sourcePixelHash"] == exact_hash(pixels)
    assert len(calls) > 1 and "TRANSPARENCY" in result["flags"]


def test_raw_normalization_adapter_without_full_render(data, monkeypatch):
    # Synthetic adapter input only; this does not establish real camera acceptance.
    pixels = np.tile(np.array([0, 32768, 65535], np.uint16), (4, 7, 1))
    monkeypatch.setattr(module, "decode_image", lambda *_: Decoded(pixels, {"width": 7, "height": 4}, True))
    result = analyze(data)
    expected = np.tile(np.array([0, 188, 255], np.uint8), (4, 7, 1))
    assert result["sourcePixelHash"] == exact_hash(expected)
    assert result["width"] == 7 and result["height"] == 4
    assert_schema(result)


@pytest.mark.parametrize("request_body", [None, [], {}, {"analysisVersion": None}, {"analysisVersion": 1},
    {"analysisVersion": True}, {"analysisVersion": "future"}, {"analysisVersion": VERSION, "recipe": {}},
    {"analysisVersion": VERSION, "maxEdge": 512}, {"analysisVersion": VERSION, "options": {}},
    {"analysisVersion": VERSION, "photoId": str(uuid.uuid4())}])
def test_exact_request_rejected_before_decode(data, monkeypatch, request_body):
    task = make_task(data, kind="ANALYZE")
    task["job"]["request"] = request_body
    monkeypatch.setattr(module, "decode_image", lambda *_: pytest.fail("invalid request decoded"))
    with pytest.raises(WorkerError, match="INVALID_ANALYSIS_REQUEST"):
        execute_task(task, data, Limits())


@pytest.mark.parametrize("photo", [None, "", True, 123, "not-a-uuid", str(uuid.uuid4()).upper()])
def test_required_canonical_photo_id(data, photo):
    task = make_task(data, kind="ANALYZE")
    task["job"]["photoId"] = photo
    with pytest.raises(WorkerError, match="INVALID_ANALYSIS_PHOTO"):
        execute_task(task, data, Limits())


def test_absent_photo_rejected_null_and_absent_revision_allowed(data):
    task = make_task(data, kind="ANALYZE")
    del task["job"]["photoId"]
    with pytest.raises(WorkerError, match="INVALID_ANALYSIS_PHOTO"):
        execute_task(task, data, Limits())
    task["job"]["photoId"] = str(uuid.uuid4())
    task["job"]["revisionId"] = None
    a = execute_task(task, data, Limits())
    del task["job"]["revisionId"]
    b = execute_task(task, data, Limits())
    assert a["metrics"]["analysis"] == b["metrics"]["analysis"]


def test_output_prefix_is_validated_even_without_outputs(data):
    task = make_task(data, kind="ANALYZE")
    for prefix in ("tmp/../../", "originals/nope/", f"tmp/{uuid.uuid4()}/{uuid.uuid4()}/",
                   f'tmp/{task["job"]["id"]}/not-an-attempt/'):
        task["outputPrefix"] = prefix
        with pytest.raises(WorkerError):
            execute_task(task, data, Limits())
    assert not (data / "tmp").exists()


def test_hash_mismatch_before_decode(data, monkeypatch):
    task = make_task(data, kind="ANALYZE")
    task["input"]["sha256"] = "0" * 64
    monkeypatch.setattr(module, "decode_image", lambda *_: pytest.fail("integrity failure decoded"))
    with pytest.raises(WorkerError, match="INPUT_INTEGRITY_FAILED"):
        execute_task(task, data, Limits())


@pytest.mark.parametrize("stage", ["DECODED", "VERIFY_SOURCE"])
def test_mutated_original_never_returns_metrics(data, stage):
    task = make_task(data, kind="ANALYZE")
    path = data / task["input"]["storageKey"]
    def mutate(current, _):
        if current == stage:
            raw = bytearray(path.read_bytes())
            raw[-1] ^= 1
            path.write_bytes(raw)
    with pytest.raises(WorkerError, match="INPUT_INTEGRITY_FAILED"):
        execute_task(task, data, Limits(), mutate)
    assert not (data / "tmp").exists()


@pytest.mark.parametrize("limits,code", [(Limits(max_pixels=47), "IMAGE_TOO_LARGE"),
    (Limits(max_file_bytes=1), "INPUT_TOO_LARGE"), (Limits(memory_bytes=128*1024**2), "MEMORY_BUDGET_EXCEEDED")])
def test_resource_preflight_remains(data, limits, code):
    task = make_task(data, kind="ANALYZE")
    with pytest.raises(WorkerError, match=code):
        execute_task(task, data, limits)


def test_invalid_icc_rejected_without_analysis(data):
    task = make_task(data, kind="ANALYZE")
    path = data / task["input"]["storageKey"]
    with Image.new("RGB", (8, 6)) as image:
        image.save(path, icc_profile=b"not a color profile")
    respec(task, path)
    with pytest.raises(WorkerError, match="UNSUPPORTED_COLOR_PROFILE"):
        execute_task(task, data, Limits())

@pytest.mark.parametrize("value,dark,bright", [(50, True, False), (51, False, False),
    (52, False, False), (203, False, False), (204, False, False), (205, False, True)])
def test_exposure_flag_threshold_ties(value, dark, bright):
    with Image.new("RGB", (32, 32), (value, value, value)) as sample:
        a = describe_sample(sample, False)
    assert ("DARK" in a["flags"]) is dark
    assert ("BRIGHT" in a["flags"]) is bright


def test_missing_request_and_invalid_revision_rejected(data):
    task = make_task(data, kind="ANALYZE")
    del task["job"]["request"]
    with pytest.raises(WorkerError, match="INVALID_ANALYSIS_REQUEST"):
        execute_task(task, data, Limits())
    task["job"]["request"] = {"analysisVersion": VERSION}
    task["job"]["revisionId"] = "private-invalid-revision"
    with pytest.raises(WorkerError, match="INVALID_ANALYSIS_REVISION"):
        execute_task(task, data, Limits())


def test_pixel_hash_dimensions_and_mode_are_unambiguous(data):
    rgb = np.full((4, 6, 3), 128, np.uint8)
    a = analyze(data, rgb)
    b = analyze(data, rgb.reshape(6, 4, 3))
    rgba = np.dstack((rgb, np.full((4, 6), 255, np.uint8)))
    c = analyze(data, rgba)
    assert len({a["sourcePixelHash"], b["sourcePixelHash"], c["sourcePixelHash"]}) == 3
    assert "TRANSPARENCY" not in c["flags"]


def test_single_pixel_transparent(data):
    result = analyze(data, np.array([[[17, 50, 220, 0]]], np.uint8))
    assert result["flags"] == ["LOW_DETAIL", "BRIGHT", "CLIPPED_HIGHLIGHTS", "TRANSPARENCY"]
    assert_schema(result)


def test_icc_normalization_keeps_alpha_in_hash(data):
    pixels = np.full((5, 7, 4), [80, 130, 200, 95], np.uint8)
    task = make_task(data, pixels, kind="ANALYZE")
    path = data / task["input"]["storageKey"]
    with Image.fromarray(pixels) as image:
        image.save(path, icc_profile=SRGB_PROFILE)
    respec(task, path)
    result = execute_task(task, data, Limits())["metrics"]["analysis"]
    assert result["sourcePixelHash"] == exact_hash(pixels)
    assert "TRANSPARENCY" in result["flags"]


@pytest.mark.parametrize("key", ["tmp/foreign/source.png", "originals/../source.png", "../source.png", "C:/private.png"])
def test_unsafe_source_path_rejected(data, key):
    task = make_task(data, kind="ANALYZE")
    task["input"]["storageKey"] = key
    with pytest.raises(WorkerError, match="UNSAFE_STORAGE_PATH"):
        execute_task(task, data, Limits())
