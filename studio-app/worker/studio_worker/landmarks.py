"""Optional, local CPU 478-point face landmarks. No model downloads or edits."""
import hashlib
from io import BytesIO
import importlib
import importlib.metadata
import math
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time

import numpy as np
from PIL import Image

from . import face
from .expression import extract_expression
from .analysis import _normalized_image, validate_analysis_task
from .errors import WorkerError
from .imaging import decode_image
from .process_guard import ProcessGuard

VERSION = 'mediapipe-landmarks-v1'
MEDIAPIPE_VERSION = '0.10.32'
MODEL_PATH = Path(__file__).resolve().parent.parent / 'models' / 'face_landmarker.task'
MODEL_SHA256 = '64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff'
MODEL_BYTES = 3758596
SELFTEST_PATH = MODEL_PATH.with_name('face-landmarker-selftest.png')
# Filled from the reproducible public NASA crop, recorded in the model manifest.
SELFTEST_SHA256 = 'fd64e5eba1c234ac4c0837189ac607e7b1efb6fa7f5f023194fb377ec07f98eb'
CROP_EDGE = 512
CROP_EXPANSION = 1.6
POINT_COUNT = 478


def _verified_model():
    try:
        with MODEL_PATH.open('rb') as stream:
            model = stream.read(MODEL_BYTES + 1)
    except FileNotFoundError:
        raise WorkerError('LANDMARK_MODEL_MISSING') from None
    except OSError:
        raise WorkerError('LANDMARK_MODEL_INVALID') from None
    if len(model) != MODEL_BYTES or hashlib.sha256(model).hexdigest() != MODEL_SHA256:
        raise WorkerError('LANDMARK_MODEL_INVALID')
    return model


def _dependency_version():
    try:
        version = importlib.metadata.version('mediapipe')
    except Exception:
        raise WorkerError('LANDMARK_DEPENDENCY_UNAVAILABLE') from None
    if version != MEDIAPIPE_VERSION:
        raise WorkerError('LANDMARK_DEPENDENCY_VERSION_MISMATCH')


def _mediapipe():
    _dependency_version()
    try:
        mp = importlib.import_module('mediapipe')
    except Exception:
        raise WorkerError('LANDMARK_DEPENDENCY_UNAVAILABLE') from None
    if mp.__version__ != MEDIAPIPE_VERSION:
        raise WorkerError('LANDMARK_DEPENDENCY_VERSION_MISMATCH')
    return mp


def load_landmarker():
    model = _verified_model()
    mp = _mediapipe()
    try:
        options = mp.tasks.vision.FaceLandmarkerOptions(
            base_options=mp.tasks.BaseOptions(model_asset_buffer=model,
                delegate=mp.tasks.BaseOptions.Delegate.CPU),
            running_mode=mp.tasks.vision.RunningMode.IMAGE, num_faces=1,
            min_face_detection_confidence=.5, min_face_presence_confidence=.5,
            output_face_blendshapes=True, output_facial_transformation_matrixes=False)
        return mp, mp.tasks.vision.FaceLandmarker.create_from_options(options)
    except MemoryError:
        raise WorkerError('MEMORY_BUDGET_EXCEEDED') from None
    except Exception:
        raise WorkerError('LANDMARK_MODEL_LOAD_FAILED') from None


def crop_box(candidate, width, height):
    """Integer crop in EXIF-normalized original pixels; clipped, never padded."""
    center_x = (candidate['x'] + candidate['width'] / 2) * width
    center_y = (candidate['y'] + candidate['height'] / 2) * height
    side = max(candidate['width'] * width, candidate['height'] * height) * CROP_EXPANSION
    return (max(0, math.floor(center_x - side / 2)), max(0, math.floor(center_y - side / 2)),
            min(width, math.ceil(center_x + side / 2)), min(height, math.ceil(center_y + side / 2)))


def map_mesh(points, box, width, height):
    """Reject invalid values; clipping would hide a model/crop failure."""
    if len(points) != POINT_COUNT:
        return None
    mesh = []
    for point in points:
        values = (point.x, point.y, point.z)
        if any(type(v) not in (int, float) or not math.isfinite(v) for v in values):
            return None
        if not (0 <= point.x <= 1 and 0 <= point.y <= 1):
            return None
        x = (box[0] + point.x * (box[2] - box[0])) / width
        y = (box[1] + point.y * (box[3] - box[1])) / height
        if not (0 <= x <= 1 and 0 <= y <= 1):
            return None
        mesh.append([x, y])
    return mesh


def infer_features(mp, landmarker, image, candidate):
    box = crop_box(candidate, *image.size)
    if box[2] <= box[0] or box[3] <= box[1]:
        return None
    with image.crop(box) as crop:
        crop.thumbnail((CROP_EDGE, CROP_EDGE), Image.Resampling.LANCZOS)
        try:
            pixels = np.ascontiguousarray(crop, dtype=np.uint8)
            result = landmarker.detect(mp.Image(image_format=mp.ImageFormat.SRGB, data=pixels))
        except MemoryError:
            raise WorkerError('MEMORY_BUDGET_EXCEEDED') from None
        except Exception:
            # An execution failure is not a successful empty detection.
            raise WorkerError('LANDMARK_INFERENCE_FAILED') from None
    if len(result.face_landmarks) != 1:
        return None
    mesh = map_mesh(result.face_landmarks[0], box, *image.size)
    return None if mesh is None else {'mesh': mesh, 'expression': extract_expression(result)}


def execute_face_landmarks(task, storage, limits, progress):
    started = time.monotonic()
    validate_analysis_task(task, storage, version=VERSION)
    progress('VERIFY_INPUT', 0)
    path = storage.verify_input(task['input'], limits.max_file_bytes)
    progress('DECODE', .1)
    decoded = decode_image(path, limits)
    progress('DECODED', .25)
    image = _normalized_image(decoded, progress)
    landmarker = None
    try:
        if image.mode not in {'RGB', 'RGBA'}:
            raise WorkerError('INVALID_ANALYSIS_PIXELS')
        if image.mode == 'RGBA':
            background = Image.new('RGB', image.size, 'white')
            try:
                with image.getchannel('A') as alpha:
                    background.paste(image, mask=alpha)
            except BaseException:
                background.close()
                raise
            image.close()
            image = background
        sizes = face.detection_sizes(*image.size)
        progress('LOAD_FACE_MODEL', .36)
        detector = face.load_detector()
        progress('LOAD_LANDMARK_MODEL', .38)
        mp, landmarker = load_landmarker()
        candidates = []
        for index, size in enumerate(sizes):
            with image.resize(size, Image.Resampling.LANCZOS, reducing_gap=3.0) as sample:
                bgr = np.ascontiguousarray(np.asarray(sample)[..., ::-1])
                rows = face._detect_rows(detector, bgr)
            candidates.extend(face._candidates(rows, *size))
            progress('FACE_DETECT', min(.6, .4 + .2 * (index + 1) / len(sizes)))
        candidates, truncated = face.merge_candidates(candidates)
        faces = []
        skipped = 0
        for index, candidate in enumerate(candidates):
            progress('FACE_LANDMARKS', .6 + .28 * index / len(candidates))
            features = infer_features(mp, landmarker, image, candidate)
            if features is None:
                skipped += 1
            else:
                faces.append({**candidate, 'id': f'face-{len(faces) + 1}', **features})
            progress('FACE_LANDMARKS', .6 + .28 * (index + 1) / len(candidates))
        detection = {'version': VERSION, 'sourceSha256': task['input']['sha256'],
            'modelSha256': MODEL_SHA256, 'detectorModelSha256': face.MODEL_SHA256,
            'width': image.width, 'height': image.height,
            'detectorWidth': sizes[0][0], 'detectorHeight': sizes[0][1],
            'truncated': truncated, 'skippedFaces': skipped, 'faces': faces}
        progress('VERIFY_SOURCE', .9)
        storage.verify_input(task['input'], limits.max_file_bytes)
        progress('FACE_LANDMARKS_READY', .98)
        return {'outputs': [], 'metrics': {'faceDetection': detection,
            'analysisMs': round((time.monotonic() - started) * 1000), 'decoderVersion': 'cpu-m1'}}
    finally:
        image.close()
        if landmarker is not None:
            landmarker.close()


def _self_test():
    """Positive inference reaches the mesh graph, unlike a blank-image probe."""
    sample = SELFTEST_PATH.read_bytes()
    if hashlib.sha256(sample).hexdigest() != SELFTEST_SHA256:
        raise WorkerError('LANDMARK_SELFTEST_INVALID')
    detector = face.load_detector()
    mp, native = load_landmarker()
    try:
        with Image.open(BytesIO(sample)) as source:
            image = source.convert('RGB')
        with image:
            rows = face._detect_rows(detector, np.ascontiguousarray(np.asarray(image)[..., ::-1]))
            candidates, _ = face.merge_candidates(face._candidates(rows, *image.size))
            if len(candidates) != 1 or infer_features(mp, native, image, candidates[0]) is None:
                raise WorkerError('LANDMARK_SELFTEST_FAILED')
    finally:
        native.close()


def landmarks_available():
    """Fail closed in a bounded child, including native crash, timeout or missing files."""
    try:
        _dependency_version()
        _verified_model()
        face._verified_model()
        allowed = {'SYSTEMROOT', 'WINDIR', 'PATH', 'TEMP', 'TMP', 'LANG', 'LC_ALL'}
        env = {k: v for k, v in os.environ.items() if k.upper() in allowed}
        env.update(PYTHONUTF8='1', PYTHONUNBUFFERED='1', PYTHONDONTWRITEBYTECODE='1',
                   OMP_NUM_THREADS='1', OPENBLAS_NUM_THREADS='1')
        with tempfile.TemporaryDirectory(prefix='studio-landmark-probe-') as cache:
            env['MPLCONFIGDIR'] = cache
            env['MPLBACKEND'] = 'Agg'
            child = subprocess.Popen([sys.executable, '-m', 'studio_worker.landmarks'],
                cwd=Path(__file__).resolve().parent.parent, env=env, stdin=subprocess.DEVNULL,
                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                creationflags=subprocess.CREATE_NO_WINDOW if os.name == 'nt' else 0)
            guard = None
            try:
                guard = ProcessGuard(child, 512 * 1024**2)
                output, _ = child.communicate(timeout=30)
                return child.returncode == 0 and output.strip() == b'LANDMARKS_READY'
            finally:
                if child.poll() is None:
                    child.kill()
                child.communicate(timeout=5)
                if guard is not None:
                    guard.close()
    except Exception:
        return False


if __name__ == '__main__':
    try:
        _self_test()
        print('LANDMARKS_READY')
    except Exception:
        sys.exit(1)

