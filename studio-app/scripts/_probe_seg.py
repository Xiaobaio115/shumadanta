import time, numpy as np
from mediapipe.tasks import python as mp_python
from mediapipe.tasks.python import vision
import mediapipe as mp
p = r"worker\models\selfie_multiclass_256x256.tflite"
t0=time.time()
bo = mp_python.BaseOptions(model_asset_path=p)
opts = vision.ImageSegmenterOptions(base_options=bo, output_category_mask=True, output_confidence_masks=False, running_mode=vision.RunningMode.IMAGE)
seg = vision.ImageSegmenter.create_from_options(opts)
t1=time.time()
img = mp.Image.create_from_file(r"assets\samples\astronaut.png")
t2=time.time()
res = seg.segment(img)
t3=time.time()
m = res.category_mask.numpy_view()
print("load %.3fs decode %.3fs infer %.3fs" % (t1-t0, t2-t1, t3-t2))
print("mask", m.shape, m.dtype, "classes", np.unique(m).tolist())
for c in np.unique(m):
    print("class", int(c), "ratio %.4f" % float((m==c).mean()))
res2 = seg.segment(img)
print("second infer %.3fs" % (time.time()-t3))
