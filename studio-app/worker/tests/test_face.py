"""R8 face contract, native failure boundaries and original-coordinate invariants."""
from copy import deepcopy
import importlib.metadata
import json
import math
from pathlib import Path
from types import SimpleNamespace
import uuid

import numpy as np
from PIL import Image
import pytest

from conftest import make_task
from studio_worker import face
from studio_worker.config import Limits
from studio_worker.errors import WorkerError
from studio_worker.imaging import Decoded, SRGB_PROFILE, decode_image
from studio_worker.rendering import execute_task
from studio_worker.storage import file_hash

FIELDS = {"version", "sourceSha256", "modelSha256", "width", "height", "detectorWidth",
          "detectorHeight", "truncated", "faces"}
FACE_FIELDS = {"id", "x", "y", "width", "height", "confidence", "landmarks"}


def face_task(data, pixels=None, **kwargs):
    task = make_task(data, pixels, kind="ANALYZE", **kwargs)
    task["job"]["request"] = {"analysisVersion": face.VERSION}
    return task


def respec(task, path):
    task["input"].update(sha256=file_hash(path), size=path.stat().st_size)


def assert_schema(result):
    assert result["outputs"] == []
    assert set(result["metrics"]) <= {"faceDetection", "analysisMs", "decoderVersion", "peakRssBytes"}
    assert result["metrics"]["decoderVersion"] == "cpu-m1"
    assert type(result["metrics"]["analysisMs"]) is int and result["metrics"]["analysisMs"] >= 0
    detection = result["metrics"]["faceDetection"]
    assert set(detection) == FIELDS
    assert detection["version"] == face.VERSION
    assert detection["modelSha256"] == face.MODEL_SHA256
    assert len(detection["sourceSha256"]) == 64 and set(detection["sourceSha256"]) <= set("0123456789abcdef")
    for key in ("width", "height", "detectorWidth", "detectorHeight"):
        assert type(detection[key]) is int and detection[key] > 0
    assert detection["detectorWidth"] <= min(1280, detection["width"])
    assert detection["detectorHeight"] <= min(1280, detection["height"])
    assert type(detection["truncated"]) is bool and len(detection["faces"]) <= 20
    assert [f["confidence"] for f in detection["faces"]] == sorted((f["confidence"] for f in detection["faces"]), reverse=True)
    for index, candidate in enumerate(detection["faces"], 1):
        assert set(candidate) == FACE_FIELDS and candidate["id"] == f"face-{index}"
        assert .85 <= candidate["confidence"] <= 1
        for key in ("x", "y", "width", "height", "confidence"):
            assert math.isfinite(candidate[key]) and 0 <= candidate[key] <= 1
        assert candidate["width"] > 0 and candidate["height"] > 0
        assert candidate["x"] + candidate["width"] <= 1
        assert candidate["y"] + candidate["height"] <= 1
        assert len(candidate["landmarks"]) == 5
        assert all(len(point) == 2 and all(math.isfinite(v) and 0 <= v <= 1 for v in point)
                   for point in candidate["landmarks"])
    json.dumps(result, allow_nan=False)
    return detection


def row(x=.2, y=.1, width=.2, height=.3, confidence=.95):
    return [x, y, width, height, x, y, x + width, y, x + width / 2, y + height / 2,
            x, y + height, x + width, y + height, confidence]


class Detector:
    def __init__(self, normalized_rows=()):
        self.rows = normalized_rows
        self.samples = []
        self.sizes = []

    def setInputSize(self, size):
        self.sizes.append(size)

    def detect(self, bgr):
        assert bgr.dtype == np.uint8 and bgr.flags.c_contiguous
        assert bgr.shape[:2] == self.sizes[-1][::-1]
        self.samples.append(bgr.copy())
        rows = np.array(self.rows, dtype=np.float64).reshape(-1, 15)
        rows[:, :14:2] *= bgr.shape[1]
        rows[:, 1:14:2] *= bgr.shape[0]
        return 1, rows if len(rows) else None


@pytest.fixture
def detector(monkeypatch):
    native = Detector([row()])
    monkeypatch.setattr(face, "load_detector", lambda: native)
    return native


@pytest.mark.parametrize("size,expected", [((2560, 1600), [(1280, 800), (640, 400), (320, 200)]),
    ((701, 997), [(701, 997), (449, 640), (224, 320)]),
    ((640, 360), [(640, 360), (320, 180)]), ((200, 150), [(200, 150)]),
    ((1, 1), [(1, 1)]), ((10000, 1), [(1280, 1), (640, 1), (320, 1)])])
def test_detection_scales_are_bounded_unique_and_never_upscaled(size, expected):
    assert face.detection_sizes(*size) == expected


def test_face_task_metrics_multiscale_and_no_edit_or_file_outputs(data, monkeypatch, detector):
    def forbidden(*args, **kwargs):
        pytest.fail("face detection called the editing/encoding pipeline")
    monkeypatch.setattr("studio_worker.rendering.render", forbidden)
    monkeypatch.setattr("studio_worker.rendering.encode", forbidden)
    pixels = np.full((1300, 1701, 3), [10, 80, 190], dtype=np.uint8)
    task = face_task(data, pixels)
    path = data / task["input"]["storageKey"]
    before = (path.read_bytes(), path.stat().st_mtime_ns, sorted(data.rglob("*")), deepcopy(task))
    stages = []
    result = execute_task(task, data, Limits(), lambda stage, value: stages.append((stage, value)))
    detection = assert_schema(result)
    assert detection["sourceSha256"] == task["input"]["sha256"]
    assert (detection["width"], detection["height"]) == (1701, 1300)
    assert detector.sizes == [(1280, 978), (640, 489), (320, 244)]
    assert len(detection["faces"]) == 1 and not detection["truncated"]
    candidate = detection["faces"][0]
    assert [candidate[k] for k in ("x", "y", "width", "height")] == pytest.approx([.2, .1, .2, .3])
    assert np.all(detector.samples[0] == [190, 80, 10])  # OpenCV receives BGR.
    assert before == (path.read_bytes(), path.stat().st_mtime_ns, sorted(data.rglob("*")), task)
    assert [value for _, value in stages] == sorted(value for _, value in stages)
    assert stages[-1] == ("FACE_DETECTION_READY", .98)


@pytest.mark.parametrize("count,truncated", [(0, False), (20, False), (21, True), (35, True)])
def test_global_nms_deduplicates_before_counting_truncation(data, detector, count, truncated):
    detector.rows = [row((i % 7) / 7, (i // 7) / 6, .08, .1, .99 - i * .003) for i in range(count)]
    task = face_task(data, np.zeros((640, 640, 3), dtype=np.uint8))
    detection = assert_schema(execute_task(task, data, Limits()))
    assert len(detection["faces"]) == min(count, 20) and detection["truncated"] is truncated
    assert detector.sizes == [(640, 640), (320, 320)]


def test_nms_ties_are_stable_and_candidates_are_clipped(data, detector):
    detector.rows = [row(.6, .1), row(.2, .1), row(.201, .101, confidence=.94),
                     row(-.1, .7, .3, .5, .92), row(1.1, .1, confidence=.99), row(confidence=.849)]
    pixels = np.zeros((64, 64, 3), dtype=np.uint8)
    first = assert_schema(execute_task(face_task(data, pixels), data, Limits()))
    detector.rows.reverse()
    second = assert_schema(execute_task(face_task(data, pixels), data, Limits()))
    assert first["faces"] == second["faces"]
    assert len(first["faces"]) == 3
    assert first["faces"][0]["x"] == pytest.approx(.2)
    clipped = first["faces"][-1]
    assert [clipped[k] for k in ("x", "y", "width", "height")] == pytest.approx([0, .7, .2, .3])
    assert clipped["landmarks"][0][0] == 0 and clipped["landmarks"][-1][1] == 1


@pytest.mark.parametrize("orientation", range(1, 9))
def test_detection_uses_exif_normalized_original_pixels(data, detector, orientation):
    pixels = np.arange(5 * 9 * 3, dtype=np.uint8).reshape(5, 9, 3)
    expected = {1: pixels, 2: pixels[:, ::-1], 3: pixels[::-1, ::-1], 4: pixels[::-1],
                5: pixels.transpose(1, 0, 2), 6: np.rot90(pixels, -1),
                7: pixels.transpose(1, 0, 2)[::-1, ::-1], 8: np.rot90(pixels, 1)}[orientation]
    detection = assert_schema(execute_task(face_task(data, pixels, orientation=orientation), data, Limits()))
    assert (detection["width"], detection["height"]) == expected.shape[1::-1]
    assert_native_padding(detector.samples[-1], expected[..., ::-1])


def test_jpeg_exif_and_icc_use_shared_decoder(data, detector):
    pixels = np.arange(12 * 18 * 3, dtype=np.uint8).reshape(12, 18, 3)
    task = face_task(data, pixels, image_format="JPEG", orientation=6)
    path = data / task["input"]["storageKey"]
    with Image.open(path) as original:
        original.save(path, format="JPEG", exif=original.getexif(), icc_profile=SRGB_PROFILE)
    respec(task, path)
    expected = decode_image(path, Limits())
    assert expected.metadata["colorPolicy"] == "embedded-icc-to-srgb"
    detection = assert_schema(execute_task(task, data, Limits()))
    assert (detection["width"], detection["height"]) == (12, 18)
    assert_native_padding(detector.samples[0], np.asarray(expected.image)[..., ::-1])
    expected.image.close()


def test_rgba_composites_before_resampling_and_hides_transparent_rgb(data, detector):
    pixels = np.full((360, 600, 4), [30, 90, 170, 0], dtype=np.uint8)
    execute_task(face_task(data, pixels), data, Limits())
    assert all(np.all(sample == 255) for sample in detector.samples)
    assert detector.sizes == [(600, 360), (320, 192)]


def test_raw_uses_linear_to_srgb_adapter_and_monotonic_progress(data, monkeypatch, detector):
    pixels = np.tile(np.array([0, 32768, 65535], np.uint16), (4, 7, 1))
    monkeypatch.setattr(face, "decode_image", lambda *_: Decoded(pixels, {"width": 7, "height": 4}, True))
    stages = []
    detection = assert_schema(execute_task(face_task(data), data, Limits(), lambda _, value: stages.append(value)))
    assert (detection["width"], detection["height"]) == (7, 4)
    assert_native_padding(detector.samples[0], np.tile(np.array([255, 188, 0], np.uint8), (4, 7, 1)))
    assert stages == sorted(stages)


@pytest.mark.parametrize("mutate,code", [
    (lambda t: t["job"]["request"].update(recipe={}), "INVALID_ANALYSIS_REQUEST"),
    (lambda t: t["job"]["request"].update(modelPath="private.onnx"), "INVALID_ANALYSIS_REQUEST"),
    (lambda t: t["job"].update(photoId=None), "INVALID_ANALYSIS_PHOTO"),
    (lambda t: t["job"].update(revisionId="private-invalid-revision"), "INVALID_ANALYSIS_REVISION"),
    (lambda t: t["job"].update(id=str(uuid.uuid4())), "INVALID_OUTPUT_PREFIX"),
    (lambda t: t.update(attemptId=str(uuid.uuid4())), "INVALID_OUTPUT_PREFIX"),
    (lambda t: t.update(outputPrefix=None), "INVALID_OUTPUT_PREFIX"),
    (lambda t: t.update(outputPrefix="tmp/../../"), "UNSAFE_STORAGE_PATH"),
    (lambda t: t["input"].update(storageKey="originals/../secret"), "UNSAFE_STORAGE_PATH"),
    (lambda t: t["input"].update(storageKey="tmp/private.png"), "UNSAFE_STORAGE_PATH"),
    (lambda t: t["input"].update(sha256="A" * 64), "INVALID_INPUT_HASH"),
    (lambda t: t["input"].update(sha256="0" * 64), "INPUT_INTEGRITY_FAILED"),
])
def test_invalid_face_task_fails_before_decoding_or_loading_model(data, monkeypatch, mutate, code):
    task = face_task(data)
    mutate(task)
    monkeypatch.setattr(face, "decode_image", lambda *_: pytest.fail("unsafe task decoded"))
    monkeypatch.setattr(face, "load_detector", lambda: pytest.fail("unsafe task loaded model"))
    with pytest.raises(WorkerError, match=f"^{code}$"):
        execute_task(task, data, Limits())
    assert not (data / "tmp").exists()


@pytest.mark.parametrize("stage", ["DECODED", "LOAD_FACE_MODEL", "FACE_DETECT", "VERIFY_SOURCE"])
def test_original_mutation_never_publishes_candidates(data, detector, stage):
    task = face_task(data)
    path = data / task["input"]["storageKey"]
    def mutate(current, _):
        if current == stage:
            content = bytearray(path.read_bytes())
            content[-1] ^= 1
            path.write_bytes(content)
    with pytest.raises(WorkerError, match="INPUT_INTEGRITY_FAILED"):
        execute_task(task, data, Limits(), mutate)


@pytest.mark.parametrize("limits,code", [(Limits(max_pixels=47), "IMAGE_TOO_LARGE"),
    (Limits(max_file_bytes=1), "INPUT_TOO_LARGE"), (Limits(memory_bytes=128 * 1024**2), "MEMORY_BUDGET_EXCEEDED")])
def test_face_resource_preflight(data, monkeypatch, limits, code):
    monkeypatch.setattr(face, "load_detector", lambda: pytest.fail("over-budget task loaded model"))
    with pytest.raises(WorkerError, match=code):
        execute_task(face_task(data), data, limits)


def test_invalid_icc_fails_in_shared_decoder(data, monkeypatch):
    task = face_task(data)
    path = data / task["input"]["storageKey"]
    with Image.new("RGB", (8, 6)) as image:
        image.save(path, icc_profile=b"invalid profile")
    respec(task, path)
    monkeypatch.setattr(face, "load_detector", lambda: pytest.fail("invalid ICC loaded model"))
    with pytest.raises(WorkerError, match="UNSUPPORTED_COLOR_PROFILE"):
        execute_task(task, data, Limits())


@pytest.mark.parametrize("rows", [np.zeros((2, 14)), np.zeros((2, 16)), np.zeros((1, 1, 15)),
    np.array([row(confidence=float("nan"))]), np.array([row(width=float("inf"))]),
    np.array([row(width=0)]), np.array([row(height=-1)]), np.array([row(confidence=1.01)]),
    np.array([row(confidence=-.01)]), np.ones((5001, 15)), [[0] * 15], np.ones((1, 15), dtype=np.int32)])
def test_malformed_native_output_is_a_bounded_failure(data, monkeypatch, rows):
    native = SimpleNamespace(setInputSize=lambda _: None, detect=lambda _: (1, rows))
    monkeypatch.setattr(face, "load_detector", lambda: native)
    with pytest.raises(WorkerError, match="^FACE_INVALID_RESULT$") as caught:
        execute_task(face_task(data), data, Limits())
    assert not caught.value.retryable


@pytest.mark.parametrize("failure,code", [(RuntimeError("private filename and native details"), "FACE_DETECTION_FAILED"),
                                        (MemoryError(), "MEMORY_BUDGET_EXCEEDED")])
def test_inference_errors_never_leak_native_messages(data, monkeypatch, failure, code):
    def fail(_):
        raise failure
    native = SimpleNamespace(setInputSize=lambda _: None, detect=fail)
    monkeypatch.setattr(face, "load_detector", lambda: native)
    with pytest.raises(WorkerError, match=f"^{code}$"):
        execute_task(face_task(data), data, Limits())


def test_model_bytes_missing_hash_mismatch_oversize_and_no_fallback(tmp_path, monkeypatch):
    path = tmp_path / "model.onnx"
    monkeypatch.setattr(face, "MODEL_PATH", path)
    with pytest.raises(WorkerError, match="FACE_MODEL_MISSING"):
        face._verified_model()
    for content in (b"bad model", b"x" * face.MODEL_BYTES, b"x" * (face.MODEL_BYTES + 1)):
        path.write_bytes(content)
        with pytest.raises(WorkerError, match="FACE_MODEL_INVALID"):
            face._verified_model()
    assert not face.face_detection_available()


def test_optional_dependency_missing_wrong_version_and_cpu_settings(monkeypatch):
    def unavailable(_):
        raise importlib.metadata.PackageNotFoundError("private installation path")
    monkeypatch.setattr(face.importlib.metadata, "version", unavailable)
    with pytest.raises(WorkerError, match="^FACE_DEPENDENCY_UNAVAILABLE$"):
        face._opencv()
    assert not face.face_detection_available()
    calls = []
    cv = SimpleNamespace(__version__="4.13.0", setNumThreads=lambda value: calls.append(("threads", value)),
                         ocl=SimpleNamespace(setUseOpenCL=lambda value: calls.append(("opencl", value))))
    monkeypatch.setattr(face.importlib, "import_module", lambda _: cv)
    monkeypatch.setattr(face.importlib.metadata, "version", lambda _: "4.12.0.88")
    with pytest.raises(WorkerError, match="FACE_DEPENDENCY_VERSION_MISMATCH"):
        face._opencv()
    monkeypatch.setattr(face.importlib.metadata, "version", lambda _: face.OPENCV_VERSION)
    assert face._opencv() is cv
    assert calls == [("threads", 1), ("opencl", False)]


@pytest.mark.parametrize("stage", ["create", "inference", "bad-output", "ok"])
def test_capability_requires_real_load_and_successful_warmup(monkeypatch, stage):
    calls = []
    def detect(bgr):
        calls.append("inference")
        assert bgr.shape == (320, 320, 3)
        if stage == "inference":
            raise RuntimeError("private native error")
        return (1, np.zeros((1, 14))) if stage == "bad-output" else (1, None)
    def create(*args):
        calls.append("create")
        assert args[0] == "onnx" and args[1].tobytes() == b"verified-model"
        assert args[2].size == 0 and args[3:] == ((320, 320), .85, .3, 5000, 3, 0)
        if stage == "create":
            raise RuntimeError("private filename")
        return SimpleNamespace(setInputSize=lambda _: None, detect=detect)
    cv = SimpleNamespace(FaceDetectorYN=SimpleNamespace(create=create),
                         dnn=SimpleNamespace(DNN_BACKEND_OPENCV=3, DNN_TARGET_CPU=0))
    monkeypatch.setattr(face, "_opencv", lambda: cv)
    monkeypatch.setattr(face, "_verified_model", lambda: b"verified-model")
    assert face.face_detection_available() is (stage == "ok")
    assert calls == (["create"] if stage == "create" else ["create", "inference"])
    if stage != "ok":
        with pytest.raises(WorkerError, match="^FACE_MODEL_LOAD_FAILED$"):
            face.load_detector()


@pytest.fixture
def native_runtime():
    try:
        face._opencv()
        face._verified_model()
    except WorkerError as error:
        if error.code in {"FACE_DEPENDENCY_UNAVAILABLE", "FACE_MODEL_MISSING"}:
            pytest.skip("optional pinned YuNet runtime/model is not installed")
        raise


@pytest.mark.parametrize("shape", [(96,96,3), (1,1,3), (6,8,3), (31,31,3), (32,32,3), (33,33,3), (64,64,3), (1,1280,3), (1280,1,3)])
def test_real_model_no_face_and_tiny_input_are_valid_empty_results(data, native_runtime, shape):
    for repeat in range(3):
        result = execute_task(face_task(data, np.zeros(shape, dtype=np.uint8)), data, Limits())
        detection = assert_schema(result)
        assert detection["faces"] == [] and not detection["truncated"]


def test_real_nasa_single_and_two_faces_are_stable(data, native_runtime):
    path = Path(__file__).resolve().parents[2] / "verification/r8-model/astronaut.png"
    if not path.is_file():
        pytest.skip("licensed NASA acceptance fixture is supplied separately")
    with Image.open(path) as image:
        pixels = np.asarray(image.convert("RGB")).copy()
    for expected, pixels in ((1, pixels), (2, np.concatenate((pixels, pixels), axis=1))):
        task = face_task(data, pixels)
        result = execute_task(task, data, Limits())
        detection = assert_schema(result)
        assert len(detection["faces"]) == expected and not detection["truncated"]
        repeat = execute_task(task, data, Limits())
        assert detection == repeat["metrics"]["faceDetection"]
    assert not (data / "tmp").exists()


def test_real_exif6_normalizes_to_512x640_and_never_uses_network(data, monkeypatch, native_runtime):
    import socket
    import requests
    path = Path(__file__).resolve().parents[2] / "verification/r8-model/astronaut.png"
    if not path.is_file():
        pytest.skip("licensed NASA acceptance fixture is supplied separately")
    with Image.open(path) as image:
        pixels = np.asarray(image.convert("RGB")).copy()
    assert pixels.shape == (512, 512, 3)
    canonical = np.full((640, 512, 3), 255, dtype=np.uint8)
    canonical[64:576] = pixels
    def forbidden(*args, **kwargs):
        pytest.fail("offline face detection attempted a network request")
    monkeypatch.setattr(socket, "create_connection", forbidden)
    monkeypatch.setattr(requests.sessions.Session, "request", forbidden)
    upright = assert_schema(execute_task(face_task(data, canonical), data, Limits()))
    # Store a 640x512 sideways raster; EXIF6 restores the 512x640 original canvas.
    task = face_task(data, np.rot90(canonical, 1), orientation=6)
    oriented = assert_schema(execute_task(task, data, Limits()))
    assert (oriented["width"], oriented["height"]) == (512, 640)
    assert (oriented["detectorWidth"], oriented["detectorHeight"]) == (512, 640)
    assert len(oriented["faces"]) == 1 and oriented["faces"] == upright["faces"]


def assert_native_padding(actual, original):
    h, w = original.shape[:2]
    assert actual.shape == (max(64, h), max(64, w), 3)
    np.testing.assert_array_equal(actual[:h, :w], original)
    assert not actual[h:, :].any() and not actual[:h, w:].any()


def test_tiny_native_padding_preserves_pixels_and_original_coordinates():
    bgr = np.arange(6*8*3, dtype=np.uint8).reshape(6,8,3)
    source = bgr.copy()
    rows = np.array([[1, 1, 4, 3, 2, 2, 4, 2, 3, 3, 2, 3, 4, 3, .99]], dtype=np.float32)
    sizes = []
    def detect(actual):
        assert_native_padding(actual, source)
        return 1, rows
    detector = SimpleNamespace(setInputSize=sizes.append, detect=detect)
    actual = face._detect_rows(detector, bgr)
    assert sizes == [(64,64)]
    np.testing.assert_array_equal(bgr, source)
    np.testing.assert_array_equal(actual, rows)
    candidates = face._candidates(actual,8,6)
    assert len(candidates)==1
    assert [candidates[0][k] for k in ['x','y','width','height']] == pytest.approx([1/8,1/6,4/8,3/6])


def test_regular_native_input_is_not_padded_or_copied():
    bgr = np.zeros((64,81,3), dtype=np.uint8)
    def detect(actual):
        assert actual is bgr
        return 1, None
    detector = SimpleNamespace(setInputSize=lambda size: None, detect=detect)
    assert face._detect_rows(detector,bgr).shape == (0,15)
