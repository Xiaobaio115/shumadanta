import sys
sys.path.insert(0, '.')
from pathlib import Path
import numpy as np
from studio_worker.imaging import decode_image
from studio_worker.config import Limits
from studio_worker import segment
d = decode_image(Path("../assets/samples/astronaut.png"), Limits())
conf = segment._confidence(d.image)
keep = 1.0 - conf[..., 0]
print("shape", keep.shape)
for q in (1, 5, 10, 25, 50, 75, 90, 95, 99):
    print("p%d %.3f" % (q, float(np.percentile(keep, q))))
print("corner %.3f" % float(keep[4,4]), "center %.3f" % float(keep[256,256]))
print("frac >0.75 %.3f" % float((keep>0.75).mean()), "frac <0.35 %.3f" % float((keep<0.35).mean()))
