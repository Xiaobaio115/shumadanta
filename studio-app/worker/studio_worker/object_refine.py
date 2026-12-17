"""Rough-polygon object refinement with local OpenCV GrabCut.

This is deterministic CPU graph-cut segmentation on the user's own pixels. It
snaps a deliberately rough lasso towards nearby object edges; it is not a
semantic model and does not know what the object is.
"""
import math
import time
from contextlib import closing
from functools import lru_cache

import numpy as np
from PIL import Image

try:
    import cv2
except ImportError:  # Capability probing must not break the whole worker.
    cv2 = None

from .analysis import _normalized_image, validate_analysis_envelope
from .errors import WorkerError
from .imaging import decode_image
from .polygon import PolygonMask
from .polygon_geometry import valid_topology

VERSION = "grabcut-object-v1"
VERSION_V2 = "grabcut-object-v2"
VERSION_V3 = "grabcut-object-v3"
VERSION_V4 = "grabcut-object-v4"
VERSIONS = (VERSION, VERSION_V2, VERSION_V3, VERSION_V4)
MAX_HINTS = 32
MAX_EDGE = 1280
ITERATIONS = 5
MIN_POLYGON_AREA = 1e-4
SMALL_RESULT_RATIO = 0.002
MIN_SMALL_CONTOUR_PIXELS = 64
MIN_CONTRAST = 3.0


@lru_cache(maxsize=1)
def available():
    """Probe GrabCut once instead of trusting an importable but broken OpenCV."""
    if cv2 is None or not hasattr(cv2, "grabCut"):
        return False
    try:
        probe = np.zeros((32, 32, 3), np.uint8)
        probe[8:24, 8:24] = (90, 90, 90)
        mask = np.full((32, 32), cv2.GC_BGD, np.uint8)
        mask[6:26, 6:26] = cv2.GC_PR_FGD
        background = np.zeros((1, 65), np.float64)
        foreground = np.zeros((1, 65), np.float64)
        cv2.grabCut(probe, mask, None, background, foreground, 1, cv2.GC_INIT_WITH_MASK)
        return True
    except Exception:
        return False


def _points(value):
    if not isinstance(value, (list, tuple)) or not 3 <= len(value) <= 256:
        raise WorkerError("INVALID_OBJECT_SELECTION")
    result, area = [], 0.0
    for point in value:
        if not isinstance(point, (list, tuple)) or len(point) != 2:
            raise WorkerError("INVALID_OBJECT_SELECTION")
        x, y = point
        if (isinstance(x, bool) or isinstance(y, bool)
                or not isinstance(x, (int, float)) or not isinstance(y, (int, float))
                or not math.isfinite(x) or not math.isfinite(y)
                or not 0 <= x <= 1 or not 0 <= y <= 1):
            raise WorkerError("INVALID_OBJECT_SELECTION")
        result.append((float(x), float(y)))
    for index, (x, y) in enumerate(result):
        nx, ny = result[(index + 1) % len(result)]
        area += x * ny - nx * y
    if abs(area) / 2 < MIN_POLYGON_AREA:
        raise WorkerError("INVALID_OBJECT_SELECTION")
    return result


def _hints(value):
    if not isinstance(value, list) or not 1 <= len(value) <= MAX_HINTS:
        raise WorkerError("INVALID_OBJECT_HINTS")
    for hint in value:
        if (not isinstance(hint, dict) or set(hint) != {"kind", "x", "y", "radius"}
                or hint["kind"] not in ("foreground", "background")):
            raise WorkerError("INVALID_OBJECT_HINTS")
        for key, low, high in (("x", 0, 1), ("y", 0, 1), ("radius", .001, .05)):
            number = hint[key]
            if (isinstance(number, bool) or not isinstance(number, (int, float))
                    or not low <= number <= high or not math.isfinite(number)):
                raise WorkerError("INVALID_OBJECT_HINTS")
    return value


def validate_request(request):
    if not isinstance(request, dict) or request.get("analysisVersion") not in VERSIONS:
        raise WorkerError("INVALID_OBJECT_REQUEST")
    version = request["analysisVersion"]
    fields = {"analysisVersion", "points"}
    if version in (VERSION_V3, VERSION_V4):
        fields.add("hints")
        # Missing/invalid marks are a hint error; unrelated fields remain an
        # envelope error. Legacy versions still accept exactly two fields.
        if set(request) - fields or "points" not in request:
            raise WorkerError("INVALID_OBJECT_REQUEST")
        _hints(request.get("hints"))
    elif set(request) != fields:
        raise WorkerError("INVALID_OBJECT_REQUEST")
    points = _points(request["points"])
    if version in (VERSION_V2, VERSION_V3, VERSION_V4) and not valid_topology(points, []):
        raise WorkerError("INVALID_OBJECT_SELECTION")
    return points


def _hint_grid(hints, source_size, box, work_size, points):
    """Rasterize source circles on the bounded work grid, never on the photo.

    Labels and cores use 1=foreground, 2=background, 0=unmarked. Each mark is
    eroded separately by one work pixel, with its own nearest-center fallback;
    unions therefore cannot hide an empty core or opposite-label overlap.
    """
    _hints(hints)
    full_width, full_height = source_size
    left, top, right, bottom = box
    width, height = work_size
    scale_x = (right-left-1)/(width-1)
    scale_y = (bottom-top-1)/(height-1)
    labels = np.zeros((height, width), np.uint8)
    cores = np.zeros_like(labels)
    support = np.zeros_like(labels)
    rough = np.rint(np.asarray(points)*[width-1, height-1]).astype(np.int32)
    cv2.fillPoly(support, [rough], 1)
    kernel = np.ones((3, 3), np.uint8)
    circles = []
    for hint in hints:
        source_x, source_y = hint["x"]*(full_width-1), hint["y"]*(full_height-1)
        radius = hint["radius"]*min(source_size)
        for kind, previous_x, previous_y, previous_radius in circles:
            if (kind != hint["kind"] and (source_x-previous_x)**2 + (source_y-previous_y)**2
                    <= (radius+previous_radius)**2):
                raise WorkerError("INVALID_OBJECT_HINTS")
        circles.append((hint["kind"], source_x, source_y, radius))
        # Source-edge clipping is natural; clipping against a local analysis
        # crop would silently ignore part of a mark, so reject it instead.
        if (not left <= source_x <= right-1 or not top <= source_y <= bottom-1
                or left > 0 and source_x-radius < left
                or top > 0 and source_y-radius < top
                or right < full_width and source_x+radius > right-1
                or bottom < full_height and source_y+radius > bottom-1):
            raise WorkerError("INVALID_OBJECT_HINTS")
        x, y = (source_x-left)/scale_x, (source_y-top)/scale_y
        rx, ry = radius/scale_x, radius/scale_y
        x0, x1 = max(0, math.ceil(x-rx)), min(width, math.floor(x+rx)+1)
        y0, y1 = max(0, math.ceil(y-ry)), min(height, math.floor(y+ry)+1)
        if x0 >= x1 or y0 >= y1:
            raise WorkerError("INVALID_OBJECT_HINTS")
        yy, xx = np.ogrid[y0:y1, x0:x1]
        mark = ((xx-x)/rx)**2 + ((yy-y)/ry)**2 <= 1
        label = 1 if hint["kind"] == "foreground" else 2
        region = labels[y0:y1, x0:x1]
        if (not np.any(mark) or np.any(mark & (region != 0) & (region != label))
                or label == 1 and np.any(mark & (support[y0:y1, x0:x1] == 0))):
            raise WorkerError("INVALID_OBJECT_HINTS")
        region[mark] = label
        core = cv2.erode(mark.astype(np.uint8), kernel,
                         borderType=cv2.BORDER_CONSTANT, borderValue=0) > 0
        if not np.any(core):
            core[int(round(y))-y0, int(round(x))-x0] = True
        cores[y0:y1, x0:x1][core] = label
    return labels, cores


def _check_hint_cores(result, grid, source_size, box, work_size):
    """Re-rasterize the *returned* rounded source polygon on the work grid.

    Use the persisted POLYGON v2 renderer (including holes and half coverage),
    not OpenCV fillPoly, whose edge convention differs. Tiles keep the check
    bounded even at the maximum ring/point budget.
    """
    full_width, full_height = source_size
    left, top, right, bottom = box
    width, height = work_size
    scale_x = (right-left-1)/(width-1)
    scale_y = (bottom-top-1)/(height-1)
    def map_ring(ring):
        # The renderer uses image edges (x*width); GrabCut and hint mapping
        # use pixel centers (x*(width-1)). Preserve that half-pixel distinction
        # when projecting the actual source polygon onto this work grid.
        return [[((x*full_width-left-.5)/scale_x+.5)/width,
                 ((y*full_height-top-.5)/scale_y+.5)/height] for x, y in ring]
    polygon = PolygonMask({"inverted": False, "feather": 0,
                           "points": map_ring(result[0]),
                           "holes": [map_ring(ring) for ring in result[2]]}, width, height)
    cores = grid[1]
    for row in range(0, height, 128):
        core = cores[row:row+128]
        if not np.any(core):
            continue
        selected = polygon.weights(width, height, row, min(row+128, height)) >= .5
        if np.any((core == 1) & ~selected) or np.any((core == 2) & selected):
            raise WorkerError("OBJECT_HINTS_UNSATISFIED")


def _resize_edge(width, height):
    edge = max(width, height)
    if edge <= MAX_EDGE:
        return width, height
    return max(1, width * MAX_EDGE // edge), max(1, height * MAX_EDGE // edge)


def refine_polygon(image_rgb, points, iterations=ITERATIONS, *, reference_area=None,
                   preserve_holes=False, hint_grid=None, preserve_connections=False):
    """Return (normalized_points, area_ratio) snapped by GrabCut.

    The rough polygon is probable foreground; everything outside is definite
    background. A flat region has no object edge to snap to and raises
    OBJECT_NOT_FOUND instead of returning the input polygon as a fake result.
    """
    if cv2 is None:
        raise WorkerError("OBJECT_REFINE_UNAVAILABLE")
    image = np.asarray(image_rgb)
    if image.ndim != 3 or image.shape[2] != 3 or image.dtype != np.uint8:
        raise WorkerError("INVALID_ANALYSIS_PIXELS")
    height, width = image.shape[:2]
    if width < 8 or height < 8:
        raise WorkerError("OBJECT_NOT_FOUND")
    rough = np.array([[int(round(x * (width - 1))), int(round(y * (height - 1)))]
                      for x, y in points], dtype=np.int32)
    mask = np.zeros((height, width), np.uint8)
    cv2.fillPoly(mask, [rough], cv2.GC_PR_FGD)
    inside = mask > 0
    foreground_samples = int(inside.sum())
    background_samples = mask.size - foreground_samples
    # GrabCut needs background samples after resizing and rasterization. Do not
    # invent them by painting a border, which could cut through the subject.
    if foreground_samples < 16 or background_samples == 0:
        raise WorkerError("OBJECT_NOT_FOUND")
    gray = cv2.cvtColor(image, cv2.COLOR_RGB2GRAY)
    if float(gray[inside].std()) < MIN_CONTRAST:
        # GrabCut uses colour: equal luminance does not imply a flat region.
        # Measure each channel across pixels; pooling channels would wrongly
        # accept a solid saturated colour as having an object boundary.
        if float(image[inside].std(axis=0).max()) < MIN_CONTRAST:
            raise WorkerError("OBJECT_NOT_FOUND")
    if hint_grid is not None:
        labels, _ = hint_grid
        mask[labels == 1] = cv2.GC_FGD
        mask[labels == 2] = cv2.GC_BGD
        if np.count_nonzero((mask == cv2.GC_FGD) | (mask == cv2.GC_PR_FGD)) < 16:
            raise WorkerError("INVALID_OBJECT_HINTS")
    bgr = cv2.cvtColor(image, cv2.COLOR_RGB2BGR)
    bgd = np.zeros((1, 65), np.float64)
    fgd = np.zeros((1, 65), np.float64)
    cv2.grabCut(bgr, mask, None, bgd, fgd, int(iterations), cv2.GC_INIT_WITH_MASK)
    foreground = np.where((mask == cv2.GC_FGD) | (mask == cv2.GC_PR_FGD), 255, 0).astype(np.uint8)
    options = {"preserve_holes": True} if preserve_holes else {}
    if preserve_connections:
        options["preserve_connections"] = True
    return _contour_polygon(foreground, rough, reference_area=reference_area, **options)


def _contour_polygon(foreground, rough, *, reference_area=None, preserve_holes=False, preserve_connections=False):
    """v1 keeps its historical pixels; v2 keeps interior exclusions as rings."""
    if preserve_holes:
        return _contour_with_holes(foreground, rough, reference_area=reference_area,
                                   preserve_connections=preserve_connections)
    height, width = foreground.shape
    foreground = cv2.morphologyEx(foreground, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
    foreground = cv2.morphologyEx(foreground, cv2.MORPH_CLOSE, np.ones((5, 5), np.uint8))
    contours, _ = cv2.findContours(foreground, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
    if not contours:
        raise WorkerError("OBJECT_NOT_FOUND")
    contour = max(contours, key=cv2.contourArea)
    area = float(cv2.contourArea(contour))
    polygon_area = float(cv2.contourArea(rough))
    ratio = area / (width * height if reference_area is None else reference_area)
    # A tight lasso on a real detail can cover very little of a large photo.
    # For small results require local support, so a speck in a broad lasso still fails.
    if ratio < MIN_POLYGON_AREA or area < polygon_area * 0.05:
        raise WorkerError("OBJECT_NOT_FOUND")
    if ratio < SMALL_RESULT_RATIO and (area < MIN_SMALL_CONTOUR_PIXELS or area < polygon_area * 0.2):
        raise WorkerError("OBJECT_NOT_FOUND")
    perimeter = float(cv2.arcLength(contour, True))
    epsilon = max(.5, perimeter * .003)
    approximated = cv2.approxPolyDP(contour, epsilon, True).reshape(-1, 2)
    while len(approximated) > 256 and epsilon < perimeter * .2:
        epsilon *= 1.5
        approximated = cv2.approxPolyDP(contour, epsilon, True).reshape(-1, 2)
    if len(approximated) < 3:
        raise WorkerError("OBJECT_NOT_FOUND")
    normalized = [[round(float(x) / (width - 1), 6), round(float(y) / (height - 1), 6)]
                  for x, y in approximated]
    if len({(x, y) for x, y in normalized}) < 3:
        raise WorkerError("OBJECT_NOT_FOUND")
    return normalized, ratio


def _supported_components(foreground):
    """v4 keeps original connected pixels only when a component has 3x3 support.

    Opening decides whether a component has a body; it must not cut its necks
    or shave its boundary. Reconstruction is a subset of the raw foreground:
    no closing, hull, new foreground seeds, or synthetic connecting pixels.
    Diagonal/self-touching paths still face the strict polygon topology check.
    """
    opened = cv2.morphologyEx(foreground, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
    count, labels = cv2.connectedComponents((foreground != 0).astype(np.uint8), connectivity=8)
    keep = np.zeros(count, np.uint8)
    keep[np.unique(labels[opened != 0])] = 255
    keep[0] = 0
    return keep[labels]


def _contour_with_holes(foreground, rough, *, reference_area=None, preserve_connections=False):
    """Keep one connected silhouette and its holes, excluding interior islands.

    v2/v3 use a 3x3 opening. v4 retains supported raw connected components. Unlike v1, there is no
    closing step that could seal a narrow hole or gap. Sub-four-pixel contour
    areas are raster noise; all remaining holes must fit the geometry budget.
    This is bounded silhouette selection, not alpha matting or hair recovery.
    """
    height, width = foreground.shape
    foreground = (_supported_components(foreground) if preserve_connections else
                  cv2.morphologyEx(foreground, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8)))
    contours, hierarchy = cv2.findContours(foreground, cv2.RETR_TREE, cv2.CHAIN_APPROX_NONE)
    if not contours:
        raise WorkerError("OBJECT_NOT_FOUND")
    links = hierarchy[0]
    outer_index = max((i for i, item in enumerate(links) if item[3] == -1),
                      key=lambda i: cv2.contourArea(contours[i]))
    outer = contours[outer_index]
    holes = [contours[i] for i, item in enumerate(links)
             if item[3] == outer_index and cv2.contourArea(contours[i]) >= 4]
    if len(holes) > 16:
        raise WorkerError("OBJECT_SELECTION_TOO_COMPLEX")
    # Stable order is useful for history, previews and translated masks.
    holes.sort(key=lambda contour: (cv2.boundingRect(contour)[1], cv2.boundingRect(contour)[0]))
    area = float(cv2.contourArea(outer))-sum(float(cv2.contourArea(h)) for h in holes)
    polygon_area = float(cv2.contourArea(rough))
    ratio = area / (width*height if reference_area is None else reference_area)
    if (ratio < MIN_POLYGON_AREA or area < polygon_area*.05
            or ratio < SMALL_RESULT_RATIO and (area < MIN_SMALL_CONTOUR_PIXELS or area < polygon_area*.2)):
        raise WorkerError("OBJECT_NOT_FOUND")
    rings = [outer, *holes]
    # Tighten approximations if a narrow connection or nearby hole loses its
    # topology. Coarser alternatives only help contours above the point budget;
    # each retained ring must also keep its area within eight percent.
    for fraction in (.003, .0015, .00075, .0003, 0, .005, .008, .012):
        normalized = []
        for ring in rings:
            perimeter = float(cv2.arcLength(ring, True))
            epsilon = max(.15, perimeter*fraction) if fraction else 0
            approximated = cv2.approxPolyDP(ring, epsilon, True).reshape(-1, 2)
            if not 3 <= len(approximated) <= 256:
                break
            before = float(cv2.contourArea(ring))
            after = float(cv2.contourArea(approximated))
            if abs(after-before) > before*.08:
                break
            normalized.append([[round(float(x)/(width-1), 6), round(float(y)/(height-1), 6)]
                               for x, y in approximated])
        if (len(normalized) == len(rings)
                and valid_topology(normalized[0], normalized[1:])):
            return normalized[0], ratio, normalized[1:]
    raise WorkerError("OBJECT_SELECTION_TOO_COMPLEX")


def _refine_work(work, points, *, reference_area=None, preserve_holes=False, hint_grid=None, preserve_connections=False):
    """Use alpha only for an opaque body with a narrow antialiased boundary.

    This is a coarse silhouette, not matting: half-alpha edges, one largest
    external contour (plus its holes for v2). Translucent regions, holes in opaque backgrounds
    and subjects crossing the lasso retain white-composited colour refinement.
    All allocations here are bounded by the existing crop/resize work window.
    """
    options = {} if reference_area is None else {"reference_area": reference_area}
    if preserve_holes:
        options["preserve_holes"] = True
    if preserve_connections:
        options["preserve_connections"] = True
    photo_options = dict(options)
    if hint_grid is not None:
        photo_options["hint_grid"] = hint_grid
    if work.mode == "RGB":
        return refine_polygon(np.asarray(work), points, **photo_options)
    if cv2 is None:
        raise WorkerError("OBJECT_REFINE_UNAVAILABLE")
    width, height = work.size
    if min(width, height) < 8:
        raise WorkerError("OBJECT_NOT_FOUND")
    with closing(work.getchannel("A")) as alpha_image:
        if alpha_image.getextrema() == (255, 255):
            # Opaque RGBA must be identical to the original RGB path.
            with closing(work.convert("RGB")) as rgb:
                return refine_polygon(np.asarray(rgb), points, **photo_options)
        alpha = np.asarray(alpha_image)
        rough = np.array([[int(round(x*(width-1))), int(round(y*(height-1)))]
                          for x, y in points], dtype=np.int32)
        mask = np.zeros((height, width), np.uint8)
        cv2.fillPoly(mask, [rough], 1)
        inside = mask > 0
        if inside.sum() < 16 or not np.any(alpha[inside]):
            raise WorkerError("OBJECT_NOT_FOUND")
        eroded = cv2.erode(mask, np.ones((3, 3), np.uint8),
                          borderType=cv2.BORDER_CONSTANT, borderValue=0)
        boundary = (mask != eroded)
        if not np.any(alpha[boundary]):
            # Require a spatially supported opaque body, using the same 3x3
            # noise scale as contour extraction. One saturated pixel is not
            # evidence that the rest of a translucent subject is opaque.
            kernel = np.ones((3, 3), np.uint8)
            opaque = (inside & (alpha == 255)).astype(np.uint8)
            opaque_body = cv2.morphologyEx(
                opaque, cv2.MORPH_OPEN, kernel,
                borderType=cv2.BORDER_CONSTANT, borderValue=0)
            if np.any(opaque_body):
                # Allow a three-work-pixel transition next to the opaque body
                # (including LANCZOS ringing). Beyond that band, a full 3x3
                # patch of partial alpha is interior translucency, even in a
                # thin appendage or beside an opaque highlight. Small isolated
                # alpha defects are ignored; no image-specific area fraction
                # or alpha-strength threshold is used to classify the interior.
                near_opaque = cv2.dilate(opaque_body, np.ones((7, 7), np.uint8))
                partial = (inside & (alpha > 0) & (alpha < 255)
                           & (near_opaque == 0)).astype(np.uint8)
                partial_interior = cv2.erode(
                    partial, kernel, borderType=cv2.BORDER_CONSTANT, borderValue=0)
                if not np.any(partial_interior):
                    foreground = np.where(inside & (alpha >= 128), 255, 0).astype(np.uint8)
                    return _contour_polygon(foreground, rough, **options)
        with closing(Image.new("RGB", work.size, "white")) as background:
            background.paste(work, mask=alpha_image)
            return refine_polygon(np.asarray(background), points, **photo_options)


def _analysis_box(size, points):
    """Keep small lassos at source resolution with definite-background context.

    Large selections and already small photos retain the whole-image path.
    Padding is based on the selection, never on what segmentation later finds.
    """
    width, height = size
    full = (0, 0, width, height)
    if max(size) <= MAX_EDGE:
        return full
    xs, ys = zip(*points)
    left, top = math.floor(min(xs)*(width-1)), math.floor(min(ys)*(height-1))
    right, bottom = math.ceil(max(xs)*(width-1))+1, math.ceil(max(ys)*(height-1))+1
    padding = max(16, math.ceil(max(right-left, bottom-top)*.25))
    box = (max(0, left-padding), max(0, top-padding),
           min(width, right+padding), min(height, bottom+padding))
    if (box[2]-box[0])*(box[3]-box[1]) > width*height*.25:
        return full
    return box


def _refine_photo(image, points, *, preserve_holes=False, hints=None, preserve_connections=False):
    """Map a bounded local solve back to the normalized, EXIF-upright photo.

    Global minimum-area checks still use original-photo area; a crop must not
    turn a tiny speck into an acceptable subject. Crops are never upsampled.
    """
    full_width, full_height = image.size
    if hints is not None:
        preserve_holes = True
    options = {"preserve_holes": True} if preserve_holes else {}
    if preserve_connections:
        options["preserve_connections"] = True
    left, top, right, bottom = _analysis_box(image.size, points)
    local = (left, top, right, bottom) != (0, 0, full_width, full_height)
    crop = image.crop((left, top, right, bottom)) if local else image
    work = crop
    try:
        width, height = _resize_edge(*crop.size)
        if (width, height) != crop.size:
            work = crop.resize((width, height), Image.Resampling.LANCZOS, reducing_gap=3.0)
        if hints is not None:
            if cv2 is None:
                raise WorkerError("OBJECT_REFINE_UNAVAILABLE")
            if min(width, height) < 8:
                raise WorkerError("OBJECT_NOT_FOUND")
            mapped_hints_points = [[(x*(full_width-1)-left)/(right-left-1),
                                    (y*(full_height-1)-top)/(bottom-top-1)] for x, y in points]
            grid = _hint_grid(hints, image.size, (left, top, right, bottom),
                              work.size, mapped_hints_points)
            options["hint_grid"] = grid
        if not local:
            result = _refine_work(work, points, **options)
            if hints is not None:
                _check_hint_cores(result, grid, image.size, (left, top, right, bottom), work.size)
            return result
        if min(width, height) < 8:
            raise WorkerError("OBJECT_NOT_FOUND")
        scale_x = (right-left-1)/(width-1)
        scale_y = (bottom-top-1)/(height-1)
        mapped = [[(x*(full_width-1)-left)/(right-left-1),
                   (y*(full_height-1)-top)/(bottom-top-1)] for x, y in points]
        result = _refine_work(work, mapped,
                              reference_area=full_width*full_height/(scale_x*scale_y), **options)
        contour, ratio = result[:2]
        def map_ring(ring):
            return [[round((x*(right-left-1)+left)/(full_width-1), 6),
                     round((y*(bottom-top-1)+top)/(full_height-1), 6)] for x, y in ring]
        normalized = map_ring(contour)
        if len({tuple(p) for p in normalized}) < 3:
            raise WorkerError("OBJECT_NOT_FOUND")
        if preserve_holes:
            holes = [map_ring(ring) for ring in result[2]]
            if not valid_topology(normalized, holes):
                raise WorkerError("OBJECT_SELECTION_TOO_COMPLEX")
            result = normalized, ratio, holes
            if hints is not None:
                _check_hint_cores(result, grid, image.size, (left, top, right, bottom), work.size)
            return result
        return normalized, ratio
    finally:
        if work is not crop:
            work.close()
        if crop is not image:
            crop.close()


def execute_object_refine(task, storage, limits, progress):
    started = time.monotonic()
    validate_analysis_envelope(task, storage)
    points = validate_request(task["job"]["request"])
    version = task["job"]["request"]["analysisVersion"]
    preserve_holes = version in (VERSION_V2, VERSION_V3, VERSION_V4)
    progress("VERIFY_INPUT", 0)
    path = storage.verify_input(task["input"], limits.max_file_bytes)
    progress("DECODE", .1)
    decoded = decode_image(path, limits)
    progress("DECODED", .25)
    image = _normalized_image(decoded, progress)
    try:
        if image.mode not in {"RGB", "RGBA"}:
            raise WorkerError("INVALID_ANALYSIS_PIXELS")
        full_width, full_height = image.size
        progress("OBJECT_REFINE", .45)
        options = {"preserve_holes": True} if preserve_holes else {}
        if version in (VERSION_V3, VERSION_V4):
            options["hints"] = task["job"]["request"]["hints"]
        if version == VERSION_V4:
            options["preserve_connections"] = True
        refined = _refine_photo(image, points, **options)
        normalized, area_ratio = refined[:2]
        progress("OBJECT_REFINE", .85)
        selection = {"version": version, "sourceSha256": task["input"]["sha256"],
                     "width": full_width, "height": full_height,
                     "points": normalized, "areaRatio": round(area_ratio, 6),
                     "iterations": ITERATIONS, "inputPointCount": len(points)}
        if preserve_holes:
            selection["holes"] = refined[2]
        if version in (VERSION_V3, VERSION_V4):
            selection["inputHintCount"] = len(task["job"]["request"]["hints"])
        progress("VERIFY_SOURCE", .92)
        storage.verify_input(task["input"], limits.max_file_bytes)
        progress("OBJECT_REFINE_READY", .98)
        return {"outputs": [], "metrics": {"objectSelection": selection,
                "analysisMs": round((time.monotonic() - started) * 1000), "decoderVersion": "cpu-m1"}}
    finally:
        image.close()
