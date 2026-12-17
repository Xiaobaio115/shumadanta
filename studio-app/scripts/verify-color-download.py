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
print(json.dumps({"status":"passed","dimensions":expected.size,"maxChannelError":float(delta.max()),"meanChannelError":float(delta.mean()),"params":params,"crop":c,"sha256":artifact["sha256"]}))
