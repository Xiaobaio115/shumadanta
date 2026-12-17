"""R46 explicit marks: bounded work grids, strict failures and final polygon cores."""
from copy import deepcopy
import json
import hashlib
import os
from pathlib import Path
import subprocess
import sys
from types import SimpleNamespace
from unittest.mock import Mock

import cv2
import numpy as np
from PIL import Image
import pytest

from conftest import make_task
from studio_worker import object_refine as obj
from studio_worker.config import Limits
from studio_worker.errors import WorkerError
from studio_worker.polygon import PolygonMask
from studio_worker.process import child_environment
from studio_worker.rendering import execute_task
from studio_worker.storage import Storage, file_hash
from studio_worker.supervisor import Supervisor

ROUGH = [[.08, .08], [.92, .08], [.92, .92], [.08, .92]]


def hint(kind="foreground", x=.5, y=.3, radius=.02):
    return {"kind": kind, "x": x, "y": y, "radius": radius}


def request(hints=None, points=None):
    return {"analysisVersion": obj.VERSION_V3, "points": points or deepcopy(ROUGH),
            "hints": [hint()] if hints is None else hints}


def ring_image(size=240, mode="RGB"):
    pixels = np.full((size, size, 3), 236, np.uint8)
    body = np.zeros((size, size), np.uint8)
    cv2.circle(body, (size//2, size//2), size//3, 255, -1)
    cv2.circle(body, (size//2, size//2), size//8, 0, -1)
    pixels[body != 0] = (35, 76, 181)
    return np.dstack([pixels, body]) if mode == "RGBA" else pixels


def selected(result, size):
    width, height = size
    return PolygonMask({"inverted": False, "feather": 0, "points": result[0],
                        "holes": result[2]}, width, height).weights(width, height, 0, height) >= .5


def assert_error(code, operation):
    with pytest.raises(WorkerError) as error:
        operation()
    assert error.value.code == code


@pytest.fixture(autouse=True)
def deterministic_opencv():
    threads = cv2.getNumThreads()
    cv2.setNumThreads(1)
    cv2.setRNGSeed(0)
    yield
    cv2.setNumThreads(threads)


@pytest.mark.parametrize("marks", [None, [], {}, "mark", [hint()]*33, [None],
    [dict(hint(), extra=1)], [{"kind": "foreground", "x": .5, "y": .3}],
    [hint(kind="auto")], [hint(kind=[])], [hint(x=True)], [hint(y=False)],
    [hint(radius=True)], [hint(x=".5")], [hint(x=float("nan"))],
    [hint(y=float("inf"))], [hint(radius=float("-inf"))], [hint(x=-.01)],
    [hint(y=1.01)], [hint(radius=.00099)], [hint(radius=.05001)],
    [hint(x=10**400)]])
def test_hint_values_are_strict(marks):
    body = request()
    body["hints"] = marks
    assert_error("INVALID_OBJECT_HINTS", lambda: obj.validate_request(body))


def test_missing_hints_and_unknown_request_fields():
    body = request()
    del body["hints"]
    assert_error("INVALID_OBJECT_HINTS", lambda: obj.validate_request(body))
    assert_error("INVALID_OBJECT_REQUEST", lambda: obj.validate_request(dict(request(), auto=True)))
    for version in (obj.VERSION, obj.VERSION_V2):
        assert_error("INVALID_OBJECT_REQUEST", lambda: obj.validate_request(dict(request(), analysisVersion=version)))
    for radius in (.001, .05):
        assert obj.validate_request(request([hint(x=0, y=1, radius=radius)]*32)) == list(map(tuple, ROUGH))


def test_v3_retains_strict_lasso_topology():
    crossing = [[.1, .1], [.9, .8], [.1, .9], [.7, .1]]
    assert_error("INVALID_OBJECT_SELECTION", lambda: obj.validate_request(request(points=crossing)))


@pytest.mark.parametrize("marks", [
    [hint(), hint("background", .5, .3)],
    [hint(), hint("background", .53, .3)],
    [hint(x=.05)],
    [hint(x=.09, radius=.05)],
    [hint(x=31.5/63, y=31.5/63, radius=.001)],
])
def test_invalid_raster_hints_precede_segmentation(monkeypatch, marks):
    grabcut = Mock(side_effect=AssertionError("invalid hints reached GrabCut"))
    monkeypatch.setattr(cv2, "grabCut", grabcut)
    with Image.fromarray(ring_image(64)) as image:
        assert_error("INVALID_OBJECT_HINTS", lambda: obj._refine_photo(image, ROUGH, hints=marks))
    grabcut.assert_not_called()


def test_mapped_circle_uses_original_short_side_and_both_scales():
    source = (1300, 900)
    box = (70, 80, 270, 180)
    work = (100, 20)
    mark = hint(x=170/1299, y=130/899, radius=.01)
    labels, cores = obj._hint_grid([mark], source, box, work, [[0,0],[1,0],[1,1],[0,1]])
    yy, xx = np.mgrid[:20, :100]
    distance = (70+xx*199/99-170)**2 + (80+yy*99/19-130)**2
    np.testing.assert_array_equal(labels == 1, distance <= 9**2)
    assert np.any(cores == 1)
    rows, columns = np.where(labels == 1)
    assert np.ptp(columns) > np.ptp(rows)*2


@pytest.mark.parametrize("x", [400, 90])
def test_background_must_fit_actual_crop_even_when_center_is_inside(x):
    # x=400 is outside; x=90 has an in-crop center but crosses its left edge.
    mark = hint("background", x/1299, 130/899, .03)
    assert_error("INVALID_OBJECT_HINTS", lambda: obj._hint_grid(
        [mark], (1300,900), (70,80,270,180), (100,50), ROUGH))


def test_source_boundary_clipping_is_valid_and_core_is_not_empty():
    labels, cores = obj._hint_grid([hint("background", 0, 0, .02)],
                                  (100,100), (0,0,100,100), (100,100), ROUGH)
    assert labels[0,0] == 2 and np.any(cores == 2)


@pytest.mark.parametrize("background_only", [False, True])
def test_only_explicit_marks_become_definite_foreground(monkeypatch, background_only):
    marks = [hint("background", .5, .5)]
    if not background_only:
        marks.append(hint())
    original = cv2.grabCut
    seen = []
    def inspect(image, mask, *args):
        labels, _ = obj._hint_grid(marks, (240,240), (0,0,240,240), (240,240), ROUGH)
        support = np.zeros((240,240), np.uint8)
        cv2.fillPoly(support, [np.rint(np.array(ROUGH)*239).astype(np.int32)], cv2.GC_PR_FGD)
        support[labels == 1] = cv2.GC_FGD
        support[labels == 2] = cv2.GC_BGD
        np.testing.assert_array_equal(mask, support)
        seen.append(True)
        return original(image, mask, *args)
    monkeypatch.setattr(cv2, "grabCut", inspect)
    with Image.fromarray(ring_image()) as image:
        result = obj._refine_photo(image, ROUGH, hints=marks)
    assert seen == [True] and len(result[2]) == 1
    pixels = selected(result, (240,240))
    assert pixels[72,120] and not pixels[120,120]


@pytest.mark.parametrize("mode", ["RGB", "RGBA", "opaque", "translucent"])
def test_holes_and_hints_survive_all_pixel_paths(mode):
    pixels = ring_image(mode="RGBA" if mode != "RGB" else "RGB")
    if mode == "opaque":
        pixels[...,3] = 255
    if mode == "translucent":
        pixels[pixels[...,3] > 0, 3] = 170
    marks = [hint(), hint("background", .5, .5)]
    with Image.fromarray(pixels) as image:
        result = obj._refine_photo(image, ROUGH, hints=marks)
    assert len(result[2]) == 1
    mask = selected(result, (240,240))
    assert mask[72,120] and not mask[120,120]


@pytest.mark.parametrize("mark", [hint("foreground", .5, .5), hint("background", .5, .3)])
def test_alpha_shortcut_cannot_ignore_contradictory_marks(monkeypatch, mark):
    monkeypatch.setattr(cv2, "grabCut", Mock(side_effect=AssertionError("alpha shortcut expected")))
    with Image.fromarray(ring_image(mode="RGBA")) as image:
        assert_error("OBJECT_HINTS_UNSATISFIED", lambda: obj._refine_photo(image, ROUGH, hints=[mark]))


@pytest.mark.parametrize("kind", ["foreground", "background"])
def test_each_tiny_mark_has_a_center_fallback(kind):
    # Large correct mark and tiny contradictory mark of the same kind. A
    # union-level fallback would miss the tiny mark because another core exists.
    good_y, bad_y = (.3, .5) if kind == "foreground" else (.5, .3)
    marks = [hint(kind, .5, good_y), hint(kind, 120/239, round(bad_y*239)/239, .001)]
    labels, cores = obj._hint_grid(marks, (240,240), (0,0,240,240), (240,240), ROUGH)
    label = 1 if kind == "foreground" else 2
    assert labels[round(bad_y*239),120] == label
    assert cores[round(bad_y*239),120] == label
    with Image.fromarray(ring_image(mode="RGBA")) as image:
        assert_error("OBJECT_HINTS_UNSATISFIED", lambda: obj._refine_photo(image, ROUGH, hints=marks))


def test_final_polygon_checks_entire_core_not_just_center(monkeypatch):
    pixels = ring_image(mode="RGBA")
    # Valid simple result covers the center but clips the right half of its core.
    contour = [[.2,.2],[.505,.2],[.505,.8],[.2,.8]]
    monkeypatch.setattr(obj, "_refine_work", lambda *a, **kw: (contour, .18, []))
    with Image.fromarray(pixels) as image:
        assert_error("OBJECT_HINTS_UNSATISFIED", lambda: obj._refine_photo(
            image, ROUGH, hints=[hint(x=.5, y=.3, radius=.05)]))


def test_thin_bridge_cleanup_cannot_drop_a_marked_component():
    pixels = np.zeros((240,240,4), np.uint8)
    pixels[40:200, 30:105] = (35,76,181,255)
    pixels[60:180, 145:205] = (35,76,181,255)
    pixels[119:121, 105:145] = (35,76,181,255)
    with Image.fromarray(pixels) as image:
        assert_error("OBJECT_HINTS_UNSATISFIED", lambda: obj._refine_photo(
            image, ROUGH, hints=[hint(x=.28, y=.5), hint(x=.73, y=.5)]))


@pytest.mark.parametrize("crop_resize", [False, True])
def test_local_crop_maps_hints_rings_and_short_side_radius(crop_resize):
    width, height = (3600,2400) if crop_resize else (2400,1800)
    center = (width*2//3, height//2)
    radius = 450 if crop_resize else 65
    pixels = np.zeros((height,width,4), np.uint8)
    cv2.circle(pixels, center, radius, (35,76,181,255), -1)
    cv2.circle(pixels, center, radius//3, (236,236,236,0), -1)
    extent = radius+25
    rough = [[x/(width-1),y/(height-1)] for x,y in [
        (center[0]-extent,center[1]-extent), (center[0]+extent,center[1]-extent),
        (center[0]+extent,center[1]+extent), (center[0]-extent,center[1]+extent)]]
    marks = [hint(x=center[0]/(width-1), y=(center[1]-radius*.65)/(height-1), radius=.003),
             hint("background", center[0]/(width-1), center[1]/(height-1), .003)]
    box = obj._analysis_box((width,height), rough)
    assert box != (0,0,width,height)
    assert (max(box[2]-box[0],box[3]-box[1]) > obj.MAX_EDGE) == crop_resize
    with Image.fromarray(pixels) as image:
        result = obj._refine_photo(image, rough, hints=marks)
    assert len(result[2]) == 1
    hole = np.array(result[2][0])*[width-1,height-1]
    center_from_hole = (hole.min(axis=0)+hole.max(axis=0))/2
    np.testing.assert_allclose(center_from_hole, center, atol=3)
    assert result[1] < .15  # still relative to the original photo, not the crop


def test_full_photo_resize_keeps_bounded_work_and_rejects_lost_marks(monkeypatch):
    seen = []
    def fake(work, points, *, preserve_holes, hint_grid):
        assert preserve_holes and work.size == (1280,768)
        assert hint_grid[0].shape == (768,1280)
        seen.append(True)
        return [[.1,.1],[.3,.1],[.3,.9],[.1,.9]], .16, []
    monkeypatch.setattr(obj, "_refine_work", fake)
    with Image.new("RGB", (5000,3000)) as image:
        assert_error("OBJECT_HINTS_UNSATISFIED", lambda: obj._refine_photo(image, ROUGH, hints=[hint()]))
    assert seen == [True]


def test_crop_checks_the_final_rounded_source_result(monkeypatch):
    captured = []
    original = obj._check_hint_cores
    def check(result, *args):
        captured.append(result)
        return original(result, *args)
    monkeypatch.setattr(obj, "_check_hint_cores", check)
    def fake(work, points, **options):
        assert options["reference_area"] > work.width*work.height
        assert options["preserve_holes"]
        return points, .06, []
    monkeypatch.setattr(obj, "_refine_work", fake)
    rough = [[.2,.2],[.4,.2],[.4,.5],[.2,.5]]
    with Image.new("RGB", (6000,4000)) as image:
        result = obj._refine_photo(image, rough, hints=[hint(x=.3, y=.3, radius=.001)])
    assert captured == [result]
    np.testing.assert_allclose(result[0], rough, atol=1e-6)


def test_v3_retains_hole_budget_and_global_support_guards():
    pixels = np.zeros((300,300,4),np.uint8)
    pixels[25:275,25:275] = (35,76,181,255)
    for n in range(17):
        cv2.circle(pixels, (45+n%5*48,45+n//5*55), 9, (0,0,0,0), -1)
    rough = [[.04,.04],[.96,.04],[.96,.96],[.04,.96]]
    with Image.fromarray(pixels) as image:
        assert_error("OBJECT_SELECTION_TOO_COMPLEX", lambda: obj._refine_photo(
            image, rough, hints=[hint(x=.5,y=.85)]))
    pixels = np.zeros((1000,1000,4),np.uint8)
    cv2.circle(pixels, (500,500), 3, (35,76,181,255), -1)
    with Image.fromarray(pixels) as image:
        assert_error("OBJECT_NOT_FOUND", lambda: obj._refine_photo(
            image, ROUGH, hints=[hint(x=500/999,y=500/999,radius=.001)]))


def test_v3_retains_flat_and_no_background_rejection():
    with Image.new("RGB", (100,100), "white") as image:
        assert_error("OBJECT_NOT_FOUND", lambda: obj._refine_photo(image, ROUGH, hints=[hint()]))
    with Image.fromarray(ring_image()) as image:
        assert_error("OBJECT_NOT_FOUND", lambda: obj._refine_photo(
            image, [[0,0],[1,0],[1,1],[0,1]], hints=[hint("background",0,0)]))


@pytest.mark.parametrize("version", [obj.VERSION, obj.VERSION_V2])
def test_old_execute_does_not_pass_new_keywords_to_refine_photo(data, limits, monkeypatch, version):
    task = make_task(data, ring_image(), kind="ANALYZE")
    task["job"]["request"] = {"analysisVersion": version, "points": ROUGH}
    if version == obj.VERSION:
        def old_mock(image, points):
            return ROUGH, .5
    else:
        def old_mock(image, points, *, preserve_holes):
            assert preserve_holes is True
            return ROUGH, .5, []
    monkeypatch.setattr(obj, "_refine_photo", old_mock)
    result = obj.execute_object_refine(task, Storage(data), limits, lambda *_: None)
    assert "inputHintCount" not in result["metrics"]["objectSelection"]


def test_upright_exif_dispatch_result_binding_and_source_unchanged(data, limits):
    upright = np.zeros((240,320,4),np.uint8)
    cv2.circle(upright, (210,110), 60, (35,76,181,255), -1)
    cv2.circle(upright, (210,110), 22, (0,0,0,0), -1)
    # Orientation 6 rotates the stored image clockwise back to upright.
    task = make_task(data, np.rot90(upright), kind="ANALYZE", orientation=6)
    marks = [hint(x=210/319,y=70/239), hint("background",210/319,110/239)]
    task["job"]["request"] = request(marks)
    path = data/task["input"]["storageKey"]
    before = (path.read_bytes(), path.stat().st_mtime_ns)
    result = execute_task(task, data, limits)
    selection = result["metrics"]["objectSelection"]
    assert result["outputs"] == []
    assert selection["version"] == obj.VERSION_V3
    assert (selection["width"],selection["height"]) == (320,240)
    assert selection["inputHintCount"] == len(marks)
    assert selection["inputPointCount"] == 4 and len(selection["holes"]) == 1
    assert selection["sourceSha256"] == file_hash(path)
    assert before == (path.read_bytes(),path.stat().st_mtime_ns)
    assert "hints" not in selection and not (data/"tmp").exists()


def test_all_32_duplicate_marks_count_as_inputs(data, limits):
    task = make_task(data, ring_image(mode="RGBA"), kind="ANALYZE")
    task["job"]["request"] = request([hint() for _ in range(32)])
    assert execute_task(task,data,limits)["metrics"]["objectSelection"]["inputHintCount"] == 32


@pytest.mark.parametrize("available", [False, True])
def test_registration_advertises_hints_only_with_object_refine_and_analyze(monkeypatch, available):
    from studio_worker import supervisor
    monkeypatch.setattr(supervisor,"runtime_info",lambda _: (["PNG"],{}))
    for probe in ("super_resolution_available", "segmentation_available", "face_detection_available"):
        monkeypatch.setattr(supervisor,probe,lambda: False)
    monkeypatch.setattr(supervisor,"object_refine_available",lambda: available)
    client = Mock()
    client.post.return_value = {"maxConcurrency":1,"heartbeatSeconds":5,"leaseSeconds":30}
    monkeypatch.setattr(supervisor,"Client",lambda *_: client)
    worker = Supervisor(SimpleNamespace(api_url="unused",token="test",worker_id="test",limits=Limits()))
    worker.register()
    capabilities = client.post.call_args.args[1]["capabilities"]
    assert "ANALYZE" in capabilities
    assert ("OBJECT_REFINE" in capabilities) == available
    assert ("OBJECT_REFINE_HINTS" in capabilities) == available
    assert ("OBJECT_REFINE_FINE_HINTS" in capabilities) == available


@pytest.mark.parametrize("invalid", [False, True])
def test_real_child_dispatch_and_strict_hint_error(data, invalid):
    task = make_task(data,ring_image(mode="RGBA"),kind="ANALYZE")
    task["job"]["request"] = request([hint(),hint("background",.5,.5)])
    if invalid:
        task["job"]["request"]["hints"][0]["radius"] = 0
    payload = {"task":{key:task[key] for key in ("job","input","outputPrefix")},
               "dataDir":str(data),"limits":Limits().to_dict()}
    child = subprocess.run([sys.executable,"-B","-X","utf8","-m","studio_worker.child"],
        cwd=Path(__file__).resolve().parents[1],env=child_environment(False),
        input=json.dumps(payload)+"\n",capture_output=True,text=True,encoding="utf8",timeout=30,
        creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0)
    events = [json.loads(line) for line in child.stdout.splitlines()]
    if invalid:
        assert events[-1]["errorCode"] == "INVALID_OBJECT_HINTS"
        assert not any(event["event"] == "result" for event in events)
    else:
        assert child.returncode == 0, child.stderr
        assert events[-1]["metrics"]["objectSelection"]["inputHintCount"] == 2
        assert events[-1]["outputs"] == []


@pytest.mark.parametrize("conflict", [False, True])
def test_ui_acceptance_gray_ring_returns_one_hole_or_explicit_conflict(data, limits, conflict):
    # Same source geometry, colours and /width,/height UI coordinates as the
    # integration fixture; these coordinates are test data only.
    pixels = np.full((900, 1200, 3), 136, np.uint8)
    cv2.circle(pixels, (620, 450), 180, (35, 76, 111), -1)
    cv2.circle(pixels, (620, 450), 90, (136, 136, 136), -1)
    rough = [[x/1200, y/900] for x, y in [(400,230),(840,230),(840,670),(400,670)]]
    marks = [hint(x=620/1200, y=310/900, radius=.01),
             hint("background", 620/1200, (310 if conflict else 450)/900, .01)]
    task = make_task(data, pixels, kind="ANALYZE")
    task["job"]["request"] = request(marks, rough)
    original_request = deepcopy(task["job"]["request"])
    if conflict:
        assert_error("INVALID_OBJECT_HINTS", lambda: execute_task(task, data, limits))
    else:
        result = execute_task(task, data, limits)
        selection = result["metrics"]["objectSelection"]
        assert result["outputs"] == []
        assert selection["version"] == obj.VERSION_V3
        assert selection["inputHintCount"] == 2
        assert len(selection["holes"]) == 1
        assert obj.valid_topology(selection["points"], selection["holes"])
        raster = selected((selection["points"], selection["areaRatio"], selection["holes"]), (1200,900))
        assert raster[310,620] and not raster[450,620]
        assert .06 < selection["areaRatio"] < .08
    assert task["job"]["request"] == original_request


def test_final_crop_checker_matches_actual_source_polygon_raster():
    source = (1200, 900)
    box = (383, 211, 842, 674)
    work = (box[2]-box[0], box[3]-box[1])
    points = [[.334125,.26135],[.69555,.2711],[.68121,.74217],[.34995,.71111]]
    holes = [[[.48,.41],[.57,.42],[.56,.57],[.49,.56]]]
    mask = PolygonMask({"inverted": False, "feather": 0, "points": points, "holes": holes}, *source)
    raster = mask.weights(*source, box[1], box[3], box[0], box[2]) >= .5
    cores = np.where(raster, 1, 2).astype(np.uint8)
    result = (points, .15, holes)
    obj._check_hint_cores(result, (cores.copy(), cores), source, box, work)
    for label in (1, 2):
        wrong = cores.copy()
        row, column = np.argwhere(cores == label)[len(np.argwhere(cores == label))//2]
        wrong[row,column] = 3-label
        assert_error("OBJECT_HINTS_UNSATISFIED", lambda: obj._check_hint_cores(
            result, (cores, wrong), source, box, work))


def test_sub_four_pixel_hole_cannot_silently_drop_background_core():
    pixels = np.zeros((240,240,4), np.uint8)
    pixels[30:210,30:210] = (35,76,181,255)
    pixels[120,120] = 0
    with Image.fromarray(pixels) as image:
        assert_error("OBJECT_HINTS_UNSATISFIED", lambda: obj._refine_photo(
            image, ROUGH, hints=[hint("background",120/239,120/239,.001)]))


# Frozen from the pre-R46 solver using deterministic synthetic sources. Check
# both returned geometry and the persisted renderer's pixels, with no runtime
# dependency on the local experiment snapshot.
LEGACY_GOLDENS = {
    "ring": [
        ("f8136f7ce96e53e3da10fabaad9aa4f440b827bd5d1f59a1c7371e028f3141d1",
         "7abd24a8008a98fb8e4c33b1fd2387f223a3c342a56d9642de23bdfdf1f0a12f"),
        ("5964759e540addb05fcdcd8c17bedc2cd4121599fc7585ae33fd8c340624eda1",
         "b7f7423b4053a4bab6396c3e2500d1fe3b4ba12d2d54e48d581ec00d8209b39b")],
    "crop": [
        ("1fed4926b0141d75fde0e0492a8ce99fdb88498efd6ab47817350f418718700b",
         "738f783a2ef7511a6d61405fbc0212265681d1f113061bf6509007fff4e7b223"),
        ("ed16e57e57b9af95c417e566a2602d171ef4d8293bf72c299d202807f6ee746d",
         "b56081892f9408dcdc8f403455118de8e0f49354a929438d32c525bec46d4bd1")],
    "resize": [
        ("24d7d10483282a2b594ae9d83a343b1223934a2eca783757acbebf6198219c0b",
         "c76afba54d5f874f420a1f0f6648eea4003ab87635c0e0bdcc745e54c13553e5"),
        ("d68d0c148464373daf1b3c22c98e2d351c8b4f15ba8109f6dfa9e5b97574a716",
         "27e65b0f43dfdf54b803fd391a026b05d43a7c5a1c22a79c1338592d19b34ce5")],
}


@pytest.mark.parametrize("mode", ["RGB", "RGBA", "opaque", "translucent", "crop", "resize"])
@pytest.mark.parametrize("preserve_holes", [False, True], ids=["v1", "v2"])
def test_legacy_geometry_and_pixels_match_pre_r46_goldens(mode, preserve_holes):
    rough = ROUGH
    case = mode if mode in ("crop", "resize") else "ring"
    if case == "ring":
        pixels = ring_image(mode="RGB" if mode == "RGB" else "RGBA")
        if mode == "opaque":
            pixels[...,3] = 255
        elif mode == "translucent":
            pixels[pixels[...,3] > 0,3] = 170
    else:
        pixels = np.zeros((1800,2400,4), np.uint8)
        center, radius, hole_radius = ((1600,900),65,22) if mode == "crop" else ((1200,900),500,180)
        cv2.circle(pixels, center, radius, (35,76,181,255), -1)
        cv2.circle(pixels, center, hole_radius, (0,0,0,0), -1)
        if mode == "crop":
            rough = [[x/2399,y/1799] for x,y in [(1510,810),(1690,810),(1690,990),(1510,990)]]
    with Image.fromarray(pixels) as image:
        result = obj._refine_photo(image, rough, preserve_holes=preserve_holes)
    expected_result, expected_pixels = LEGACY_GOLDENS[case][int(preserve_holes)]
    serialized = json.dumps(result, sort_keys=True, separators=(",", ":")).encode()
    assert hashlib.sha256(serialized).hexdigest() == expected_result
    mask = PolygonMask({"inverted": False, "feather": 0, "points": result[0],
                        "holes": result[2] if preserve_holes else []}, 320,240)
    assert hashlib.sha256(mask.weights(320,240,0,240).tobytes()).hexdigest() == expected_pixels
