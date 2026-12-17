"""Local CPU semantic segmentation for subject / hair masks.

The model is MediaPipe's `selfie_multiclass_256x256` (Apache-2.0, shipped with
its licence notice). It classifies every pixel into background, hair,
body-skin, face-skin, clothes and accessories. We turn that into a soft alpha
table covering the whole frame so the existing tile renderer can composite a
subject mask without any geometry approximation.

No downloads, no GPU, no identity data: the model only sees pixels of the photo
being edited and never leaves the machine.
"""
from collections import OrderedDict
from pathlib import Path
import hashlib
import threading

import numpy as np
from PIL import Image

from .errors import WorkerError

MODEL_PATH = Path(__file__).resolve().parent.parent / "models" / "selfie_multiclass_256x256.tflite"
MODEL_SHA256 = "c6748b1253a99067ef71f7e26ca71096cd449baefa8f101900ea23016507e0e0"
MODEL_BYTES = 16371837

# Category order published with the model card.
CLASSES = {"HAIR": 1, "BODY_SKIN": 2, "FACE_SKIN": 3, "CLOTHES": 4, "ACCESSORY": 5}
# The softmax never reaches 0 or 1. Measured on a test portrait, empty sky sits
# at 0.083 and the subject at 0.983, with a few uncertain corner pixels near
# 0.28. The ramp below maps that uncertain band to 0 and confident subject to 1
# while the 0.30-0.70 range stays a genuine antialiased edge.
FLOOR, CEILING = 0.30, 0.70
CACHE_LIMIT = 3
_cache = OrderedDict()
_lock = threading.Lock()
_segmenter = None
_mp = None


def _verified_model():
    try:
        with MODEL_PATH.open("rb") as source:
            model = source.read(MODEL_BYTES + 1)
    except OSError:
        raise WorkerError("SUBJECT_MODEL_MISSING") from None
    if len(model) != MODEL_BYTES or hashlib.sha256(model).hexdigest() != MODEL_SHA256:
        raise WorkerError("SUBJECT_MODEL_INVALID")
    return model


def _load_segmenter():
    global _segmenter, _mp
    if _segmenter is not None:
        return _segmenter
    # MediaPipe's C layer opens model paths with the ANSI code page, so a CJK
    # install directory (the product ships as 数码蛋挞) breaks `model_asset_path`.
    # Reading the already-verified bytes removes the path from the equation.
    model = _verified_model()
    try:
        import mediapipe as mp
        from mediapipe.tasks import python as mp_python
        from mediapipe.tasks.python import vision
        options = vision.ImageSegmenterOptions(
            base_options=mp_python.BaseOptions(model_asset_buffer=model),
            output_category_mask=False,
            output_confidence_masks=True,
            running_mode=vision.RunningMode.IMAGE)
        _segmenter = vision.ImageSegmenter.create_from_options(options)
        _mp = mp
    except WorkerError:
        raise
    except BaseException:
        raise WorkerError("SUBJECT_MODEL_LOAD_FAILED") from None
    return _segmenter


def available():
    """True only when the pinned model verifies and MediaPipe imports."""
    try:
        _verified_model()
        import mediapipe  # noqa: F401
        return True
    except BaseException:
        return False


def class_ids(names):
    """Resolve API names (`hair`, `clothes`, ...) to sorted model categories.

    An empty selection means "everything that is not background", which is the
    subject mask used for背景替换.
    """
    if names is None:
        return []
    if not isinstance(names, (list, tuple)):
        raise WorkerError("INVALID_SEGMENT_CLASSES")
    if not names:
        return []
    resolved = []
    for name in names:
        if not isinstance(name, str):
            raise WorkerError("INVALID_SEGMENT_CLASSES")
        key = name.strip().upper()
        if key not in CLASSES:
            raise WorkerError("INVALID_SEGMENT_CLASSES")
        if CLASSES[key] not in resolved:
            resolved.append(CLASSES[key])
    return sorted(resolved)


def _as_rgb(image):
    if image.mode == "RGB":
        return image, False
    background = Image.new("RGB", image.size, "white")
    if image.mode == "RGBA":
        background.paste(image, mask=image.getchannel("A"))
    else:
        background.paste(image.convert("RGB"))
    return background, True


MAX_INFERENCE_EDGE = 1024


def _inference_pixels(image):
    """RGB `uint8` pixels with the long edge capped at `MAX_INFERENCE_EDGE`.

    The model resizes to its native input internally, so a 24MP frame adds no
    detail but would add a full-frame RGB copy plus a MediaPipe input copy.
    Downscaling first keeps peak memory flat for large photos and RAW.
    """
    rgb, owned = _as_rgb(image)
    scaled = None
    try:
        source = rgb
        longest = max(source.size)
        if longest > MAX_INFERENCE_EDGE:
            ratio = MAX_INFERENCE_EDGE / float(longest)
            scaled = source.resize(
                (max(1, round(source.width * ratio)), max(1, round(source.height * ratio))),
                Image.LANCZOS)
            source = scaled
        return np.ascontiguousarray(np.asarray(source))
    finally:
        if scaled is not None:
            scaled.close()
        if owned:
            rgb.close()


def _confidence(image):
    """`(h, w, 6)` per-class confidences at the model's fixed output size."""
    segmenter = _load_segmenter()
    data = _inference_pixels(image)
    result = segmenter.segment(_mp.Image(image_format=_mp.ImageFormat.SRGB, data=data))
    masks = result.confidence_masks
    if not masks or len(masks) != 6:
        raise WorkerError("SUBJECT_SEGMENT_FAILED")
    first = masks[0].numpy_view()
    out = np.empty((first.shape[0], first.shape[1], 6), dtype=np.float32)
    for index, mask in enumerate(masks):
        out[..., index] = mask.numpy_view()[..., 0]
    if not np.isfinite(out).all():
        raise WorkerError("SUBJECT_SEGMENT_FAILED")
    return out


def _soften(table, radius):
    """Gaussian blur of the alpha table in table pixels (PIL, uint8 precision)."""
    if radius < 1:
        return table
    from PIL import ImageFilter
    image = Image.fromarray(np.rint(np.clip(table, 0, 1) * 255).astype(np.uint8), "L")
    try:
        return np.asarray(image.filter(ImageFilter.GaussianBlur(float(radius))),
                          dtype=np.float32) / 255
    finally:
        image.close()


def alpha_table(source_sha256, image, names=None, feather=0.0, progress=None):
    """Soft subject alpha over the whole frame as `uint8` (0 = background).

    Cached per (source hash, classes, feather) so that re-rendering the same
    photo with different colour settings never pays for the model twice.
    """
    key_classes = tuple(sorted({str(n).strip().upper() for n in names})) if names else ()
    key = (source_sha256, key_classes, round(float(feather), 4))
    with _lock:
        cached = _cache.get(key)
        if cached is not None:
            _cache.move_to_end(key)
            return cached
    if progress:
        progress("SEGMENT_SUBJECT", .55)
    confidences = _confidence(image)
    ids = class_ids(list(key_classes))
    if ids:
        keep = confidences[..., ids].sum(axis=-1)
    else:
        keep = 1.0 - confidences[..., 0]
    keep = np.clip((keep - FLOOR) / (CEILING - FLOOR), 0, 1)
    if feather:
        keep = _soften(np.ascontiguousarray(keep), float(feather) * keep.shape[1])
    if float(keep.mean()) < 0.005:
        # An honest failure beats an all-transparent export.
        raise WorkerError("SUBJECT_NOT_FOUND")
    table = np.rint(np.clip(keep, 0, 1) * 255).astype(np.uint8)
    with _lock:
        _cache[key] = table
        while len(_cache) > CACHE_LIMIT:
            _cache.popitem(last=False)
    return table


def reset_cache():
    with _lock:
        _cache.clear()
