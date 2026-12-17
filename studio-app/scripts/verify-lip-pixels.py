"""Compare real lossless exports, keeping model-derived oral core distinct from ground truth."""
import json
import sys
from pathlib import Path
import numpy as np
import cv2
from PIL import Image, ImageDraw
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "worker"))
from studio_worker.polygon import PolygonMask

original, edited, record_path, image_path = sys.argv[1:]
a = np.asarray(Image.open(original).convert("RGB"))
b = np.asarray(Image.open(edited).convert("RGB"))
assert a.shape == b.shape
h, w = a.shape[:2]
record = json.loads(Path(record_path).read_text(encoding="utf-8"))
weights = np.zeros((h,w), dtype=np.float32)
for layer in record["layers"]:
    weights = np.maximum(weights, PolygonMask(layer["mask"],w,h).weights(w,h,0,h))
inner = [78,191,80,81,82,13,312,311,310,415,308,324,318,402,317,14,87,178,88,95]
mouth = np.zeros((h,w),dtype=np.uint8)
for face in record["faces"]:
    mask = {"points":[face["mesh"][i] for i in inner],"inverted":False,"feather":0}
    region=PolygonMask(mask,w,h).weights(w,h,0,h)
    mouth |= cv2.erode((region >= .999).astype(np.uint8),np.ones((3,3),np.uint8))
change = np.max(np.abs(a.astype(np.int16)-b.astype(np.int16)),axis=2)
assert np.any(change[weights>0]>0), "Lip edit has no visible pixels"
assert np.max(change[weights==0],initial=0)==0, "Pixels outside lip masks changed"
assert np.max(change[mouth>0],initial=0)==0, "Model-defined oral core changed"
ys,xs=np.where(weights>0)
box=(max(0,int(xs.min())-15),max(0,int(ys.min())-15),min(w,int(xs.max())+16),min(h,int(ys.max())+16))
views=[Image.fromarray(a).crop(box),Image.fromarray(b).crop(box)]
marked=a.copy(); marked[weights>.5]=[220,80,110]
views.append(Image.fromarray(marked).crop(box))
size=(max(260,(box[2]-box[0])*4),max(180,(box[3]-box[1])*4))
canvas=Image.new("RGB",(size[0]*3,size[1]+32),(30,30,30)); draw=ImageDraw.Draw(canvas)
amounts = sorted({round(layer["params"]["amount"] * 100) for layer in record["layers"]})
colour_label = "Lip colour " + "/".join(str(amount) + "%" for amount in amounts)
for i,(view,label) in enumerate(zip(views,["Original",colour_label,"Automatic contours"])):
    canvas.paste(view.resize(size,Image.Resampling.NEAREST),(i*size[0],32)); draw.text((i*size[0]+8,8),label,fill="white")
canvas.save(image_path)
print(json.dumps({"status":"passed","dimensions":[w,h],"changedLipPixels":int(np.count_nonzero(change[weights>0])),"outsideMaxDelta":int(np.max(change[weights==0],initial=0)),"oralCorePixels":int(np.count_nonzero(mouth)),"oralCoreMaxDelta":int(np.max(change[mouth>0],initial=0)),"scope":"oral core is derived from landmarks, not a ground-truth teeth segmentation"}))
