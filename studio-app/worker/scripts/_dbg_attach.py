import sys
sys.path.insert(0, '.')
from copy import deepcopy
from pathlib import Path
import numpy as np
from studio_worker.imaging import decode_image, attach_alpha_tables
from studio_worker.config import Limits
from studio_worker.recipe import DEFAULTS
from studio_worker import segment
d = decode_image(Path("../assets/samples/astronaut.png"), Limits())
print("mode", d.image.mode, d.image.size, "raw", d.raw_linear)
r = deepcopy(DEFAULTS)
r["source"] = {"photoId":"p","originalSha256":"dbg","orientation":1}
r["localAdjustments"] = [{"id":"s","kind":"LOCAL_EXPOSURE","version":1,"enabled":False,"exposureEv":0,
  "mask":{"kind":"ALPHA","version":1,"inverted":False,"feather":.01,"classes":[]}}]
try:
    attach_alpha_tables(d, r, lambda s,v: None)
    print("attached", r["localAdjustments"][0]["mask"]["alphaTable"].mean())
except BaseException as e:
    print("error", type(e).__name__, e)
    src = d.image
    print("src mode", src.mode, src.size)
