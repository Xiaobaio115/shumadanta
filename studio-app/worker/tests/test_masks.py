from copy import deepcopy
import numpy as np
import pytest
from PIL import Image
from conftest import make_task, output_image
from studio_worker.rendering import execute_task
from studio_worker.errors import WorkerError
from studio_worker.recipe import validate_recipe


def layer(kind="RADIAL", **mask):
    return {"id":"m1","kind":"LOCAL_EXPOSURE","version":1,"enabled":True,"exposureEv":1,
            "mask":{"kind":kind,"x1":.25,"y1":.25,"x2":.75,"y2":.75,"feather":0,"inverted":False,**mask}}


def test_radial_exposure_and_inversion_preserve_outside_pixels_alpha(data, limits):
    pixels = np.full((20,20,4), (100,100,100,173), np.uint8)
    for inverted in (False, True):
        task = make_task(data, pixels)
        task["job"]["request"]["recipe"]["localAdjustments"] = [layer(inverted=inverted)]
        result = output_image(data, execute_task(task,data,limits))
        assert np.array_equal(result[...,3], pixels[...,3])
        assert np.all(result[9:11,9:11,:3] == (100 if inverted else 138))
        assert np.all(result[:3,:3,:3] == (138 if inverted else 100))
        assert np.count_nonzero(result[...,:3] != pixels[...,:3]) > 0


def test_linear_feather_ramps_and_disabled_zero_identity(data, limits):
    pixels = np.full((8,20,3),100,np.uint8)
    task = make_task(data,pixels)
    task["job"]["request"]["recipe"]["localAdjustments"] = [layer("LINEAR",y1=.5,y2=.5,feather=1)]
    result = output_image(data,execute_task(task,data,limits))
    assert np.all(result[:,:5] == 138) and np.all(result[:,15:] == 100)
    assert np.all(np.diff(result[0,5:15,0].astype(int)) < 0)
    assert np.array_equal(result[0],result[-1])
    for change in ({"enabled":False},{"exposureEv":0}):
        task = make_task(data,pixels)
        task["job"]["request"]["recipe"]["localAdjustments"] = [{**layer(), **change}]
        assert np.array_equal(output_image(data,execute_task(task,data,limits)), pixels)


def test_coordinates_follow_exif_crop_rotation_flip_and_preview_export(data, limits):
    pixels = np.full((20,30,4),(100,100,100,200),np.uint8)
    task = make_task(data,pixels,orientation=6)
    recipe = task["job"]["request"]["recipe"]
    recipe["localAdjustments"] = [layer("LINEAR",x1=.1,y1=.5,x2=.9,y2=.5)]
    full = output_image(data,execute_task(task,data,limits))
    assert full.shape == (30,20,4)
    assert np.all(full[:,:10,:3] == 138) and np.all(full[:,10:,:3] == 100)
    expected = np.fliplr(np.rot90(full[6:24,2:16],-1))
    images = []
    for kind in ("PREVIEW","EXPORT"):
        t = make_task(data,pixels,kind=kind,orientation=6)
        r = t["job"]["request"]["recipe"]
        r["localAdjustments"] = deepcopy(recipe["localAdjustments"])
        r["framing"].update(crop={"x":.1,"y":.2,"width":.7,"height":.6},rotateQuarterTurns=1,flipX=True)
        images.append(output_image(data,execute_task(t,data,limits)))
    assert np.array_equal(images[0],images[1])
    assert np.array_equal(images[0], expected)


@pytest.mark.parametrize("mutate",[
    lambda n:n.update(exposureEv=True), lambda n:n.update(exposureEv=5.1),
    lambda n:n.update(version=True), lambda n:n.update(id=" "),
    lambda n:n["mask"].update(kind="PERSON"), lambda n:n["mask"].update(x2=.25),
    lambda n:n["mask"].update(feather=float("nan")), lambda n:n["mask"].update(inverted=1),
    lambda n:n["mask"].update(kind="LINEAR",x2=.25,y2=.25), lambda n:n["mask"].pop("feather"),
    lambda n:n.update(unexpected=1), lambda n:n.update(mask=[]),
])
def test_invalid_masks_rejected_even_disabled(data, mutate):
    task = make_task(data)
    r = task["job"]["request"]["recipe"]
    n=layer();n["enabled"]=False;mutate(n);r["localAdjustments"]=[n]
    with pytest.raises(WorkerError): validate_recipe(r,task["job"]["photoId"],task["input"]["sha256"])


def test_duplicate_ids_and_layer_limit_rejected(data):
    task=make_task(data);r=task["job"]["request"]["recipe"]
    for layers in ([layer(),layer()],[{**layer(),"id":str(i)} for i in range(9)]):
        r["localAdjustments"]=layers
        with pytest.raises(WorkerError): validate_recipe(r,task["job"]["photoId"],task["input"]["sha256"])
