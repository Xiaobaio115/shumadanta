"""R8 optional registration and the existing real subprocess/lease lifecycle."""
import sys

import numpy as np
import pytest

from test_face import assert_schema, face_task, native_runtime
from test_protocol import server, settings
from studio_worker import face
from studio_worker.client import APIError
from studio_worker.process import ChildProcess
from studio_worker.supervisor import Supervisor


class SingleThreadChild(ChildProcess):
    def command(self):
        return [sys.executable, "-c", "import os; "
                "assert os.environ['OMP_NUM_THREADS'] == '1'; "
                "assert os.environ['OPENBLAS_NUM_THREADS'] == '1'; "
                "assert 'STUDIO_WORKER_TOKEN' not in os.environ; "
                "from studio_worker.child import main; main()"]


class MissingModelChild(ChildProcess):
    def command(self):
        return [sys.executable, "-c", "from pathlib import Path; from studio_worker import face; "
                "face.MODEL_PATH = Path('tests/.missing-r8-yunet.onnx'); "
                "assert not face.MODEL_PATH.exists(); from studio_worker.child import main; main()"]


@pytest.mark.parametrize("available", [True, False])
def test_registration_only_adds_face_after_successful_probe(data, monkeypatch, available):
    calls = []
    def probe():
        calls.append(True)
        return available
    monkeypatch.setattr("studio_worker.supervisor.face_detection_available", probe)
    monkeypatch.setattr("studio_worker.supervisor.landmarks_available", lambda: False)
    monkeypatch.setattr("studio_worker.supervisor.segmentation_available", lambda: False)
    with server() as (state, url):
        worker = Supervisor(settings(data, url))
        try:
            worker.register()
        finally:
            worker.client.close()
        registration = next(body for path, body, _ in state.calls if path.endswith("/register"))
        assert registration["capabilities"] == ["INGEST", "PREVIEW", "EXPORT", "ANALYZE", "FACE_PROTECTION", "SKIN_RANGE", "SHARED_FACE_PROTECTION", "PARAMETRIC_RESHAPE", "ADVANCED_COLOR", "IMAGE_BACKGROUND", "COLOR_DENOISE_V1", "CLARITY_PROTECTED_V1", "SUPER_RESOLUTION", "OBJECT_REFINE", "OBJECT_REFINE_HINTS", "OBJECT_REFINE_FINE_HINTS"] + (["FACE_DETECT"] if available else [])
        assert "PNG" in registration["decoders"] and "JPEG" in registration["decoders"]
    assert calls == [True]


def test_failed_real_model_probe_keeps_base_registration(data, tmp_path, monkeypatch, native_runtime):
    monkeypatch.setattr(face, "MODEL_PATH", tmp_path / "missing.onnx")
    monkeypatch.setattr("studio_worker.supervisor.segmentation_available", lambda: False)
    with server() as (state, url):
        worker = Supervisor(settings(data, url))
        try:
            worker.register()
        finally:
            worker.client.close()
        registration = next(body for path, body, _ in state.calls if path.endswith("/register"))
        assert registration["capabilities"] == ["INGEST", "PREVIEW", "EXPORT", "ANALYZE", "FACE_PROTECTION", "SKIN_RANGE", "SHARED_FACE_PROTECTION", "PARAMETRIC_RESHAPE", "ADVANCED_COLOR", "IMAGE_BACKGROUND", "COLOR_DENOISE_V1", "CLARITY_PROTECTED_V1", "SUPER_RESOLUTION", "OBJECT_REFINE", "OBJECT_REFINE_HINTS", "OBJECT_REFINE_FINE_HINTS"]


def test_real_face_child_registers_runs_single_thread_and_completes_without_outputs(data, native_runtime):
    task = face_task(data, np.zeros((96, 96, 3), dtype=np.uint8))
    path = data / task["input"]["storageKey"]
    before = (path.read_bytes(), path.stat().st_mtime_ns)
    with server([task]) as (state, url):
        def spawn(task, config, expires):
            child = SingleThreadChild(task, config, expires)
            state.children.append(child)
            return child
        worker = Supervisor(settings(data, url), child_factory=spawn)
        worker.run(max_jobs=1)
        registration = next(body for route, body, _ in state.calls if route.endswith("/register"))
        assert "FACE_DETECT" in registration["capabilities"] and "ANALYZE" in registration["capabilities"]
        assert len(state.complete_bodies) == 1
        completed = state.complete_bodies[0]
        assert completed["attemptId"] == task["attemptId"] and completed["leaseToken"] == task["leaseToken"]
        detection = assert_schema(completed)
        assert detection["sourceSha256"] == task["input"]["sha256"]
        assert detection["faces"] == [] and completed["metrics"]["peakRssBytes"] > 0
        assert state.heartbeats >= 2 and all(child.process.poll() is not None for child in state.children)
        assert worker.active is None
    assert before == (path.read_bytes(), path.stat().st_mtime_ns)
    assert not (data / "tmp").exists()


@pytest.mark.parametrize("behavior", ["lost-complete", "complete-cancel"])
def test_face_completion_retry_and_cancel_race_preserve_existing_semantics(data, native_runtime, behavior):
    task = face_task(data, np.zeros((32, 32, 3), dtype=np.uint8))
    with server([task]) as (state, url):
        state.behavior = behavior
        Supervisor(settings(data, url)).run(max_jobs=1)
        if behavior == "lost-complete":
            assert len(state.complete_bodies) == 2 and state.complete_bodies[0] == state.complete_bodies[1]
        else:
            assert state.cancelled_after_exit
            assert sum(route.endswith("/cancelled") for route, _, _ in state.calls) == 1
        for result in state.complete_bodies:
            assert_schema(result)
    assert not (data / "tmp").exists()


@pytest.mark.parametrize("behavior", ["cancel", "stale", "auth", "disconnect"])
def test_face_cancel_and_lease_loss_kill_child_before_result_submission(data, monkeypatch, behavior):
    monkeypatch.setattr("studio_worker.supervisor.face_detection_available", lambda: True)
    with server([face_task(data)]) as (state, url):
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
        assert state.children and all(child.process.poll() is not None for child in state.children)
        assert not state.complete_bodies and not any(route.endswith("/fail") for route, _, _ in state.calls)
        assert state.cancelled_after_exit is (behavior == "cancel")
    assert not (data / "tmp").exists()


def test_model_removed_after_registration_fails_with_bounded_code_no_empty_success(data, native_runtime):
    with server([face_task(data)]) as (state, url):
        Supervisor(settings(data, url), child_factory=MissingModelChild).run(max_jobs=1)
        failures = [body for route, body, _ in state.calls if route.endswith("/fail")]
        assert len(failures) == 1
        assert failures[0]["errorCode"] == "FACE_MODEL_MISSING" and failures[0]["retryable"] is False
        assert not state.complete_bodies
    assert not (data / "tmp").exists()

@pytest.mark.parametrize("available", [True, False])
def test_registration_only_adds_subject_segment_after_successful_probe(data, monkeypatch, available):
    calls = []
    def probe():
        calls.append(True)
        return available
    monkeypatch.setattr("studio_worker.supervisor.face_detection_available", lambda: False)
    monkeypatch.setattr("studio_worker.supervisor.landmarks_available", lambda: False)
    monkeypatch.setattr("studio_worker.supervisor.segmentation_available", probe)
    with server() as (state, url):
        worker = Supervisor(settings(data, url))
        try:
            worker.register()
        finally:
            worker.client.close()
        registration = next(body for path, body, _ in state.calls if path.endswith("/register"))
        assert registration["capabilities"] == ["INGEST", "PREVIEW", "EXPORT", "ANALYZE", "FACE_PROTECTION", "SKIN_RANGE", "SHARED_FACE_PROTECTION", "PARAMETRIC_RESHAPE", "ADVANCED_COLOR", "IMAGE_BACKGROUND", "COLOR_DENOISE_V1", "CLARITY_PROTECTED_V1", "SUPER_RESOLUTION", "OBJECT_REFINE", "OBJECT_REFINE_HINTS", "OBJECT_REFINE_FINE_HINTS"] + (["SUBJECT_SEGMENT", "MASK_REFINE", "MASK_TRANSFORM", "MASK_AFFINE", "MASK_FINE_REFINE"] if available else [])
    assert calls == [True]
