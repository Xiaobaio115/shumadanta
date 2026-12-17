"""Independent R35 checks for untransformed, manual BRUSH portrait details.

The oracle has no worker imports. Coverage is evaluated at pixel centres along
segments, with ordered ADD/ERASE composition; an outer rectangle is not a mask.
"""
from pathlib import Path
import hashlib
import json
import sys

import numpy as np
from PIL import Image, ImageDraw


def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def generate(folder):
    out = Path(folder)
    out.mkdir(parents=True, exist_ok=True)
    image = Image.new("RGB", (800, 600), (118, 125, 130))
    draw = ImageDraw.Draw(image)
    for x, color in [(240, (187, 175, 132)), (400, (140, 140, 140)), (560, (160, 132, 110))]:
        draw.ellipse((x - 65, 235, x + 65, 365), fill=color)
    image.save(out / "detail-targets.png")
    print(json.dumps({"file": str(out / "detail-targets.png"), "sha256": sha(out / "detail-targets.png")}))


def brush_coverage(mask, width, height):
    """Independent distance-to-polyline reference, evaluated in bounded row bands.

    Radius uses the short source edge. Stroke opacity is applied once, including
    at self intersections. Float32 composition matches the mask's storage precision.
    Return exact positive support and a strongest covered pixel for RGB sampling.
    """
    assert mask["kind"] == "BRUSH" and mask["version"] == 1 and not mask["inverted"]
    support = np.zeros((height, width), dtype=bool)
    best_weight, sample = 0.0, None
    for top in range(0, height, 64):
        bottom = min(height, top + 64)
        pixels = (np.arange(width)[None, :] + .5
                  + 1j * (np.arange(top, bottom)[:, None] + .5))
        weights = np.zeros(pixels.shape, dtype=np.float32)
        for stroke in mask["strokes"]:
            assert stroke["mode"] in ("ADD", "ERASE")
            radius = float(stroke["radius"]) * min(width, height)
            hardness, opacity = float(stroke["hardness"]), float(stroke["opacity"])
            assert radius > 0 and 0 <= hardness <= 1 and 0 <= opacity <= 1
            points = [complex(float(x) * width, float(y) * height) for x, y in stroke["points"]]
            assert points and all(np.isfinite(p.real) and np.isfinite(p.imag) for p in points)
            if opacity == 0:
                continue
            distance_squared = np.full(pixels.shape, np.inf)
            for start, end in zip(points, points[1:] or points):
                vector = end - start
                delta = pixels - start
                if vector:
                    projection = np.clip((delta.real * vector.real + delta.imag * vector.imag)
                                         / (vector.real ** 2 + vector.imag ** 2), 0, 1)
                    delta = delta - projection * vector
                distance_squared = np.minimum(distance_squared, delta.real ** 2 + delta.imag ** 2)
            if hardness == 1:
                coverage = (distance_squared <= radius ** 2).astype(np.float32)
            else:
                coverage = np.clip((1 - np.sqrt(distance_squared) / radius) / (1 - hardness), 0, 1).astype(np.float32)
            coverage *= opacity
            if stroke["mode"] == "ADD":
                weights += (1 - weights) * coverage
            else:
                weights *= 1 - coverage
        support[top:bottom] = weights > 0
        index = np.unravel_index(weights.argmax(), weights.shape)
        if weights[index] > best_weight:
            best_weight = float(weights[index])
            sample = (int(index[1]), int(top + index[0]))
    return support, sample


def detail_layers(recipe):
    layers = recipe["localAdjustments"]
    assert len(layers) == 3, "Expected one teeth, eyes and blush detail layer"
    result = {}
    for layer in layers:
        assert layer["enabled"], "Portrait detail layer is disabled"
        matches = [name for name in ("teeth", "eyes", "blush")
                   if layer["id"].startswith("manual-portrait-" + name + "-")]
        assert len(matches) == 1, "Unrecognized portrait detail layer id"
        name = matches[0]
        assert name not in result, "Duplicate portrait detail: " + name
        assert layer["kind"] == ("LOCAL_TINT" if name == "blush" else "LOCAL_COLOR"), "Wrong detail operator: " + name
        result[name] = layer
    return [(name, result[name]) for name in ("teeth", "eyes", "blush")]


def require_source_coordinates(recipe):
    # This fixture does not test resampled/cropped exports. Reject them instead of
    # silently treating final-image coordinates as uncropped source coordinates.
    framing = recipe.get("framing", {})
    assert not framing.get("rotateQuarterTurns", 0) and not framing.get("flipX", False) and not framing.get("flipY", False), "Oracle requires untransformed source coordinates"
    assert framing.get("crop", {"x": 0, "y": 0, "width": 1, "height": 1}) == {"x": 0, "y": 0, "width": 1, "height": 1}, "Oracle does not support cropped exports"
    geometry = recipe.get("geometry", {})
    assert not geometry.get("targets") and not geometry.get("manualControlPoints"), "Oracle does not support geometry edits"
    assert not recipe.get("detail", {}).get("superResolution", {}).get("enabled", False), "Oracle does not support resized exports"


def check(before, after, recipe_file, folder, mode):
    assert mode in ("synthetic", "real"), "Unknown check mode"
    with Image.open(before) as image:
        a = np.asarray(image.convert("RGB"))
    with Image.open(after) as image:
        b = np.asarray(image.convert("RGB"))
    assert a.shape == b.shape, "Before/after dimensions differ"
    recipe = json.loads(Path(recipe_file).read_text("utf-8"))
    require_source_coordinates(recipe)
    layers = detail_layers(recipe)
    height, width = a.shape[:2]
    coverage = [brush_coverage(layer["mask"], width, height) for _, layer in layers]
    supports = [item[0] for item in coverage]
    allowed = np.logical_or.reduce(supports)
    changed = np.any(a != b, axis=2)
    assert int(changed.sum()) > 10, "No meaningful pixel changes"
    outside = int(np.count_nonzero(changed & ~allowed))
    assert outside == 0, "Unselected pixels changed: " + str(outside)
    values, regions = [], []
    for i, (name, _) in enumerate(layers):
        support, sample = coverage[i]
        assert sample is not None, "No effective brush coverage: " + name
        others = np.logical_or.reduce([s for j, s in enumerate(supports) if j != i])
        exclusive = support & ~others
        count = int(np.count_nonzero(changed & exclusive))
        assert count > 0, "No independently changed pixels in " + name
        x, y = sample
        x1, y1, x2, y2 = max(0, x - 1), max(0, y - 1), min(width, x + 2), min(height, y + 2)
        selection = exclusive[y1:y2, x1:x2]
        assert selection.any(), "Overlapping sample; use separate detail strokes: " + name
        old = a[y1:y2, x1:x2][selection].astype(float).mean(axis=0)
        new = b[y1:y2, x1:x2][selection].astype(float).mean(axis=0)
        assert np.isfinite(old).all() and np.isfinite(new).all(), "Invalid RGB sample"
        values.append({"detail": name, "samplePixel": [x, y], "beforeRGB": old.tolist(),
                       "afterRGB": new.tolist(), "exclusiveChangedPixels": count,
                       "coveredPixels": int(support.sum())})
        if mode == "synthetic":
            if name == "teeth":
                assert new.mean() > old.mean() + 2 and np.ptp(new) < np.ptp(old) - 4, (name, old, new)
            elif name == "eyes":
                assert new.mean() > old.mean() + 2, (name, old, new)
            else:
                assert new[0] / max(1, new[1]) > old[0] / max(1, old[1]) + .01, (name, old, new)
        ys, xs = np.nonzero(support)
        regions.append((int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1))
    out = Path(folder)
    out.mkdir(parents=True, exist_ok=True)
    images = []
    for (name, _), box in zip(layers, regions):
        x1, y1, x2, y2 = box
        pad = 30 if mode == "real" else 20
        box = (max(0, x1 - pad), max(0, y1 - pad), min(width, x2 + pad), min(height, y2 + pad))
        left, right = Image.fromarray(a).crop(box), Image.fromarray(b).crop(box)
        cw, ch = left.size
        panel = Image.new("RGB", (cw * 2 + 16, ch + 28), "#232426")
        panel.paste(left, (0, 28))
        panel.paste(right, (cw + 16, 28))
        draw = ImageDraw.Draw(panel)
        draw.text((4, 7), "ORIGINAL", fill="white")
        draw.text((cw + 20, 7), "EDITED", fill="white")
        file = out / (mode + "-" + name + "-native.png")
        panel.save(file)
        images.append({"file": file.name, "sha256": sha(file), "crop": box})
    result = {"status": "passed", "mode": mode, "beforeSha256": sha(before), "afterSha256": sha(after),
              "changedPixels": int(changed.sum()), "outsideBrushBoundsChangedPixels": outside,
              "outsideBrushSupportChangedPixels": outside, "sampleValues": values, "images": images,
              "coveragePolicy": "Pixel-centre polyline capsules; ordered ADD/ERASE, hardness and opacity; no bbox padding",
              "limits": "Manual coverage only; no semantic teeth, eye or cheek identification. Separate non-overlapping sample locations and untransformed exports required. Real mode checks each region changes, not cosmetic direction or quality."}
    (out / (mode + "-pixels.json")).write_text(json.dumps(result, indent=2) + "\n", "utf-8")
    print(json.dumps(result))
    return result


if __name__ == "__main__":
    if sys.argv[1] == "generate":
        generate(sys.argv[2])
    elif sys.argv[1] == "check":
        check(*sys.argv[2:])
    else:
        raise ValueError("generate/check")
