"""Compare decoded pixels exactly. ICC creation timestamps may vary per task."""
from pathlib import Path
from PIL import Image
import hashlib,json,sys
baseline=None
records=[]
for name in sys.argv[1:]:
    with Image.open(name) as image:
        value=(image.mode,image.size,image.tobytes())
        if baseline is None:
            baseline=value
        else:
            assert value==baseline, f'Decoded pixels differ from baseline: {name}'
        records.append({'path':str(Path(name)),'mode':image.mode,'size':image.size,'pixelSha256':hashlib.sha256(value[2]).hexdigest()})
assert len(records)>1
print(json.dumps({'status':'passed','comparison':'byte-exact decoded pixels, excluding metadata timestamps','outputs':records}))
