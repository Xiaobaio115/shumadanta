"""R68: exact, native-pixel detail previews are windows of the final PNG export."""
from copy import deepcopy
import time
import uuid

import numpy as np
import pytest

from conftest import make_task, output_image
from studio_worker import rendering
from studio_worker.config import Settings
from studio_worker.errors import WorkerError
from studio_worker.process import ChildProcess
from studio_worker.storage import Storage


def draft(task, x=.5, y=.5):
    task = deepcopy(task)
    job = task["job"]
    job.update(type="PREVIEW", id=str(uuid.uuid4()))
    task["attemptId"] = str(uuid.uuid4())
    task["outputPrefix"] = f"tmp/{job['id']}/{task['attemptId']}/"
    job["request"] = dict(recipe=job["request"]["recipe"], basisRevisionId=job["revisionId"],
                          draftHash="r68-draft", previewQuality="EXACT", maxEdge=256,
                          detailRegion={"x": x, "y": y})
    return task


def pixels(w, h, channels=3):
    a = np.random.default_rng(68).integers(0, 256, (h, w, channels), dtype=np.uint8)
    if channels == 4:
        a[:, ::3, 3] = 0
        a[:, 1::3, 3] = 255
    return a


def compare(data, limits, task, point, size, origin):
    export = rendering.execute_task(task, data, limits)
    assert "detailRegion" not in export["metrics"]
    full = output_image(data, export)
    assert full.shape[:2] == size[::-1]
    preview = draft(task, *point)
    before = deepcopy(preview)
    result = rendering.execute_task(preview, data, limits)
    assert preview == before
    m = result["metrics"]
    assert m["requestedPreviewQuality"] == m["effectivePreviewQuality"] == "EXACT"
    assert (m["workingWidth"], m["workingHeight"]) == (m["sourceWidth"], m["sourceHeight"])
    left, top = origin
    w, h = (min(n, 256) for n in size)
    assert m["detailRegion"] == dict(left=left, top=top, width=w, height=h, fullWidth=size[0], fullHeight=size[1])
    assert all(type(n) is int for n in m["detailRegion"].values())
    out, = result["outputs"]
    assert (out["role"], out["mime"], out["width"], out["height"]) == ("PREVIEW", "image/png", w, h)
    assert out["tempKey"] == preview["outputPrefix"] + "preview.png"
    tile = output_image(data, result)
    np.testing.assert_array_equal(tile, full[top:top+h, left:left+w])
    return tile


@pytest.mark.parametrize("size,point,origin", [
    ((521, 385), (0, 0), (0, 0)), ((521, 385), (1, 1), (265, 129)),
    ((521, 385), (0, 1), (0, 129)), ((521, 385), (1, 0), (265, 0)),
    ((521, 385), (.499, .499), (131, 64)), ((521, 385), (.5, .5), (132, 64)),
    ((521, 385), (.97, .03), (265, 0)), ((256, 256), (1, .5), (0, 0)),
    ((257, 255), (1, 1), (1, 0)), ((73, 411), (.8, .5), (0, 77)),
    ((1, 1), (1, 0), (0, 0)), ((223, 91), (.32, .7), (0, 0)),
])
def test_exact_rgb_boundaries_without_scaling(data, limits, monkeypatch, size, point, origin):
    monkeypatch.setattr(rendering, "resized", lambda *a: pytest.fail("unexpected thumbnail"))
    compare(data, limits, make_task(data, pixels(*size)), point, size, origin)


@pytest.mark.parametrize("rotation", [1, 3])
def test_final_coordinates_after_crop_rotation_flip_and_overlay(data, limits, rotation):
    task = make_task(data, pixels(640, 480, 4))
    recipe = task["job"]["request"]["recipe"]
    recipe["framing"].update(crop=dict(x=.125, y=.125, width=.75, height=.75),
                             rotateQuarterTurns=rotation, flipX=True, flipY=True)
    recipe["overlays"] = [dict(id="star", kind="STICKER", version=1, enabled=True, shape="STAR",
                               x=.6, y=.4, size=.25, rotation=23, opacity=.8, color="#FFCC88")]
    compare(data, limits, task, (.6, .4), (360, 480), (88, 64))


@pytest.mark.parametrize("chroma", [False, True])
def test_denoise_uses_neighbors_outside_tile_and_preserves_alpha(data, limits, chroma):
    a = pixels(420, 328, 4)
    task = make_task(data, a)
    detail = task["job"]["request"]["recipe"]["detail"]
    if chroma:
        detail["colorDenoise"] = dict(method="CHROMA_LOCAL_V1", amount=.8)
    else:
        detail["denoise"] = .8
    tile = compare(data, limits, task, (.5, .5), (420, 328), (82, 36))
    original = a[36:292, 82:338]
    np.testing.assert_array_equal(tile[..., 3], original[..., 3])
    assert np.any(tile[..., :3] != original[..., :3])


def test_exif_orientation_and_hidden_rgb(data, limits):
    a = pixels(403, 209, 4)
    tile = compare(data, limits, make_task(data, a, orientation=6), (0, 1), (209, 403), (0, 147))
    np.testing.assert_array_equal(tile, np.rot90(a, -1)[147:])


def test_native_grid_includes_super_resolution(data, limits):
    task = make_task(data, pixels(157, 135))
    task["job"]["request"]["recipe"]["detail"]["superResolution"].update(enabled=True, modelId="fsrcnn-x2-v1")
    compare(data, limits, task, (1, .5), (314, 270), (58, 7))


def rejected(task, data, limits, monkeypatch):
    monkeypatch.setattr(Storage, "verify_input", lambda *a: pytest.fail("invalid request read input"))
    with pytest.raises(WorkerError, match="^INVALID_DETAIL_REGION$") as error:
        rendering.execute_task(task, data, limits)
    assert not error.value.retryable and not (data / "tmp").exists()


@pytest.mark.parametrize("region", [None, False, [], "point", {}, {"x": 0}, {"y": 1}, {"x": 0, "y": 1, "width": 1}])
def test_invalid_region_shape(data, limits, monkeypatch, region):
    task = draft(make_task(data))
    task["job"]["request"]["detailRegion"] = region
    rejected(task, data, limits, monkeypatch)


@pytest.mark.parametrize("axis", ["x", "y"])
@pytest.mark.parametrize("value", [None, True, False, "0.5", [], {}, -.0001, 1.0001, 10**400,
                                   float("nan"), float("inf"), float("-inf")])
def test_invalid_coordinates(data, limits, monkeypatch, axis, value):
    task = draft(make_task(data))
    task["job"]["request"]["detailRegion"][axis] = value
    rejected(task, data, limits, monkeypatch)


@pytest.mark.parametrize("field,value", [
    ("basisRevisionId", None), ("basisRevisionId", " "), ("basisRevisionId", 1),
    ("draftHash", None), ("draftHash", ""), ("draftHash", False), ("draftHash", "a"*129),
    ("previewQuality", None), ("previewQuality", "FAST"), ("previewQuality", "exact"),
    ("maxEdge", None), ("maxEdge", 255), ("maxEdge", 257), ("maxEdge", 256.0), ("maxEdge", "256"),
])
def test_detail_requires_explicit_draft_exact_and_size(data, limits, monkeypatch, field, value):
    task = draft(make_task(data))
    request = task["job"]["request"]
    if value is None:
        del request[field]
    else:
        request[field] = value
    rejected(task, data, limits, monkeypatch)


@pytest.mark.parametrize("kind", ["EXPORT", "INGEST", "ANALYZE"])
def test_other_job_types_rejected_before_dispatch(data, limits, monkeypatch, kind):
    task = make_task(data, kind=kind)
    task["job"]["request"].update(detailRegion=dict(x=0, y=1), maxEdge=256, previewQuality="EXACT",
                                  basisRevisionId=task["job"]["revisionId"], draftHash="draft")
    rejected(task, data, limits, monkeypatch)


@pytest.mark.parametrize("quality", ["FAST", "EXACT"])
@pytest.mark.parametrize("channels,mime", [(3, "image/jpeg"), (4, "image/png")])
def test_ordinary_draft_still_scales_with_original_codec(data, limits, quality, channels, mime):
    task = draft(make_task(data, pixels(512, 320, channels)))
    del task["job"]["request"]["detailRegion"]
    task["job"]["request"]["previewQuality"] = quality
    result = rendering.execute_task(task, data, limits)
    out, = result["outputs"]
    assert (out["mime"], out["width"], out["height"]) == (mime, 256, 160)
    assert "detailRegion" not in result["metrics"]
    assert result["metrics"]["effectivePreviewQuality"] == quality


def test_nested_metrics_survive_child_json_protocol(data, limits):
    task = draft(make_task(data, pixels(313, 141, 4)), 1, 0)
    settings = Settings(data, "http://127.0.0.1:1", "", "r68-test", limits)
    child = ChildProcess(task, settings, time.monotonic() + 25)
    try:
        child.process.wait(timeout=25)
        child.reader.join(timeout=2)
        events = child.drain()
        assert child.process.returncode == 0 and child.failure is None
        result, = [e for e in events if e["event"] == "result"]
        assert result["metrics"]["detailRegion"] == dict(left=57, top=0, width=256, height=141,
                                                         fullWidth=313, fullHeight=141)
    finally:
        child.close()
