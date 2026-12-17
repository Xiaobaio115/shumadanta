from pathlib import Path
p = Path("worker/studio_worker/imaging.py")
t = p.read_text(encoding="utf-8")

anchor = "def mask_weights(mask, width, height, top, bottom, left=0, right=None):\n    right = width if right is None else right\n"
alpha = '''def _sample_alpha(table, width, height, top, bottom, left, right):
    """Bilinear sample of a whole-frame alpha table into one output tile."""
    rows, columns = table.shape
    xs = (np.arange(left, right, dtype=np.float64) + .5) / width * columns - .5
    ys = (np.arange(top, bottom, dtype=np.float64) + .5) / height * rows - .5
    x0 = np.clip(np.floor(xs), 0, columns - 1).astype(np.int64)
    y0 = np.clip(np.floor(ys), 0, rows - 1).astype(np.int64)
    x1 = np.clip(x0 + 1, 0, columns - 1)
    y1 = np.clip(y0 + 1, 0, rows - 1)
    fx = np.clip(xs - x0, 0, 1)[None, :]
    fy = np.clip(ys - y0, 0, 1)[:, None]
    pixels = table.astype(np.float64)
    top_row = pixels[y0][:, x0] * (1 - fx) + pixels[y0][:, x1] * fx
    bottom_row = pixels[y1][:, x0] * (1 - fx) + pixels[y1][:, x1] * fx
    return ((top_row * (1 - fy) + bottom_row * fy) / 255).astype(np.float32)


def mask_weights(mask, width, height, top, bottom, left=0, right=None):
    right = width if right is None else right
    if isinstance(mask, dict) and mask.get("kind") == "ALPHA":
        table = mask.get("alphaTable")
        if table is None:
            raise WorkerError("SUBJECT_SEGMENT_MISSING")
        weight = _sample_alpha(table, width, height, top, bottom, left, right)
        return 1 - weight if mask["inverted"] else weight
'''
assert anchor in t
t = t.replace(anchor, alpha, 1)

old_prepared = '''def prepared_mask(mask, width, height):
    if mask["kind"] == "BRUSH":
        return BrushMask(mask, width, height)
    if mask["kind"] == "POLYGON":
        return PolygonMask(mask, width, height)
    return mask
'''
new_prepared = '''def prepared_mask(mask, width, height):
    if mask["kind"] == "BRUSH":
        return BrushMask(mask, width, height)
    if mask["kind"] == "POLYGON":
        return PolygonMask(mask, width, height)
    return mask


def _segment_source(decoded):
    """Full-frame RGB image for the segmentation model (RAW downsampled once)."""
    if not decoded.raw_linear:
        return decoded.image
    array = decoded.image
    step = max(1, min(array.shape[0], array.shape[1]) // 512)
    small = array[::step, ::step].astype(np.float32) / 65535
    return Image.fromarray(np.rint(linear_to_srgb(np.clip(small, 0, 1)) * 255).astype(np.uint8),
                           "RGB")


def attach_alpha_tables(decoded, recipe, progress):
    """Resolve every ALPHA mask to a real model table before any tile is drawn."""
    layers = recipe.get("localAdjustments", [])
    masks = [layer["mask"] for layer in layers]
    background = recipe.get("background") or {}
    if background.get("foregroundMaskId"):
        layers_by_id = {layer["id"]: layer for layer in layers}
        layer = layers_by_id.get(background["foregroundMaskId"])
        if layer is not None:
            masks.append(layer["mask"])
    pending = [mask for mask in masks
               if isinstance(mask, dict) and mask.get("kind") == "ALPHA"
               and "alphaTable" not in mask]
    if not pending:
        return
    source = _segment_source(decoded)
    try:
        for mask in pending:
            mask["alphaTable"] = segment.alpha_table(
                recipe["source"]["originalSha256"], source, mask.get("classes") or [],
                mask.get("feather", 0), progress)
    finally:
        if source is not decoded.image:
            source.close()
'''
assert old_prepared in t
t = t.replace(old_prepared, new_prepared, 1)

old_render = '''    progress("COLOR", .7)
    image = local_adjustments(image, recipe.get("localAdjustments", []), progress)'''
new_render = '''    progress("COLOR", .7)
    attach_alpha_tables(decoded, recipe, progress)
    image = local_adjustments(image, recipe.get("localAdjustments", []), progress)'''
assert old_render in t
t = t.replace(old_render, new_render, 1)

if "from . import segment" not in t:
    t = t.replace("from .masks import", "from . import segment\nfrom .masks import", 1)
p.write_text(t, encoding="utf-8")
print("ok")
