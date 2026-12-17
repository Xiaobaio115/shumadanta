import numpy as np
import pytest
from conftest import make_task, output_image
from studio_worker.errors import WorkerError
from studio_worker.recipe import validate_recipe
from studio_worker.rendering import execute_task


def polygon_mask(feather=0.0, inverted=False):
    return {"kind": "POLYGON", "version": 1, "inverted": inverted, "feather": feather,
            "points": [[.25, .25], [.75, .25], [.75, .75], [.25, .75]]}


def layer(**mask):
    return {"id": "lasso-1", "kind": "LOCAL_EXPOSURE", "version": 1, "enabled": True,
            "exposureEv": 1, "mask": polygon_mask(**mask)}


def test_polygon_exposure_changes_only_inside_and_inverts(data, limits):
    pixels = np.full((40, 40, 4), (100, 100, 100, 200), np.uint8)
    task = make_task(data, pixels)
    task["job"]["request"]["recipe"]["localAdjustments"] = [layer()]
    result = output_image(data, execute_task(task, data, limits))
    assert np.all(result[20, 20, :3] == 138)
    assert np.all(result[2, 2, :3] == 100)
    assert np.array_equal(result[..., 3], pixels[..., 3])

    task = make_task(data, pixels)
    task["job"]["request"]["recipe"]["localAdjustments"] = [layer(inverted=True)]
    inverted = output_image(data, execute_task(task, data, limits))
    assert np.all(inverted[20, 20, :3] == 100)
    assert np.all(inverted[2, 2, :3] == 138)


def test_polygon_feather_ramps_at_the_boundary(data, limits):
    pixels = np.full((40, 40, 3), 100, np.uint8)
    task = make_task(data, pixels)
    task["job"]["request"]["recipe"]["localAdjustments"] = [layer(feather=.05)]
    result = output_image(data, execute_task(task, data, limits))[..., 0].astype(int)
    assert result[20, 20] == 138
    assert result[20, 2] == 100
    assert result[20, 5] == 100
    boundary = result[20, 8:13]
    assert boundary.min() > 100 and boundary.max() < 138


def test_recipe_validation_rejects_invalid_polygons(data):
    recipe = make_task(data, np.zeros((4, 4, 3), np.uint8))["job"]["request"]["recipe"]
    recipe["localAdjustments"] = [layer()]
    assert len(validate_recipe(recipe, recipe["source"]["photoId"], recipe["source"]["originalSha256"])["localAdjustments"]) == 1
    for change in ({"feather": .06}, {"points": [[.2, .2], [.8, .8]]},
                   {"points": [[.2, .2], [.4, .4], [.6, .6]]}):
        broken = {**layer(), "mask": {**polygon_mask(), **change}}
        with pytest.raises(WorkerError):
            validate_recipe({**recipe, "localAdjustments": [broken]},
                            recipe["source"]["photoId"], recipe["source"]["originalSha256"])
