"""R15 local GrabCut object refinement: rough lasso in, object edge out."""
import json
import os
from pathlib import Path
import subprocess
import sys
from types import SimpleNamespace
from unittest.mock import Mock

import numpy as np
import cv2
import pytest

from conftest import make_task
from studio_worker import object_refine
from studio_worker.config import Limits
from studio_worker.errors import WorkerError
from studio_worker.object_refine import (
    VERSION, available, execute_object_refine, refine_polygon, validate_request,
)
from studio_worker.process import child_environment
from studio_worker.rendering import execute_task
from studio_worker.storage import Storage, file_hash

ROUGH = [[.1, .1], [.9, .1], [.9, .9], [.1, .9]]


@pytest.fixture(autouse=True)
def isolate_available_cache():
    # Capability results must not leak into or out of monkeypatched tests.
    available.cache_clear()
    try:
        yield
    finally:
        available.cache_clear()


@pytest.mark.parametrize("opencv", [None, SimpleNamespace()],
                         ids=["opencv-missing", "grabcut-missing"])
def test_available_unavailable(monkeypatch, opencv):
    monkeypatch.setattr(object_refine, "cv2", opencv)
    assert available() is False
    assert available() is False


def test_available_caches_successful_real_grabcut_probe(monkeypatch):
    grabcut = Mock(wraps=cv2.grabCut)
    monkeypatch.setattr(cv2, "grabCut", grabcut)

    assert available() is True
    assert available() is True
    grabcut.assert_called_once()

    available.cache_clear()
    assert available() is True
    assert available() is True
    assert grabcut.call_count == 2


@pytest.mark.parametrize("error_type", [cv2.error, RuntimeError],
                         ids=["opencv-error", "runtime-error"])
def test_available_caches_failed_grabcut_probe(monkeypatch, error_type):
    grabcut = Mock(wraps=cv2.grabCut, side_effect=error_type("GrabCut unavailable"))
    monkeypatch.setattr(cv2, "grabCut", grabcut)

    assert available() is False
    grabcut.assert_called_once()

    # A repaired backend is not probed again until the cached failure is cleared.
    grabcut.side_effect = None
    assert available() is False
    grabcut.assert_called_once()

    available.cache_clear()
    assert available() is True
    assert available() is True
    assert grabcut.call_count == 2


def circle_image(size=300, radius=80):
    image = np.full((size, size, 3), 245, np.uint8)
    cv2.circle(image, (size // 2, size // 2), radius, (40, 60, 220), -1)
    return image


def test_available_and_request_validation():
    assert available() is True
    assert validate_request({"analysisVersion": VERSION, "points": ROUGH}) == [(.1, .1), (.9, .1), (.9, .9), (.1, .9)]
    for bad in (
        {"analysisVersion": VERSION, "points": ROUGH[:2]},
        {"analysisVersion": VERSION, "points": [[0, 0], [1, 1], [2, 0]]},
        {"analysisVersion": VERSION, "points": [[0, 0], [float("nan"), 1], [1, 0]]},
        {"analysisVersion": VERSION, "points": ROUGH, "extra": 1},
        {"analysisVersion": "cpu-cull-v1", "points": ROUGH},
    ):
        with pytest.raises(WorkerError):
            validate_request(bad)


def test_refine_snaps_rough_box_to_circle_edge():
    points, area = refine_polygon(circle_image(), ROUGH)
    assert 3 <= len(points) <= 256
    assert all(0 <= x <= 1 and 0 <= y <= 1 for x, y in points)
    assert .18 < area < .26  # pi * 80^2 / 300^2 = .223
    xs, ys = [p[0] for p in points], [p[1] for p in points]
    assert .18 < min(xs) < .3 and .7 < max(xs) < .82
    assert .18 < min(ys) < .3 and .7 < max(ys) < .82


def test_tightly_circled_small_disk_keeps_its_edge():
    image = circle_image(1000, 20)
    points, ratio = refine_polygon(image, [[.475,.475],[.525,.475],[.525,.525],[.475,.525]])
    assert .001 < ratio < .0015
    assert len(points) >= 8


def test_tiny_fragment_in_a_loose_selection_is_rejected():
    image = circle_image(1000, 20)
    with pytest.raises(WorkerError) as exc:
        refine_polygon(image, [[.45,.45],[.55,.45],[.55,.55],[.45,.55]])
    assert exc.value.code == "OBJECT_NOT_FOUND"


def test_flat_region_is_not_reported_as_a_fake_object():
    with pytest.raises(WorkerError) as error:
        refine_polygon(np.full((300, 300, 3), 245, np.uint8), ROUGH)
    assert error.value.code == "OBJECT_NOT_FOUND"


def assert_object_selection(result, task):
    assert result["outputs"] == []
    selection = result["metrics"]["objectSelection"]
    assert selection["version"] == VERSION
    assert selection["sourceSha256"] == task["input"]["sha256"]
    assert selection["width"] == 240 and selection["height"] == 240
    assert selection["inputPointCount"] == 4
    assert selection["iterations"] == 5
    assert .15 < selection["areaRatio"] < .32
    assert 3 <= len(selection["points"]) <= 256
    assert all(0 <= x <= 1 and 0 <= y <= 1 for x, y in selection["points"])


@pytest.mark.parametrize("execute", [execute_object_refine, execute_task],
                         ids=["direct", "dispatch"])
def test_full_task_returns_metrics_only_and_keeps_source_bytes(data, execute):
    task = make_task(data, circle_image(240, 70), kind="ANALYZE")
    task["job"]["request"] = {"analysisVersion": VERSION, "points": ROUGH}
    path = data / task["input"]["storageKey"]
    before = (path.read_bytes(), path.stat().st_mtime_ns)
    root = Storage(data) if execute is execute_object_refine else data
    result = execute(task, root, Limits(), lambda stage, value: None)
    assert_object_selection(result, task)
    assert before == (path.read_bytes(), path.stat().st_mtime_ns)
    assert file_hash(path) == task["input"]["sha256"]
    assert not (data / "tmp").exists()


def test_real_child_protocol_refines_object_and_keeps_source_bytes(data):
    task = make_task(data, circle_image(240, 70), kind="ANALYZE")
    task["job"]["request"] = {"analysisVersion": VERSION, "points": ROUGH}
    path = data / task["input"]["storageKey"]
    before = (path.read_bytes(), path.stat().st_mtime_ns)
    # Match ChildProcess's payload: attempt credentials stay in the parent.
    payload = {"task": {key: task[key] for key in ("job", "input", "outputPrefix")},
               "dataDir": str(data), "limits": Limits().to_dict()}
    child = subprocess.run(
        [sys.executable, "-B", "-m", "studio_worker.child"],
        cwd=Path(__file__).resolve().parent.parent, env=child_environment(False),
        input=json.dumps(payload, allow_nan=False) + "\n",
        capture_output=True, text=True, encoding="utf-8", timeout=30,
        creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
    )
    assert child.returncode == 0, child.stderr
    events = [json.loads(line) for line in child.stdout.splitlines()]
    assert events, child.stderr
    assert not any(event["event"] == "error" for event in events), events
    assert events[-1]["event"] == "result", events
    progress = events[:-1]
    assert progress and all(event["event"] == "progress" for event in progress), events
    stages = [event["stage"] for event in progress]
    assert stages[0] == "VERIFY_INPUT"
    assert "OBJECT_REFINE" in stages
    assert stages[-2:] == ["VERIFY_SOURCE", "OBJECT_REFINE_READY"]
    values = [event["progress"] for event in progress]
    assert all(0 <= value <= 1 for value in values)
    assert values == sorted(values)
    assert values[0] == 0 and values[-1] == pytest.approx(.98)
    assert_object_selection(events[-1], task)
    assert before == (path.read_bytes(), path.stat().st_mtime_ns)
    assert file_hash(path) == task["input"]["sha256"]
    assert not (data / "tmp").exists()
