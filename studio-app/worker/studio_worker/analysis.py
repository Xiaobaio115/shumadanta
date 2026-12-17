"""Deterministic, local CPU descriptors for original photos; no editing or inference."""
import hashlib
import struct
import time
import uuid

import numpy as np
from PIL import Image

from .errors import WorkerError
from .imaging import decode_image, linear_to_srgb

VERSION = "cpu-cull-v1"
SAMPLE_EDGE = 512
BLOCK_PIXELS = 262144
LUMA_WEIGHTS = np.array([.2126, .7152, .0722], dtype=np.float64)


def _uuid(value):
    try:
        return isinstance(value, str) and str(uuid.UUID(value)) == value
    except (ValueError, AttributeError):
        return False


def validate_analysis_envelope(task, storage):
    """Common ANALYZE envelope: identity, revision and temporary output prefix.

    Version-specific request fields are validated by the owning analysis module
    so that face detection, object refinement and culling never accept each
    other's payload shape.
    """
    job = task["job"]
    if not isinstance(job.get("request"), dict):
        raise WorkerError("INVALID_ANALYSIS_REQUEST")
    if not _uuid(job.get("photoId")):
        raise WorkerError("INVALID_ANALYSIS_PHOTO")
    if job.get("revisionId") is not None and not _uuid(job["revisionId"]):
        raise WorkerError("INVALID_ANALYSIS_REVISION")
    prefix = task.get("outputPrefix")
    storage.output_key(prefix, "check.png")  # Validate even though no file is written.
    parts = prefix[:-1].split("/")
    if (not _uuid(job.get("id")) or parts[1] != job["id"] or not _uuid(parts[2])
            or ("attemptId" in task and task["attemptId"] != parts[2])):
        raise WorkerError("INVALID_OUTPUT_PREFIX")


def validate_analysis_task(task, storage, version=VERSION):
    validate_analysis_envelope(task, storage)
    request = task["job"].get("request")
    if set(request) != {"analysisVersion"} or request["analysisVersion"] != version:
        raise WorkerError("INVALID_ANALYSIS_REQUEST")


def _boxes(width, height):
    """At most BLOCK_PIXELS, including very wide one-row images, in byte order."""
    if width > BLOCK_PIXELS:
        for y in range(height):
            for x in range(0, width, BLOCK_PIXELS):
                yield x, y, min(width, x + BLOCK_PIXELS), y + 1
    else:
        rows = min(128, max(1, BLOCK_PIXELS // width))
        for y in range(0, height, rows):
            yield 0, y, width, min(height, y + rows)


def _normalized_image(decoded, progress):
    if not decoded.raw_linear:
        return decoded.image
    # RAW decoding returns linear sRGB16. Only normalize encoding, with bounded
    # floating point blocks. Never call render/color_block or apply a recipe.
    height, width = decoded.image.shape[:2]
    image = Image.new("RGB", (width, height))
    for left, top, right, bottom in _boxes(width, height):
        block = decoded.image[top:bottom, left:right].astype(np.float32) / 65535
        rgb = np.rint(linear_to_srgb(block) * 255).astype(np.uint8)
        with Image.fromarray(rgb) as part:
            image.paste(part, (left, top))
        progress("NORMALIZE", .25 + .1 * bottom / height)
    return image


def pixel_hash(image, progress):
    """Hash normalized full pixels, never thumbnail pixels or source metadata."""
    if image.mode not in {"RGB", "RGBA"}:
        raise WorkerError("INVALID_ANALYSIS_PIXELS")
    digest = hashlib.sha256()
    digest.update(VERSION.encode("ascii") + b"\0" + image.mode.encode("ascii") + b"\0")
    digest.update(struct.pack(">II", image.width, image.height))
    transparent = False
    for box in _boxes(*image.size):
        with image.crop(box) as block:
            digest.update(block.tobytes())
            if image.mode == "RGBA" and not transparent:
                with block.getchannel("A") as alpha:
                    transparent = alpha.getextrema()[0] < 255
        progress("PIXEL_HASH", .35 + .25 * box[3] / image.height)
    return digest.hexdigest(), transparent


def sample_image(image):
    width, height = image.size
    edge = max(width, height)
    size = ((max(1, width * SAMPLE_EDGE // edge), max(1, height * SAMPLE_EDGE // edge))
            if edge > SAMPLE_EDGE else (width, height))
    if image.mode == "RGBA":
        # White composite BEFORE downsampling, so hidden RGB never affects the
        # descriptors. The full buffer is uint8; all statistics are <=512x512.
        with Image.new("RGB", image.size, "white") as background:
            with image.getchannel("A") as alpha:
                background.paste(image, mask=alpha)
            return background.resize(size, Image.Resampling.LANCZOS, reducing_gap=3.0)
    return image.resize(size, Image.Resampling.LANCZOS, reducing_gap=3.0)


def describe_sample(sample, transparent):
    """See ANALYZE.md for fixed equations, thresholds and interpretation limits."""
    if sample.mode != "RGB" or not 1 <= min(sample.size) <= max(sample.size) <= SAMPLE_EDGE:
        raise WorkerError("INVALID_ANALYSIS_SAMPLE")
    rgb = np.asarray(sample)
    luma = np.clip((rgb.astype(np.float64) / 255) @ LUMA_WEIGHTS, 0, 1)
    # Stabilize threshold ties (e.g. RGB 204 is exactly mean .8).
    mean, std = round(float(luma.mean()), 12), round(float(luma.std()), 12)
    dark, bright = float(np.mean(luma <= .05)), float(np.mean(luma >= .95))
    histogram = np.concatenate([np.bincount((rgb[..., c] // 16).ravel(), minlength=16)
                                for c in range(3)]).astype(np.float64) / (3 * luma.size)
    with Image.fromarray(luma.astype(np.float32)) as gray:
        with gray.resize((9, 8), Image.Resampling.LANCZOS) as small:
            values = np.asarray(small)
            bits = (values[:, :-1] > values[:, 1:]).ravel()
            dhash = np.packbits(bits, bitorder="big").tobytes().hex()
    if min(luma.shape) >= 3:
        lap = (luma[:-2, 1:-1] + luma[2:, 1:-1] + luma[1:-1, :-2]
               + luma[1:-1, 2:] - 4 * luma[1:-1, 1:-1])
        variance = float(lap.var())
    else:
        variance = 0.0
    sharpness = round(100 * variance / (variance + .0025), 12)
    exposure = 100 * max(0.0, 1 - 2 * abs(mean - .5)) * max(0.0, 1 - dark - bright)
    score = round(.7 * sharpness + .3 * exposure, 12)
    low_detail = std < .02 or min(sample.size) < 3
    flags = [name for name, condition in (
        ("LOW_DETAIL", low_detail),
        ("LOW_SHARPNESS", not low_detail and sharpness < 25),
        ("DARK", mean < .20), ("BRIGHT", mean > .80),
        ("CLIPPED_SHADOWS", dark >= .20), ("CLIPPED_HIGHLIGHTS", bright >= .20),
        ("TRANSPARENCY", transparent),
    ) if condition]
    return {"sampleWidth": sample.width, "sampleHeight": sample.height,
            "dHash": dhash, "histogram": histogram.tolist(), "meanLuma": mean,
            "lumaStd": std, "darkFraction": dark, "brightFraction": bright,
            "sharpness": sharpness, "score": score, "flags": flags}


def execute_analysis(task, storage, limits, progress):
    started = time.monotonic()
    validate_analysis_task(task, storage)
    progress("VERIFY_INPUT", 0)
    path = storage.verify_input(task["input"], limits.max_file_bytes)
    progress("DECODE", .1)
    decoded = decode_image(path, limits)
    progress("DECODED", .25)
    image = _normalized_image(decoded, progress)
    try:
        source_hash, transparent = pixel_hash(image, progress)
        progress("SAMPLE", .65)
        with sample_image(image) as sample:
            descriptors = describe_sample(sample, transparent)
        analysis = {"version": VERSION, "sourceSha256": task["input"]["sha256"],
                    "sourcePixelHash": source_hash, "width": image.width, "height": image.height,
                    **descriptors}
        progress("VERIFY_SOURCE", .9)
        storage.verify_input(task["input"], limits.max_file_bytes)
        progress("ANALYSIS_READY", .98)
        return {"outputs": [], "metrics": {"analysis": analysis,
                "analysisMs": round((time.monotonic() - started) * 1000), "decoderVersion": "cpu-m1"}}
    finally:
        image.close()
