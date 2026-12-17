"""Prove a beauty render is spatially local: change inside the face box only."""
from pathlib import Path
import json
import sys
import numpy as np
from PIL import Image

left, right, box_text = sys.argv[1:4]
x, y, w, h = [float(value) for value in box_text.split(",")]
with Image.open(left) as first, Image.open(right) as second:
    a = np.asarray(first.convert("RGB"), dtype=np.int16)
    b = np.asarray(second.convert("RGB"), dtype=np.int16)
    size = first.size
assert a.shape == b.shape, "rendered sizes differ"
height, width = a.shape[:2]
assert width > 0 and height > 0
diff = np.abs(a - b).max(axis=2)
x0, x1 = max(0, round(x * width)), min(width, round((x + w) * width))
y0, y1 = max(0, round(y * height)), min(height, round((y + h) * height))
assert x1 - x0 > 2 and y1 - y0 > 2, "face box is degenerate"
inside = diff[y0:y1, x0:x1]
outside_mask = np.ones(diff.shape, dtype=bool)
outside_mask[y0:y1, x0:x1] = False
outside = diff[outside_mask]
metrics = {
    "size": [width, height],
    "box": [x0, y0, x1, y1],
    "insideMean": round(float(inside.mean()), 4),
    "insideMax": int(inside.max()),
    "insideChanged": round(float((inside > 0).mean()), 4),
    "outsideMean": round(float(outside.mean()), 4),
    "outsideMax": int(outside.max()),
}
ok = metrics["insideMax"] >= 8 and metrics["insideChanged"] >= 0.02 and metrics["insideMean"] > 0.05 and metrics["outsideMax"] == 0
print(json.dumps({"status": "passed" if ok else "failed", **metrics}, ensure_ascii=False))
sys.exit(0 if ok else 1)
