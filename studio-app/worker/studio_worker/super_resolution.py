"""Version-pinned CPU FSRCNN 2x, bounded tiles, no interpolation fallback on failure."""
from pathlib import Path
import hashlib
import numpy as np
import psutil
from PIL import Image
from .config import Limits
from .errors import WorkerError

MODEL_ID = "fsrcnn-x2-v1"
MODEL_SHA256 = "366b33f0084c7b3f2bf6724f0a2c77bca94fcec9d7b6d72389d330073b380d5c"
MODEL_PATH = Path(__file__).resolve().parents[1] / "models" / "FSRCNN_x2.pb"
ALPHA_POLICY = "opaque-model-translucent-premultiplied-linear-light-v2"
HALO = 16
TILE = 256
_registered = False


class _DepthToSpace:
    def __init__(self, params, blobs):
        pass

    def getMemoryShapes(self, inputs):
        n, c, h, w = inputs[0]
        if c % 4:
            raise ValueError("invalid subpixel channels")
        return [[n, c // 4, h * 2, w * 2]]

    def forward(self, inputs):
        a = inputs[0]
        n, c, h, w = a.shape
        return [a.reshape(n, 2, 2, c // 4, h, w).transpose(0, 3, 4, 1, 5, 2).reshape(n, c // 4, h * 2, w * 2)]


def _load_net(path=None):
    global _registered
    try:
        import cv2
        data = Path(path or MODEL_PATH).read_bytes()
        if hashlib.sha256(data).hexdigest() != MODEL_SHA256:
            raise WorkerError("SUPER_RESOLUTION_MODEL_INVALID")
        if not _registered:
            cv2.dnn_registerLayer("DepthToSpace", _DepthToSpace)
            _registered = True
        cv2.setNumThreads(2)
        net = cv2.dnn.readNetFromTensorflow(np.frombuffer(data, dtype=np.uint8))
        net.setPreferableBackend(cv2.dnn.DNN_BACKEND_OPENCV)
        net.setPreferableTarget(cv2.dnn.DNN_TARGET_CPU)
        return net
    except WorkerError:
        raise
    except Exception:
        raise WorkerError("SUPER_RESOLUTION_UNAVAILABLE") from None


def _predict(net, y):
    net.setInput(np.ascontiguousarray(y[None, None], dtype=np.float32))
    result = net.forward()
    if result.shape != (1, 1, y.shape[0] * 2, y.shape[1] * 2) or not np.isfinite(result).all():
        raise WorkerError("SUPER_RESOLUTION_FAILED")
    return result[0, 0]


def available():
    try:
        out = _predict(_load_net(), np.full((17, 19), .5, np.float32))
        return bool(np.max(np.abs(out - .5)) < .03)
    except Exception:
        return False


def check_output(width, height, limits, source_pixels=0, raw=False):
    if width < 1 or height < 1 or width * height * 4 > limits.max_pixels:
        raise WorkerError("SUPER_RESOLUTION_TOO_LARGE")
    # Includes decoded source, final image/composition, and fixed tile DNN workspace.
    estimate = source_pixels * (64 if raw else 32) + width * height * 4 * 16 + 192 * 1024**2
    if estimate > limits.memory_bytes or estimate > psutil.virtual_memory().available * .8:
        raise WorkerError("MEMORY_BUDGET_EXCEEDED")


def _tile(net, block):
    import cv2
    h, w = block.shape[:2]
    rgb = block[..., :3].copy()
    alpha = block[..., 3] if block.shape[2] == 4 else None
    if alpha is not None:
        rgb[alpha == 0] = 0
    ycc = cv2.cvtColor(rgb, cv2.COLOR_RGB2YCrCb).astype(np.float32) / 255
    y = _predict(net, ycc[..., 0])
    chroma = cv2.resize(ycc[..., 1:], (w * 2, h * 2), interpolation=cv2.INTER_LINEAR)
    out_ycc = np.clip(np.rint(np.dstack((y, chroma)) * 255), 0, 255).astype(np.uint8)
    out = cv2.cvtColor(out_ycc, cv2.COLOR_YCrCb2RGB)
    if alpha is None:
        return out
    if np.all(alpha == 255):
        return np.dstack((out, np.full(out.shape[:2], 255, np.uint8)))
    from .imaging import srgb_to_linear, linear_to_srgb
    # Only model-filter colors whose entire receptive field is opaque. At all
    # translucent edges use normalized premultiplied linear resampling: hidden
    # RGB cannot contaminate visible hair/edges or cause dark matte fringes.
    a = alpha.astype(np.float32) / 255
    a2 = cv2.resize(a, (w * 2, h * 2), interpolation=cv2.INTER_LINEAR)
    linear = srgb_to_linear(rgb.astype(np.float32) / 255)
    premul = cv2.resize(linear * a[..., None], (w * 2, h * 2), interpolation=cv2.INTER_LINEAR)
    safe = np.divide(premul, a2[..., None], out=np.zeros_like(premul), where=a2[..., None] > 0)
    opaque = cv2.erode((alpha == 255).astype(np.uint8), np.ones((HALO * 2 + 1, HALO * 2 + 1), np.uint8), borderType=cv2.BORDER_REPLICATE)
    opaque2 = cv2.resize(opaque, (w * 2, h * 2), interpolation=cv2.INTER_NEAREST).astype(bool)
    out[~opaque2] = np.rint(linear_to_srgb(safe[~opaque2]) * 255).astype(np.uint8)
    a8 = np.clip(np.rint(a2 * 255), 0, 255).astype(np.uint8)
    out[a8 == 0] = 0
    return np.dstack((out, a8))


def apply(image, config, progress=lambda stage, value: None, limits=None, tile_size=TILE, *, output_box=None):
    if not config.get("enabled", False):
        return image
    if config != {"enabled": True, "scale": 2, "modelId": MODEL_ID}:
        raise WorkerError("INVALID_RECIPE_PARAMETER")
    if image.mode not in ("RGB", "RGBA") or type(tile_size) is not int or tile_size < 1:
        raise WorkerError("SUPER_RESOLUTION_FAILED")
    check_output(image.width, image.height, limits or Limits(), image.width * image.height)
    w, h = image.size
    # Keep the export tile grid and its halo even for odd, off-centre output
    # rectangles. Running the model on a cropped input changes edge pixels.
    ox, oy, end_x, end_y = (0, 0, 2*w, 2*h) if output_box is None else output_box
    if not (0 <= ox < end_x <= 2*w and 0 <= oy < end_y <= 2*h):
        raise WorkerError("INVALID_DETAIL_REGION")
    net = _load_net()
    output = Image.new(image.mode, (end_x - ox, end_y - oy))
    columns = range(ox // (2 * tile_size) * tile_size, (end_x + 1) // 2, tile_size)
    rows = range(oy // (2 * tile_size) * tile_size, (end_y + 1) // 2, tile_size)
    total = len(columns) * len(rows)
    done = 0
    for top in rows:
        for left in columns:
            right, bottom = min(w, left + tile_size), min(h, top + tile_size)
            x0, y0, x1, y1 = max(0, left - HALO), max(0, top - HALO), min(w, right + HALO), min(h, bottom + HALO)
            progress("SUPER_RESOLUTION", .76 + .13 * done / total)
            try:
                result = _tile(net, np.asarray(image.crop((x0, y0, x1, y1))))
            except WorkerError:
                raise
            except Exception:
                raise WorkerError("SUPER_RESOLUTION_FAILED") from None
            x, y = max(ox, left * 2), max(oy, top * 2)
            stop_x, stop_y = min(end_x, right * 2), min(end_y, bottom * 2)
            core = result[y - y0*2:stop_y - y0*2, x - x0*2:stop_x - x0*2]
            output.paste(Image.fromarray(core), (x - ox, y - oy))
            done += 1
    progress("SUPER_RESOLUTION", .89)
    return output
