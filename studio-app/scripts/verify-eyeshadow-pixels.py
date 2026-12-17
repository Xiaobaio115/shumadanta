"""Compare lossless upper-eyelid exports; model landmarks are not human-labelled truth."""
import json
from io import BytesIO
import sys
from pathlib import Path
import numpy as np
import cv2
from PIL import Image, ImageDraw
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"worker"))
from studio_worker.polygon import PolygonMask
original,edited,record_path,image_path,*preview=sys.argv[1:]
a=np.asarray(Image.open(original).convert("RGBA"));b=np.asarray(Image.open(edited).convert("RGBA"))
assert a.shape==b.shape
h,w=a.shape[:2]; record=json.loads(Path(record_path).read_text(encoding="utf-8"))
weights=np.zeros((h,w),dtype=np.float32)
for layer in record["layers"]:
    weights=np.maximum(weights,PolygonMask(layer["mask"],w,h).weights(w,h,0,h))
features={"eyes":[[33,7,163,144,145,153,154,155,133,173,157,158,159,160,161,246],[263,249,390,373,374,380,381,382,362,398,384,385,386,387,388,466]],
          "brows":[[70,63,105,66,107,55,65,52,53,46],[300,293,334,296,336,285,295,282,283,276]],
          "lips":[[61,146,91,181,84,17,314,405,321,375,291,409,270,269,267,0,37,39,40,185]]}
change=np.max(np.abs(a[:,:,:3].astype(np.int16)-b[:,:,:3].astype(np.int16)),axis=2)
assert np.any(change[weights>0]>0),"Eyeshadow edit must affect actual pixels"
assert np.max(change[weights==0],initial=0)==0,"Outside eyeshadow masks changed"
assert np.array_equal(a[:,:,3],b[:,:,3]),"Source alpha changed"
report={"status":"passed","dimensions":[w,h],"changedEyeshadowPixels":int(np.count_nonzero(change[weights>0])),"outsideMaxDelta":int(np.max(change[weights==0],initial=0)),"alphaUnchanged":True}
for name,contours in features.items():
    core=np.zeros((h,w),dtype=np.uint8)
    for face in record["faces"]:
        for contour in contours:
            mask={"points":[face["mesh"][i] for i in contour],"inverted":False,"feather":0}
            region=PolygonMask(mask,w,h).weights(w,h,0,h)
            core|=cv2.erode((region>=.999).astype(np.uint8),np.ones((3,3),np.uint8))
    assert np.count_nonzero(core)>0,f"{name} need nonempty core samples"
    assert np.max(change[core>0],initial=0)==0,f"Model-derived {name} core changed"
    report[name+"CorePixels"]=int(np.count_nonzero(core)); report[name+"CoreMaxDelta"]=0
if preview:
    preview_image=Image.open(preview[0])
    assert preview_image.format=="JPEG", "RGB preview must use the documented JPEG transport"
    encoded=BytesIO()
    Image.open(edited).convert("RGB").save(encoded,format="JPEG",quality=95,subsampling=0)
    encoded.seek(0)
    expected=np.asarray(Image.open(encoded).convert("RGBA"))
    actual=np.asarray(preview_image.convert("RGBA"))
    assert np.array_equal(actual,expected), "Exact preview differs from export encoded using the preview contract"
    report["previewMatchesJpegEncodedExport"]=True
    report["previewEncoding"]="JPEG quality=95 subsampling=0"
ys,xs=np.where(weights>0);box=(max(0,int(xs.min())-15),max(0,int(ys.min())-15),min(w,int(xs.max())+16),min(h,int(ys.max())+26))
marked=a[:,:,:3].copy();marked[weights>.5]=[226,153,62]
views=[Image.fromarray(a[:,:,:3]).crop(box),Image.fromarray(b[:,:,:3]).crop(box),Image.fromarray(marked).crop(box)]
size=(max(260,(box[2]-box[0])*4),max(180,(box[3]-box[1])*4))
canvas=Image.new("RGB",(size[0]*3,size[1]+32),(30,30,30));draw=ImageDraw.Draw(canvas)
strength="/".join(str(round(l["params"]["amount"]*100))+"%" for l in record["layers"])
for i,(view,label) in enumerate(zip(views,["Original","Eyeshadow tint "+strength,"Landmark contours"])):
    canvas.paste(view.resize(size,Image.Resampling.NEAREST),(i*size[0],32));draw.text((i*size[0]+8,8),label,fill="white")
canvas.save(image_path);report["scope"]="Landmark-derived cores, not labelled upper-eyelid/eye/skin truth."
print(json.dumps(report))
