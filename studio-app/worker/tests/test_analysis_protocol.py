"""ANALYZE uses the same live child/lease/HTTP lifecycle, on ephemeral ports."""
import time

import pytest

from conftest import make_task
from test_analysis import assert_schema
from test_protocol import SlowChild, server, settings
from studio_worker.client import APIError
from studio_worker.config import Limits
from studio_worker.process import ChildProcess
from studio_worker.storage import file_hash
from studio_worker.supervisor import Supervisor


def test_real_analyze_registration_child_completion_empty_outputs(data, monkeypatch):
    monkeypatch.setattr("studio_worker.supervisor.face_detection_available", lambda: False)
    monkeypatch.setattr("studio_worker.supervisor.segmentation_available", lambda: False)
    monkeypatch.setenv("STUDIO_WORKER_TOKEN", "test-secret")
    task = make_task(data, kind="ANALYZE")
    path = data / task["input"]["storageKey"]
    before = (path.read_bytes(), path.stat().st_mtime_ns)
    with server([task]) as (state, url):
        def spawn(task, config, expires):
            child = ChildProcess(task, config, expires)
            state.children.append(child)
            return child
        worker = Supervisor(settings(data, url), child_factory=spawn)
        worker.run(max_jobs=1)
        registration = next(b for p, b, _ in state.calls if p.endswith("/register"))
        assert registration["capabilities"] == ["INGEST", "PREVIEW", "EXPORT", "ANALYZE", "FACE_PROTECTION", "SKIN_RANGE", "SHARED_FACE_PROTECTION", "PARAMETRIC_RESHAPE", "ADVANCED_COLOR", "IMAGE_BACKGROUND", "COLOR_DENOISE_V1", "CLARITY_PROTECTED_V1", "SUPER_RESOLUTION", "OBJECT_REFINE", "OBJECT_REFINE_HINTS", "OBJECT_REFINE_FINE_HINTS"]
        assert len(state.complete_bodies) == 1
        body = state.complete_bodies[0]
        assert body["attemptId"] == task["attemptId"] and body["leaseToken"] == task["leaseToken"]
        assert body["outputs"] == []
        assert set(body["metrics"]) == {"analysis", "analysisMs", "decoderVersion", "peakRssBytes"}
        assert body["metrics"]["peakRssBytes"] > 0
        assert_schema(body["metrics"]["analysis"])
        assert body["metrics"]["analysis"]["sourceSha256"] == file_hash(path)
        assert state.heartbeats >= 2 and all(c.process.poll() is not None for c in state.children)
        assert worker.active is None
    assert before == (path.read_bytes(), path.stat().st_mtime_ns)
    assert not (data / "tmp").exists()


@pytest.mark.parametrize("behavior", ["lost-complete", "complete-cancel"])
def test_analyze_completion_retry_and_cancellation_race(data, behavior):
    with server([make_task(data, kind="ANALYZE")]) as (state, url):
        state.behavior = behavior
        Supervisor(settings(data, url)).run(max_jobs=1)
        if behavior == "lost-complete":
            assert len(state.complete_bodies) == 2
            assert state.complete_bodies[0] == state.complete_bodies[1]
        else:
            assert state.cancelled_after_exit
            assert sum(p.endswith("/cancelled") for p, _, _ in state.calls) == 1
        assert all(body["outputs"] == [] for body in state.complete_bodies)


@pytest.mark.parametrize("behavior", ["cancel", "stale", "auth", "disconnect"])
def test_analyze_lifecycle_stops_before_any_analysis_submission(data, behavior):
    with server([make_task(data, kind="ANALYZE")]) as (state, url):
        state.behavior = behavior
        worker = Supervisor(settings(data, url), child_factory=state.child)
        worker.register()
        task = worker.client.post("/jobs/claim", {"workerId": worker.settings.worker_id})
        try:
            if behavior in {"auth", "disconnect"}:
                with pytest.raises(APIError):
                    worker.handle(task)
            else:
                worker.handle(task)
        finally:
            worker.client.close()
        assert state.children and all(c.process.poll() is not None for c in state.children)
        assert not state.complete_bodies and not any(p.endswith("/fail") for p, _, _ in state.calls)
        assert not (data / "tmp").exists()
        if behavior == "cancel":
            assert state.cancelled_after_exit
        else:
            assert not any(p.endswith("/cancelled") for p, _, _ in state.calls)


def test_analyze_local_deadline_and_timeout(data):
    task = make_task(data, kind="ANALYZE")
    child = SlowChild(task, settings(data, "http://127.0.0.1:1"), time.monotonic() + .5)
    try:
        child.process.wait(timeout=4)
        assert child.failure == "LEASE_EXPIRED"
    finally:
        child.close()
    with server([task]) as (state, url):
        worker = Supervisor(settings(data, url, limits=Limits(max_seconds=1)), child_factory=state.child)
        worker.run(max_jobs=1)
        failures = [b for p, b, _ in state.calls if p.endswith("/fail")]
        assert failures[0]["errorCode"] == "JOB_TIMEOUT"
        assert not state.complete_bodies and state.children[0].process.poll() is not None


@pytest.mark.parametrize("invalid,code", [("request", "INVALID_ANALYSIS_REQUEST"),
    ("photo", "INVALID_ANALYSIS_PHOTO"), ("hash", "INPUT_INTEGRITY_FAILED"),
    ("memory", "MEMORY_BUDGET_EXCEEDED")])
def test_analyze_real_child_rejections_are_safe_failures(data, invalid, code):
    task = make_task(data, kind="ANALYZE")
    limits = Limits()
    if invalid == "request":
        task["job"]["request"]["recipe"] = {"private": "must-not-escape"}
    elif invalid == "photo":
        task["job"]["photoId"] = None
    elif invalid == "hash":
        task["input"]["sha256"] = "0" * 64
    else:
        limits = Limits(memory_bytes=128*1024**2)
    with server([task]) as (state, url):
        Supervisor(settings(data, url, limits=limits)).run(max_jobs=1)
        failures = [b for p, b, _ in state.calls if p.endswith("/fail")]
        assert len(failures) == 1 and failures[0]["errorCode"] == code
        assert failures[0]["retryable"] is False
        assert set(failures[0]) == {"attemptId", "leaseToken", "errorCode", "retryable", "metrics"}
        assert not state.complete_bodies and not (data / "tmp").exists()
