"""Independent CPU oracle for full-resolution IMAGE background exports.

Run from studio-app with its existing virtualenv (no worker imports):
  .venv\\Scripts\\python.exe -B scripts\\r43-composite-pixels.py \
    --source coffee.png --background wide-rgb.png --export image.png \
    --foreground transparent.png --position-x .8 --position-y .5 \
    --jpeg image.jpg --jpeg-quality 95 --expected-size 600 400 \
    --require-opaque --require-intermediate --report result.json

The harness may use --output as an alias for --export and omit --source. In that
case the foreground defines the canvas; use --expected-size 600 400 to assert
resolution. Only --source can independently establish the original source grid.

Inputs must be single-frame, 8-bit PNGs. Source/background may be RGB/RGBA;
exports must be RGBA. Input ICC profiles are converted to sRGB and EXIF
orientation is normalized with Pillow; export channels are inspected as stored.
The TRANSPARENT reference must have exactly the same source/mask/local/color
recipe as IMAGE. It supplies *straight* foreground RGB and quantized alpha.
This checks compositing, not the correctness of the foreground segmentation.

Scope: no crop, rotation, flips, warps, post-background detail, super-resolution,
or overlays. --recipe optionally rejects those operations. --expected-size only
asserts dimensions; it does not transform pixels. Source, reference and export
must share the source grid. Never resize an input to make a preview pass. A
full-resolution lossless preview can pass these pixel gates; file contents alone
cannot prove whether an artifact came from PREVIEW or EXPORT.

Math: all sampling/transfer/compositing arithmetic is independent float64.
Cover uses max(canvasW/bgW, canvasH/bgH), anchored by position-x/y in [0,1],
pixel centers, clamped bilinear interpolation of linear-sRGB premultiplied RGBA,
then source-over, unpremultiply, sRGB encoding and nearest-byte quantization.

The TRANSPARENT path rounds alpha before export; IMAGE uses the unrounded mask.
For reference alpha k, the unknown alpha lies in [(k-.5)/255,(k+.5)/255], clipped
at 0/1. Each source-over channel is monotone on this interval; both endpoints
bound its quantized result, including the zero-total-alpha endpoint. A 1e-7
alpha guard accounts for float32 multiply-by-255 at the rounding boundary.
The PNG gate permits --tolerance bytes OUTSIDE those bounds (default 1, max 2)
for float32 sampling/transfer/rounding differences. This is not an arbitrary
increase to a nominal RGB tolerance. Nominal <=2-byte results are also reported,
but are not a valid universal gate for a soft mask. Endpoint bounds are necessary
channelwise conditions, not a reconstruction of the shared unrounded mask.

JPEG: independently flatten the validated PNG on white in encoded sRGB using
integer rounding, then encode/decode with Pillow at --jpeg-quality, subsampling=0.
Gate decoded JPEG against that codec replay within 2 bytes AND matching quality
quantization tables / 4:4:4 subsampling. Raw JPEG-versus-flatten error is diagnostic
because JPEG is lossy. This validates flattening separately from the PNG oracle;
it does not claim JPEG differs from uncompressed RGB by <=2 bytes.

Exit 0: all gates pass; 1: a pixel/coverage gate fails; 2: invalid inputs/scope.
Always prints JSON (except argparse usage errors); --report also saves it.
No product compositor, mask rasterizer, or rendering function is imported.
"""
from __future__ import annotations

import argparse
import hashlib
from io import BytesIO
import json
import math
from pathlib import Path
import sys

import numpy as np
from PIL import Image, ImageCms, ImageOps, JpegImagePlugin


ALPHA_ROUNDING_GUARD = 1e-7


def srgb_decode(encoded):
    encoded = np.asarray(encoded, dtype=np.float64)
    return np.where(encoded <= 0.04045, encoded / 12.92,
                    ((encoded + 0.055) / 1.055) ** 2.4)


def srgb_encode(linear):
    linear = np.clip(np.asarray(linear, dtype=np.float64), 0, 1)
    return np.where(linear <= 0.0031308, linear * 12.92,
                    1.055 * linear ** (1 / 2.4) - 0.055)


def quantize(unit):
    return np.rint(np.clip(unit, 0, 1) * 255).astype(np.uint8)


def file_digest(path):
    digest = hashlib.sha256()
    with Path(path).open('rb') as handle:
        for block in iter(lambda: handle.read(1024 * 1024), b''):
            digest.update(block)
    return digest.hexdigest()


def load_png(path, *, exported=False):
    path = Path(path)
    with path.open('rb') as handle:
        header = handle.read(26)
    if header[:8] != b'\x89PNG\r\n\x1a\n' or len(header) < 26 or header[24] != 8:
        raise ValueError(f'{path}: expected an 8-bit PNG')
    with Image.open(path) as image:
        if image.format != 'PNG' or getattr(image, 'n_frames', 1) != 1:
            raise ValueError(f'{path}: expected a single-frame PNG')
        if image.mode not in (('RGBA',) if exported else ('RGB', 'RGBA')):
            raise ValueError(f'{path}: expected {"RGBA export" if exported else "RGB/RGBA PNG"}, got {image.mode}')
        orientation = image.getexif().get(274, 1)
        if orientation not in range(1, 9) or (exported and orientation != 1):
            raise ValueError(f'{path}: unexpected EXIF orientation {orientation}')
        metadata = {'path': str(path.resolve()), 'sha256': file_digest(path),
                    'storedMode': image.mode, 'storedSize': list(image.size),
                    'orientation': orientation, 'iccProfile': bool(image.info.get('icc_profile'))}
        # Capture transparency before converting a color-managed RGB input.
        normalized = ImageOps.exif_transpose(image)
        alpha = normalized.convert('RGBA').getchannel('A')
        if not exported:
            profile = image.info.get('icc_profile')
            if profile:
                normalized = ImageCms.profileToProfile(
                    normalized.convert('RGB'), ImageCms.ImageCmsProfile(BytesIO(profile)),
                    ImageCms.createProfile('sRGB'), renderingIntent=1, outputMode='RGB')
            elif 'srgb' not in image.info:
                gamma = image.info.get('gamma', 0.45455)
                chromaticity = image.info.get('chromaticity', (.3127, .329, .64, .33, .30, .60, .15, .06))
                if abs(gamma - .45455) > .00001 or len(chromaticity) != 8 or any(
                    abs(a - b) > .0001 for a, b in zip(chromaticity, (.3127, .329, .64, .33, .30, .60, .15, .06))
                ):
                    raise ValueError(f'{path}: unsupported non-sRGB PNG color tags')
        normalized = normalized.convert('RGB')
        normalized.putalpha(alpha)
        pixels = np.array(normalized, dtype=np.uint8)
        metadata['normalizedSize'] = list(normalized.size)
        return pixels, metadata


def cover_sample(background, canvas_size, position_x=.5, position_y=.5):
    """Sample a straight byte RGBA backdrop into linear premultiplied float64."""
    if not all(math.isfinite(v) and 0 <= v <= 1 for v in (position_x, position_y)):
        raise ValueError('position-x and position-y must be finite and in [0,1]')
    width, height = canvas_size
    if width <= 0 or height <= 0:
        raise ValueError('canvas dimensions must be positive')
    bh, bw = background.shape[:2]
    scale = max(width / bw, height / bh)
    offset_x = (bw - width / scale) * position_x
    offset_y = (bh - height / scale) * position_y
    xs = np.clip((np.arange(width, dtype=np.float64) + .5) / scale + offset_x - .5, 0, bw - 1)
    ys = np.clip((np.arange(height, dtype=np.float64) + .5) / scale + offset_y - .5, 0, bh - 1)
    x0, y0 = np.floor(xs).astype(np.int64), np.floor(ys).astype(np.int64)
    x1, y1 = np.minimum(x0 + 1, bw - 1), np.minimum(y0 + 1, bh - 1)
    fx, fy = (xs - x0)[None, :, None], (ys - y0)[:, None, None]
    unit = background.astype(np.float64) / 255
    premultiplied = np.concatenate((srgb_decode(unit[..., :3]) * unit[..., 3:], unit[..., 3:]), axis=2)
    upper = premultiplied[y0[:, None], x0[None, :]] * (1 - fx) + premultiplied[y0[:, None], x1[None, :]] * fx
    lower = premultiplied[y1[:, None], x0[None, :]] * (1 - fx) + premultiplied[y1[:, None], x1[None, :]] * fx
    return upper * (1 - fy) + lower * fy


def source_over(foreground_linear, foreground_alpha, background_premultiplied):
    alpha = np.asarray(foreground_alpha, dtype=np.float64)[..., None]
    bg = background_premultiplied
    total = alpha + bg[..., 3:] * (1 - alpha)
    premultiplied = foreground_linear * alpha + bg[..., :3] * (1 - alpha)
    rgb = np.divide(premultiplied, total, out=np.zeros_like(premultiplied), where=total > 0)
    return np.concatenate((srgb_encode(rgb), total), axis=2)


def expected_interval(foreground, sampled_background):
    """Return nominal, minimum, maximum RGBA bytes allowed by alpha rounding."""
    linear = srgb_decode(foreground[..., :3].astype(np.float64) / 255)
    alpha = foreground[..., 3].astype(np.float64) / 255
    low = np.maximum(0, alpha - .5 / 255 - ALPHA_ROUNDING_GUARD)
    high = np.minimum(1, alpha + .5 / 255 + ALPHA_ROUNDING_GUARD)
    nominal = quantize(source_over(linear, alpha, sampled_background))
    endpoint_a = quantize(source_over(linear, low, sampled_background))
    endpoint_b = quantize(source_over(linear, high, sampled_background))
    return nominal, np.minimum(endpoint_a, endpoint_b), np.maximum(endpoint_a, endpoint_b)


def error_metrics(actual, expected):
    error = np.abs(actual.astype(np.int16) - expected.astype(np.int16))
    return {'maxByteError': int(error.max()), 'meanAbsoluteByteError': float(error.mean()),
            'rmseBytes': float(np.sqrt(np.mean(error.astype(np.float64) ** 2))),
            'p99ByteError': float(np.percentile(error, 99)),
            'maxByChannel': error.max(axis=(0, 1)).tolist(),
            'pixelsOver2Bytes': int(np.any(error > 2, axis=2).sum())}


def alpha_counts(alpha):
    return {'totalPixels': int(alpha.size), 'nonempty': int((alpha > 0).sum()),
            'opaque': int((alpha == 255).sum()),
            'intermediate': int(((alpha > 0) & (alpha < 255)).sum()),
            'background': int((alpha == 0).sum())}


def compare_png(actual, foreground, background, *, position_x=.5, position_y=.5, tolerance=1):
    if tolerance not in (0, 1, 2):
        raise ValueError('tolerance must be 0, 1, or 2 bytes')
    if actual.shape != foreground.shape or actual.ndim != 3 or actual.shape[2] != 4:
        raise ValueError('export and foreground must have identical RGBA dimensions')
    height, width = actual.shape[:2]
    sampled = cover_sample(background, (width, height), position_x, position_y)
    nominal, lower, upper = expected_interval(foreground, sampled)
    signed = actual.astype(np.int16)
    outside = np.maximum(np.maximum(lower.astype(np.int16) - signed, signed - upper.astype(np.int16)), 0)
    bad = np.any(outside > tolerance, axis=2)
    examples = []
    for y, x in np.argwhere(bad)[:12]:
        examples.append({'x': int(x), 'y': int(y), 'foreground': foreground[y, x].tolist(),
                         'actual': actual[y, x].tolist(), 'nominal': nominal[y, x].tolist(),
                         'minimum': lower[y, x].tolist(), 'maximum': upper[y, x].tolist(),
                         'outsideBytes': outside[y, x].tolist()})
    groups = {'opaque': foreground[..., 3] == 255,
              'intermediate': (foreground[..., 3] > 0) & (foreground[..., 3] < 255),
              'background': foreground[..., 3] == 0}
    width_bytes = upper.astype(np.int16) - lower.astype(np.int16)
    return {
        'passed': not bool(bad.any()), 'toleranceBytesOutsideInterval': tolerance,
        'alphaRoundingGuard': ALPHA_ROUNDING_GUARD,
        'nominal': {**error_metrics(actual, nominal), 'within2Bytes': bool(np.max(np.abs(signed - nominal.astype(np.int16))) <= 2)},
        'interval': {'maxOutsideBytes': int(outside.max()), 'maxOutsideByChannel': outside.max(axis=(0, 1)).tolist(),
                     'pixelsOutsideTolerance': int(bad.sum()), 'maxWidthByChannel': width_bytes.max(axis=(0, 1)).tolist(),
                     'byForegroundAlpha': {name: {'pixels': int(mask.sum()), 'failingPixels': int(bad[mask].sum()),
                                                  'maxOutsideBytes': int(outside[mask].max()) if mask.any() else 0}
                                           for name, mask in groups.items()}, 'firstFailures': examples},
        'foregroundCounts': alpha_counts(foreground[..., 3]),
        'backgroundInputAlphaCounts': alpha_counts(background[..., 3]),
        'outputAlphaCounts': alpha_counts(actual[..., 3]),
        'sampledBackgroundAlpha': {'minimum': float(sampled[..., 3].min()), 'maximum': float(sampled[..., 3].max())},
    }


def flatten_white(rgba):
    """Integer encoded-sRGB white flatten, independent of Image.paste/composite."""
    values = rgba.astype(np.int64)
    alpha = values[..., 3:]
    return ((values[..., :3] * alpha + 255 * (255 - alpha) + 127) // 255).astype(np.uint8)


def compare_jpeg(path, rgba, quality=95):
    if not 1 <= quality <= 100:
        raise ValueError('JPEG quality must be in [1,100]')
    flattened = flatten_white(rgba)
    stream = BytesIO()
    Image.fromarray(flattened).save(stream, format='JPEG', quality=quality, subsampling=0)
    stream.seek(0)
    with Image.open(stream) as replay:
        expected = np.array(replay.convert('RGB'))
        tables = replay.quantization
    with Image.open(path) as image:
        if image.format != 'JPEG' or image.mode != 'RGB' or getattr(image, 'n_frames', 1) != 1:
            raise ValueError('JPEG comparison expects a single RGB JPEG')
        if image.getexif().get(274, 1) != 1:
            raise ValueError('JPEG export must have normalized EXIF orientation')
        if image.size != (rgba.shape[1], rgba.shape[0]):
            raise ValueError('JPEG dimensions differ from full-resolution PNG; previews are not resized by this oracle')
        actual = np.array(image)
        sampling = JpegImagePlugin.get_sampling(image)
        matching_tables = image.quantization == tables
    metrics = error_metrics(actual, expected)
    gates = {'codecReplayWithin2Bytes': metrics['maxByteError'] <= 2,
             'subsampling444': sampling == 0, 'qualityTablesMatch': matching_tables}
    return {'passed': all(gates.values()), 'gates': gates, 'quality': quality,
            'subsamplingCode': sampling, 'codecReplay': metrics,
            'versusUncompressedWhiteFlatten': error_metrics(actual, flattened),
            'sha256': file_digest(path), 'path': str(Path(path).resolve()),
            'policy': 'PNG bytes flattened on white in encoded sRGB; JPEG 4:4:4 codec replay, max error 2 bytes'}


def check_recipe(path):
    recipe = json.loads(Path(path).read_text(encoding='utf-8-sig'))
    if not isinstance(recipe, dict):
        raise ValueError('--recipe must contain a recipe object')
    identity = {'crop': {'x': 0, 'y': 0, 'width': 1, 'height': 1},
                'rotateQuarterTurns': 0, 'flipX': False, 'flipY': False}
    framing = recipe.get('framing', identity)
    if framing != identity:
        raise ValueError('unsupported geometry: this oracle requires identity crop, rotation and flips')
    geometry = recipe.get('geometry', {})
    if not isinstance(geometry, dict) or set(geometry) - {'targets', 'manualControlPoints'} or any(geometry.values()):
        raise ValueError('unsupported geometry: warps/targets/control points require a separate oracle')
    detail = recipe.get('detail', {})
    if (not isinstance(detail, dict) or set(detail) - {'denoise', 'clarity', 'superResolution'}
            or detail.get('denoise', 0) != 0 or detail.get('clarity', 0) != 0
            or not isinstance(detail.get('superResolution', {}), dict)
            or detail.get('superResolution', {}).get('enabled', False) or recipe.get('overlays')):
        raise ValueError('unsupported post-composite detail, super-resolution or overlays')
    background = recipe.get('background', {})
    return {'path': str(Path(path).resolve()), 'sha256': file_digest(path),
            'framingIdentity': True, 'background': background}


def parser():
    result = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    result.add_argument('--source', type=Path, help='Optional original source PNG; independently fixes the full-resolution grid')
    result.add_argument('--background', type=Path, required=True, help='RGB or RGBA background PNG')
    result.add_argument('--export', '--output', dest='export_path', type=Path, required=True, help='Full-resolution IMAGE RGBA PNG export')
    result.add_argument('--foreground', type=Path, required=True, help='Matching full-resolution TRANSPARENT RGBA PNG export')
    result.add_argument('--position-x', '--positionX', type=float, default=.5)
    result.add_argument('--position-y', '--positionY', type=float, default=.5)
    result.add_argument('--expected-size', type=int, nargs=2, metavar=('WIDTH', 'HEIGHT'), help='Additional dimension assertion; never resizes')
    result.add_argument('--recipe', type=Path, help='Optional raw IMAGE recipe JSON; reject unsupported post-composite operations')
    result.add_argument('--tolerance', type=int, choices=(0, 1, 2), default=1, help='Byte allowance outside alpha interval (default: 1)')
    result.add_argument('--require-opaque', action='store_true', help='Require at least one alpha=255 foreground pixel')
    result.add_argument('--require-intermediate', action='store_true', help='Require at least one 0<alpha<255 foreground pixel')
    result.add_argument('--jpeg', type=Path, help='Optional IMAGE JPEG export from the same recipe')
    result.add_argument('--jpeg-quality', type=int, default=95)
    result.add_argument('--report', type=Path, help='Optional JSON report file (parent must exist)')
    return result


def validate(args):
    source, source_meta = load_png(args.source) if args.source else (None, None)
    background, bg_meta = load_png(args.background)
    actual, export_meta = load_png(args.export_path, exported=True)
    foreground, fg_meta = load_png(args.foreground, exported=True)
    grid = source if source is not None else foreground
    expected_size = (grid.shape[1], grid.shape[0])
    if args.expected_size is not None and tuple(args.expected_size) != expected_size:
        raise ValueError(f'expected-size {args.expected_size} differs from reference grid {expected_size}')
    for name, pixels in (('export', actual), ('foreground', foreground)):
        if pixels.shape != grid.shape:
            raise ValueError(f'{name} size {(pixels.shape[1], pixels.shape[0])} differs from reference grid {expected_size}; '
                             'resized previews and nonidentity geometry are unsupported')
    recipe = check_recipe(args.recipe) if args.recipe else None
    if recipe:
        settings = recipe['background']
        if settings.get('mode') != 'IMAGE' or settings.get('positionX') != args.position_x or settings.get('positionY') != args.position_y:
            raise ValueError('recipe must use IMAGE and match CLI position-x/position-y')
    png = compare_png(actual, foreground, background, position_x=args.position_x, position_y=args.position_y,
                      tolerance=args.tolerance)
    counts = png['foregroundCounts']
    gates = {'matchingReferenceGrid': True, 'foregroundNonempty': counts['nonempty'] > 0,
             'foregroundHasBackground': counts['background'] > 0, 'pngAlphaInterval': png['passed']}
    if source is not None:
        gates['fullResolutionSourceGrid'] = True
    if args.expected_size is not None:
        gates['expectedDimensions'] = True
    if args.require_opaque:
        gates['foregroundHasOpaque'] = counts['opaque'] > 0
    if args.require_intermediate:
        gates['foregroundHasIntermediate'] = counts['intermediate'] > 0
    jpeg = compare_jpeg(args.jpeg, actual, args.jpeg_quality) if args.jpeg else None
    if jpeg:
        gates['jpegWhiteFlatten'] = jpeg['passed']
    return {'schemaVersion': 1, 'oracle': 'r43-independent-float64-image-composite-v1',
            'passed': all(gates.values()), 'gates': gates,
            'scope': {'canvasSize': list(expected_size), 'sourceGridVerified': source is not None,
                      'expectedSizeAsserted': args.expected_size is not None, 'postCompositeGeometry': 'identity-only',
                      'recipeChecked': recipe is not None,
                      'coverage': 'Foreground and background required; optional opaque/intermediate gates',
                      'provenance': 'Pixels do not establish job type or identical upstream recipes'},
            'position': {'x': args.position_x, 'y': args.position_y},
            'inputs': {'source': source_meta, 'background': bg_meta, 'export': export_meta, 'foreground': fg_meta},
            'recipe': recipe, 'png': png, 'jpeg': jpeg}


def main(argv=None):
    args = parser().parse_args(argv)
    try:
        # Reports may be rewritten, but never over an input artifact.
        inputs = [args.source, args.background, args.export_path, args.foreground, args.recipe, args.jpeg]
        if args.report and args.report.resolve() in {path.resolve() for path in inputs if path is not None}:
            raise ValueError('--report must not overwrite an input artifact')
        report = validate(args)
        code = 0 if report['passed'] else 1
    except (ValueError, OSError, KeyError, TypeError, ImageCms.PyCMSError) as exc:
        report = {'schemaVersion': 1, 'passed': False, 'error': str(exc), 'errorType': type(exc).__name__}
        code = 2
    payload = json.dumps(report, ensure_ascii=True, indent=2, allow_nan=False) + '\n'
    print(payload, end='')
    if args.report and args.report.resolve() not in {path.resolve() for path in (args.source, args.background, args.export_path, args.foreground, args.recipe, args.jpeg) if path is not None}:
        try:
            args.report.write_text(payload, encoding='utf-8')
        except OSError as exc:
            print(f'Could not write report: {exc}', file=sys.stderr)
            return 2
    return code


if __name__ == '__main__':
    sys.exit(main())

