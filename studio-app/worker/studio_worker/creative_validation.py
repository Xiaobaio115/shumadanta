"""R6 strict recipe validation; no image/model imports."""
from copy import deepcopy
import re
from .errors import WorkerError

KINDS = {"LOCAL_TINT", "LOCAL_BLUR", "LOCAL_HEAL"}
HEX = re.compile(r"#[0-9a-fA-F]{6}\Z")


def color(value):
    if not isinstance(value, str) or not HEX.fullmatch(value):
        raise WorkerError("INVALID_RECIPE_PARAMETER")


def local_params(kind, value):
    from .recipe import fields, number
    required = {"LOCAL_TINT": {"color", "amount", "preserveLuminance"},
                "LOCAL_BLUR": {"amount", "radius"},
                "LOCAL_HEAL": {"amount", "sourceOffsetX", "sourceOffsetY"}}[kind]
    # Omission preserves the original clone recipe, including its canonical hash.
    if kind == "LOCAL_HEAL" and isinstance(value, dict) and "method" in value:
        required = required | {"method"}
        if value["method"] not in ("TEXTURE_V1", "BOUNDARY_V1", "TEXTURE_V2", "BOUNDARY_V2"):
            raise WorkerError("INVALID_RECIPE_PARAMETER")
    fields(value, required)
    if set(value) != required:
        raise WorkerError("INVALID_LOCAL_ADJUSTMENT")
    number(value["amount"], 0, 1)
    if kind == "LOCAL_TINT":
        color(value["color"])
        if type(value["preserveLuminance"]) is not bool:
            raise WorkerError("INVALID_RECIPE_PARAMETER")
    elif kind == "LOCAL_BLUR":
        number(value["radius"], .001, .03)
    else:
        number(value["sourceOffsetX"], -1, 1)
        number(value["sourceOffsetY"], -1, 1)


def detail(value):
    from .recipe import fields, number, same_default, DEFAULTS
    fields(value, {*DEFAULTS["detail"], "colorDenoise", "clarityMethod"})
    result = deepcopy(DEFAULTS["detail"])
    for key in ("denoise", "clarity"):
        result[key] = number(value.get(key, 0), 0, 1)
    if "clarityMethod" in value:
        if type(value["clarityMethod"]) is not str or value["clarityMethod"] != "CLARITY_PROTECTED_V1":
            raise WorkerError("INVALID_RECIPE_PARAMETER")
        result["clarityMethod"] = value["clarityMethod"]
    if "colorDenoise" in value:
        color = value["colorDenoise"]
        fields(color, {"method", "amount"})
        if set(color) != {"method", "amount"} or color["method"] != "CHROMA_LOCAL_V1":
            raise WorkerError("INVALID_RECIPE_PARAMETER")
        result["colorDenoise"] = {"method": "CHROMA_LOCAL_V1", "amount": number(color["amount"], 0, 1)}
    sr = value.get("superResolution", {})
    fields(sr, {"enabled", "scale", "modelId"})
    normalized = {**result["superResolution"], **sr}
    if (type(normalized["enabled"]) is not bool or type(normalized["scale"]) not in (int, float)
            or normalized["scale"] != 2 or normalized["modelId"] != ("fsrcnn-x2-v1" if normalized["enabled"] else None)):
        raise WorkerError("INVALID_RECIPE_PARAMETER")
    result["superResolution"] = normalized
    return result


def overlays(value):
    from .recipe import fields, number
    if not isinstance(value, list) or len(value) > 16:
        raise WorkerError("INVALID_RECIPE")
    ids = set()
    base = {"id", "kind", "version", "enabled", "x", "y", "size", "rotation", "opacity", "color"}
    for item in value:
        if not isinstance(item, dict) or item.get("kind") not in ("TEXT", "STICKER"):
            raise WorkerError("INVALID_RECIPE")
        required = base | ({"text", "font"} if item["kind"] == "TEXT" else {"shape"})
        fields(item, required)
        if (set(item) != required or not isinstance(item["id"], str)
                or not item["id"].strip() or len(item["id"]) > 100 or item["id"] in ids
                or type(item["version"]) is not int or item["version"] != 1
                or type(item["enabled"]) is not bool):
            raise WorkerError("INVALID_RECIPE")
        ids.add(item["id"])
        for key in ("x", "y", "opacity"):
            number(item[key], 0, 1)
        number(item["size"], .05, 1)
        number(item["rotation"], -180, 180)
        color(item["color"])
        if item["kind"] == "TEXT":
            text = item["text"]
            if (not isinstance(text, str) or not text.strip() or len(text) > 80
                    or text.count("\n") > 2 or item["font"] != "SYSTEM_SANS"):
                raise WorkerError("INVALID_RECIPE")
        elif item["shape"] not in ("STAR", "HEART", "CIRCLE", "RING"):
            raise WorkerError("INVALID_RECIPE")
    return deepcopy(value)
