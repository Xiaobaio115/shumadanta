"""Transparent crop edge regression; independent export-to-preview comparison."""
from copy import deepcopy
import uuid
import numpy as np
from PIL import Image
import pytest
from conftest import make_task, output_image
from studio_worker.rendering import execute_task


def next_task(task):
    task = deepcopy(task)
    task["attemptId"] = str(uuid.uuid4())
    task["outputPrefix"] = f"tmp/{task['job']['id']}/{task['attemptId']}/"
    return task


def cutout(opaque=False):
    yy, xx = np.ogrid[:256, :384]
    arr = np.full((256, 384, 4), [100, 150, 200, 255], np.uint8)
    if not opaque:
        arr[(xx-223)**2+(yy-134)**2 < 61**2, 3] = 0
        arr[:, :64, 3] = 0
    return arr


@pytest.mark.parametrize("orientation", [1, 6])
@pytest.mark.parametrize("edge", [64, 128])
@pytest.mark.parametrize("turns", [0, 1])
def test_cropped_transparency_matches_full_export_and_exact(data, limits, orientation, edge, turns):
    task = make_task(data, cutout(), kind="EXPORT", orientation=orientation)
    recipe = task["job"]["request"]["recipe"]
    recipe["framing"].update(crop=dict(x=.125, y=.125, width=.75, height=.75), rotateQuarterTurns=turns)
    recipe["colorNodes"][0]["params"].update(exposureEv=.35, contrast=.12)
    export = execute_task(task, data, limits)
    with Image.open(data/export["outputs"][0]["tempKey"]) as im:
        expected = im.copy()
    expected.thumbnail((edge, edge), Image.Resampling.LANCZOS)
    for quality in ["FAST", "EXACT"]:
        preview = next_task(task)
        preview["job"]["type"] = "PREVIEW"
        preview["job"]["request"].update(previewQuality=quality, maxEdge=edge)
        result = execute_task(preview, data, limits)
        np.testing.assert_array_equal(output_image(data, result), np.array(expected))
        assert result["metrics"]["requestedPreviewQuality"] == quality
        assert result["metrics"]["effectivePreviewQuality"] == "EXACT"
        assert result["metrics"]["workingWidth"] == (384 if orientation == 1 else 256)


@pytest.mark.parametrize("opaque", [False, True])
def test_other_fast_previews_keep_small_working_grid(data, limits, opaque):
    task = make_task(data, cutout(opaque), kind="PREVIEW")
    task["job"]["request"].update(previewQuality="FAST", maxEdge=64)
    if opaque:
        task["job"]["request"]["recipe"]["framing"]["crop"] = dict(x=.125, y=.125, width=.75, height=.75)
    result = execute_task(task, data, limits)
    assert result["metrics"]["effectivePreviewQuality"] == "FAST"
    assert result["metrics"]["workingWidth"] == 64
