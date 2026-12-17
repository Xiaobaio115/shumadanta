"""Offline YuNet face candidates in EXIF-normalized original coordinates.

The optional native dependency is imported only on a face task/capability probe.
No model downloads, recipe operations, output artifacts or identity recognition.
"""
import hashlib
import importlib
import importlib.metadata
from pathlib import Path
import time

import numpy as np
from PIL import Image

from .analysis import _normalized_image, validate_analysis_task
from .errors import WorkerError
from .imaging import decode_image

VERSION = "yunet-face-v1"
MODEL_PATH = Path(__file__).resolve().parent.parent / "models" / "face_detection_yunet_2023mar.onnx"
MODEL_SHA256 = "8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4"
MODEL_BYTES = 232589
OPENCV_DISTRIBUTION = "opencv-python-headless"
OPENCV_VERSION = "4.13.0.92"
NUMPY_VERSION = "2.3.5"
SCALE_EDGES = (1280, 640, 320)
SCORE_THRESHOLD = .85
NMS_THRESHOLD = .3
TOP_K = 5000  # Per-scale native proposal/output bound, before global NMS.
MAX_FACES = 20


def _opencv():
    try:
        installed = importlib.metadata.version(OPENCV_DISTRIBUTION)
        cv = importlib.import_module("cv2")
    except Exception:
        raise WorkerError("FACE_DEPENDENCY_UNAVAILABLE") from None
    if installed != OPENCV_VERSION or cv.__version__ != "4.13.0" or np.__version__ != NUMPY_VERSION:
        raise WorkerError("FACE_DEPENDENCY_VERSION_MISMATCH")
    try:
        cv.setNumThreads(1)
        cv.ocl.setUseOpenCL(False)
    except Exception:
        raise WorkerError("FACE_DEPENDENCY_UNAVAILABLE") from None
    return cv


def _verified_model():
    try:
        # Bound the read; use exactly these verified bytes for native loading.
        with MODEL_PATH.open("rb") as source:
            model = source.read(MODEL_BYTES + 1)
    except FileNotFoundError:
        raise WorkerError("FACE_MODEL_MISSING") from None
    except OSError:
        raise WorkerError("FACE_MODEL_INVALID") from None
    if len(model) != MODEL_BYTES or hashlib.sha256(model).hexdigest() != MODEL_SHA256:
        raise WorkerError("FACE_MODEL_INVALID")
    return model


def _detect_rows(detector, bgr):
    try:
        # The pinned CPU model can return invalid native rows when either side
        # is <=32. Pad tiny/strip inputs to 64 without rescaling or moving pixels;
        # candidates remain in source pixel coordinates and are clipped below.
        height, width = bgr.shape[:2]
        if min(height, width) < 64:
            padded = np.zeros((max(64, height), max(64, width), 3), dtype=bgr.dtype)
            padded[:height, :width] = bgr
            bgr = padded
        detector.setInputSize((bgr.shape[1], bgr.shape[0]))
        status, rows = detector.detect(bgr)
    except MemoryError:
        raise WorkerError("MEMORY_BUDGET_EXCEEDED") from None
    except Exception:
        raise WorkerError("FACE_DETECTION_FAILED") from None
    if status != 1:
        raise WorkerError("FACE_DETECTION_FAILED")
    if rows is None:
        return np.empty((0, 15), dtype=np.float32)
    if (not isinstance(rows, np.ndarray) or rows.ndim != 2 or rows.shape[1] != 15
            or len(rows) > TOP_K or rows.dtype.kind != "f" or not np.isfinite(rows).all()
            or np.any(rows[:, 2:4] <= 0) or np.any(rows[:, 14] < 0) or np.any(rows[:, 14] > 1)):
        raise WorkerError("FACE_INVALID_RESULT")
    return rows


def load_detector():
    cv = _opencv()
    model = _verified_model()
    try:
        detector = cv.FaceDetectorYN.create(
            "onnx", np.frombuffer(model, dtype=np.uint8), np.empty(0, dtype=np.uint8),
            (320, 320), SCORE_THRESHOLD, NMS_THRESHOLD, TOP_K,
            cv.dnn.DNN_BACKEND_OPENCV, cv.dnn.DNN_TARGET_CPU)
        # Creating a DNN alone need not initialize its layers. Require real CPU
        # inference before registration, and again in the isolated task process.
        _detect_rows(detector, np.zeros((320, 320, 3), dtype=np.uint8))
    except MemoryError:
        raise WorkerError("MEMORY_BUDGET_EXCEEDED") from None
    except WorkerError as error:
        if error.code == "MEMORY_BUDGET_EXCEEDED":
            raise
        raise WorkerError("FACE_MODEL_LOAD_FAILED") from None
    except Exception:
        raise WorkerError("FACE_MODEL_LOAD_FAILED") from None
    return detector


def face_detection_available():
    try:
        load_detector()
        return True
    except WorkerError:
        return False


def detection_sizes(width, height):
    edge = max(width, height)
    sizes = []
    for maximum in SCALE_EDGES:
        size = ((max(1, width * maximum // edge), max(1, height * maximum // edge))
                if edge > maximum else (width, height))
        if size not in sizes:
            sizes.append(size)
    return sizes


def _candidates(rows, width, height):
    candidates = []
    for row in rows:
        confidence = float(row[14])
        if confidence < SCORE_THRESHOLD:
            continue
        x, y, w, h = map(float, row[:4])
        left, top = max(0., min(1., x / width)), max(0., min(1., y / height))
        right = max(0., min(1., (x + w) / width))
        bottom = max(0., min(1., (y + h) / height))
        if right <= left or bottom <= top:
            continue  # No visible portion in the original photo.
        landmarks = [[max(0., min(1., float(row[4 + i * 2]) / width)),
                      max(0., min(1., float(row[5 + i * 2]) / height))] for i in range(5)]
        candidates.append({"x": left, "y": top, "width": right - left,
                           "height": bottom - top, "confidence": confidence, "landmarks": landmarks})
    return candidates


def _iou(a, b):
    width = max(0., min(a["x"] + a["width"], b["x"] + b["width"]) - max(a["x"], b["x"]))
    height = max(0., min(a["y"] + a["height"], b["y"] + b["height"]) - max(a["y"], b["y"]))
    intersection = width * height
    union = a["width"] * a["height"] + b["width"] * b["height"] - intersection
    return intersection / union if union > 0 else 0.


def merge_candidates(candidates):
    # Geometric tie-breaks make equal-confidence IDs independent of scale order.
    ranked = sorted(candidates, key=lambda item: (-item["confidence"], item["x"], item["y"],
                    item["width"], item["height"], tuple(value for point in item["landmarks"] for value in point)))
    kept = []
    for candidate in ranked:
        if any(_iou(candidate, previous) > NMS_THRESHOLD for previous in kept):
            continue
        if len(kept) == MAX_FACES:
            return kept, True  # A 21st survivor establishes truncation, in bounded work.
        kept.append({"id": f"face-{len(kept) + 1}", **candidate})
    return kept, False


def execute_face_detection(task, storage, limits, progress):
    started = time.monotonic()
    validate_analysis_task(task, storage, version=VERSION)
    progress("VERIFY_INPUT", 0)
    path = storage.verify_input(task["input"], limits.max_file_bytes)
    progress("DECODE", .1)
    decoded = decode_image(path, limits)
    progress("DECODED", .25)
    image = _normalized_image(decoded, progress)
    try:
        if image.mode not in {"RGB", "RGBA"}:
            raise WorkerError("INVALID_ANALYSIS_PIXELS")
        if image.mode == "RGBA":
            # Match CPU analysis: composite on white before resizing. Hidden RGB
            # must not create face candidates in transparent pixels.
            background = Image.new("RGB", image.size, "white")
            try:
                with image.getchannel("A") as alpha:
                    background.paste(image, mask=alpha)
            except BaseException:
                background.close()
                raise
            image.close()
            image = background
        sizes = detection_sizes(*image.size)
        progress("LOAD_FACE_MODEL", .36)
        detector = load_detector()
        candidates = []
        for index, size in enumerate(sizes):
            with image.resize(size, Image.Resampling.LANCZOS, reducing_gap=3.0) as sample:
                bgr = np.ascontiguousarray(np.asarray(sample)[..., ::-1])
                rows = _detect_rows(detector, bgr)
            candidates.extend(_candidates(rows, *size))
            progress("FACE_DETECT", .4 + .4 * (index + 1) / len(sizes))
        faces, truncated = merge_candidates(candidates)
        detection = {"version": VERSION, "sourceSha256": task["input"]["sha256"],
                     "modelSha256": MODEL_SHA256, "width": image.width, "height": image.height,
                     "detectorWidth": sizes[0][0], "detectorHeight": sizes[0][1],
                     "truncated": truncated, "faces": faces}
        progress("VERIFY_SOURCE", .9)
        storage.verify_input(task["input"], limits.max_file_bytes)
        progress("FACE_DETECTION_READY", .98)
        return {"outputs": [], "metrics": {"faceDetection": detection,
                "analysisMs": round((time.monotonic() - started) * 1000), "decoderVersion": "cpu-m1"}}
    finally:
        image.close()
