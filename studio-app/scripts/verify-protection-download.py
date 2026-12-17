"""Independent R9 download acceptance; never imports application/worker modules.

Usage: .venv/Scripts/python.exe scripts/verify-protection-download.py manifest.json
Manifest: source, sourceSha256, protectedOutput, unprotectedOutput, recipe,
comparisonOutput. Paths are relative to the manifest directory. recipe is an
object or a JSON file path. It describes the protection=1 result; the companion
result must use the same recipe with both mask protections set to zero.
Exit 0: passed; 1: acceptance failed; 2: invalid input/setup. stdout is one JSON.
"""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import math
from pathlib import Path
import struct
import sys

import numpy as np
from PIL import Image, ImageCms, ImageDraw, ImageOps

FEATURE_IDS = ("eye-1", "eye-2", "mouth")
SRGB = ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB"))
IDENTITY = {
    "decode": {"profileId": "raw-linear-srgb-v1", "decoderVersion": "cpu-m1"},
    "geometry": {"targets": [], "manualControlPoints": []},
    "background": {"mode": "KEEP", "foregroundMaskId": None, "backgroundBlobId": None},
    "detail": {"denoise": 0, "clarity": 0,
               "superResolution": {"enabled": False, "scale": 2, "modelId": None}},
    "framing": {"crop": {"x": 0, "y": 0, "width": 1, "height": 1},
                "rotateQuarterTurns": 0, "flipX": False, "flipY": False},
    "overlays": [], "modelManifest": [],
}
COLOR_PARAMS = {"exposureEv", "temperatureOffset", "tint", "contrast",
                "highlights", "shadows", "saturation"}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def number(value, lo, hi, label):
    require(type(value) in (int, float) and math.isfinite(value) and lo <= value <= hi,
            f"{label}: expected finite number in [{lo}, {hi}]")


def exact_fields(value, fields, label):
    require(isinstance(value, dict) and set(value) == set(fields),
            f"{label}: expected exact fields {sorted(fields)}")


def identity(actual, expected):
    if isinstance(expected, dict):
        return (isinstance(actual, dict) and set(actual) <= set(expected)
                and all(identity(v, expected[k]) for k, v in actual.items()))
    if type(expected) in (int, float):
        return type(actual) in (int, float) and actual == expected
    return type(actual) is type(expected) and actual == expected


def validate_recipe(recipe, digest):
    allowed = set(IDENTITY) | {"schemaVersion", "pipelineVersion", "source",
                              "colorNodes", "localAdjustments"}
    require(isinstance(recipe, dict) and set(recipe) <= allowed, "Unsupported recipe fields")
    require(type(recipe.get("schemaVersion")) is int and recipe["schemaVersion"] == 2,
            "Expected schemaVersion=2")
    require(recipe.get("pipelineVersion", "dual-v2") == "dual-v2", "Expected dual-v2")
    source = recipe.get("source")
    exact_fields(source, {"photoId", "originalSha256", "orientation"}, "recipe.source")
    require(isinstance(source["photoId"], str) and source["photoId"], "Missing photoId")
    require(isinstance(source["originalSha256"], str) and source["originalSha256"].lower() == digest,
            "Recipe source hash mismatch")
    require(type(source["orientation"]) is int and 1 <= source["orientation"] <= 8,
            "Invalid recipe orientation")
    for key, expected in IDENTITY.items():
        require(identity(recipe.get(key, expected), expected), f"Non-identity {key} is outside this acceptance scope")
    nodes = recipe.get("colorNodes", [])
    require(isinstance(nodes, list) and len(nodes) <= 1, "Unsupported colorNodes")
    for node in nodes:
        require(isinstance(node, dict) and set(node) <= {"id", "kind", "version", "enabled", "params"},
                "Invalid color node")
        require(node.get("kind") == "BASIC_COLOR" and type(node.get("version")) is int
                and node["version"] == 1 and isinstance(node.get("id"), str), "Invalid color node")
        require(type(node.get("enabled", True)) is bool, "Invalid color enabled flag")
        params = node.get("params", {})
        require(isinstance(params, dict) and set(params) <= COLOR_PARAMS
                and all(type(v) in (int, float) and v == 0 for v in params.values()),
                "Global color edits are outside this acceptance scope")
    layers = recipe.get("localAdjustments")
    require(isinstance(layers, list) and len(layers) == 2, "Exactly two LOCAL_RETOUCH layers required")
    ids = set()
    for layer in layers:
        exact_fields(layer, {"id", "kind", "version", "enabled", "params", "mask"}, "layer")
        require(isinstance(layer["id"], str) and layer["id"].strip() and layer["id"] not in ids,
                "Layer IDs must be nonempty and distinct")
        ids.add(layer["id"])
        require(layer["kind"] == "LOCAL_RETOUCH" and type(layer["version"]) is int
                and layer["version"] == 1 and layer["enabled"] is True, "Expected enabled LOCAL_RETOUCH v1")
        exact_fields(layer["params"], {"amount", "radius", "detailProtection"}, "retouch params")
        for key, lo, hi in (("amount", 0, 1), ("radius", .001, .03), ("detailProtection", 0, 1)):
            number(layer["params"][key], lo, hi, key)
        require(layer["params"]["amount"] > 0, "Retouch amount must be nonzero")
        mask = layer["mask"]
        exact_fields(mask, {"kind", "version", "x1", "y1", "x2", "y2", "feather",
                            "inverted", "protection", "features"}, "mask")
        require(mask["kind"] == "PROTECTED_RADIAL" and type(mask["version"]) is int
                and mask["version"] == 1, "Expected PROTECTED_RADIAL v1")
        require(mask["inverted"] is False, "Inverted masks do not have protected feature cores")
        for key in ("x1", "y1", "x2", "y2", "feather", "protection"):
            number(mask[key], 0, 1, key)
        require(mask["protection"] == 1, "Manifest recipe must describe protection=1")
        require(mask["x2"] - mask["x1"] >= .01 - 1e-12
                and mask["y2"] - mask["y1"] >= .01 - 1e-12, "Invalid outer mask extent")
        require(isinstance(mask["features"], list) and len(mask["features"]) == 3, "Three features required")
        for feature, expected in zip(mask["features"], FEATURE_IDS):
            exact_fields(feature, {"id", "x", "y", "rx", "ry", "angle", "enabled"}, "feature")
            require(feature["id"] == expected and feature["enabled"] is True,
                    "Acceptance needs all three ordered features enabled")
            for key, lo, hi in (("x", 0, 1), ("y", 0, 1), ("rx", .01, 1),
                                ("ry", .01, 1), ("angle", -180, 180)):
                number(feature[key], lo, hi, key)
    return layers


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def load_json(filename):
    def unique(pairs):
        value = {}
        for key, item in pairs:
            require(key not in value, f"Duplicate JSON field: {key}")
            value[key] = item
        return value
    def bad_constant(value):
        raise ValueError(f"Nonfinite JSON constant: {value}")
    return json.loads(filename.read_text(encoding="utf-8-sig"),
                      object_pairs_hook=unique, parse_constant=bad_constant)


def png_image(filename):
    payload = filename.read_bytes()
    require(payload[:8] == b"\x89PNG\r\n\x1a\n", f"{filename.name}: expected PNG bytes")
    require(len(payload) >= 33 and payload[12:16] == b"IHDR", "Invalid PNG header")
    require(payload[24] == 8, f"{filename.name}: only 8-bit PNG is supported")
    with Image.open(io.BytesIO(payload)) as check:
        check.verify()  # Includes PNG chunk CRC validation.
    image = Image.open(io.BytesIO(payload))
    require(image.format == "PNG" and getattr(image, "n_frames", 1) == 1, "Expected still PNG")
    image.load()
    return image, payload


def normalized_source(filename):
    image, payload = png_image(filename)
    info = dict(image.info)
    orientation = image.getexif().get(274, 1)
    require(type(orientation) is int and 1 <= orientation <= 8, "Invalid source EXIF orientation")
    image = ImageOps.exif_transpose(image)
    alpha = image.convert("RGBA").getchannel("A") if "A" in image.getbands() or "transparency" in info else None
    if info.get("icc_profile"):
        profile = ImageCms.ImageCmsProfile(io.BytesIO(info["icc_profile"]))
        mode = "L" if image.mode in {"L", "LA"} else "RGB"
        image = ImageCms.profileToProfile(image.convert(mode), profile, SRGB,
                                         renderingIntent=ImageCms.Intent.RELATIVE_COLORIMETRIC,
                                         outputMode="RGB")
        policy = "embedded-icc-to-srgb"
    else:
        require(image.mode in {"RGB", "RGBA", "L", "LA", "P", "1"}, "Unsupported source mode")
        if "srgb" not in info:
            require("gamma" not in info or abs(info["gamma"] - .45455) <= .00001, "Unsupported source gamma")
            chroma = (.3127, .329, .64, .33, .30, .60, .15, .06)
            require("chromaticity" not in info or (len(info["chromaticity"]) == 8 and
                    all(abs(a-b) <= .0001 for a, b in zip(info["chromaticity"], chroma))),
                    "Unsupported source chromaticity")
        image = image.convert("RGB")
        policy = "tagged-srgb" if "srgb" in info else "untagged-assumed-srgb"
    if alpha is not None:
        image.putalpha(alpha)
    return image, {"sha256": sha256(payload), "storedWidth": struct.unpack(">I", payload[16:20])[0],
                   "storedHeight": struct.unpack(">I", payload[20:24])[0],
                   "orientation": orientation, "colorPolicy": policy, "hasAlpha": alpha is not None}


def srgb_profile_check(data):
    if not data:
        return False, {"reason": "Missing embedded sRGB ICC"}
    try:
        profile = ImageCms.ImageCmsProfile(io.BytesIO(data))
        description = ImageCms.getProfileDescription(profile).strip()
        # Profile timestamps differ. Compare color meaning, never ICC byte equality.
        values = np.linspace(0, 255, 17).round().astype(np.uint8)
        cube = np.stack(np.meshgrid(values, values, values, indexing="ij"), axis=-1).reshape(1, -1, 3)
        probe = Image.fromarray(cube)
        converted = ImageCms.profileToProfile(probe, profile, SRGB,
                    renderingIntent=ImageCms.Intent.RELATIVE_COLORIMETRIC, outputMode="RGB")
        error = int(np.abs(np.asarray(converted, dtype=np.int16)-cube.astype(np.int16)).max())
        passed = "srgb" in description.lower().replace(" ", "") and profile.profile.xcolor_space.strip() == "RGB" and error <= 1
        return passed, {"description": description, "identityProbeMaxChannelError": error,
                        "probeColors": int(cube.shape[1]), "iccSha256": sha256(data)}
    except (ValueError, OSError, TypeError, ImageCms.PyCMSError) as exc:
        return False, {"reason": str(exc)}


def mask_math(mask, width, height):
    """Float64 contract oracle in uncropped, orientation-normalized pixel coordinates."""
    px = (np.arange(width, dtype=np.float64)[None, :] + .5) / width
    py = (np.arange(height, dtype=np.float64)[:, None] + .5) / height
    dx, dy = mask["x2"]-mask["x1"], mask["y2"]-mask["y1"]
    u, v = (px-mask["x1"])/dx, (py-mask["y1"])/dy
    distance = np.hypot(2*u-1, 2*v-1)
    feather = mask["feather"]
    base = np.clip((1-distance)/feather, 0, 1) if feather else (distance <= 1).astype(float)
    protected = base.copy()
    cores = {}
    for feature in mask["features"]:
        angle = math.radians(feature["angle"])
        fx, fy = u-feature["x"], v-feature["y"]
        qx = (math.cos(angle)*fx + math.sin(angle)*fy)/feature["rx"]
        qy = (-math.sin(angle)*fx + math.cos(angle)*fy)/feature["ry"]
        radius = np.hypot(qx, qy)
        hole = np.clip((1-radius)/.35, 0, 1)
        if feature["enabled"]:
            protected *= 1-mask["protection"]*hole
        cores[feature["id"]] = (radius <= .60) & (base > 0) & feature["enabled"]
    # Legacy RADIAL has float32 outer-boundary arithmetic. Only use this independent
    # compatibility calculation to exclude ambiguous boundary pixels from "outside".
    # The actual feature math and core tests above remain the float64 contract oracle.
    x32 = (np.arange(width, dtype=np.float32)[None, :] + .5) / width
    y32 = (np.arange(height, dtype=np.float32)[:, None] + .5) / height
    d32 = np.sqrt(((x32-(mask["x1"]+dx/2))/(dx/2))**2 +
                  ((y32-(mask["y1"]+dy/2))/(dy/2))**2)
    legacy_support = d32 < 1 if feather else d32 <= 1
    support = (base > 0) | legacy_support
    return {"base": base, "protected": protected, "cores": cores, "support": support,
            "boundaryAmbiguousPixels": int(np.count_nonzero((base > 0) != legacy_support))}


def delta_stats(actual, reference, region=None):
    difference = np.abs(actual.astype(np.int16) - reference.astype(np.int16))
    if region is not None:
        difference = difference[region]
    difference = difference.reshape(-1, 3)
    return {"pixels": int(len(difference)),
            "changedPixels": int(np.count_nonzero(np.any(difference != 0, axis=1))),
            "maxChannelDifference": int(difference.max(initial=0)),
            "sumAbsoluteChannelDifference": int(difference.sum(dtype=np.int64)),
            "meanAbsoluteChannelDifference": float(difference.mean()) if difference.size else 0.0}


def comparison_png(filename, source, protected, unprotected):
    width, height = source.size
    protected_rgb = np.asarray(protected.convert("RGB"))
    unprotected_rgb = np.asarray(unprotected.convert("RGB"))
    difference = np.minimum(255, np.abs(protected_rgb.astype(np.int16)-unprotected_rgb.astype(np.int16))*8).astype(np.uint8)
    yy, xx = np.indices((height, width))
    checker = np.where(((xx//16 + yy//16) % 2)[..., None], 205, 235).astype(np.uint8)
    checker = np.broadcast_to(checker, (height, width, 3)).copy()
    def visible(image):
        backdrop = Image.fromarray(checker).convert("RGBA")
        return Image.alpha_composite(backdrop, image.convert("RGBA")).convert("RGB")
    panels = [visible(source), visible(protected), visible(unprotected), Image.fromarray(difference)]
    canvas = Image.new("RGB", (width*4, height+32), "#202020")
    draw = ImageDraw.Draw(canvas)
    labels = ("Source (normalized sRGB)", "Protection 100%", "Protection 0%", "|100% - 0%| x8 RGB")
    for index, (panel, label) in enumerate(zip(panels, labels)):
        canvas.paste(panel, (index*width, 32))
        draw.text((index*width+6, 9), label, fill="white")
    filename.parent.mkdir(parents=True, exist_ok=True)
    canvas.save(filename, format="PNG", icc_profile=SRGB.tobytes())
    return {"path": str(filename), "width": width*4, "height": height+32,
            "differenceGain": 8, "transparentDisplay": "checkerboard; statistics include hidden RGB",
            "sha256": sha256(filename.read_bytes())}


def verify(manifest_path):
    manifest = load_json(manifest_path)
    exact_fields(manifest, {"source", "sourceSha256", "protectedOutput", "unprotectedOutput",
                            "recipe", "comparisonOutput"}, "manifest")
    def resolve(value):
        require(isinstance(value, str) and bool(value), "Path must be a nonempty string")
        return (manifest_path.parent / value).resolve()
    paths = {key: resolve(manifest[key]) for key in
             ("source", "protectedOutput", "unprotectedOutput", "comparisonOutput")}
    recipe_path = resolve(manifest["recipe"]) if isinstance(manifest["recipe"], str) else None
    inputs = [manifest_path, *[paths[k] for k in ("source", "protectedOutput", "unprotectedOutput")]]
    if recipe_path:
        inputs.append(recipe_path)
    require(all(paths["comparisonOutput"] != item and not (
                paths["comparisonOutput"].exists() and paths["comparisonOutput"].samefile(item))
                for item in inputs), "comparisonOutput must not overwrite an input")
    require(paths["protectedOutput"] != paths["unprotectedOutput"], "Use two separate output files")
    digest = manifest["sourceSha256"]
    require(isinstance(digest, str) and len(digest) == 64
            and all(c in "0123456789abcdefABCDEF" for c in digest), "Invalid sourceSha256")
    digest = digest.lower()
    recipe = load_json(recipe_path) if recipe_path else manifest["recipe"]
    layers = validate_recipe(recipe, digest)
    source, source_meta = normalized_source(paths["source"])
    report = {"passed": False, "status": "failed", "oracle": "R9 independent download invariants v1",
              "manifest": str(manifest_path), "width": source.width, "height": source.height,
              "coreRadius": .60, "source": source_meta, "outputs": {}, "layers": [], "checks": {}}
    checks = report["checks"]
    checks["sourceHashMatches"] = source_meta["sha256"] == digest
    checks["recipeOrientationMatches"] = recipe["source"]["orientation"] == source_meta["orientation"]
    checks["recipeScope"] = True
    output_images = []
    for key in ("protectedOutput", "unprotectedOutput"):
        image, payload = png_image(paths[key])
        profile_ok, profile = srgb_profile_check(image.info.get("icc_profile"))
        checks[key+"Dimensions"] = image.size == source.size
        checks[key+"Srgb"] = profile_ok
        checks[key+"ExifCleared"] = not image.getexif() and "exif" not in image.info
        checks[key+"Mode"] = image.mode == source.mode
        checks[key+"LosslessPng"] = True
        report["outputs"][key] = {"path": str(paths[key]), "sha256": sha256(payload),
                                  "mode": image.mode, "width": image.width, "height": image.height,
                                  "profile": profile, "exifTagCount": len(image.getexif())}
        output_images.append(image)
    if any(image.size != source.size for image in output_images):
        report["failedChecks"] = [key for key, passed in checks.items() if not passed]
        return report
    original = np.asarray(source.convert("RGB"))
    protected, unprotected = output_images
    rgb1, rgb0 = (np.asarray(image.convert("RGB")) for image in output_images)
    alpha = np.asarray(source.convert("RGBA"))[..., 3]
    masks = [mask_math(layer["mask"], source.width, source.height) for layer in layers]
    outside = ~(masks[0]["support"] | masks[1]["support"])
    checks["outsideRegionNonempty"] = bool(outside.any())
    report["outsidePixels"] = int(outside.sum())
    report["boundaryAmbiguousPixels"] = sum(m["boundaryAmbiguousPixels"] for m in masks)
    for key, image, rgb in zip(("protectedOutput", "unprotectedOutput"), output_images, (rgb1, rgb0)):
        stats = report["outputs"][key]
        stats["wholeImage"] = delta_stats(rgb, original)
        stats["outsideAllMasks"] = delta_stats(rgb, original, outside)
        stats["fullyTransparent"] = delta_stats(rgb, original, alpha == 0)
        stats["alphaChangedPixels"] = int(np.count_nonzero(np.asarray(image.convert("RGBA"))[..., 3] != alpha))
        checks[key+"OutsideRgbUnchanged"] = stats["outsideAllMasks"]["changedPixels"] == 0
        checks[key+"AlphaUnchanged"] = stats["alphaChangedPixels"] == 0
        checks[key+"HiddenRgbUnchanged"] = stats["fullyTransparent"]["changedPixels"] == 0
    all_cores = np.zeros(alpha.shape, dtype=bool)
    for index, (layer, geometry) in enumerate(zip(layers, masks)):
        safe = ~masks[1-index]["support"]
        union = np.zeros(alpha.shape, dtype=bool)
        entry = {"id": layer["id"], "features": [],
                 "baseSupportPixels": int((geometry["base"] > 0).sum()),
                 "protectedWeightSum": float(geometry["protected"].sum()),
                 "unprotectedWeightSum": float(geometry["base"].sum())}
        for feature_id, raw_core in geometry["cores"].items():
            core = raw_core & safe
            union |= core
            s1, s0 = delta_stats(rgb1, original, core), delta_stats(rgb0, original, core)
            entry["features"].append({"id": feature_id, "candidateCorePixels": int(raw_core.sum()),
                                      "excludedOtherLayerPixels": int((raw_core & ~safe).sum()),
                                      "safeCorePixels": int(core.sum()), "protected": s1, "unprotected": s0})
            prefix = layer["id"]+"/"+feature_id
            checks[prefix+"CoreNonempty"] = bool(core.any())
            checks[prefix+"OracleCoreZeroWeight"] = bool(np.all(geometry["protected"][core] == 0))
            checks[prefix+"CoreRgbUnchanged"] = s1["changedPixels"] == 0
        all_cores |= union
        s1, s0 = delta_stats(rgb1, original, union), delta_stats(rgb0, original, union)
        entry.update(safeCorePixels=int(union.sum()), protected=s1, unprotected=s0,
                     absoluteChangeReduction=s0["sumAbsoluteChannelDifference"]-s1["sumAbsoluteChannelDifference"])
        # Require actual evidence per person, without demanding every eye have texture.
        checks[layer["id"]+"CoreChangesReduced"] = s1["sumAbsoluteChannelDifference"] < s0["sumAbsoluteChannelDifference"]
        report["layers"].append(entry)
    report["safeCore"] = {"protected": delta_stats(rgb1, original, all_cores),
                          "unprotected": delta_stats(rgb0, original, all_cores)}
    report["outputDifference"] = delta_stats(rgb1, rgb0)
    checks["outputsActuallyDifferent"] = report["outputDifference"]["changedPixels"] > 0
    report["comparison"] = comparison_png(paths["comparisonOutput"], source, protected, unprotected)
    checks["sourceHashStillMatches"] = sha256(paths["source"].read_bytes()) == digest
    report["failedChecks"] = [key for key, passed in checks.items() if not passed]
    report["passed"] = not report["failedChecks"]
    report["status"] = "passed" if report["passed"] else "failed"
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path, help="JSON manifest path (UTF-8 or UTF-8 BOM)")
    args = parser.parse_args()
    try:
        report = verify(args.manifest.resolve())
        exit_code = 0 if report["passed"] else 1
    except (ValueError, OSError, KeyError, TypeError, ImageCms.PyCMSError) as exc:
        report = {"passed": False, "status": "error", "errorType": type(exc).__name__, "error": str(exc)}
        exit_code = 2
    print(json.dumps(report, ensure_ascii=True, allow_nan=False))
    return exit_code


if __name__ == "__main__":
    sys.exit(main())
