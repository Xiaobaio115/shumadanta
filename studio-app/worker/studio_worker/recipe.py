"""Versioned recipe semantics. Unsupported fields are rejected even if disabled."""
from copy import deepcopy
import math
import re
from .errors import WorkerError
from .geometry import validate_geometry
from .polygon_geometry import valid_topology

SEGMENT_CLASSES = ("HAIR", "BODY_SKIN", "FACE_SKIN", "CLOTHES", "ACCESSORY")
PARAMS = {"exposureEv": 0, "temperatureOffset": 0, "tint": 0, "contrast": 0,
          "highlights": 0, "shadows": 0, "saturation": 0}
DEFAULTS = {
    "schemaVersion": 2, "pipelineVersion": "dual-v2",
    "decode": {"profileId": "raw-linear-srgb-v1", "decoderVersion": "cpu-m1"},
    "colorNodes": [], "geometry": {"targets": [], "manualControlPoints": []},
    "localAdjustments": [], "background": {"mode": "KEEP", "foregroundMaskId": None, "backgroundBlobId": None},
    "detail": {"denoise": 0, "clarity": 0, "superResolution": {"enabled": False, "scale": 2, "modelId": None}},
    "framing": {"crop": {"x": 0, "y": 0, "width": 1, "height": 1}, "rotateQuarterTurns": 0,
                "flipX": False, "flipY": False}, "overlays": [], "modelManifest": [],
}


def fields(value, allowed):
    if not isinstance(value, dict) or set(value) - set(allowed):
        raise WorkerError("INVALID_RECIPE")


def number(value, minimum, maximum):
    if type(value) not in (int, float) or not minimum <= value <= maximum or not math.isfinite(value):
        raise WorkerError("INVALID_RECIPE_PARAMETER")
    return value


def validate_skin_range(value):
    """Optional LOCAL_RETOUCH constraint; disabled settings are still strict."""
    required = {"version", "enabled", "sampleX", "sampleY", "tolerance", "softness"}
    fields(value, required)
    if (set(value) != required or type(value["version"]) is not int or value["version"] != 1
            or type(value["enabled"]) is not bool):
        raise WorkerError("INVALID_LOCAL_ADJUSTMENT")
    number(value["sampleX"], 0, 1)
    number(value["sampleY"], 0, 1)
    number(value["tolerance"], .01, .3)
    number(value["softness"], .05, 1)


def same_default(actual, expected):
    if isinstance(expected, dict):
        return (isinstance(actual, dict) and not set(actual) - set(expected)
                and all(same_default(v, expected[k]) for k, v in actual.items()))
    if type(expected) in (int, float):
        return type(actual) in (int, float) and actual == expected
    return type(actual) is type(expected) and actual == expected


def validate_mask(mask, point_min=0, point_max=1, radius_min=.002, radius_max=.5):
    """Validate even invisible/zero-opacity strokes; return their full point cost."""
    if isinstance(mask, dict) and mask.get("kind") == "POLYGON":
        required = {"kind", "version", "inverted", "feather", "points"}
        if mask.get("version") == 2:
            required.add("holes")
        fields(mask, required)
        if (set(mask) != required or type(mask["version"]) is not int or mask["version"] not in (1, 2)
                or type(mask["inverted"]) is not bool):
            raise WorkerError("INVALID_LOCAL_ADJUSTMENT")
        number(mask["feather"], 0, .05)
        points = mask["points"]
        if not isinstance(points, list) or not 3 <= len(points) <= 256:
            raise WorkerError("INVALID_LOCAL_ADJUSTMENT")
        twice_area = 0.0
        first = previous = None
        for point in points:
            if not isinstance(point, list) or len(point) != 2:
                raise WorkerError("INVALID_LOCAL_ADJUSTMENT")
            number(point[0], 0, 1)
            number(point[1], 0, 1)
            if first is None:
                first = point
            elif previous is not None:
                twice_area += previous[0] * point[1] - point[0] * previous[1]
            previous = point
        twice_area += previous[0] * first[1] - first[0] * previous[1]
        if abs(twice_area) / 2 < 1e-6:
            raise WorkerError("INVALID_MASK_GEOMETRY")
        if mask["version"] == 2:
            holes = mask["holes"]
            if not isinstance(holes, list) or len(holes) > 16:
                raise WorkerError("INVALID_LOCAL_ADJUSTMENT")
            for hole in holes:
                if not isinstance(hole, list) or not 3 <= len(hole) <= 256:
                    raise WorkerError("INVALID_LOCAL_ADJUSTMENT")
                for point in hole:
                    if not isinstance(point, list) or len(point) != 2:
                        raise WorkerError("INVALID_LOCAL_ADJUSTMENT")
                    number(point[0], 0, 1)
                    number(point[1], 0, 1)
            if len(points)+sum(map(len, holes)) > 1024:
                raise WorkerError("INVALID_LOCAL_ADJUSTMENT")
            if not valid_topology(points, holes):
                raise WorkerError("INVALID_MASK_GEOMETRY")
            return len(points)+sum(map(len, holes))
        return len(points)
    if isinstance(mask, dict) and mask.get("kind") == "ALPHA":
        required = {"kind", "version", "inverted", "feather", "classes"}
        if mask.get("version") in (2, 3, 4):
            required |= {"strokes"}
        if mask.get("version") in (3, 4):
            required.update(("offsetX", "offsetY"))
        if mask.get("version") == 4:
            required.update(("scale", "rotation"))
        fields(mask, required)
        if (set(mask) != required or type(mask["version"]) is not int or mask["version"] not in (1, 2, 3, 4)
                or type(mask["inverted"]) is not bool):
            raise WorkerError("INVALID_LOCAL_ADJUSTMENT")
        number(mask["feather"], 0, .05)
        classes = mask["classes"]
        if not isinstance(classes, list) or len(classes) > len(SEGMENT_CLASSES):
            raise WorkerError("INVALID_LOCAL_ADJUSTMENT")
        for name in classes:
            if not isinstance(name, str) or name.strip().upper() not in SEGMENT_CLASSES:
                raise WorkerError("INVALID_LOCAL_ADJUSTMENT")
        if mask["version"] in (3, 4):
            number(mask["offsetX"], -1, 1)
            number(mask["offsetY"], -1, 1)
        if mask["version"] == 4:
            number(mask["scale"], .25, 4)
            number(mask["rotation"], -180, 180)
            return validate_mask({"kind": "BRUSH", "version": 1, "inverted": False, "strokes": mask["strokes"]}, -1e9, 1e9, .0000025, 2)
        return validate_mask({"kind": "BRUSH", "version": 1, "inverted": False,
                              "strokes": mask["strokes"]}, -1 if mask["version"] == 3 else 0,
                             2 if mask["version"] == 3 else 1, .00001, .5) if mask["version"] >= 2 else 0
    if isinstance(mask, dict) and mask.get("kind") == "BRUSH":
        required = {"kind", "version", "inverted", "strokes"}
        fields(mask, required)
        if (set(mask) != required or type(mask["version"]) is not int or mask["version"] != 1
                or type(mask["inverted"]) is not bool or not isinstance(mask["strokes"], list)
                or len(mask["strokes"]) > 64):
            raise WorkerError("INVALID_LOCAL_ADJUSTMENT")
        total = 0
        for stroke in mask["strokes"]:
            required = {"mode", "radius", "hardness", "opacity", "points"}
            fields(stroke, required)
            if set(stroke) != required or stroke["mode"] not in ("ADD", "ERASE"):
                raise WorkerError("INVALID_LOCAL_ADJUSTMENT")
            number(stroke["radius"], radius_min, radius_max)
            number(stroke["hardness"], 0, 1)
            number(stroke["opacity"], 0, 1)
            points = stroke["points"]
            if not isinstance(points, list) or not 1 <= len(points) <= 256:
                raise WorkerError("INVALID_LOCAL_ADJUSTMENT")
            total += len(points)
            if total > 2048:
                raise WorkerError("INVALID_LOCAL_ADJUSTMENT")
            for point in points:
                if not isinstance(point, list) or len(point) != 2:
                    raise WorkerError("INVALID_LOCAL_ADJUSTMENT")
                number(point[0], point_min, point_max)
                number(point[1], point_min, point_max)
        return total
    keys = {"kind", "x1", "y1", "x2", "y2", "feather", "inverted"}
    protected = isinstance(mask, dict) and mask.get("kind") == "PROTECTED_RADIAL"
    if protected:
        keys |= {"version", "protection", "features"}
    fields(mask, keys)
    if set(mask) != keys or type(mask["inverted"]) is not bool:
        raise WorkerError("INVALID_LOCAL_ADJUSTMENT")
    for key in ("x1", "y1", "x2", "y2", "feather"):
        number(mask[key], 0, 1)
    dx, dy = mask["x2"]-mask["x1"], mask["y2"]-mask["y1"]
    if mask["kind"] in ("RADIAL", "PROTECTED_RADIAL"):
        if dx < .01-1e-12 or dy < .01-1e-12:
            raise WorkerError("INVALID_MASK_GEOMETRY")
    elif mask["kind"] == "LINEAR":
        if math.hypot(dx, dy) < .01-1e-12:
            raise WorkerError("INVALID_MASK_GEOMETRY")
    else:
        raise WorkerError("UNSUPPORTED_FEATURE")
    if protected:
        if type(mask["version"]) is not int or mask["version"] != 1:
            raise WorkerError("INVALID_LOCAL_ADJUSTMENT")
        number(mask["protection"], 0, 1)
        features = mask["features"]
        if not isinstance(features, list) or len(features) != 3:
            raise WorkerError("INVALID_LOCAL_ADJUSTMENT")
        required = {"id", "x", "y", "rx", "ry", "angle", "enabled"}
        for feature, expected_id in zip(features, ("eye-1", "eye-2", "mouth")):
            fields(feature, required)
            if (set(feature) != required or feature["id"] != expected_id
                    or type(feature["enabled"]) is not bool):
                raise WorkerError("INVALID_LOCAL_ADJUSTMENT")
            for key in ("x", "y"):
                number(feature[key], 0, 1)
            for key in ("rx", "ry"):
                number(feature[key], .01, 1)
            number(feature["angle"], -180, 180)
    return 0


def validate_background(background, ids):
    fields(background, {"mode", "foregroundMaskId", "backgroundBlobId", "color", "positionX", "positionY"})
    mode = background.get("mode")
    required = {"mode", "foregroundMaskId", "backgroundBlobId"}
    if mode == "SOLID":
        required.add("color")
    if mode == "IMAGE":
        required.update(("positionX", "positionY"))
    if mode not in ("KEEP", "TRANSPARENT", "SOLID", "IMAGE"):
        raise WorkerError("UNSUPPORTED_FEATURE")
    if set(background) != required or (mode != "IMAGE" and background["backgroundBlobId"] is not None):
        raise WorkerError("INVALID_BACKGROUND")
    foreground = background["foregroundMaskId"]
    if mode == "KEEP":
        if foreground is not None:
            raise WorkerError("INVALID_BACKGROUND")
    elif not isinstance(foreground, str) or foreground not in ids:
        raise WorkerError("INVALID_BACKGROUND")
    if mode == "IMAGE":
        blob = background["backgroundBlobId"]
        if not isinstance(blob, str) or re.fullmatch(r"[A-Za-z0-9_-]{1,100}", blob) is None:
            raise WorkerError("INVALID_BACKGROUND")
        number(background["positionX"], 0, 1)
        number(background["positionY"], 0, 1)
    result = dict(background)
    if mode == "SOLID":
        color = background["color"]
        if not isinstance(color, str) or re.fullmatch(r"#[0-9a-fA-F]{6}", color) is None:
            raise WorkerError("INVALID_BACKGROUND")
        result["color"] = color.upper()
    return result


def validate_recipe(value, photo_id, digest):
    fields(value, {*DEFAULTS, "source", "advancedColor"})
    if type(value.get("schemaVersion")) is not int or value["schemaVersion"] != 2:
        raise WorkerError("UNSUPPORTED_RECIPE_VERSION")
    if value.get("pipelineVersion", "dual-v2") != "dual-v2":
        raise WorkerError("UNSUPPORTED_PIPELINE")
    result = deepcopy(DEFAULTS)
    if "advancedColor" in value:
        from .advanced_color import validate
        result["advancedColor"] = validate(value["advancedColor"])
    source = value.get("source")
    fields(source, {"photoId", "originalSha256", "orientation"})
    if (source.get("photoId") != photo_id or source.get("originalSha256") != digest
            or type(source.get("orientation")) is not int or not 1 <= source["orientation"] <= 8):
        raise WorkerError("SOURCE_MISMATCH")
    result["source"] = dict(source)
    if "decode" in value and value["decode"] != DEFAULTS["decode"]:
        raise WorkerError("UNSUPPORTED_DECODER")
    result["geometry"] = validate_geometry(value.get("geometry", DEFAULTS["geometry"]))
    from .creative_validation import detail, overlays, local_params, KINDS
    result["detail"] = detail(value.get("detail", {}))
    result["overlays"] = overlays(value.get("overlays", []))
    for key in ("modelManifest",):
        if key in value and not same_default(value[key], DEFAULTS[key]):
            raise WorkerError("UNSUPPORTED_FEATURE")
    nodes = value.get("colorNodes", [])
    if not isinstance(nodes, list) or len(nodes) > 1:
        raise WorkerError("UNSUPPORTED_COLOR_NODE")
    for node in nodes:
        fields(node, {"id", "kind", "version", "enabled", "params"})
        if (node.get("kind") != "BASIC_COLOR" or type(node.get("version")) is not int
                or node["version"] != 1):
            raise WorkerError("UNSUPPORTED_COLOR_NODE")
        if not isinstance(node.get("id"), str) or not 1 <= len(node["id"]) <= 100:
            raise WorkerError("INVALID_RECIPE")
        enabled = node.get("enabled", True)
        if type(enabled) is not bool:
            raise WorkerError("INVALID_RECIPE")
        params = node.get("params", {})
        fields(params, PARAMS)
        normalized = dict(PARAMS)
        for key, val in params.items():
            bound = 5 if key == "exposureEv" else 1
            normalized[key] = number(val, -bound, bound)
        result["colorNodes"].append({"id": node["id"], "kind": "BASIC_COLOR", "version": 1,
                                     "enabled": enabled, "params": normalized})
    layers = value.get("localAdjustments", [])
    if not isinstance(layers, list) or len(layers) > 8:
        raise WorkerError("INVALID_LOCAL_ADJUSTMENT")
    ids = set()
    total_points = 0
    for layer in layers:
        fields(layer, {"id", "kind", "version", "enabled", "exposureEv", "params", "mask"})
        kind = layer.get("kind")
        if not isinstance(kind, str) or kind not in {"LOCAL_EXPOSURE", "LOCAL_COLOR", "LOCAL_RETOUCH"} | KINDS:
            raise WorkerError("INVALID_LOCAL_ADJUSTMENT")
        required = {"id", "kind", "version", "enabled", "mask",
                    "exposureEv" if kind == "LOCAL_EXPOSURE" else "params"}
        # Python str length counts Unicode code points, including astral characters.
        if (set(layer) != required or not isinstance(layer["id"], str)
                or not layer["id"].strip() or len(layer["id"]) > 100 or layer["id"] in ids
                or type(layer["version"]) is not int or layer["version"] != 1
                or type(layer["enabled"]) is not bool):
            raise WorkerError("INVALID_LOCAL_ADJUSTMENT")
        ids.add(layer["id"])
        if kind == "LOCAL_EXPOSURE":
            number(layer["exposureEv"], -5, 5)
        elif kind in KINDS:
            local_params(kind, layer["params"])
        elif kind == "LOCAL_RETOUCH":
            required_params = {"amount", "radius", "detailProtection"}
            fields(layer["params"], required_params | {"skinRange", "sharedProtection"})
            if not required_params <= set(layer["params"]):
                raise WorkerError("INVALID_LOCAL_ADJUSTMENT")
            number(layer["params"]["amount"], 0, 1)
            number(layer["params"]["radius"], .001, .03)
            number(layer["params"]["detailProtection"], 0, 1)
            if "sharedProtection" in layer["params"]:
                shared = layer["params"]["sharedProtection"]
                fields(shared, {"version", "enabled"})
                if (set(shared) != {"version", "enabled"} or type(shared["version"]) is not int
                        or shared["version"] != 1 or type(shared["enabled"]) is not bool):
                    raise WorkerError("INVALID_LOCAL_ADJUSTMENT")
            if "skinRange" in layer["params"]:
                validate_skin_range(layer["params"]["skinRange"])
        else:
            fields(layer["params"], PARAMS)
            if set(layer["params"]) != set(PARAMS):
                raise WorkerError("INVALID_LOCAL_ADJUSTMENT")
            for key, val in layer["params"].items():
                bound = 5 if key == "exposureEv" else 1
                number(val, -bound, bound)
        total_points += validate_mask(layer["mask"])
        if total_points > 8192:
            raise WorkerError("INVALID_LOCAL_ADJUSTMENT")
        result["localAdjustments"].append(deepcopy(layer))
    result["background"] = validate_background(value.get("background", DEFAULTS["background"]), ids)
    framing = value.get("framing", {})
    fields(framing, DEFAULTS["framing"])
    crop = framing.get("crop", {})
    fields(crop, DEFAULTS["framing"]["crop"])
    c = {k: number(crop.get(k, v), 0, 1) for k, v in DEFAULTS["framing"]["crop"].items()}
    if c["width"] <= 0 or c["height"] <= 0 or c["x"] + c["width"] > 1 + 1e-10 or c["y"] + c["height"] > 1 + 1e-10:
        raise WorkerError("INVALID_CROP")
    rotation = framing.get("rotateQuarterTurns", 0)
    if type(rotation) is not int or not 0 <= rotation <= 3:
        raise WorkerError("INVALID_RECIPE_PARAMETER")
    for flag in ("flipX", "flipY"):
        if type(framing.get(flag, False)) is not bool:
            raise WorkerError("INVALID_RECIPE_PARAMETER")
    result["framing"] = {"crop": c, "rotateQuarterTurns": rotation,
                         "flipX": framing.get("flipX", False), "flipY": framing.get("flipY", False)}
    return result


def crop_box(width, height, crop):
    # Cover the requested area; endpoints are half-open pixel boundaries.
    left = min(width - 1, math.floor(crop["x"] * width))
    top = min(height - 1, math.floor(crop["y"] * height))
    right = min(width, max(left + 1, math.ceil((crop["x"] + crop["width"]) * width)))
    bottom = min(height, max(top + 1, math.ceil((crop["y"] + crop["height"]) * height)))
    return left, top, right, bottom
