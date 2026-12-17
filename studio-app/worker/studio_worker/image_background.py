"""Cover sampling with linear premultiplied alpha and bounded output tiles.

No upscaled panorama or full-size floating point canvas is allocated.
"""
import numpy as np
from PIL import Image
from .errors import WorkerError


class CoverSampler:
    def __init__(self, image, size, position_x=.5, position_y=.5):
        self.image = image
        width, height = size
        self.scale = max(width / image.width, height / image.height)
        self.left = (image.width - width / self.scale) * position_x
        self.top = (image.height - height / self.scale) * position_y

    def sample(self, box):
        from .imaging import srgb_to_linear
        left, top, right, bottom = box
        xs = np.clip((np.arange(left, right, dtype=np.float64) + .5) / self.scale + self.left - .5, 0, self.image.width - 1)
        ys = np.clip((np.arange(top, bottom, dtype=np.float64) + .5) / self.scale + self.top - .5, 0, self.image.height - 1)
        x0, y0 = np.floor(xs).astype(int), np.floor(ys).astype(int)
        x1, y1 = np.minimum(x0+1, self.image.width-1), np.minimum(y0+1, self.image.height-1)
        origin_x, origin_y = int(x0[0]), int(y0[0])
        pixels = np.asarray(self.image.crop((origin_x, origin_y, int(x1[-1])+1, int(y1[-1])+1)))
        dx = (xs-x0).astype(np.float32)[None, :, None]
        dy = (ys-y0).astype(np.float32)[:, None, None]
        out = np.zeros((bottom-top, right-left, 4), dtype=np.float32)
        for xx, yy, weight in ((x0,y0,(1-dx)*(1-dy)),(x1,y0,dx*(1-dy)),(x0,y1,(1-dx)*dy),(x1,y1,dx*dy)):
            raw = pixels[(yy-origin_y)[:,None], (xx-origin_x)[None,:]]
            alpha = raw[...,3:4].astype(np.float32)/255 if self.image.mode == "RGBA" else np.ones((*raw.shape[:2],1),dtype=np.float32)
            out[...,:3] += srgb_to_linear(raw[...,:3].astype(np.float32)/255)*alpha*weight
            out[...,3:4] += alpha*weight
        return out


def composite(image, background, layers, progress, backdrop):
    from .imaging import prepared_mask, mask_weights, srgb_to_linear, linear_to_srgb
    from .masks import image_tiles
    if backdrop is None or backdrop.mode not in ("RGB", "RGBA"):
        raise WorkerError("BACKGROUND_INPUT_REQUIRED")
    width, height = image.size
    sampler = CoverSampler(backdrop, image.size, background["positionX"], background["positionY"])
    layer = next(layer for layer in layers if layer["id"] == background["foregroundMaskId"])
    mask = prepared_mask(layer["mask"], width, height)
    result = Image.new("RGBA", image.size)
    for box in image_tiles(width, height):
        left, top, right, bottom = box
        raw = np.asarray(image.crop(box))
        weight = mask_weights(mask, width, height, top, bottom, left, right)
        alpha = weight * (raw[...,3].astype(np.float32)/255) if image.mode == "RGBA" else weight
        alpha = alpha[...,None]
        bg = sampler.sample(box)
        total = alpha + bg[...,3:4] * (1-alpha)
        premul = srgb_to_linear(raw[...,:3].astype(np.float32)/255)*alpha + bg[...,:3]*(1-alpha)
        rgb = np.divide(premul, total, out=np.zeros_like(premul), where=total>0)
        out = np.concatenate((linear_to_srgb(rgb), total), axis=2)
        result.paste(Image.fromarray(np.rint(np.clip(out,0,1)*255).astype(np.uint8)), (left,top))
        progress("BACKGROUND", .74+.005*bottom/height)
    return result
