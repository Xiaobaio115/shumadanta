from pathlib import Path
p = Path("worker/studio_worker/segment.py")
t = p.read_text(encoding="utf-8")
old = """    _verified_model()
    try:
        import mediapipe as mp
        from mediapipe.tasks import python as mp_python
        from mediapipe.tasks.python import vision
        options = vision.ImageSegmenterOptions(
            base_options=mp_python.BaseOptions(model_asset_path=str(MODEL_PATH)),"""
new = """    # MediaPipe's C layer opens model paths with the ANSI code page, so a CJK
    # install directory (the product ships as 数码蛋挞) breaks `model_asset_path`.
    # Reading the already-verified bytes removes the path from the equation.
    model = _verified_model()
    try:
        import mediapipe as mp
        from mediapipe.tasks import python as mp_python
        from mediapipe.tasks.python import vision
        options = vision.ImageSegmenterOptions(
            base_options=mp_python.BaseOptions(model_asset_buffer=model),"""
assert old in t
t = t.replace(old, new, 1)
p.write_text(t, encoding="utf-8")
print("patched")
