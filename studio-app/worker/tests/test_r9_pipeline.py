"""R9 decode/render/encode and real HTTP/lease/subprocess lifecycle coverage."""
from copy import deepcopy
import uuid

import numpy as np
from PIL import Image
import pytest

from conftest import make_task, output_image
from r9_oracle import (protected, radial, layer, exposure, retouch, background, framing,
                       core_image, mask_image)
from test_r9_pixels import source, KINDS
from test_protocol import server, settings
from studio_worker.errors import WorkerError
from studio_worker.imaging import SRGB_PROFILE, decode_image, resized
from studio_worker.process import ChildProcess
from studio_worker.rendering import execute_task
from studio_worker.storage import file_hash, Storage
from studio_worker.supervisor import Supervisor
import studio_worker.rendering as rendering


def fresh(task):
    result = deepcopy(task)
    result["attemptId"] = str(uuid.uuid4())
    result["outputPrefix"] = f"tmp/{result['job']['id']}/{result['attemptId']}/"
    return result


def install_metadata(task, data):
    path = data/task["input"]["storageKey"]
    with Image.open(path) as image:
        image.load()
        exif = image.getexif()
        exif[270], exif[315] = "R9 private description", "R9 private artist"
        image.save(path, format="PNG", icc_profile=SRGB_PROFILE, exif=exif)
    task["input"].update(sha256=file_hash(path), size=path.stat().st_size)
    task["job"]["request"]["recipe"]["source"]["originalSha256"] = task["input"]["sha256"]
    return path


@pytest.mark.parametrize("orientation", range(1, 9))
@pytest.mark.parametrize("fmt", ["PNG", "JPEG"])
def test_export_orientation_icc_exif_source_immutability_and_core(data, limits, orientation, fmt):
    a = source(101, 83)
    task = make_task(data, a, orientation=orientation, fmt=fmt)
    path = install_metadata(task, data)
    original = path.read_bytes(), path.stat().st_mtime_ns
    task["job"]["request"]["recipe"]["localAdjustments"] = [layer()]
    normalized = np.array(decode_image(path, limits).image)
    result = execute_task(task, data, limits)
    artifact = result["outputs"][0]
    out_path = data/artifact["tempKey"]
    with Image.open(out_path) as image:
        assert image.info["icc_profile"] == SRGB_PROFILE
        assert not image.getexif() and "exif" not in image.info
        assert image.mode == ("RGBA" if fmt == "PNG" else "RGB")
        assert image.size == (normalized.shape[1], normalized.shape[0])
        actual = np.array(image)
    assert artifact["sha256"] == file_hash(out_path) and artifact["size"] == out_path.stat().st_size
    assert artifact["mime"] == ("image/png" if fmt == "PNG" else "image/jpeg")
    assert result["metrics"]["pipelineVersion"] == "dual-v2"
    assert result["metrics"]["outputBitDepth"] == 8 and result["metrics"]["outputColorSpace"] == "sRGB"
    assert original == (path.read_bytes(), path.stat().st_mtime_ns)
    assert not list(out_path.parent.glob("*.part"))
    if fmt == "PNG":
        h, w = normalized.shape[:2]
        core = core_image(protected(), w, h)
        zero = mask_image(protected(), w, h) == 0
        assert core.any()
        np.testing.assert_array_equal(actual[core], normalized[core])
        np.testing.assert_array_equal(actual[zero], normalized[zero])
        np.testing.assert_array_equal(actual[..., 3], normalized[..., 3])
        np.testing.assert_array_equal(actual[normalized[..., 3] == 0], normalized[normalized[..., 3] == 0])
        assert np.any(actual[..., :3] != normalized[..., :3])


@pytest.mark.parametrize("kind", KINDS)
def test_exact_preview_matches_png_export_for_all_local_kinds(data, limits, kind):
    task = make_task(data, source(97, 79))
    task["job"]["request"]["recipe"]["localAdjustments"] = [layer(kind)]
    export = execute_task(task, data, limits)
    preview = fresh(task)
    preview["job"]["type"] = "PREVIEW"
    preview["job"]["request"].update(maxEdge=1600, previewQuality="EXACT")
    result = execute_task(preview, data, limits)
    np.testing.assert_array_equal(output_image(data, export), output_image(data, result))
    assert (data/export["outputs"][0]["tempKey"]).read_bytes() == (data/result["outputs"][0]["tempKey"]).read_bytes()
    assert result["metrics"]["effectivePreviewQuality"] == "EXACT"


@pytest.mark.parametrize("quality", ["FAST", "EXACT"])
def test_preview_downscale_order_matches_independent_retouch_oracle(data, limits, quality):
    task = make_task(data, source(97, 73), kind="PREVIEW", orientation=6)
    node = layer()
    task["job"]["request"].update(maxEdge=64, previewQuality=quality)
    task["job"]["request"]["recipe"]["localAdjustments"] = [node]
    decoded = decode_image(data/task["input"]["storageKey"], limits)
    working = resized(decoded.image, 64) if quality == "FAST" else decoded.image
    expected = retouch(np.array(working), node)
    expected_image = resized(Image.fromarray(expected), 64)
    result = execute_task(task, data, limits)
    np.testing.assert_allclose(output_image(data, result), np.array(expected_image), atol=1, rtol=0)
    metrics = result["metrics"]
    assert (metrics["workingWidth"], metrics["workingHeight"]) == working.size
    assert (metrics["sourceWidth"], metrics["sourceHeight"]) == decoded.image.size
    assert metrics["effectivePreviewQuality"] == quality


@pytest.mark.parametrize("mode", ["TRANSPARENT", "SOLID"])
def test_mixed_pipeline_order_background_framing_vs_independent_oracle(data, limits, mode):
    a = source(43, 37)
    task = make_task(data, a)
    r = task["job"]["request"]["recipe"]
    first = layer("LOCAL_EXPOSURE", id="first", mask=protected(protection=.6))
    smooth = layer(id="smooth")
    last = layer("LOCAL_EXPOSURE", id="last", exposureEv=-.35,
                 mask=protected(inverted=True, protection=.8))
    r["localAdjustments"] = [first, smooth, last]
    r["background"] = dict(mode=mode, foregroundMaskId="smooth", backgroundBlobId=None)
    if mode == "SOLID":
        r["background"]["color"] = "#123456"
    r["framing"].update(crop=dict(x=.1, y=.1, width=.8, height=.8), rotateQuarterTurns=1, flipX=True, flipY=True)
    expected = exposure(a, first)
    expected = retouch(expected, smooth)
    expected = exposure(expected, last)
    expected = background(expected, smooth["mask"], mode)
    expected = framing(expected, r["framing"])
    actual = output_image(data, execute_task(task, data, limits))
    np.testing.assert_allclose(actual, expected, atol=1, rtol=0)


@pytest.mark.parametrize("quality", ["FAST", "EXACT"])
def test_zero_protection_full_pipeline_legacy_equivalence(data, limits, quality):
    from test_r7_preview import mixed
    task = mixed(make_task(data, source(111, 93), kind="PREVIEW"))
    task["job"]["request"].update(maxEdge=64, previewQuality=quality)
    layers = [layer(kind, id=f"node-{i}", mask=protected(protection=0)) for i, kind in enumerate(KINDS)]
    task["job"]["request"]["recipe"]["localAdjustments"] = layers
    task["job"]["request"]["recipe"]["background"]["foregroundMaskId"] = "node-0"
    old = fresh(task)
    for node in old["job"]["request"]["recipe"]["localAdjustments"]:
        node["mask"] = radial(node["mask"])
    a, b = execute_task(task, data, limits), execute_task(old, data, limits)
    assert (data/a["outputs"][0]["tempKey"]).read_bytes() == (data/b["outputs"][0]["tempKey"]).read_bytes()


@pytest.mark.parametrize("kind", ["PREVIEW", "EXPORT"])
def test_invalid_disabled_protected_mask_rejected_before_io(data, limits, monkeypatch, kind):
    task = make_task(data, kind=kind)
    node = layer(enabled=False)
    node["mask"]["features"][2].update(angle=float("nan"), enabled=False)
    task["job"]["request"]["recipe"]["localAdjustments"] = [node]
    monkeypatch.setattr(Storage, "verify_input", lambda *args: pytest.fail("invalid mask reached input I/O"))
    monkeypatch.setattr(rendering, "decode_image", lambda *args: pytest.fail("invalid mask reached decode"))
    with pytest.raises(WorkerError):
        execute_task(task, data, limits)
    assert not (data/"tmp").exists()


@pytest.mark.parametrize("kind", ["PREVIEW", "EXPORT"])
def test_real_child_claim_render_complete_with_face_model_unavailable(data, limits, monkeypatch, kind):
    monkeypatch.setattr("studio_worker.supervisor.face_detection_available", lambda: False)
    task = make_task(data, source(91, 73), kind=kind)
    task["job"]["request"]["recipe"]["localAdjustments"] = [layer()]
    expected = output_image(data, execute_task(fresh(task), data, limits))
    source_path = data/task["input"]["storageKey"]
    before = source_path.read_bytes(), source_path.stat().st_mtime_ns
    with server([task]) as (state, url):
        def spawn(task, config, expires):
            child = ChildProcess(task, config, expires)
            state.children.append(child)
            return child
        worker = Supervisor(settings(data, url), child_factory=spawn)
        worker.run(max_jobs=1)
        registered = next(body for route, body, _ in state.calls if route.endswith("/register"))
        assert "FACE_PROTECTION" in registered["capabilities"] and "FACE_DETECT" not in registered["capabilities"]
        assert {"PNG", "JPEG"} <= set(registered["decoders"])
        assert state.heartbeats >= 2 and len(state.complete_bodies) == 1
        completed = state.complete_bodies[0]
        assert completed["attemptId"] == task["attemptId"] and completed["leaseToken"] == task["leaseToken"]
        assert completed["metrics"]["peakRssBytes"] > 0
        np.testing.assert_array_equal(output_image(data, completed), expected)
        assert worker.active is None and all(c.process.poll() is not None for c in state.children)
    assert before == (source_path.read_bytes(), source_path.stat().st_mtime_ns)


@pytest.mark.parametrize("kind", ["PREVIEW", "EXPORT"])
@pytest.mark.parametrize("behavior", ["lost-complete", "complete-cancel"])
def test_real_protected_task_completion_retry_and_cancel_race(data, kind, behavior):
    task = make_task(data, source(57, 43), kind=kind)
    task["job"]["request"]["recipe"]["localAdjustments"] = [layer()]
    with server([task]) as (state, url):
        state.behavior = behavior
        worker = Supervisor(settings(data, url))
        worker.run(max_jobs=1)
        assert worker.active is None
        if behavior == "lost-complete":
            assert len(state.complete_bodies) == 2 and state.complete_bodies[0] == state.complete_bodies[1]
        else:
            assert any(route.endswith("/cancelled") for route, _, _ in state.calls)
        assert not any(route.endswith("/fail") for route, _, _ in state.calls)
