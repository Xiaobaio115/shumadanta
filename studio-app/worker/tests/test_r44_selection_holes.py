"""Real GrabCut inner contours, strict topology and emitted-pixel regressions."""
from copy import deepcopy
import json
from pathlib import Path
import subprocess
import sys

import cv2
import numpy as np
from PIL import Image
import pytest

from conftest import make_task, output_image
from studio_worker.config import Limits
from studio_worker.errors import WorkerError
from studio_worker.object_refine import VERSION, VERSION_V2, refine_polygon, _refine_photo, _contour_polygon
from studio_worker.polygon import PolygonMask
from studio_worker.polygon_geometry import valid_topology
from studio_worker.process import child_environment
from studio_worker.recipe import validate_mask
from studio_worker.rendering import execute_task
from studio_worker.storage import file_hash

ROUGH = [[.08, .08], [.92, .08], [.92, .92], [.08, .92]]
OUTER = [[.1, .1], [.9, .1], [.9, .9], [.1, .9]]
HOLE = [[.35, .35], [.65, .35], [.65, .65], [.35, .65]]


def mask(holes=None, **options):
    return {"kind": "POLYGON", "version": 2, "inverted": False, "feather": 0,
            "points": deepcopy(OUTER), "holes": deepcopy([HOLE] if holes is None else holes), **options}


def ring_image(size=300, alpha=False):
    truth = np.zeros((size, size), np.uint8)
    cv2.circle(truth, (size//2, size//2), size//3, 255, -1)
    cv2.circle(truth, (size//2, size//2), size//7, 0, -1)
    image = np.full((size, size, 3), 236, np.uint8)
    image[truth > 0] = (35, 76, 181)
    return np.dstack([image, truth]) if alpha else image


def layer(selection, exposure=1):
    return {"id": "ring", "kind": "LOCAL_EXPOSURE", "version": 1, "enabled": True,
            "exposureEv": exposure, "mask": selection}


@pytest.mark.parametrize("outer_reverse,hole_reverse", [(False,False),(True,False),(False,True),(True,True)])
def test_valid_hole_raster_ignores_winding(outer_reverse, hole_reverse):
    selection = mask()
    if outer_reverse: selection["points"].reverse()
    if hole_reverse: selection["holes"][0].reverse()
    assert validate_mask(selection) == 8
    pixels = PolygonMask(selection, 100, 100).weights(100, 100, 0, 100)
    assert pixels[20, 50] == 1 and pixels[50, 50] == 0 and pixels[0, 0] == 0
    assert pixels.sum() == pytest.approx(5500, abs=1)


@pytest.mark.parametrize("feather", [0, .02])
def test_inverse_and_tiles_include_inner_boundary(feather):
    selection = mask(feather=feather)
    raster = PolygonMask(selection, 730, 410)
    full = raster.weights(730, 410, 0, 410)
    inverse = PolygonMask({**selection, "inverted": True}, 730, 410).weights(730, 410, 0, 410)
    np.testing.assert_allclose(inverse, 1-full, atol=1e-7)
    for y0, y1 in [(0,157),(157,331),(331,410)]:
        for x0, x1 in [(0,263),(263,592),(592,730)]:
            tile = raster.weights(730,410,y0,y1,x0,x1)
            np.testing.assert_allclose(tile,full[y0:y1,x0:x1],atol=1e-6)
    assert full[205,365] == 0 and full[80,365] > .99
    if feather: assert 0 < full[144,365] < 1


def test_no_holes_v2_matches_legacy_pixels_exactly():
    v2 = mask(holes=[], feather=.013)
    v1 = {k:v for k,v in v2.items() if k != "holes"}; v1["version"] = 1
    np.testing.assert_array_equal(PolygonMask(v1,311,201).weights(311,201,0,201),
                                  PolygonMask(v2,311,201).weights(311,201,0,201))


INVALID_HOLES = [
    [[[.05,.2],[.2,.2],[.2,.4],[.05,.4]]],  # outside
    [[[.1,.2],[.3,.2],[.3,.4],[.1,.4]]],  # touching exterior
    [HOLE, [[.4,.4],[.5,.4],[.5,.5],[.4,.5]]],  # nested
    [HOLE, [[.6,.5],[.8,.5],[.8,.7],[.6,.7]]],  # overlapping
    [HOLE, [[.65,.4],[.8,.4],[.8,.6],[.65,.6]]],  # touching
    [[[.3,.3],[.7,.7],[.3,.7],[.7,.3]]],  # self-crossing
    [[[.3,.3],[.5,.3],[.5,.3],[.3,.5]]],  # zero edge
    [[[.3,.3],[.3001,.3],[.3,.3001]]],  # degenerate area
]


@pytest.mark.parametrize("holes", INVALID_HOLES)
def test_ambiguous_topology_is_rejected(holes):
    with pytest.raises(WorkerError): validate_mask(mask(holes=holes))


@pytest.mark.parametrize("change", [
    {"version":1}, {"version":True}, {"holes":None}, {"holes":[HOLE]*17},
    {"holes":[[[True,.3],[.6,.3],[.6,.6]]]},
    {"holes":[[[float("nan"),.3],[.6,.3],[.6,.6]]]},
    {"holes":[[[1.1,.3],[.6,.3],[.6,.6]]]}, {"unexpected":0},
])
def test_strict_v2_schema(change):
    with pytest.raises(WorkerError): validate_mask({**mask(), **change})


def test_total_point_budget_is_checked_before_quadratic_geometry():
    ring = [[.5+.1*np.cos(t),.5+.1*np.sin(t)] for t in np.linspace(0,2*np.pi,256,endpoint=False)]
    with pytest.raises(WorkerError): validate_mask(mask(points=ring,holes=[ring]*4))


def test_legacy_self_crossing_nonzero_area_remains_supported():
    selection = mask(points=[[.1,.1],[.9,.8],[.1,.9],[.7,.1]], holes=[])
    with pytest.raises(WorkerError): validate_mask(selection)
    selection.pop("holes"); selection["version"] = 1
    assert validate_mask(selection) == 4


def test_real_grabcut_ring_keeps_hole_and_net_area():
    image = ring_image()
    cv2.setRNGSeed(0); outer, old_ratio = refine_polygon(image, ROUGH)
    cv2.setRNGSeed(0); points, ratio, holes = refine_polygon(image, ROUGH, preserve_holes=True)
    assert len(holes) == 1 and valid_topology(points, holes)
    assert .26 < ratio < .30 and ratio < old_ratio-.05
    pixels = PolygonMask(mask(points=points,holes=holes),300,300).weights(300,300,0,300)
    truth = image[...,0] < 100
    found = pixels > .5
    assert np.count_nonzero(found & truth)/np.count_nonzero(found | truth) > .96
    assert pixels[150,150] == 0 and pixels[75,150] == 1


def test_two_holes_and_disconnected_island_keep_one_object():
    image = np.full((300,300,3),236,np.uint8)
    cv2.rectangle(image,(40,40),(230,250),(35,76,181),-1)
    cv2.circle(image,(95,110),25,(236,236,236),-1)
    cv2.circle(image,(170,190),28,(236,236,236),-1)
    cv2.circle(image,(95,110),8,(35,76,181),-1)  # separate island in hole
    cv2.circle(image,(260,80),8,(35,76,181),-1)  # second external contour
    points, ratio, holes = refine_polygon(image,ROUGH,preserve_holes=True)
    assert len(holes) == 2 and max(p[0] for p in points) < .8
    pixels = PolygonMask(mask(points=points,holes=holes),300,300).weights(300,300,0,300)
    assert pixels[110,95] == 0 and pixels[190,170] == 0 and pixels[80,260] == 0


def test_alpha_holes_do_not_depend_on_invisible_rgb():
    first = ring_image(alpha=True)
    second = first.copy(); second[second[...,3] == 0,:3] = (230,12,100)
    with Image.fromarray(first) as a, Image.fromarray(second) as b:
        ra = _refine_photo(a,ROUGH,preserve_holes=True)
        rb = _refine_photo(b,ROUGH,preserve_holes=True)
    assert ra == rb and len(ra[2]) == 1


def test_large_image_local_crop_maps_every_ring_to_source():
    image = np.full((1800,2400,3),236,np.uint8)
    cv2.circle(image,(1570,930),65,(35,76,181),-1)
    cv2.circle(image,(1570,930),25,(236,236,236),-1)
    rough = [[x/2399,y/1799] for x,y in [(1490,850),(1650,850),(1650,1010),(1490,1010)]]
    with Image.fromarray(image) as photo:
        outer,ratio,holes = _refine_photo(photo,rough,preserve_holes=True)
    assert len(holes) == 1 and .002 < ratio < .003
    hole = np.array(holes[0])*[2399,1799]
    assert np.max(np.abs(hole.mean(axis=0)-[1570,930])) < 3
    assert 49 < np.ptp(hole[:,0]) < 54
    assert 49 < np.ptp(hole[:,1]) < 54


def test_excess_supported_holes_fail_instead_of_silently_filling():
    foreground = np.zeros((300,300),np.uint8)
    foreground[20:280,20:280] = 255
    for n in range(17): cv2.circle(foreground,(45+n%5*48,45+n//5*55),9,0,-1)
    rough = np.array([[10,10],[290,10],[290,290],[10,290]],np.int32)
    with pytest.raises(WorkerError) as exc:
        _contour_polygon(foreground,rough,preserve_holes=True)
    assert exc.value.code == "OBJECT_SELECTION_TOO_COMPLEX"


def test_analysis_to_recipe_real_exports_and_source_hash(data,limits):
    task = make_task(data,ring_image(),kind="ANALYZE")
    task["job"]["request"] = {"analysisVersion":VERSION_V2,"points":ROUGH}
    source = data/task["input"]["storageKey"]; before = file_hash(source)
    result = execute_task(task,data,limits)
    assert result["outputs"] == []
    selection = result["metrics"]["objectSelection"]
    assert selection["version"] == VERSION_V2 and len(selection["holes"]) == 1
    saved = mask(points=selection["points"],holes=selection["holes"])
    # Real pixel adjustment leaves the interior gap unchanged.
    export = make_task(data,ring_image())
    export["job"]["request"]["recipe"]["localAdjustments"] = [layer(saved)]
    edited = output_image(data,execute_task(export,data,limits))
    np.testing.assert_array_equal(edited[150,150],ring_image()[150,150])
    assert edited[75,150,0] > ring_image()[75,150,0]
    transparent = make_task(data,ring_image())
    recipe = transparent["job"]["request"]["recipe"]
    recipe["localAdjustments"] = [layer(saved,exposure=0)]
    recipe["background"] = {"mode":"TRANSPARENT","foregroundMaskId":"ring","backgroundBlobId":None}
    emitted = output_image(data,execute_task(transparent,data,limits))
    assert emitted.shape[2] == 4 and emitted[150,150,3] == 0 and emitted[75,150,3] == 255
    assert file_hash(source) == before


def test_child_process_supports_analysis_v2(data):
    task = make_task(data,ring_image(),kind="ANALYZE")
    task["job"]["request"] = {"analysisVersion":VERSION_V2,"points":ROUGH}
    payload = {"task":{k:task[k] for k in ("job","input","outputPrefix")},"dataDir":str(data),"limits":Limits().to_dict()}
    proc = subprocess.run([sys.executable,"-B","-m","studio_worker.child"],
                          cwd=Path(__file__).resolve().parents[1],env=child_environment(False),
                          input=json.dumps(payload)+"\n",capture_output=True,text=True,encoding="utf8",timeout=90)
    assert proc.returncode == 0, proc.stderr
    events = [json.loads(line) for line in proc.stdout.splitlines() if line.startswith("{")]
    selection = events[-1]["metrics"]["objectSelection"]
    assert selection["version"] == VERSION_V2 and len(selection["holes"]) == 1


@pytest.mark.parametrize("points", [
    [[.1,.1],[.1+1e-13,.1],[.9,.1],[.9,.9],[.1,.9]],
    [[.1,.1],[.5,.1],[.5-1e-11,.1],[.9,.1],[.9,.9],[.1,.9]],
])
def test_epsilon_short_edges_and_adjacent_backtracks_rejected(points):
    with pytest.raises(WorkerError): validate_mask(mask(points=points,holes=[]))


def test_v2_rough_input_rejects_crossing_and_retains_lasso_minimum():
    from studio_worker.object_refine import validate_request
    for points in ([[.1,.1],[.9,.8],[.1,.9],[.7,.1]],
                   [[.3,.3],[.305,.3],[.305,.305],[.3,.305]]):
        with pytest.raises(WorkerError):
            validate_request({"analysisVersion":VERSION_V2,"points":points})
