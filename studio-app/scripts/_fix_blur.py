from pathlib import Path
import re
p = Path("worker/studio_worker/segment.py")
t = p.read_text(encoding="utf-8")
start = t.index("def _box_blur(table, radius):")
end = t.index("def alpha_table(")
new = '''def _soften(table, radius):
    """Gaussian blur of the alpha table in table pixels (PIL, uint8 precision)."""
    if radius < 1:
        return table
    from PIL import ImageFilter
    image = Image.fromarray(np.rint(np.clip(table, 0, 1) * 255).astype(np.uint8), "L")
    try:
        return np.asarray(image.filter(ImageFilter.GaussianBlur(float(radius))),
                          dtype=np.float32) / 255
    finally:
        image.close()


'''
t = t[:start] + new + t[end:]
t = t.replace("        keep = _box_blur(np.ascontiguousarray(keep), round(float(feather) * keep.shape[1]))",
              "        keep = _soften(np.ascontiguousarray(keep), float(feather) * keep.shape[1])")
p.write_text(t, encoding="utf-8")
print("ok", "_box_blur" in t)
