"""Create small image fixtures for production R3 integration; no user photos."""
import hashlib, json, sys
from pathlib import Path
import numpy as np
from PIL import Image, ImageCms
out=Path(sys.argv[1]); out.mkdir(parents=True,exist_ok=True)
app=Path(__file__).resolve().parents[1]
with Image.open(app/'assets/samples/astronaut.png') as source:
    source.convert('RGB').save(out/'portrait.png',icc_profile=ImageCms.ImageCmsProfile(ImageCms.createProfile('sRGB')).tobytes())
y,x=np.mgrid[0:160,0:240]
a=np.stack([(x*3+y)%256,(x+y*2)%256,(x*2+y*3)%256,np.where(x<45,0,np.where(x<130,128,255))],axis=-1).astype('uint8')
Image.fromarray(a,'RGBA').save(out/'alpha.png',icc_profile=ImageCms.ImageCmsProfile(ImageCms.createProfile('sRGB')).tobytes())
exif=Image.Exif(); exif[274]=6
Image.fromarray(a[...,:3],'RGB').save(out/'oriented.jpg',quality=95,subsampling=0,exif=exif,icc_profile=ImageCms.ImageCmsProfile(ImageCms.createProfile('sRGB')).tobytes())
print(json.dumps({p.name:{'path':str(p.resolve()),'sha256':hashlib.sha256(p.read_bytes()).hexdigest()} for p in sorted(out.iterdir()) if p.suffix in ('.png','.jpg')},ensure_ascii=True))
