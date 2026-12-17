"""High-resolution lasso accuracy in original-photo coordinates, no semantic claims."""
import json
from pathlib import Path
import subprocess
import sys
import cv2
import numpy as np
import pytest
from conftest import make_task
from studio_worker import object_refine
from studio_worker.config import Limits
from studio_worker.errors import WorkerError
from studio_worker.storage import Storage
from studio_worker.process import child_environment


def fixture(width=4200, height=3000, center=(2471, 1543), radius=32):
    image = np.full((height, width, 3), 236, np.uint8)
    cv2.circle(image, center, radius, (35, 76, 181), -1)
    x, y = center
    margin = radius + 15
    points = [[max(0, min(width-1, xx))/(width-1), max(0, min(height-1, yy))/(height-1)]
              for xx, yy in [(x-margin,y-margin),(x+margin,y-margin),(x+margin,y+margin),(x-margin,y+margin)]]
    return image, points


def run(data, image, points, orientation=1):
    task = make_task(data, image, kind="ANALYZE", orientation=orientation)
    task["job"]["request"] = {"analysisVersion": object_refine.VERSION, "points": points}
    result = object_refine.execute_object_refine(task, Storage(data), Limits(), lambda *_: None)
    return result["metrics"]["objectSelection"]


def agreement(image, selection):
    height, width = image.shape[:2]
    contour = np.rint(np.array(selection["points"])*[width-1,height-1]).astype(np.int32)
    x,y,w,h = cv2.boundingRect(contour)
    # Measure locally against independently drawn disk pixels, including a margin.
    x0,y0,x1,y1=max(0,x-20),max(0,y-20),min(width,x+w+20),min(height,y+h+20)
    found=np.zeros((y1-y0,x1-x0),np.uint8)
    cv2.fillPoly(found,[contour-[x0,y0]],1)
    truth=image[y0:y1,x0:x1,0] < 100
    return float(np.count_nonzero(truth & (found>0))/np.count_nonzero(truth | (found>0)))


@pytest.mark.parametrize("center",[(2471,1543),(39,45),(4160,2958)])
def test_small_disk_has_original_pixel_accuracy(data, center):
    image,points=fixture(center=center)
    before=image.copy()
    selection=run(data,image,points)
    assert selection["width"]==4200 and selection["height"]==3000
    assert selection["areaRatio"] >= object_refine.MIN_POLYGON_AREA
    assert agreement(image,selection) >= .96
    np.testing.assert_array_equal(image,before)


def test_rotated_source_returns_normalized_photo_coordinates(data):
    image,_=fixture(center=(2471,1543))
    upright=np.rot90(image,3).copy()
    _,points=fixture(width=3000,height=4200,center=(1456,2471))
    selection=run(data,image,points,orientation=6)
    assert (selection["width"],selection["height"]) == (3000,4200)
    assert agreement(upright,selection) >= .96


def test_large_photo_tiny_speck_keeps_global_area_guard(data):
    image,points=fixture(radius=12)
    # Legal rough selection, but result is far below the original-image minimum.
    x,y=2471,1543
    points=[[(x+dx)/4199,(y+dy)/2999] for dx,dy in [(-60,-60),(60,-60),(60,60),(-60,60)]]
    with pytest.raises(WorkerError) as exc:run(data,image,points)
    assert exc.value.code == "OBJECT_NOT_FOUND"


def test_large_photo_flat_region_still_rejects(data):
    image,points=fixture();image[:]=236
    with pytest.raises(WorkerError) as exc:run(data,image,points)
    assert exc.value.code=="OBJECT_NOT_FOUND"


def test_unselected_nearby_object_cannot_replace_the_circled_one(data):
    image,points=fixture()
    cv2.circle(image,(2571,1543),44,(35,76,181),-1)
    selection=run(data,image,points)
    xs=np.array(selection["points"])[:,0]*4199
    assert xs.max()<2510
    assert agreement(image,selection)>=.96


def test_original_small_image_analysis_keeps_existing_result(data):
    image,points=fixture(width=300,height=300,center=(150,150),radius=70)
    cv2.setRNGSeed(0); expected,ratio=object_refine.refine_polygon(image,points)
    cv2.setRNGSeed(0); selection=run(data,image,points)
    assert selection["points"]==expected
    assert selection["areaRatio"]==round(ratio,6)


def test_child_process_returns_precise_local_result_and_no_artifacts(data):
    image,points=fixture()
    task=make_task(data,image,kind="ANALYZE")
    task["job"]["request"]={"analysisVersion":object_refine.VERSION,"points":points}
    payload={"task":{k:task[k] for k in ("job","input","outputPrefix")},"dataDir":str(data),"limits":Limits().to_dict()}
    proc=subprocess.run([sys.executable,"-B","-m","studio_worker.child"],cwd=Path(__file__).resolve().parents[1],env=child_environment(False),input=json.dumps(payload)+"\n",capture_output=True,text=True,encoding="utf8",timeout=90)
    assert proc.returncode==0,proc.stderr
    events=[json.loads(line) for line in proc.stdout.splitlines() if line.startswith("{")]
    result=events[-1]
    assert result["outputs"]==[]
    assert agreement(image,result["metrics"]["objectSelection"])>=.96


@pytest.mark.parametrize("size", [(1,4200),(4200,1),(7,3000),(3000,7)])
def test_degenerate_work_region_is_a_controlled_failure(size):
    from PIL import Image
    image=Image.new("RGB",size,"white")
    with pytest.raises(WorkerError) as exc:
        object_refine._refine_photo(image,[[.4,.4],[.6,.4],[.6,.6],[.4,.6]])
    assert exc.value.code=="OBJECT_NOT_FOUND"


def test_large_selection_keeps_whole_photo_path(monkeypatch):
    from PIL import Image
    image=Image.new("RGB",(5000,3000),"white")
    points=[[.05,.05],[.95,.05],[.95,.95],[.05,.95]]
    def analyze(pixels, received):
        assert pixels.shape == (768,1280,3)
        assert received == points
        return points,.81
    monkeypatch.setattr(object_refine,"refine_polygon",analyze)
    assert object_refine._refine_photo(image,points)==(points,.81)


def test_local_window_over_limit_still_has_bounded_analysis_and_correct_mapping(monkeypatch):
    from PIL import Image
    image=Image.new("RGB",(6000,4000),"white")
    points=[[.2,.2],[.4,.2],[.4,.5],[.2,.5]]
    box=object_refine._analysis_box(image.size,points)
    def analyze(pixels, received, *, reference_area):
        h,w=pixels.shape[:2]
        assert max(w,h)==1280
        assert reference_area > w*h  # still counts against original photo
        return received,.06
    monkeypatch.setattr(object_refine,"refine_polygon",analyze)
    result,ratio=object_refine._refine_photo(image,points)
    np.testing.assert_allclose(result,points,atol=.000001)
    assert ratio==.06


def test_crop_and_resize_are_closed_on_analysis_failure(monkeypatch):
    from PIL import Image
    image=Image.new("RGB",(6000,4000),"white");captured=[]
    original=Image.Image.close
    def close(value):captured.append(value);original(value)
    def fail(*args,**kwargs):raise WorkerError("OBJECT_NOT_FOUND")
    monkeypatch.setattr(Image.Image,"close",close)
    monkeypatch.setattr(object_refine,"refine_polygon",fail)
    with pytest.raises(WorkerError):object_refine._refine_photo(image,[[.2,.2],[.4,.2],[.4,.5],[.2,.5]])
    assert len(captured)==2 and all(item is not image for item in captured)
    assert image.getpixel((0,0))==(255,255,255)


def test_rgba_hidden_rgb_does_not_change_local_selection(data):
    image,points=fixture()
    alpha=np.full(image.shape[:2],255,np.uint8)
    alpha[image[...,0]<100]=0
    rgba=np.dstack([image,alpha])
    # White compositing is the existing selection policy; a transparent hole
    # can be visible against gray. Its hidden stored RGB must not affect it.
    cv2.setRNGSeed(0);first=run(data,rgba,points)
    rgba[alpha==0,:3]=[255,0,255]
    cv2.setRNGSeed(0);second=run(data,rgba,points)
    assert first["points"]==second["points"]
    assert first["areaRatio"]==second["areaRatio"]
