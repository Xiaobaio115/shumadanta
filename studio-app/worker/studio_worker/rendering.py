"""A task owns only original input and its assigned temporary output directory."""
from copy import deepcopy
import math
import os
import time
from PIL import Image
from .analysis import execute_analysis
from .config import Limits
from .errors import WorkerError
from .face import VERSION as FACE_VERSION, execute_face_detection
from .landmarks import VERSION as LANDMARK_VERSION, execute_face_landmarks
from .object_refine import VERSIONS as OBJECT_REFINE_VERSIONS, execute_object_refine
from .imaging import Decoded, SRGB_PROFILE, decode_image, render, resized
from .recipe import DEFAULTS, validate_recipe
from .storage import Storage, file_hash


def encode(storage, prefix, role, image, fmt, quality=95):
    key = storage.output_key(prefix, role.lower() + (".png" if fmt == "PNG" else ".jpg"))
    path = storage.resolve(key, create_parent=True)
    partial_key = key + ".part"
    partial = storage.resolve(partial_key)
    if path.exists() or partial.exists():
        raise WorkerError("OUTPUT_ALREADY_EXISTS")
    if fmt == "JPEG" and image.mode == "RGBA":
        background = Image.new("RGB", image.size, (255, 255, 255))
        background.paste(image, mask=image.getchannel("A"))
        image = background
    image.info.clear()  # Do not propagate EXIF orientation, GPS, comments or stale color tags.
    options = {"icc_profile": SRGB_PROFILE}
    if fmt == "JPEG":
        options.update(quality=quality, subsampling=0)
    with partial.open("xb") as handle:
        image.save(handle, format=fmt, **options)
        handle.flush()
        os.fsync(handle.fileno())
    # Revalidate after encoding and before publication into the attempt directory.
    storage.resolve(partial_key)
    storage.resolve(key)
    os.replace(partial, path)
    return {"role": role, "tempKey": key, "sha256": file_hash(path), "size": path.stat().st_size,
            "mime": "image/png" if fmt == "PNG" else "image/jpeg", "width": image.width, "height": image.height}


DETAIL_EDGE = 256


def _detail_region(kind, request):
    if not isinstance(request, dict) or "detailRegion" not in request:
        return None
    region = request["detailRegion"]
    if (kind != "PREVIEW" or request.get("previewQuality") != "EXACT"
            or type(request.get("maxEdge")) is not int or request["maxEdge"] != DETAIL_EDGE
            or any(not isinstance(request.get(k), str) or not request[k].strip()
                   for k in ("basisRevisionId", "draftHash"))
            or len(request["draftHash"]) > 128
            or not isinstance(region, dict) or set(region) != {"x", "y"}
            or any(type(v) not in (int, float) or not 0 <= v <= 1 for v in region.values())):
        raise WorkerError("INVALID_DETAIL_REGION")
    return region


def _detail_window(w, h, region):
    # Coordinates refer to the final export grid, including framing and super-resolution.
    def start(value, size):
        return max(0, min(math.floor(value * size) - DETAIL_EDGE // 2, size - DETAIL_EDGE))

    left, top = start(region["x"], w), start(region["y"], h)
    width, height = min(DETAIL_EDGE, w), min(DETAIL_EDGE, h)
    box = (left, top, left + width, top + height)
    return box, {"left": left, "top": top, "width": width, "height": height,
                 "fullWidth": w, "fullHeight": h}


def execute_task(task, root, limits: Limits, progress=lambda stage, value: None):
    started = time.monotonic()
    storage = Storage(root)
    job = task["job"]
    kind = job["type"]
    if kind not in {"INGEST", "PREVIEW", "EXPORT", "ANALYZE"}:
        raise WorkerError("UNSUPPORTED_JOB_TYPE")
    region = _detail_region(kind, job.get("request"))
    if kind == "ANALYZE":
        request = job.get("request")
        if isinstance(request, dict) and request.get("analysisVersion") == FACE_VERSION:
            return execute_face_detection(task, storage, limits, progress)
        if isinstance(request, dict) and request.get("analysisVersion") == LANDMARK_VERSION:
            return execute_face_landmarks(task, storage, limits, progress)
        if isinstance(request, dict) and request.get("analysisVersion") in OBJECT_REFINE_VERSIONS:
            return execute_object_refine(task, storage, limits, progress)
        return execute_analysis(task, storage, limits, progress)
    request = job["request"]
    storage.output_key(task["outputPrefix"], "check.png")
    recipe = deepcopy(DEFAULTS)
    if kind == "INGEST":
        if request.get("pipelineVersion") != "dual-v2":
            raise WorkerError("UNSUPPORTED_PIPELINE")
    else:
        recipe = validate_recipe(request.get("recipe"), job["photoId"], task["input"]["sha256"])
    edge, fmt, quality = 1600, None, 95
    preview_quality = "EXACT"
    if kind == "PREVIEW":
        preview_quality = request.get("previewQuality", "EXACT")
        if type(preview_quality) is not str or preview_quality not in {"EXACT", "FAST"}:
            raise WorkerError("INVALID_PREVIEW_QUALITY")
        edge = request.get("maxEdge", 1600)
        if type(edge) is not int or not 64 <= edge <= 1600:
            raise WorkerError("INVALID_PREVIEW_SIZE")
    if kind == "EXPORT":
        options = request.get("options", {})
        if not isinstance(options, dict) or set(options)-{"format", "quality"}:
            raise WorkerError("INVALID_EXPORT_OPTIONS")
        fmt, quality = options.get("format"), options.get("quality", 95)
        if fmt not in {"JPEG", "PNG"} or type(quality) is not int or not 1 <= quality <= 100:
            raise WorkerError("INVALID_EXPORT_OPTIONS")
    progress("VERIFY_INPUT", 0)
    path = storage.verify_input(task["input"], limits.max_file_bytes)
    progress("DECODE", .1)
    decoded = decode_image(path, limits)
    if kind != "INGEST" and recipe["source"]["orientation"] != decoded.metadata["orientation"]:
        raise WorkerError("SOURCE_MISMATCH")
    background_image = None
    background_spec = task.get("backgroundInput")
    image_background = recipe["background"]["mode"] == "IMAGE"
    if image_background:
        if (not isinstance(background_spec, dict)
                or background_spec.get("blobId") != recipe["background"]["backgroundBlobId"]
                or background_spec.get("mime") not in ("image/png", "image/jpeg")):
            raise WorkerError("BACKGROUND_INPUT_REQUIRED")
        bg_path = storage.verify_input(background_spec, limits.max_file_bytes)
        # Budget both retained images before decoding the second source.
        import psutil
        with Image.open(bg_path) as header:
            expected = "PNG" if background_spec["mime"] == "image/png" else "JPEG"
            if header.format != expected:
                raise WorkerError("BACKGROUND_FORMAT_MISMATCH")
            limits.check_dimensions(header.width, header.height)
            cost = (decoded.metadata["width"]*decoded.metadata["height"]*(64 if decoded.raw_linear else 32)
                    + header.width*header.height*12 + 128*1024**2)
            if cost > limits.memory_bytes or cost > psutil.virtual_memory().available*.8:
                raise WorkerError("MEMORY_BUDGET_EXCEEDED")
        background_image = decode_image(bg_path, limits).image
    decoded_at = time.monotonic()
    progress("DECODED", .35)
    working = decoded
    super_resolution = recipe["detail"]["superResolution"]["enabled"]
    # A native-pixel colour-noise kernel must not be applied on a reduced grid.
    color_denoise = recipe["detail"].get("colorDenoise", {}).get("amount", 0) > 0
    # The protected clarity gate and radius use the native grid, even for FAST.
    protected_clarity = (recipe["detail"].get("clarityMethod") == "CLARITY_PROTECTED_V1"
                         and recipe["detail"]["clarity"] > 0)
    region_metrics = None
    render_options = {}
    if super_resolution:
        from .super_resolution import ALPHA_POLICY, check_output
        from .recipe import crop_box
        x0, y0, x1, y1 = crop_box(decoded.metadata["width"], decoded.metadata["height"], recipe["framing"]["crop"])
        check_output(x1-x0, y1-y0, limits, decoded.metadata["width"]*decoded.metadata["height"], decoded.raw_linear)
        render_options["limits"] = limits
        if region is not None:
            w, h = 2 * (x1 - x0), 2 * (y1 - y0)
            if recipe["framing"]["rotateQuarterTurns"] % 2:
                w, h = h, w
            render_options["sr_output_box"], region_metrics = _detail_window(w, h, region)
    # Integer crop rounding on a reduced transparent source shifts alpha edges.
    # Keep the full grid for this case; opaque and uncropped drafts retain FAST.
    transparent_crop = (kind == "PREVIEW" and preview_quality == "FAST"
                        and not decoded.raw_linear and decoded.image.mode == "RGBA"
                        and recipe["framing"]["crop"] != DEFAULTS["framing"]["crop"]
                        and decoded.image.getchannel("A").getextrema()[0] < 255)
    if kind == "PREVIEW" and preview_quality == "FAST" and not decoded.raw_linear and not super_resolution and not color_denoise and not protected_clarity and not recipe.get("advancedColor", {}).get("enabled", False) and not image_background and not transparent_crop:
        # Decode already normalized orientation and color. Keep source pixels and
        # metadata immutable; normalized edits now operate on the smaller canvas.
        working_image = resized(decoded.image, edge)
        metadata = deepcopy(decoded.metadata)
        metadata.update(width=working_image.width, height=working_image.height)
        working = Decoded(working_image, metadata)
    if image_background:
        render_options["background_image"] = background_image
    image = render(working, recipe, progress, **render_options)
    rendered_at = time.monotonic()
    outputs = []
    if kind == "INGEST":
        preview_format = "PNG" if image.mode == "RGBA" else "JPEG"
        for i, (role, size) in enumerate((("THUMBNAIL", 320), ("PROXY", 1600))):
            outputs.append(encode(storage, task["outputPrefix"], role, resized(image, size), preview_format))
            progress("ENCODE", .8 + .1*i)
    elif region is not None:
        if region_metrics is None:
            box, region_metrics = _detail_window(*image.size, region)
            image = image.crop(box)
        outputs.append(encode(storage, task["outputPrefix"], "PREVIEW", image, "PNG"))
    elif kind == "PREVIEW":
        image = resized(image, edge)
        outputs.append(encode(storage, task["outputPrefix"], "PREVIEW", image,
                              "PNG" if image.mode == "RGBA" else "JPEG"))
    else:
        outputs.append(encode(storage, task["outputPrefix"], "EXPORT", image, fmt, quality))
    # Detect accidental original mutation while processing; never publish a mismatched source.
    storage.verify_input(task["input"], limits.max_file_bytes)
    if image_background:
        storage.verify_input(background_spec, limits.max_file_bytes)
    progress("OUTPUT_READY", .98)
    metrics = {"decodeMs": round((decoded_at-started)*1000), "renderMs": round((rendered_at-decoded_at)*1000),
               "encodeMs": round((time.monotonic()-rendered_at)*1000), "outputBitDepth": 8,
               "outputColorSpace": "sRGB", "decoderVersion": "cpu-m1", "pipelineVersion": "dual-v2"}
    if region is not None:
        metrics["detailRegion"] = region_metrics
    if kind == "PREVIEW":
        metrics.update(requestedPreviewQuality=preview_quality,
                       effectivePreviewQuality="FAST" if working is not decoded else "EXACT",
                       workingWidth=working.metadata["width"], workingHeight=working.metadata["height"],
                       sourceWidth=decoded.metadata["width"], sourceHeight=decoded.metadata["height"])
    if image_background:
        metrics.update(backgroundResampling="cover-linear-premultiplied-bilinear-v1", backgroundSha256=background_spec["sha256"])
    if super_resolution:
        metrics.update(superResolutionModel="fsrcnn-x2-v1", superResolutionScale=2,
                       superResolutionAlphaPolicy=ALPHA_POLICY)
    if kind == "INGEST":
        metrics["metadata"] = decoded.metadata
    return {"outputs": outputs, "metrics": metrics}
