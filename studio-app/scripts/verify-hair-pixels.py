"""Audit actual PNG exports against the model mask; this is not manual hair truth."""
from pathlib import Path
import hashlib
import json
import sys
import numpy as np
from PIL import Image, ImageDraw
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "worker"))
from studio_worker import segment
from studio_worker.imaging import mask_weights
original, edited, source, output = map(Path, sys.argv[1:])
with Image.open(original) as im: a = np.asarray(im.convert("RGBA"))
with Image.open(edited) as im: b = np.asarray(im.convert("RGBA"))
assert a.shape == b.shape
h, w = a.shape[:2]
with Image.open(source) as im:
    table = segment.alpha_table(hashlib.sha256(source.read_bytes()).hexdigest(), im.convert("RGB"), ["HAIR"], 0)
mask = {"kind": "ALPHA", "version": 1, "inverted": False, "feather": 0, "classes": ["HAIR"], "alphaTable": table}
weights = mask_weights(mask, w, h, 0, h)
delta = np.abs(a.astype(np.int16) - b.astype(np.int16)).max(axis=2)
inside = weights > 0
assert inside.any() and (~inside).any()
metrics = {"status": "passed", "size": [w, h], "hairPixels": int(inside.sum()),
           "changedHairPixels": int(((delta > 0) & inside).sum()), "outsidePixels": int((~inside).sum()),
           "outsideMaxDelta": int(delta[~inside].max()), "alphaMaxDelta": int(np.abs(a[..., 3].astype(int)-b[..., 3].astype(int)).max()),
           "maskSource": "model-derived, not manually annotated ground truth",
           "sourceSha256": hashlib.sha256(source.read_bytes()).hexdigest(),
           "originalSha256": hashlib.sha256(original.read_bytes()).hexdigest(),
           "editedSha256": hashlib.sha256(edited.read_bytes()).hexdigest()}
assert metrics["changedHairPixels"] > 50
assert metrics["outsideMaxDelta"] == 0 and metrics["alphaMaxDelta"] == 0
cols = []
for pixels in (a, b):
    im = Image.fromarray(pixels).convert("RGB"); im.thumbnail((640, 520)); cols.append(im)
mask_image = Image.fromarray(np.rint(weights * 255).astype(np.uint8)).convert("RGB"); mask_image.thumbnail((640, 520)); cols.append(mask_image)
canvas = Image.new("RGB", (sum(i.width for i in cols), max(i.height for i in cols) + 30), "#202124")
x = 0
for title, im in zip(("Reference", "Hair colour", "Model hair alpha"), cols):
    canvas.paste(im, (x, 30)); ImageDraw.Draw(canvas).text((x + 10, 8), title, fill="white"); x += im.width
canvas.save(output)
print(json.dumps(metrics))
