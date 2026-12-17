"""Post-hoc orientation diagnostic. Fixed contrast and no noise. No tuning."""
import json, runpy, hashlib
from pathlib import Path
import numpy as np

root = Path(__file__).resolve().parents[1]
out = root/'verification/r63-denoise'
source = root/'scripts/r63-denoise-cpu.py'
hash_cpu = hashlib.sha256(source.read_bytes()).hexdigest()
assert hash_cpu == json.loads((out/'results.json').read_text())['hashes'][str(source.relative_to(root))]
apply = runpy.run_path(str(source))['denoise']
rows = []
x = np.arange(16,241)
for degrees in (0, 10, 22.5, 30, 45):
    y = 128 + np.rint((x-128)*np.tan(np.deg2rad(degrees))).astype(int)
    a = np.full((257,257,3),128,np.uint8)
    a[y,x] = 160
    b = apply(a)
    v = b[y[12:-12],x[12:-12],0].astype(float)
    rows.append(dict(degrees=degrees, centerGain=float((v.mean()-128)/32),
                     centerRMSE=float(np.sqrt(np.mean((v-160)**2)))))
print(rows)
(out/'orientation.json').write_text(json.dumps(dict(cpuSha256=hash_cpu,rows=rows),indent=2)+'\n', encoding='utf8')

