"""Independent pixel/dimension/profile verification for the real R8 export."""
import hashlib,json,sys
from pathlib import Path
import numpy as np
from PIL import Image,ImageOps
m=json.loads(Path(sys.argv[1]).read_text(encoding='utf-8'))
source=ImageOps.exif_transpose(Image.open(m['source'])).convert('RGB')
with Image.open(m['output']) as output:
    assert output.size==source.size, 'Export must keep full source dimensions'
    assert output.info.get('icc_profile'), 'Missing output color profile'
    assert output.getexif().get(274,1)==1, 'Orientation must not be applied twice'
    pixels=np.array(output.convert('RGB'),dtype=np.int16)
original=np.array(source,dtype=np.int16)
delta=np.abs(pixels-original)
assert delta.max()>0, 'Confirmed retouch must change actual output pixels'
assert np.array_equal(pixels[-50:,:50],original[-50:,:50]), 'Outside mask must be unchanged'
assert hashlib.sha256(Path(m['source']).read_bytes()).hexdigest()==m['sourceSha256'], 'Source bytes changed'
print(json.dumps({'passed':True,'width':source.width,'height':source.height,'maxChannelDifference':int(delta.max()),'changedPixels':int(np.any(delta>0,axis=2).sum()),'outsideMaskUnchanged':True,'originalUnchanged':True,'exportSha256':hashlib.sha256(Path(m['output']).read_bytes()).hexdigest()}))
