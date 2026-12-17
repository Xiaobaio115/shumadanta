import sys
sys.path.insert(0, '.')
from pathlib import Path
import numpy as np
from studio_worker.imaging import decode_image
from studio_worker.config import Limits
from studio_worker import segment
d = decode_image(Path("../assets/samples/astronaut.png"), Limits())
for feather in (0.0, 0.01):
    try:
        t = segment.alpha_table('f%.3f' % feather, d.image, [], feather)
        print("feather", feather, "mean", int(t.mean()))
    except BaseException as e:
        print("feather", feather, "ERR", type(e).__name__, e)
k = np.random.rand(512, 512).astype(np.float32)
b = segment._box_blur(k.copy(), 5)
print("blur ok", float(b.mean()), float(k.mean()), b.shape)
