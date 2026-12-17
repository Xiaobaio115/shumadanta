from pathlib import Path
p = Path("worker/studio_worker/segment.py")
t = p.read_text(encoding="utf-8")
old = """    if names in (None, ()):
        return []
    if not isinstance(names, (list, tuple)) or not names:
        raise WorkerError("INVALID_SEGMENT_CLASSES")
"""
new = """    if names is None:
        return []
    if not isinstance(names, (list, tuple)):
        raise WorkerError("INVALID_SEGMENT_CLASSES")
    if not names:
        return []
"""
assert old in t
p.write_text(t.replace(old, new, 1), encoding="utf-8")
print("patched")
