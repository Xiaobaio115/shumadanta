import sys, traceback
sys.path.insert(0, "worker")
from studio_worker import segment
from pathlib import Path
try:
    segment._verified_model()
    print("model verified")
    import mediapipe as mp
    from mediapipe.tasks import python as mp_python
    from mediapipe.tasks.python import vision
    print("imports ok")
    opts = vision.ImageSegmenterOptions(base_options=mp_python.BaseOptions(model_asset_path=str(segment.MODEL_PATH)),
        output_category_mask=False, output_confidence_masks=True, running_mode=vision.RunningMode.IMAGE)
    print("opts ok")
    s = vision.ImageSegmenter.create_from_options(opts)
    print("created", s)
except BaseException:
    traceback.print_exc()
