"""Reject unsupported GrabCut seeds without manufacturing a background border."""
import json
import os
from pathlib import Path
import subprocess
import sys
from unittest.mock import Mock

import cv2
import numpy as np
from PIL import Image
import pytest

from conftest import make_task
from studio_worker import object_refine
from studio_worker.config import Limits
from studio_worker.errors import WorkerError
from studio_worker.process import child_environment
from studio_worker.storage import file_hash


def scene(width=96, height=80, *, edge=False):
    pixels = np.full((height, width, 3), 240, np.uint8)
    truth = np.zeros((height, width), np.uint8)
    cv2.circle(truth, (width//2, 0 if edge else height//2), height//4, 1, -1)
    pixels[truth > 0] = (35, 75, 180)
    return pixels, truth


def near_full_polygon(background_count, width=96, height=80):
    if background_count == 0:
        return [[0, 0], [1, 0], [1, 1], [0, 1]]
    # A one-row notch leaves exactly count real background pixels after fillPoly.
    return [[x/(width-1), y/(height-1)] for x, y in
            [(background_count, 0), (width-1, 0), (width-1, height-1),
             (0, height-1), (0, 1), (background_count, 1)]]


def raster(points, shape):
    height, width = shape
    polygon = np.rint(np.array(points)*[width-1, height-1]).astype(np.int32)
    mask = np.zeros(shape, np.uint8)
    cv2.fillPoly(mask, [polygon], cv2.GC_PR_FGD)
    return mask


def agreement(points, truth):
    found = raster(points, truth.shape) > 0
    return np.count_nonzero(found & (truth > 0))/np.count_nonzero(found | (truth > 0))


def grabcut_spy(monkeypatch):
    spy = Mock(wraps=cv2.grabCut)
    monkeypatch.setattr(cv2, "grabCut", spy)
    return spy


def test_zero_background_is_a_business_error_before_grabcut(monkeypatch):
    background_count = 0
    pixels, _ = scene()
    before = pixels.copy()
    points = near_full_polygon(background_count)
    mask = raster(points, pixels.shape[:2])
    assert np.count_nonzero(mask == cv2.GC_BGD) == background_count
    spy = grabcut_spy(monkeypatch)
    with pytest.raises(WorkerError, match="^OBJECT_NOT_FOUND$") as exc:
        object_refine.refine_polygon(pixels, points)
    assert exc.value.retryable is False
    spy.assert_not_called()
    np.testing.assert_array_equal(pixels, before)


@pytest.mark.parametrize("background_count", range(5))
def test_seed_count_uses_actual_resized_and_rounded_pixels(background_count, monkeypatch):
    pixels, _ = scene(3840, 240)
    with Image.fromarray(pixels) as photo:
        width, height = object_refine._resize_edge(*photo.size)
        assert (width, height) == (1280, 80)
        if background_count:
            points = near_full_polygon(background_count, width, height)
        else:
            inset = .4/(width-1)
            points = [[inset, 0], [1, 0], [1, 1], [inset, 1]]
        assert np.count_nonzero(raster(points, pixels.shape[:2]) == 0) >= 5
        assert np.count_nonzero(raster(points, (height, width)) == 0) == background_count
        spy = grabcut_spy(monkeypatch)
        if background_count == 0:
            with pytest.raises(WorkerError, match="^OBJECT_NOT_FOUND$"):
                object_refine._refine_photo(photo, points)
            spy.assert_not_called()
        else:
            cv2.setRNGSeed(0)
            contour, ratio = object_refine._refine_photo(photo, points)
            spy.assert_called_once()
            assert len(contour) >= 3 and ratio > 0
        np.testing.assert_array_equal(np.asarray(photo), pixels)


@pytest.mark.parametrize("size", [(1, 1), (2, 2), (5, 1), (5, 3)])
def test_existing_foreground_minimum_is_preserved(size, monkeypatch):
    width, height = size
    pixels = np.repeat(((np.indices((8, 8)).sum(axis=0) % 2)*240)[..., None], 3, axis=2).astype(np.uint8)
    points = [[x/7, y/7] for x, y in [(1.8, 1.8), (width+1.2, 1.8),
                                     (width+1.2, height+1.2), (1.8, height+1.2)]]
    object_refine.validate_request({"analysisVersion": object_refine.VERSION, "points": points})
    assert np.count_nonzero(raster(points, (8, 8))) == width*height < 16
    spy = grabcut_spy(monkeypatch)
    with pytest.raises(WorkerError, match="^OBJECT_NOT_FOUND$"):
        object_refine.refine_polygon(pixels, points)
    spy.assert_not_called()


def test_exactly_sixteen_foreground_pixels_can_reach_real_grabcut(monkeypatch):
    pixels = np.full((8, 8, 3), 240, np.uint8)
    pixels[2:5, 2:5] = (35, 75, 180)
    points = [[x/7, y/7] for x, y in [(2, 2), (5, 2), (5, 5), (2, 5)]]
    assert np.count_nonzero(raster(points, (8, 8))) == 16
    spy = grabcut_spy(monkeypatch)
    cv2.setRNGSeed(0)
    contour, ratio = object_refine.refine_polygon(pixels, points)
    spy.assert_called_once()
    assert len(contour) >= 3 and ratio > 0


@pytest.mark.parametrize("background_count", range(1, 6))
def test_one_to_five_background_pixels_keep_success_and_unpainted_borders(background_count, monkeypatch):
    pixels, truth = scene()
    points = near_full_polygon(background_count)
    expected = raster(points, truth.shape)
    assert np.count_nonzero(expected == cv2.GC_BGD) == background_count
    initial_masks = []
    real_grabcut = cv2.grabCut

    def record_mask(image, mask, *args, **kwargs):
        initial_masks.append(mask.copy())
        return real_grabcut(image, mask, *args, **kwargs)

    monkeypatch.setattr(cv2, "grabCut", record_mask)
    cv2.setRNGSeed(0)
    contour, ratio = object_refine.refine_polygon(pixels, points)
    assert len(initial_masks) == 1
    np.testing.assert_array_equal(initial_masks[0], expected)
    assert agreement(contour, truth) >= .97
    assert ratio == pytest.approx(float(truth.mean()), rel=.08)


@pytest.mark.parametrize("edge", [False, True], ids=["ordinary", "subject-touches-photo-edge"])
def test_normal_rough_selection_keeps_real_subject_edges(edge, monkeypatch):
    pixels, truth = scene(edge=edge)
    before = pixels.copy()
    top, bottom = (0, .45) if edge else (.1, .9)
    points = [[.2, top], [.8, top], [.8, bottom], [.2, bottom]]
    expected = raster(points, truth.shape)
    real_grabcut = cv2.grabCut
    calls = []

    def record_mask(image, mask, *args, **kwargs):
        calls.append(mask.copy())
        return real_grabcut(image, mask, *args, **kwargs)

    monkeypatch.setattr(cv2, "grabCut", record_mask)
    cv2.setRNGSeed(0)
    contour, _ = object_refine.refine_polygon(pixels, points)
    assert len(calls) == 1
    np.testing.assert_array_equal(calls[0], expected)
    assert agreement(contour, truth) >= .97
    if edge:
        assert min(point[1] for point in contour) == 0
    np.testing.assert_array_equal(pixels, before)


@pytest.mark.parametrize("background_count", range(5))
def test_independent_alpha_silhouette_does_not_require_rgb_background_seeds(background_count, monkeypatch):
    _, truth = scene()
    rgba = np.full((*truth.shape, 4), 255, np.uint8)
    rgba[..., 3] = truth*255
    points = near_full_polygon(background_count)
    spy = grabcut_spy(monkeypatch)
    with Image.fromarray(rgba) as photo:
        contour, ratio = object_refine._refine_work(photo, points)
        np.testing.assert_array_equal(np.asarray(photo), rgba)
    spy.assert_not_called()
    assert agreement(contour, truth) >= .97
    assert ratio == pytest.approx(float(truth.mean()), rel=.08)


@pytest.mark.parametrize("alpha", [255, 128], ids=["opaque-rgb-fallback", "translucent-rgb-fallback"])
@pytest.mark.parametrize("background_count", [0, 4])
def test_rgba_colour_fallback_uses_the_same_seed_guard(alpha, background_count, monkeypatch):
    pixels, _ = scene()
    rgba = np.dstack((pixels, np.full(pixels.shape[:2], alpha, np.uint8)))
    spy = grabcut_spy(monkeypatch)
    with Image.fromarray(rgba) as photo:
        if background_count == 0:
            with pytest.raises(WorkerError, match="^OBJECT_NOT_FOUND$"):
                object_refine._refine_work(photo, near_full_polygon(background_count))
            spy.assert_not_called()
        else:
            cv2.setRNGSeed(0)
            contour, ratio = object_refine._refine_work(photo, near_full_polygon(background_count))
            spy.assert_called_once()
            assert len(contour) >= 3 and ratio > 0


def test_child_reports_existing_business_error_and_keeps_input(data):
    pixels, _ = scene()
    task = make_task(data, pixels, kind="ANALYZE")
    task["job"]["request"] = {"analysisVersion": object_refine.VERSION, "points": near_full_polygon(0)}
    source = data / task["input"]["storageKey"]
    before = (file_hash(source), source.stat().st_mtime_ns)
    payload = {"task": {key: task[key] for key in ("job", "input", "outputPrefix")},
               "dataDir": str(data), "limits": Limits().to_dict()}
    proc = subprocess.run(
        [sys.executable, "-B", "-X", "utf8", "-m", "studio_worker.child"],
        cwd=Path(__file__).resolve().parents[1], env=child_environment(False),
        input=json.dumps(payload)+"\n", capture_output=True, text=True, encoding="utf-8", timeout=60,
        creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
    )
    assert proc.returncode == 0, proc.stderr
    events = [json.loads(line) for line in proc.stdout.splitlines() if line.startswith("{")]
    assert events[-1] == {"event": "error", "errorCode": "OBJECT_NOT_FOUND", "retryable": False}
    assert (file_hash(source), source.stat().st_mtime_ns) == before
    assert not (data / "tmp").exists()
    assert "initGMMs" not in proc.stdout+proc.stderr
