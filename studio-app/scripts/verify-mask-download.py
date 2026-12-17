"""Independent float64 implementation of the documented seven color parameters."""
from pathlib import Path
import hashlib, io, json, math, sys
import numpy as np
from PIL import Image, ImageCms

report = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
app = Path(__file__).resolve().parents[1]
recipe = report["warmRecipe"]
source = app / report["source"]
with Image.open(source) as original:
    if original.info.get("icc_profile"):
        original = ImageCms.profileToProfile(original, ImageCms.ImageCmsProfile(io.BytesIO(original.info["icc_profile"])), ImageCms.createProfile("sRGB"), outputMode="RGB")
    rgb = np.asarray(original.convert("RGB"), dtype=np.float64) / 255
params = recipe["colorNodes"][0]["params"]
linear = np.where(rgb <= .04045, rgb / 12.92, ((rgb + .055) / 1.055) ** 2.4)
linear *= 2 ** params["exposureEv"]
t, tint = params["temperatureOffset"], params["tint"]
linear *= np.array([2**(.5*t+.25*tint), 2**(-.25*tint), 2**(-.5*t+.25*tint)])
weights = np.array([.2126, .7152, .0722])
luminance = np.clip(np.sum(linear * weights, axis=2), 0, 1)
linear *= np.exp2(params["shadows"] * (1-luminance)**2 + params["highlights"] * luminance**2)[...,None]
neutral = np.sum(linear * weights, axis=2)[...,None]
linear = neutral + (linear-neutral) * (1+params["saturation"])
linear = np.clip(linear, 0, 1)
encoded = np.where(linear <= .0031308, 12.92 * linear, 1.055 * linear ** (1/2.4) - .055)
encoded = (encoded-.5) * 2**params["contrast"] + .5
# Independently calculate local layers in float64, after the global 8-bit stage.
base = np.rint(np.clip(encoded,0,1)*255) / 255
height,width = base.shape[:2]
y,x = np.mgrid[0:height,0:width]
x=(x+.5)/width; y=(y+.5)/height
linear=np.where(base<=.04045,base/12.92,((base+.055)/1.055)**2.4)
for layer in recipe["localAdjustments"]:
    if not layer["enabled"] or layer["exposureEv"] == 0: continue
    m=layer["mask"]; dx=m["x2"]-m["x1"]; dy=m["y2"]-m["y1"]; feather=m["feather"]
    if m["kind"]=="RADIAL":
        radius=np.sqrt(((x-(m["x1"]+dx/2))/(dx/2))**2+((y-(m["y1"]+dy/2))/(dy/2))**2)
        w=np.clip((1-radius)/feather,0,1) if feather else (radius<=1).astype(float)
    else:
        t=((x-m["x1"])*dx+(y-m["y1"])*dy)/(dx*dx+dy*dy)
        w=np.clip((.5+feather/2-t)/feather,0,1) if feather else (t<=.5).astype(float)
    if m["inverted"]: w=1-w
    linear=np.clip(linear*(1+w[...,None]*(2**layer["exposureEv"]-1)),0,1)
encoded=np.where(linear<=.0031308,12.92*linear,1.055*linear**(1/2.4)-.055)
expected = Image.fromarray(np.rint(np.clip(encoded,0,1)*255).astype(np.uint8))
f=recipe["framing"]; c=f["crop"]; width,height=expected.size
box=(math.floor(c["x"]*width), math.floor(c["y"]*height), min(width,math.ceil((c["x"]+c["width"])*width)), min(height,math.ceil((c["y"]+c["height"])*height)))
expected=expected.crop(box)
if f["rotateQuarterTurns"]: expected=expected.rotate(-90*f["rotateQuarterTurns"],expand=True)
if f["flipX"]: expected=expected.transpose(Image.Transpose.FLIP_LEFT_RIGHT)
if f["flipY"]: expected=expected.transpose(Image.Transpose.FLIP_TOP_BOTTOM)
item=report["download"]; artifact=item["artifact"]; raw=Path(item["path"]).read_bytes()
assert hashlib.sha256(raw).hexdigest()==artifact["sha256"]
with Image.open(io.BytesIO(raw)) as result:
    assert result.format=="PNG"
    assert result.size==expected.size==(artifact["width"],artifact["height"])
    assert "srgb" in ImageCms.getProfileDescription(ImageCms.ImageCmsProfile(io.BytesIO(result.info["icc_profile"]))).lower()
    delta=np.abs(np.asarray(result.convert("RGB"),dtype=np.float64)-np.asarray(expected,dtype=np.float64))
    assert delta.max() <= 1, str(delta.max())
print(json.dumps({"status":"passed","dimensions":expected.size,"maxChannelError":float(delta.max()),"meanChannelError":float(delta.mean()),"params":params,"masks":recipe["localAdjustments"],"crop":c,"sha256":artifact["sha256"]}))
