import sys, time, numpy as np
sys.path.insert(0, "worker")
from PIL import Image
from studio_worker.imaging import decode_image, render
from studio_worker.config import Limits
from studio_worker.recipe import DEFAULTS
from copy import deepcopy
from studio_worker.segment import alpha_table

decoded = decode_image(__import__("pathlib").Path("assets/samples/astronaut.png"), Limits())
print("image", decoded.metadata["width"], decoded.metadata["height"], decoded.image.mode)
sha = "a"*64
t0 = time.time()
table = alpha_table(sha, decoded.image, None, 0.0)
print("segment %.2fs table" % (time.time()-t0), table.shape, table.dtype, "mean %.3f" % (table.mean()/255))
print("corner", int(table[5,5]), "center", int(table[256,256]))
recipe = deepcopy(DEFAULTS)
recipe["source"] = {"photoId": "p", "originalSha256": sha, "orientation": 1}
recipe["localAdjustments"] = [{"id":"m1","kind":"LOCAL_EXPOSURE","version":1,"enabled":False,
                               "exposureEv":0,
                               "mask":{"kind":"ALPHA","version":1,"inverted":False,"feather":0.01,"classes":[]}}]
recipe["background"] = {"mode":"TRANSPARENT","foregroundMaskId":"m1","backgroundBlobId":None}
t1 = time.time()
out = render(decoded, recipe, lambda s,v: None)
print("render %.2fs" % (time.time()-t1), out.mode, out.size)
a = np.asarray(out)[...,3]
print("alpha corner", int(a[5,5]), "alpha center", int(a[256,256]), "alpha mean %.1f" % a.mean())
print("fraction opaque>250", float((a>250).mean()), "fraction clear<5", float((a<5).mean()))
