from pathlib import Path
p = Path("worker/studio_worker/segment.py")
t = p.read_text(encoding="utf-8")
old = """    if feather:
        keep = _box_blur(np.ascontiguousarray(keep), round(float(feather) * keep.shape[1]))
    table = np.rint(np.clip(keep, 0, 1) * 255).astype(np.uint8)"""
new = """    if feather:
        keep = _box_blur(np.ascontiguousarray(keep), round(float(feather) * keep.shape[1]))
    if float(keep.mean()) < 0.005:
        # An honest failure beats an all-transparent export.
        raise WorkerError("SUBJECT_NOT_FOUND")
    table = np.rint(np.clip(keep, 0, 1) * 255).astype(np.uint8)"""
assert old in t
p.write_text(t.replace(old, new, 1), encoding="utf-8")
print("patched")
