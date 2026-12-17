"""Independent R16 image oracle and deterministic stress-fixture generator.

Uses Pillow/NumPy only; never imports the production renderer. Synthetic
illumination variants are labelled and never counted as new real portraits.
"""
from pathlib import Path
import argparse
import hashlib
import json
import math
import numpy as np
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]


def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def write_json(path, data):
    Path(path).write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def prepare(directory):
    directory = Path(directory).resolve()
    directory.mkdir(parents=True, exist_ok=True)
    sources = json.loads((ROOT / "verification/r10-samples/sources.json").read_text(encoding="utf-8"))
    originals = []
    for entry in sources["images"]:
        downloaded = ROOT / "verification/r10-samples" / entry["file"]
        assert sha(downloaded) == entry["sha256"], "Recorded source changed"
        originals.append((entry["id"], ROOT / "verification/r10-samples" / entry["normalizedFile"], "verification/r10-samples/sources.json"))
    originals.append(("astronaut", ROOT / "assets/samples/astronaut.png", "assets/samples/README.md"))
    fixtures = []
    for source_id, source, provenance in originals:
        with Image.open(source) as opened:
            rgb = opened.convert("RGB")
            icc = opened.info.get("icc_profile")
            pixels = np.asarray(rgb, dtype=np.float64)
        for variant, gain in (("original", [1, 1, 1]), ("synthetic-dim", [.45, .45, .45]), ("synthetic-warm", [1.12, .93, .72])):
            # Encoded-RGB transforms intentionally test stability only; these
            # are not a physical camera exposure or illuminant simulation.
            fixture = directory / (source_id + "--" + variant + ".png")
            Image.fromarray(np.rint(np.clip(pixels * gain, 0, 255)).astype(np.uint8)).save(fixture, icc_profile=icc)
            fixtures.append({"id": source_id + "--" + variant, "sourceId": source_id, "variant": variant,
                             "synthetic": variant != "original", "encodedRgbGain": gain,
                             "source": str(source), "sourceSha256": sha(source), "provenance": provenance,
                             "file": str(fixture), "sha256": sha(fixture), "size": list(rgb.size)})
    manifest = {"scope": "4 existing independent portraits; 8 synthetic stress variants, no new real lighting or high-resolution evidence",
                "fixtures": fixtures}
    write_json(directory / "manifest.json", manifest)
    print(json.dumps({"manifest": str(directory / "manifest.json"), "count": len(fixtures)}))


def regions(mask, width, height):
    assert mask["kind"] == "PROTECTED_RADIAL" and not mask["inverted"]
    assert mask["protection"] == 1
    x = (np.arange(width, dtype=np.float64)[None, :] + .5) / width
    y = (np.arange(height, dtype=np.float64)[:, None] + .5) / height
    dx, dy = mask["x2"] - mask["x1"], mask["y2"] - mask["y1"]
    radius = np.hypot((x - (mask["x1"] + dx / 2)) / (dx / 2), (y - (mask["y1"] + dy / 2)) / (dy / 2))
    # Exclude a tiny geometric boundary band to avoid float32/64 disagreement.
    outside = radius > 1.00001
    u, v = (x - mask["x1"]) / dx, (y - mask["y1"]) / dy
    protected = {}
    for feature in mask["features"]:
        assert feature["enabled"]
        angle = math.radians(feature["angle"])
        c, s = math.cos(angle), math.sin(angle)
        rx, ry = u - feature["x"], v - feature["y"]
        core = np.hypot((c * rx + s * ry) / feature["rx"], (-s * rx + c * ry) / feature["ry"]) < .64
        protected[feature["id"]] = core
    return outside, radius < .99999, protected


def metrics(reference, output, mask):
    assert reference.shape == output.shape and reference.shape[2] == 3, "Export size/format mismatch"
    height, width = reference.shape[:2]
    outside, inside, protected = regions(mask, width, height)
    difference = np.abs(output.astype(np.int16) - reference.astype(np.int16))
    maximum = difference.max(axis=2)
    assert outside.any() and inside.any()
    protections = {}
    for name, region in protected.items():
        assert region.any(), "No pixels in protected feature " + name
        protections[name] = {"pixels": int(region.sum()), "maxChange": int(maximum[region].max())}
        assert protections[name]["maxChange"] == 0, "Changed protected core: " + name
    assert maximum[outside].max() == 0, "Beauty leaked outside face mask"
    assert np.count_nonzero(maximum[inside]) > 0, "Beauty export is an unchanged image"
    return {"size": [width, height], "outsidePixels": int(outside.sum()), "outsideMaxChange": int(maximum[outside].max()),
            "protectedCores": protections, "insideChangedPixels": int(np.count_nonzero(maximum[inside])),
            "insideChangedFraction": round(float(np.mean(maximum[inside] > 0)), 6),
            "insideMaxChange": int(maximum[inside].max()), "insideMeanChannelChange": round(float(difference[inside].mean()), 6)}


def inspect(record_file, out_dir):
    record = json.loads(Path(record_file).read_text(encoding="utf-8"))
    fixture = record["fixture"]
    assert sha(fixture["source"]) == fixture["sourceSha256"], "Original changed"
    assert sha(fixture["file"]) == fixture["sha256"], "Fixture changed"
    recipe = record["recipe"]
    assert len(recipe["localAdjustments"]) == 1
    layer = recipe["localAdjustments"][0]
    assert layer["kind"] == "LOCAL_RETOUCH" and layer["params"]["amount"] == .26
    assert layer["params"]["skinRange"]["enabled"]
    with Image.open(record["reference"]) as image:
        reference = np.asarray(image.convert("RGB"))
        reference_icc = image.info.get("icc_profile")
    with Image.open(record["output"]) as image:
        output = np.asarray(image.convert("RGB"))
        output_icc = image.info.get("icc_profile")
        assert output_icc and reference_icc, "Missing ICC profile"
        # LCMS stamps profile creation time in header bytes 24:36 per process.
        # Compare every other byte, retaining all color-transform data.
        assert output_icc[:24] + output_icc[36:] == reference_icc[:24] + reference_icc[36:], "ICC color data mismatch"
    assert list(image.size) == fixture["size"]
    result = metrics(reference, output, layer["mask"])
    mask, width, height = layer["mask"], image.width, image.height
    dx, dy = mask["x2"] - mask["x1"], mask["y2"] - mask["y1"]
    box = (max(0, math.floor((mask["x1"] - .12 * dx) * width)), max(0, math.floor((mask["y1"] - .12 * dy) * height)),
           min(width, math.ceil((mask["x2"] + .12 * dx) * width)), min(height, math.ceil((mask["y2"] + .12 * dy) * height)))
    cw, ch = box[2] - box[0], box[3] - box[1]
    scale = min(3, 360 / cw)
    pw, ph = round(cw * scale), round(ch * scale)
    sheet = Image.new("RGB", (pw * 3, ph + 64), "#202020")
    draw = ImageDraw.Draw(sheet)
    diff = np.clip(np.abs(output.astype(np.int16) - reference.astype(np.int16)) * 12, 0, 255).astype(np.uint8)
    for column, (array, label) in enumerate(((reference, "No beauty"), (output, "Natural beauty"), (diff, "Absolute difference x12"))):
        crop = Image.fromarray(array).crop(box).resize((pw, ph), Image.Resampling.NEAREST)
        sheet.paste(crop, (column * pw, 64))
        draw.text((column * pw + 7, 6), label, fill="white")
        draw.text((column * pw + 7, 24), f"{cw}x{ch} crop; {scale:.2f}x display", fill="#cccccc")
        draw.text((column * pw + 7, 42), fixture["variant"], fill="#cccccc")
    out_dir = Path(out_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    comparison = out_dir / (fixture["id"] + "-face.png")
    sheet.save(comparison)
    # A separate overlay exposes the actual sample location, without altering
    # the untouched reference/output panes used for visual review.
    overlay = Image.fromarray(reference).crop(box).resize((pw, ph), Image.Resampling.NEAREST)
    draw = ImageDraw.Draw(overlay)
    points = [(record["face"]["mesh"][i], "#4bcbff") for i in (205, 425)]
    sample = layer["params"]["skinRange"]
    points.append(([sample["sampleX"], sample["sampleY"]], "#ff5b4d"))
    for (x, y), color in points:
        px, py = (x * width - box[0]) * scale, (y * height - box[1]) * scale
        draw.ellipse((px - 4, py - 4, px + 4, py + 4), outline=color, width=2)
    overlay_file = out_dir / (fixture["id"] + "-sample.png")
    overlay.save(overlay_file)
    result.update({"status": "passed", "comparison": str(comparison.relative_to(ROOT)).replace("\\", "/"),
                   "sampleOverlay": str(overlay_file.relative_to(ROOT)).replace("\\", "/"), "cropBox": list(box),
                   "displayScale": scale, "sample": [sample["sampleX"], sample["sampleY"]],
                   "sourceUnchanged": True, "fixtureUnchanged": True})
    write_json(out_dir / (fixture["id"] + "-metrics.json"), result)
    print(json.dumps(result))


def selftest():
    mask = {"kind": "PROTECTED_RADIAL", "inverted": False, "protection": 1, "x1": .1, "y1": .1, "x2": .9, "y2": .9,
            "features": [{"id": name, "x": x, "y": y, "rx": .13, "ry": .1, "angle": 0, "enabled": True}
                         for name, x, y in (("eye-1", .3, .3), ("eye-2", .7, .3), ("mouth", .5, .7))]}
    reference = np.full((100, 100, 3), 100, dtype=np.uint8)
    output = reference.copy()
    output[50, 30] = 110
    metrics(reference, output, mask)
    rejected = []
    for name, y, x in (("outside", 0, 0), ("eye", 34, 34), ("mouth", 66, 50)):
        bad = output.copy()
        bad[y, x] = 130
        try:
            metrics(reference, bad, mask)
        except AssertionError:
            rejected.append(name)
    try:
        metrics(reference, reference.copy(), mask)
    except AssertionError:
        rejected.append("unchanged")
    assert rejected == ["outside", "eye", "mouth", "unchanged"]
    print(json.dumps({"status": "passed", "validAccepted": True, "mutationsRejected": rejected}))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=("prepare", "inspect", "selftest"))
    parser.add_argument("paths", nargs="*")
    args = parser.parse_args()
    if args.action == "prepare": prepare(*args.paths)
    elif args.action == "inspect": inspect(*args.paths)
    else: selftest()

