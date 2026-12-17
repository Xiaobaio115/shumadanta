import numpy as np, mediapipe as mp
from mediapipe.tasks import python as mp_python
from mediapipe.tasks.python import vision
p = r"worker\models\selfie_multiclass_256x256.tflite"
bo = mp_python.BaseOptions(model_asset_path=p)
opts = vision.ImageSegmenterOptions(base_options=bo, output_category_mask=False,
        output_confidence_masks=True, running_mode=vision.RunningMode.IMAGE)
seg = vision.ImageSegmenter.create_from_options(opts)
img = mp.Image.create_from_file(r"assets\samples\astronaut.png")
res = seg.segment(img)
print("n conf", len(res.confidence_masks))
for i, cm in enumerate(res.confidence_masks):
    a = cm.numpy_view()
    print(i, a.shape, a.dtype, "min %.3f max %.3f mean %.3f" % (a.min(), a.max(), a.mean()))
alpha = 1.0 - res.confidence_masks[0].numpy_view()
print("alpha shape", alpha.shape, "mean %.3f" % alpha.mean())
print("corner alpha", float(alpha[0,0]), float(alpha[-1,-1]))
