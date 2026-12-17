"""Bounded opaque silhouettes on transparent PNGs; keep RGB/polygon contracts."""
import json
import os
from pathlib import Path
import subprocess
import sys

import cv2
import numpy as np
from PIL import Image
import pytest

from conftest import make_task
from studio_worker import object_refine
from studio_worker.config import Limits
from studio_worker.errors import WorkerError
from studio_worker.process import child_environment
from studio_worker.rendering import execute_task
from studio_worker.storage import Storage, file_hash


def scene(size=(300, 240), center=(147, 117), radius=63, margin=18,
          hidden=(0, 0, 0), colour=(255, 255, 255)):
    width, height = size
    image = np.zeros((height, width, 4), np.uint8)
    image[..., :3] = hidden
    truth = np.zeros((height, width), np.uint8)
    cv2.circle(truth, center, radius, 1, -1)
    image[truth > 0] = (*colour, 255)
    extent = radius + margin
    cx, cy = center
    points = [[(cx+x)/(width-1), (cy+y)/(height-1)] for x, y in
              [(-extent, -extent), (extent, -extent), (extent, extent), (-extent, extent)]]
    return image, points, truth


def make_analysis(data, pixels, points, orientation=1):
    task = make_task(data, pixels, kind="ANALYZE", orientation=orientation)
    task["job"]["request"] = {"analysisVersion": object_refine.VERSION, "points": points}
    return task


def run(data, pixels, points, orientation=1):
    task = make_analysis(data, pixels, points, orientation)
    source = data / task["input"]["storageKey"]
    before = (file_hash(source), source.stat().st_mtime_ns)
    cv2.setRNGSeed(0)
    result = execute_task(task, data, Limits(), lambda *_: None)
    assert result["outputs"] == []
    selected = result["metrics"]["objectSelection"]
    assert selected["version"] == "grabcut-object-v1"
    assert selected["sourceSha256"] == before[0]
    assert 3 <= len(selected["points"]) <= 256
    assert all(0 <= value <= 1 for point in selected["points"] for value in point)
    assert (file_hash(source), source.stat().st_mtime_ns) == before
    assert not (data / "tmp").exists()
    return selected


def polygon_mask(points, shape):
    height, width = shape
    mask = np.zeros(shape, np.uint8)
    cv2.fillPoly(mask, [np.rint(np.array(points)*[width-1, height-1]).astype(np.int32)], 1)
    return mask


def agreement(selected, truth):
    assert (selected["height"], selected["width"]) == truth.shape
    found = polygon_mask(selected["points"], truth.shape) > 0
    return np.count_nonzero(found & (truth > 0)) / np.count_nonzero(found | (truth > 0))


@pytest.mark.parametrize("kind", ["small", "local", "downsampled", "exif"])
def test_white_opaque_subject_on_transparent_background(data, kind):
    if kind in {"local", "exif"}:
        pixels, points, truth = scene((2400, 1800), (1731, 1097), 26, 13)
    elif kind == "downsampled":
        pixels, points, truth = scene((1800, 1400), (897, 697), 460, 140)
    else:
        pixels, points, truth = scene()
    orientation = 6 if kind == "exif" else 1
    if orientation == 6:
        points = [[1-y, x] for x, y in points]
        truth = np.rot90(truth, 3).copy()
    selected = run(data, pixels, points, orientation)
    assert agreement(selected, truth) >= .97
    assert selected["areaRatio"] == pytest.approx(float(truth.mean()), rel=.06)


def test_hidden_rgb_cannot_change_an_opaque_white_silhouette(data):
    pixels, points, truth = scene()
    first = run(data, pixels, points)
    hidden = pixels[..., 3] == 0
    pixels[hidden, :3] = np.random.default_rng(43).integers(0, 256, (hidden.sum(), 3), dtype=np.uint8)
    second = run(data, pixels, points)
    assert first["points"] == second["points"]
    assert first["areaRatio"] == second["areaRatio"]
    assert agreement(second, truth) >= .98


@pytest.mark.parametrize("hidden", ["white", "noise", "fake-object"])
def test_fully_transparent_pixels_never_produce_an_object(data, hidden):
    pixels, points, truth = scene()
    pixels[..., 3] = 0
    if hidden == "white":
        pixels[..., :3] = 255
    elif hidden == "noise":
        pixels[..., :3] = np.random.default_rng(44).integers(0, 256, pixels[..., :3].shape, dtype=np.uint8)
    else:
        pixels[..., :3] = 240
        pixels[truth > 0, :3] = (10, 40, 180)
    with pytest.raises(WorkerError, match="OBJECT_NOT_FOUND"):
        run(data, pixels, points)


@pytest.mark.parametrize("kind", ["small", "local", "downsampled"])
def test_opaque_rgba_is_exactly_equivalent_to_rgb(data, kind):
    args = ((2400, 1800), (1731, 1097), 26, 13) if kind == "local" else (
        ((1800, 1400), (897, 697), 460, 140) if kind == "downsampled" else ())
    pixels, points, _ = scene(*args, hidden=(0, 130, 0), colour=(255, 0, 0))
    pixels[..., 3] = 255
    rgba = run(data, pixels, points)
    rgb = run(data, pixels[..., :3], points)
    for field in ["points", "areaRatio", "version", "width", "height", "iterations", "inputPointCount"]:
        assert rgba[field] == rgb[field], field


@pytest.mark.parametrize("kind", ["transparent-hole", "translucent-subject", "touching-lasso"])
def test_ambiguous_alpha_keeps_existing_white_composite_path(data, kind):
    pixels, points, truth = scene(hidden=(236, 236, 236), colour=(35, 76, 181))
    if kind == "transparent-hole":
        pixels[..., 3] = np.where(truth > 0, 0, 255)
    elif kind == "translucent-subject":
        pixels[truth > 0, 3] = 100
    else:
        points = [[.4, .1], [.9, .1], [.9, .9], [.4, .9]]
    with Image.fromarray(pixels) as image, Image.new("RGB", image.size, "white") as composite:
        with image.getchannel("A") as alpha:
            composite.paste(image, mask=alpha)
        expected = run(data, np.asarray(composite), points)
    actual = run(data, pixels, points)
    assert actual["points"] == expected["points"]
    assert actual["areaRatio"] == expected["areaRatio"]


def test_only_largest_external_contour_is_returned(data):
    pixels, _, truth = scene((420, 300), (130, 150), 65, 25)
    # A hole remains filled by the stored outer polygon; another island stays out.
    cv2.circle(pixels, (130, 150), 20, (255, 0, 255, 0), -1)
    cv2.circle(pixels, (300, 150), 30, (255, 255, 255, 255), -1)
    points = [[.05, .1], [.95, .1], [.95, .9], [.05, .9]]
    selected = run(data, pixels, points)
    found = polygon_mask(selected["points"], truth.shape)
    assert found[150, 130] == 1
    assert found[150, 300] == 0
    assert agreement(selected, truth) >= .98


def test_visible_object_outside_lasso_cannot_replace_selected_subject(data):
    pixels, points, truth = scene()
    cv2.circle(pixels, (270, 117), 30, (20, 40, 180, 255), -1)
    assert agreement(run(data, pixels, points), truth) >= .98


@pytest.mark.parametrize("kind", ["low-alpha-noise", "opaque-specks", "global-tiny", "loose-lasso"])
def test_noise_and_small_area_guards_remain(data, kind):
    if kind == "global-tiny":
        pixels, points, _ = scene((2400, 1800), (1731, 1097), 8, 30)
    elif kind == "loose-lasso":
        pixels, points, _ = scene((1000, 1000), (500, 500), 20, 30)
    else:
        pixels, points, _ = scene()
        pixels[..., 3] = 0
        if kind == "low-alpha-noise":
            pixels[..., 3] = np.random.default_rng(45).integers(0, 3, pixels.shape[:2], dtype=np.uint8)
        else:
            pixels[60:180:10, 60:240:10, 3] = 255
    with pytest.raises(WorkerError, match="OBJECT_NOT_FOUND"):
        run(data, pixels, points)


def test_tight_small_subject_still_uses_original_area(data):
    pixels, points, truth = scene((1000, 1000), (500, 500), 20, 5)
    selected = run(data, pixels, points)
    assert .001 < selected["areaRatio"] < .0015
    assert agreement(selected, truth) >= .97


def test_alpha_processing_does_not_allocate_full_photo_rgb(data, monkeypatch):
    pixels, points, _ = scene((2400, 1800), (1731, 1097), 26, 13)
    task = make_analysis(data, pixels, points)
    original = Image.new
    def bounded_new(mode, size, *args, **kwargs):
        if mode == "RGB":
            assert max(size) <= object_refine.MAX_EDGE, "full-photo RGB composite allocated"
        return original(mode, size, *args, **kwargs)
    monkeypatch.setattr(Image, "new", bounded_new)
    result = object_refine.execute_object_refine(task, Storage(data), Limits(), lambda *_: None)
    assert result["outputs"] == []


def test_real_child_protocol_for_white_alpha_subject(data):
    pixels, points, truth = scene()
    task = make_analysis(data, pixels, points)
    source = data / task["input"]["storageKey"]
    before = (file_hash(source), source.stat().st_mtime_ns)
    payload = {"task": {key: task[key] for key in ("job", "input", "outputPrefix")},
               "dataDir": str(data), "limits": Limits().to_dict()}
    child = subprocess.run([sys.executable, "-B", "-X", "utf8", "-m", "studio_worker.child"],
                           cwd=Path(__file__).resolve().parents[1], env=child_environment(False),
                           input=json.dumps(payload)+"\n", capture_output=True, text=True,
                           encoding="utf-8", timeout=30,
                           creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0)
    assert child.returncode == 0, child.stderr
    events = [json.loads(line) for line in child.stdout.splitlines()]
    assert events[-1]["event"] == "result", events
    assert events[-1]["outputs"] == []
    assert agreement(events[-1]["metrics"]["objectSelection"], truth) >= .98
    stages = [event["stage"] for event in events[:-1]]
    assert stages[0] == "VERIFY_INPUT"
    assert stages[-2:] == ["VERIFY_SOURCE", "OBJECT_REFINE_READY"]
    assert (file_hash(source), source.stat().st_mtime_ns) == before
    assert not (data / "tmp").exists()


@pytest.mark.parametrize("limits,code", [(Limits(max_pixels=100), "IMAGE_TOO_LARGE"),
                                       (Limits(memory_bytes=1), "MEMORY_BUDGET_EXCEEDED")])
def test_alpha_decode_keeps_pixel_and_memory_limits(data, limits, code):
    pixels, points, _ = scene()
    task = make_analysis(data, pixels, points)
    source = data / task["input"]["storageKey"]
    before = (file_hash(source), source.stat().st_mtime_ns)
    with pytest.raises(WorkerError, match=code):
        object_refine.execute_object_refine(task, Storage(data), limits, lambda *_: None)
    assert (file_hash(source), source.stat().st_mtime_ns) == before
    assert not (data / "tmp").exists()


def test_flat_opaque_rgba_still_rejects(data):
    pixels, points, _ = scene()
    pixels[:] = (255, 255, 255, 255)
    with pytest.raises(WorkerError, match="OBJECT_NOT_FOUND"):
        run(data, pixels, points)


@pytest.mark.parametrize("size", [(1, 3000), (3000, 1), (7, 3000), (3000, 7)])
def test_degenerate_rgba_work_window_is_a_controlled_failure(size):
    with Image.new("RGBA", size, (255, 255, 255, 0)) as image:
        with pytest.raises(WorkerError, match="OBJECT_NOT_FOUND"):
            object_refine._refine_photo(image, [[.4, .4], [.6, .4], [.6, .6], [.4, .6]])


@pytest.mark.parametrize("kind", ["alpha", "opaque", "fallback"])
def test_alpha_crop_and_channel_close_on_refinement_failure(monkeypatch, kind):
    pixels, points, _ = scene((2400, 1800), (1731, 1097), 26, 13)
    if kind == "opaque":
        pixels[..., 3] = 255
    elif kind == "fallback":
        pixels[pixels[..., 3] > 0, 3] = 100
    image = Image.fromarray(pixels)
    closed = []
    original = Image.Image.close
    def close(value):
        closed.append(value)
        original(value)
    def fail(*args, **kwargs):
        raise WorkerError("OBJECT_NOT_FOUND")
    monkeypatch.setattr(Image.Image, "close", close)
    monkeypatch.setattr(object_refine, "_contour_polygon", fail)
    try:
        with pytest.raises(WorkerError, match="OBJECT_NOT_FOUND"):
            object_refine._refine_photo(image, points)
        assert len(closed) == (2 if kind == "alpha" else 3)
        assert all(item is not image for item in closed)
        assert image.getpixel((1731, 1097)) == tuple(pixels[1097, 1731])
    finally:
        image.close()


def test_stored_polygon_replays_without_refinement_and_keeps_alpha(data, monkeypatch):
    from conftest import output_image
    pixels, _, _ = scene(colour=(100, 100, 100))
    task = make_task(data, pixels, kind="EXPORT")
    mask = {"kind": "POLYGON", "version": 1, "inverted": False, "feather": 0,
            "points": [[.25, .25], [.75, .25], [.75, .75], [.25, .75]]}
    task["job"]["request"]["recipe"]["localAdjustments"] = [
        {"id": "saved-object", "kind": "LOCAL_EXPOSURE", "version": 1,
         "enabled": True, "exposureEv": 1, "mask": mask}]
    # Load a previously persisted polygon, with every segmentation entry disabled.
    replay = json.loads(json.dumps(task))
    def forbidden(*args, **kwargs):
        raise AssertionError("Stored polygons must not rerun object refinement")
    monkeypatch.setattr(object_refine, "execute_object_refine", forbidden)
    monkeypatch.setattr(object_refine, "refine_polygon", forbidden)
    monkeypatch.setattr(object_refine, "_refine_work", forbidden)
    result = execute_task(replay, data, Limits())
    rendered = output_image(data, result)
    assert (rendered[117, 147, :3] > pixels[117, 147, :3]).all()
    np.testing.assert_array_equal(rendered[..., 3], pixels[..., 3])
    source = data / task["input"]["storageKey"]
    assert file_hash(source) == task["input"]["sha256"]
