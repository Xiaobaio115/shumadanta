"""Verified decode -> normalized orientation -> sRGB CPU point operations."""
from . import alpha_affine
from dataclasses import dataclass
from io import BytesIO
from pathlib import Path
import warnings

import numpy as np
from PIL import Image, ImageCms, ImageOps, JpegImagePlugin, UnidentifiedImageError

from .config import Limits
from .errors import WorkerError
from .recipe import PARAMS, crop_box
from . import segment
from .masks import BrushMask, image_tiles, protect_radial
from .polygon import PolygonMask
from .geometry import apply_geometry

SRGB_PROFILE = ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes()
# LibRaw internal flip bits -> EXIF orientation; postprocess runs with user_flip=0.
RAW_ORIENTATION = {0: 1, 1: 2, 2: 4, 3: 3, 4: 5, 5: 8, 6: 6, 7: 7}


@dataclass
class Decoded:
    image: Image.Image | np.ndarray  # uint16 linear RGB for RAW; RGB/RGBA sRGB8 otherwise
    metadata: dict
    raw_linear: bool = False


def _orient_raw(data, orientation):
    if orientation == 2:
        return data[:, ::-1]
    if orientation == 3:
        return data[::-1, ::-1]
    if orientation == 4:
        return data[::-1]
    if orientation == 5:
        return np.swapaxes(data, 0, 1)
    if orientation == 6:
        return np.rot90(data, -1)
    if orientation == 7:
        return np.swapaxes(data, 0, 1)[::-1, ::-1]
    if orientation == 8:
        return np.rot90(data, 1)
    return data


def decode_raw(path: Path, limits: Limits):
    try:
        import rawpy
    except ImportError:
        raise WorkerError("RAW_DECODER_UNAVAILABLE") from None
    try:
        # Read header and budget before unpacking the sensor buffer.
        with rawpy.RawPy() as raw:
            raw.open_file(str(path))
            sizes = raw.sizes
            limits.check_raw_dimensions(sizes.raw_width, sizes.raw_height, sizes.width, sizes.height)
            if sizes.flip not in RAW_ORIENTATION:
                raise WorkerError("UNSUPPORTED_RAW_ORIENTATION")
            orientation = RAW_ORIENTATION[sizes.flip]
            # rawpy camera_whitebalance calls ensure_unpack internally. Unpack
            # once after the sensor budget check, before reading that property.
            raw.unpack()
            wb = raw.camera_whitebalance
            if len(wb) < 3 or any(not np.isfinite(x) or x <= 0 for x in wb[:3]):
                raise WorkerError("RAW_CAMERA_WHITE_BALANCE_UNAVAILABLE")
            data = raw.postprocess(use_camera_wb=True, use_auto_wb=False, no_auto_bright=True,
                                   output_color=rawpy.ColorSpace.sRGB, output_bps=16,
                                   gamma=(1, 1), user_flip=0, bright=1.0,
                                   highlight_mode=rawpy.HighlightMode.Clip)
        data = _orient_raw(data, orientation)
        height, width = data.shape[:2]
        limits.check_dimensions(width, height, raw=True)
        return Decoded(data, {"width": width, "height": height, "orientation": orientation,
                             "format": "RAW", "isRaw": True, "colorPolicy": "camera-wb-linear-srgb16",
                             "outputColorSpace": "sRGB"}, True)
    except WorkerError:
        raise
    except MemoryError:
        raise WorkerError("MEMORY_BUDGET_EXCEEDED") from None
    except rawpy.LibRawError:
        raise WorkerError("RAW_DECODE_FAILED") from None


def _jpeg_thumbnail_container(image):
    """Only MPF primary JPEG + declared auxiliary thumbnails, never other views.

    Some edited camera JPEGs retain stale auxiliary offsets. The main JPEG is
    independently decoded from byte zero; no auxiliary offset or pixels are read.
    """
    if image.format != "MPO":
        return 0
    info = getattr(image, "mpinfo", {})
    entries = info.get(0xB002)
    count = info.get(0xB001)
    if (type(count) is not int or not 2 <= count <= 16 or not isinstance(entries, list)
            or len(entries) != count):
        raise WorkerError("UNSUPPORTED_MULTI_IMAGE")
    primary = entries[0]
    if (not isinstance(primary, dict) or primary.get("DataOffset") != 0
            or primary.get("Attribute", {}).get("MPType") != "Baseline MP Primary Image"):
        raise WorkerError("UNSUPPORTED_MULTI_IMAGE")
    thumbnails = {"Large Thumbnail (VGA Equivalent)", "Large Thumbnail (Full HD Equivalent)"}
    for entry in entries[1:]:
        if (not isinstance(entry, dict)
                or entry.get("Attribute", {}).get("MPType") not in thumbnails
                or entry.get("Attribute", {}).get("ImageDataFormat") != "JPEG"):
            raise WorkerError("UNSUPPORTED_MULTI_IMAGE")
    return count - 1


def decode_image(path: Path, limits: Limits):
    with path.open("rb") as source:
        signature = source.read(32)
    if not (signature.startswith(b"\xff\xd8") or signature.startswith(b"\x89PNG\r\n\x1a\n")):
        return decode_raw(path, limits)
    if signature.startswith(b"\x89PNG") and len(signature) > 24 and signature[24] == 16:
        # Pillow's RGB PNG path truncates 16-bit channels; never silently do that.
        raise WorkerError("UNSUPPORTED_PNG_BIT_DEPTH")
    old_limit = Image.MAX_IMAGE_PIXELS
    Image.MAX_IMAGE_PIXELS = limits.max_pixels
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(path) as checked:
                limits.check_dimensions(*checked.size)
                auxiliary_thumbnails = _jpeg_thumbnail_container(checked)
                if not auxiliary_thumbnails and (checked.format not in {"JPEG", "PNG"}
                        or getattr(checked, "n_frames", 1) != 1):
                    raise WorkerError("UNSUPPORTED_IMAGE_FORMAT")
                checked.verify()
            # JpegImageFile opens the full primary codestream without MPF frame seeking.
            opener = JpegImagePlugin.JpegImageFile if auxiliary_thumbnails else Image.open
            with opener(path) as source:
                source.load()
                fmt = source.format
                orientation = source.getexif().get(274, 1)
                if type(orientation) is not int or orientation not in range(1, 9):
                    raise WorkerError("INVALID_ORIENTATION")
                meta = {"orientation": orientation, "format": fmt, "isRaw": False}
                if auxiliary_thumbnails:
                    meta.update(containerPolicy="mpf-primary-jpeg", auxiliaryThumbnailsIgnored=auxiliary_thumbnails)
                for tag, name in ((272, "camera"), (42036, "lens")):
                    value = source.getexif().get(tag)
                    if isinstance(value, str):
                        meta[name] = value[:200]
                image = ImageOps.exif_transpose(source)
                info = source.info
                has_alpha = "A" in image.getbands() or "transparency" in info
                alpha = image.convert("RGBA").getchannel("A") if has_alpha else None
                profile = info.get("icc_profile")
                if profile:
                    try:
                        input_profile = ImageCms.ImageCmsProfile(BytesIO(profile))
                        mode = "CMYK" if image.mode == "CMYK" else "L" if image.mode in {"L", "LA"} else "RGB"
                        image = ImageCms.profileToProfile(image.convert(mode), input_profile,
                                                          ImageCms.ImageCmsProfile(BytesIO(SRGB_PROFILE)),
                                                          renderingIntent=ImageCms.Intent.RELATIVE_COLORIMETRIC,
                                                          outputMode="RGB")
                    except (ValueError, OSError, ImageCms.PyCMSError):
                        raise WorkerError("UNSUPPORTED_COLOR_PROFILE") from None
                    meta["colorPolicy"] = "embedded-icc-to-srgb"
                else:
                    if image.mode not in {"RGB", "RGBA", "L", "LA", "P", "1"}:
                        raise WorkerError("UNSUPPORTED_COLOR_PROFILE")
                    if "srgb" not in info:
                        if "gamma" in info and abs(info["gamma"] - .45455) > .00001:
                            raise WorkerError("UNSUPPORTED_COLOR_PROFILE")
                        if "chromaticity" in info:
                            srgb = (.3127, .329, .64, .33, .30, .60, .15, .06)
                            if len(info["chromaticity"]) != 8 or any(abs(a-b) > .0001 for a,b in zip(info["chromaticity"], srgb)):
                                raise WorkerError("UNSUPPORTED_COLOR_PROFILE")
                    image = image.convert("RGB")
                    meta["colorPolicy"] = "tagged-srgb" if "srgb" in info else "untagged-assumed-srgb"
                if alpha is not None:
                    image.putalpha(alpha)
                meta.update(width=image.width, height=image.height, outputColorSpace="sRGB")
                return Decoded(image, meta)
    except WorkerError:
        raise
    except (Image.DecompressionBombError, Image.DecompressionBombWarning):
        raise WorkerError("IMAGE_TOO_LARGE") from None
    except MemoryError:
        raise WorkerError("MEMORY_BUDGET_EXCEEDED") from None
    except (UnidentifiedImageError, OSError, ValueError, SyntaxError):
        raise WorkerError("IMAGE_DECODE_FAILED") from None
    finally:
        Image.MAX_IMAGE_PIXELS = old_limit


def srgb_to_linear(value):
    return np.where(value <= .04045, value / 12.92, ((value + .055) / 1.055) ** 2.4)


def linear_to_srgb(value):
    value = np.clip(value, 0, 1)
    return np.where(value <= .0031308, value * 12.92, 1.055 * value ** (1 / 2.4) - .055)


def color_block(rgb, params, raw_linear=False):
    linear = rgb.astype(np.float32) / (65535 if raw_linear else 255)
    if not raw_linear:
        linear = srgb_to_linear(linear)
    linear *= 2 ** params["exposureEv"]
    temperature, tint = params["temperatureOffset"], params["tint"]
    linear *= np.array([2**(.5*temperature + .25*tint), 2**(-.25*tint),
                        2**(-.5*temperature + .25*tint)], dtype=np.float32)
    lum = np.clip(linear @ np.array([.2126, .7152, .0722], dtype=np.float32), 0, 1)
    # Smooth luminance-zone exposure; zero parameters are exact identity.
    ev = params["shadows"] * (1-lum)**2 + params["highlights"] * lum**2
    linear *= np.exp2(ev)[..., None]
    lum = (linear @ np.array([.2126, .7152, .0722], dtype=np.float32))[..., None]
    linear = lum + (linear-lum) * (1+params["saturation"])
    encoded = linear_to_srgb(linear)
    encoded = (encoded-.5) * (2**params["contrast"]) + .5
    return np.rint(np.clip(encoded, 0, 1)*255).astype(np.uint8)


def _sample_alpha(table, width, height, top, bottom, left, right, offset_x=0, offset_y=0):
    """Bilinear sample of a whole-frame alpha table into one output tile."""
    rows, columns = table.shape
    xs = (np.arange(left, right, dtype=np.float64) + .5) / width * columns - .5 - offset_x * columns
    ys = (np.arange(top, bottom, dtype=np.float64) + .5) / height * rows - .5 - offset_y * rows
    x0 = np.clip(np.floor(xs), 0, columns - 1).astype(np.int64)
    y0 = np.clip(np.floor(ys), 0, rows - 1).astype(np.int64)
    x1 = np.clip(x0 + 1, 0, columns - 1)
    y1 = np.clip(y0 + 1, 0, rows - 1)
    fx = np.clip(xs - x0, 0, 1)[None, :]
    fy = np.clip(ys - y0, 0, 1)[:, None]
    pixels = table.astype(np.float64)
    top_row = pixels[y0][:, x0] * (1 - fx) + pixels[y0][:, x1] * fx
    bottom_row = pixels[y1][:, x0] * (1 - fx) + pixels[y1][:, x1] * fx
    sampled = ((top_row * (1 - fy) + bottom_row * fy) / 255).astype(np.float32)
    if offset_x or offset_y:
        sampled *= ((xs >= -.5) & (xs < columns - .5))[None, :]
        sampled *= ((ys >= -.5) & (ys < rows - .5))[:, None]
    return sampled


def mask_weights(mask, width, height, top, bottom, left=0, right=None):
    right = width if right is None else right
    if isinstance(mask, dict) and mask.get("kind") == "ALPHA":
        table = mask.get("alphaTable")
        if table is None:
            raise WorkerError("SUBJECT_SEGMENT_MISSING")
        weight = (alpha_affine.sample(table, mask, width, height, top, bottom, left, right)
                  if mask.get("version") == 4 and (mask["scale"] != 1 or mask["rotation"] != 0)
                  else _sample_alpha(table, width, height, top, bottom, left, right,
                                     mask.get("offsetX", 0), mask.get("offsetY", 0)))
        if mask.get("version", 1) >= 2:
            brush = mask.get("preparedStrokes") or BrushMask(
                {"inverted": False, "strokes": _alpha_strokes(mask, width, height)}, width, height)
            weight = brush.weights(width, height, top, bottom, left, right, seed=weight)
        return 1 - weight if mask["inverted"] else weight
    if isinstance(mask, (BrushMask, PolygonMask)):
        return mask.weights(width, height, top, bottom, left, right)
    if mask["kind"] == "BRUSH":
        return BrushMask(mask, width, height).weights(width, height, top, bottom, left, right)
    if mask["kind"] == "POLYGON":
        return PolygonMask(mask, width, height).weights(width, height, top, bottom, left, right)
    # Pixel centres in orientation-normalized, uncropped source coordinates.
    x = (np.arange(left, right, dtype=np.float32)[None, :] + .5) / width
    y = (np.arange(top, bottom, dtype=np.float32)[:, None] + .5) / height
    dx, dy = mask["x2"]-mask["x1"], mask["y2"]-mask["y1"]
    feather = mask["feather"]
    if mask["kind"] in ("RADIAL", "PROTECTED_RADIAL"):
        r = np.sqrt(((x-(mask["x1"]+dx/2))/(dx/2))**2 +
                    ((y-(mask["y1"]+dy/2))/(dy/2))**2)
        weight = np.clip((1-r)/feather, 0, 1) if feather else (r <= 1).astype(np.float32)
        if mask["kind"] == "PROTECTED_RADIAL":
            # Share the legacy RADIAL base, including its boundary arithmetic.
            protect_radial(weight, mask, width, height, top, bottom, left, right)
    else:
        t = ((x-mask["x1"])*dx + (y-mask["y1"])*dy) / (dx*dx+dy*dy)
        weight = np.clip((.5+feather/2-t)/feather, 0, 1) if feather else (t <= .5).astype(np.float32)
    return 1-weight if mask["inverted"] else weight


def _alpha_strokes(mask, width, height):
    if mask.get("version") == 4:
        return alpha_affine.strokes(mask, width, height)
    dx, dy = mask.get("offsetX", 0), mask.get("offsetY", 0)
    if not (dx or dy):
        return mask["strokes"]
    return [{**stroke, "points": [[x + dx, y + dy] for x, y in stroke["points"]]}
            for stroke in mask["strokes"]]


def prepared_mask(mask, width, height):
    if mask["kind"] == "ALPHA" and mask.get("version", 1) >= 2:
        return {**mask, "preparedStrokes": BrushMask(
            {"inverted": False, "strokes": _alpha_strokes(mask, width, height)}, width, height)}
    if mask["kind"] == "BRUSH":
        return BrushMask(mask, width, height)
    if mask["kind"] == "POLYGON":
        return PolygonMask(mask, width, height)
    return mask


def _segment_source(decoded):
    """Full-frame RGB image for the segmentation model (RAW downsampled once)."""
    if not decoded.raw_linear:
        return decoded.image
    array = decoded.image
    step = max(1, min(array.shape[0], array.shape[1]) // 512)
    small = array[::step, ::step].astype(np.float32) / 65535
    return Image.fromarray(np.rint(linear_to_srgb(np.clip(small, 0, 1)) * 255).astype(np.uint8),
                           "RGB")


def attach_alpha_tables(decoded, recipe, progress):
    """Resolve needed ALPHA masks before drawing, including background references."""
    layers = recipe.get("localAdjustments", [])
    # A disabled tint (or zero intensity) must restore the picture even when
    # the hair model cannot identify the image. Background references still
    # need their matte regardless of the local effect's enabled state.
    masks = [layer["mask"] for layer in layers if layer["enabled"] and not
             (layer["kind"] == "LOCAL_TINT" and layer["params"]["amount"] == 0)]
    background = recipe.get("background") or {}
    if background.get("foregroundMaskId"):
        layers_by_id = {layer["id"]: layer for layer in layers}
        layer = layers_by_id.get(background["foregroundMaskId"])
        if layer is not None:
            masks.append(layer["mask"])
    pending = [mask for mask in masks
               if isinstance(mask, dict) and mask.get("kind") == "ALPHA"
               and "alphaTable" not in mask]
    if not pending:
        return
    source = _segment_source(decoded)
    try:
        for mask in pending:
            mask["alphaTable"] = segment.alpha_table(
                recipe["source"]["originalSha256"], source, mask.get("classes") or [],
                mask.get("feather", 0), progress)
    finally:
        if source is not decoded.image:
            source.close()


def local_exposure(image, layers, progress):
    """Apply both local kinds; preserve v1 exposure arithmetic/one final rounding."""
    active = [layer for layer in layers if layer["enabled"] and
              (any(layer["params"].values()) if layer["kind"] == "LOCAL_COLOR"
               else layer["exposureEv"] != 0)]
    if not active:
        return image
    width, height = image.size
    masks = [prepared_mask(layer["mask"], width, height) for layer in active]
    for left, top, right, bottom in image_tiles(width, height):
        block = np.asarray(image.crop((left, top, right, bottom)))
        linear = srgb_to_linear(block[..., :3].astype(np.float32)/255)
        for layer, mask in zip(active, masks):
            weight = mask_weights(mask, width, height, top, bottom, left, right)[..., None]
            if not np.any(weight):
                continue
            if layer["kind"] == "LOCAL_EXPOSURE":
                # Do not quantize between old exposure layers.
                linear = np.clip(linear * (1+weight*(2**layer["exposureEv"]-1)), 0, 1)
            else:
                current8 = np.rint(linear_to_srgb(linear)*255).astype(np.uint8)
                target8 = color_block(current8, layer["params"])
                target = srgb_to_linear(target8.astype(np.float32)/255)
                linear = linear*(1-weight)+target*weight
        rgb = np.rint(linear_to_srgb(linear)*255).astype(np.uint8)
        if image.mode == "RGBA":
            rgb = np.dstack((rgb, block[..., 3]))
        image.paste(Image.fromarray(rgb), (left, top))
        progress("LOCAL_ADJUSTMENTS", .7+.04*bottom/height)
    return image



def local_adjustments(image, layers, progress):
    """Keep R3 accumulation across noops; only effective retouch splits a run."""
    from .retouch import has_coverage, retouch
    from .creative import is_effective, local_edit
    from .creative_validation import KINDS

    # Use the complete recipe, independent of order. Inverted/disabled/zero
    # layers do not designate a face to protect. Old recipes never opt in.
    protected = [(layer["id"], layer["mask"]) for layer in layers
                 if layer["kind"] == "LOCAL_RETOUCH" and is_effective(layer)
                 and layer["mask"]["kind"] == "PROTECTED_RADIAL"
                 and not layer["mask"]["inverted"] and layer["mask"]["protection"] > 0]
    pending = []
    for layer in layers:
        if layer["kind"] not in {"LOCAL_RETOUCH"} | KINDS:
            pending.append(layer)
            continue
        if not is_effective(layer):
            continue
        mask = prepared_mask(layer["mask"], *image.size)
        # Determine actual pixel coverage before flushing any pending R3 layers.
        if not has_coverage(mask, *image.size):
            continue
        shared = (tuple(mask for id, mask in protected if id != layer["id"])
                  if layer["kind"] == "LOCAL_RETOUCH"
                  and layer["params"].get("sharedProtection", {}).get("enabled", False) else ())
        if layer["kind"] == "LOCAL_RETOUCH" and (shared or layer["params"].get("skinRange", {}).get("enabled", False)):
            # Range sampling needs upstream color, but an empty range must not
            # split/quantize the existing exposure/color accumulation. Stage it
            # on a byte-image copy, and commit only when retouch has coverage.
            candidate = local_exposure(image.copy(), pending, progress) if pending else image
            adjusted = retouch(candidate, layer["params"], mask, progress, shared)
            if adjusted is not candidate:
                image = adjusted
                pending.clear()
            continue
        image = local_exposure(image, pending, progress)
        pending.clear()
        image = (retouch(image, layer["params"], mask, progress) if layer["kind"] == "LOCAL_RETOUCH"
                 else local_edit(image, layer, mask, progress))
    return local_exposure(image, pending, progress)


def apply_background(image, background, layers, progress, backdrop=None):
    mode = background["mode"]
    if mode == "IMAGE":
        from .image_background import composite
        return composite(image, background, layers, progress, backdrop)
    if mode == "KEEP":
        return image
    width, height = image.size
    layer = next(layer for layer in layers if layer["id"] == background["foregroundMaskId"])
    mask = prepared_mask(layer["mask"], width, height)
    result = Image.new("RGBA" if mode == "TRANSPARENT" else "RGB", image.size)
    if mode == "SOLID":
        color = background["color"]
        backdrop = srgb_to_linear(np.array([int(color[i:i+2], 16) for i in (1, 3, 5)],
                                           dtype=np.float32)/255)
    for left, top, right, bottom in image_tiles(width, height):
        block = np.asarray(image.crop((left, top, right, bottom)))
        weight = mask_weights(mask, width, height, top, bottom, left, right)
        alpha = weight * (block[..., 3].astype(np.float32)/255) if image.mode == "RGBA" else weight
        if mode == "TRANSPARENT":
            output = np.dstack((block[..., :3], np.rint(alpha*255).astype(np.uint8)))
        else:
            foreground = srgb_to_linear(block[..., :3].astype(np.float32)/255)
            composite = foreground*alpha[..., None]+backdrop*(1-alpha[..., None])
            output = np.rint(linear_to_srgb(composite)*255).astype(np.uint8)
        result.paste(Image.fromarray(output), (left, top))
        progress("BACKGROUND", .74+.005*bottom/height)
    return result


def render(decoded: Decoded, recipe: dict, progress=lambda stage, value: None, *, limits=None, background_image=None,
           sr_output_box=None):
    params = dict(PARAMS)
    for node in recipe.get("colorNodes", []):
        if node["enabled"]:
            params.update(node["params"])
    width, height = decoded.metadata["width"], decoded.metadata["height"]
    if not decoded.raw_linear and not any(params.values()):
        image = decoded.image.copy()
    else:
        mode = "RGB" if decoded.raw_linear else decoded.image.mode
        image = Image.new(mode, (width, height))
        # Fixed maximum block pixels bounds floating-point temporaries.
        rows = max(1, min(128, 262144 // width))
        for top in range(0, height, rows):
            bottom = min(top+rows, height)
            block = (decoded.image[top:bottom] if decoded.raw_linear else
                     np.asarray(decoded.image.crop((0, top, width, bottom))))
            rgb = color_block(block[..., :3], params, decoded.raw_linear)
            if mode == "RGBA":
                rgb = np.dstack((rgb, block[..., 3]))
            image.paste(Image.fromarray(rgb), (0, top))
            progress("COLOR", .35 + .35*bottom/height)
    progress("COLOR", .7)
    from .advanced_color import apply as apply_advanced_color
    image = apply_advanced_color(image, recipe.get("advancedColor"), progress)
    attach_alpha_tables(decoded, recipe, progress)
    image = local_adjustments(image, recipe.get("localAdjustments", []), progress)
    image = apply_background(image, recipe.get("background", {"mode": "KEEP"}),
                             recipe.get("localAdjustments", []), progress, background_image)
    image = apply_geometry(image, recipe.get("geometry", {"manualControlPoints": []}), progress)
    from .creative import apply_detail, apply_overlays
    image = apply_detail(image, recipe.get("detail", {}), progress)
    framing = recipe["framing"]
    image = image.crop(crop_box(width, height, framing["crop"]))
    rotation = framing["rotateQuarterTurns"]
    if rotation:
        image = image.transpose({1: Image.Transpose.ROTATE_270, 2: Image.Transpose.ROTATE_180,
                                 3: Image.Transpose.ROTATE_90}[rotation])
    if framing["flipX"]:
        image = ImageOps.mirror(image)
    if framing["flipY"]:
        image = ImageOps.flip(image)
    progress("FRAMING", .75)
    from .super_resolution import apply as apply_super_resolution
    if sr_output_box is not None:
        full_size = (image.width * 2, image.height * 2)
    image = apply_super_resolution(image, recipe.get("detail", {}).get("superResolution", {}),
                                   progress, limits, output_box=sr_output_box)
    if sr_output_box is not None:
        return apply_overlays(image, recipe.get("overlays", []), progress,
                              full_size=full_size, origin=sr_output_box[:2])
    return apply_overlays(image, recipe.get("overlays", []), progress)


def resized(image, max_edge):
    result = image.copy()
    result.thumbnail((max_edge, max_edge), Image.Resampling.LANCZOS)
    return result
