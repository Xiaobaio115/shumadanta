from copy import deepcopy

import pytest
from studio_worker.errors import WorkerError
from studio_worker.recipe import DEFAULTS, validate_recipe
from r3_oracle import brush, stroke, color_layer, background
from r4_oracle import layer


def recipe(nodes=None, bg=None):
    r = deepcopy(DEFAULTS)
    r["source"] = {"photoId": "test-photo", "originalSha256": "a"*64, "orientation": 1}
    r["localAdjustments"] = [layer()] if nodes is None else nodes
    if bg:
        r["background"] = bg
    return r


def validate(r):
    return validate_recipe(r, "test-photo", "a"*64)


@pytest.mark.parametrize("param", ["amount", "radius", "detailProtection"])
@pytest.mark.parametrize("bad", [True, False, None, "0.1", [], {}, float("nan"), float("inf"), -float("inf"), -1, 1.001])
@pytest.mark.parametrize("enabled", [True, False])
def test_strict_finite_params_even_disabled(param, bad, enabled):
    with pytest.raises(WorkerError):
        validate(recipe([layer(enabled=enabled, **{param: bad})]))


@pytest.mark.parametrize("radius", [0, .000999, .030001, 1])
def test_radius_range(radius):
    with pytest.raises(WorkerError):
        validate(recipe([layer(radius=radius, amount=0)]))


@pytest.mark.parametrize("params", [{"amount": 0, "radius": .001, "detailProtection": 0},
                                    {"amount": 1, "radius": .03, "detailProtection": 1}])
def test_inclusive_limits_and_deepcopy(params):
    r = recipe([layer(**params)])
    result = validate(r)
    assert result == r
    result["localAdjustments"][0]["mask"]["inverted"] = False
    assert r["localAdjustments"][0]["mask"]["inverted"] is True


@pytest.mark.parametrize("key", ["amount", "radius", "detailProtection"])
def test_missing_params(key):
    node = layer(amount=0)
    del node["params"][key]
    with pytest.raises(WorkerError):
        validate(recipe([node]))


@pytest.mark.parametrize("change", [{"version": True}, {"version": 1.0}, {"version": 2},
    {"enabled": 1}, {"id": ""}, {"id": " \t"}, {"id": "😀"*101}, {"params": []},
    {"params": None}, {"params": {"amount": .5, "radius": .01, "detailProtection": .5, "x": 0}},
    {"exposureEv": 1}, {"unknown": 0}])
def test_exact_layer_fields(change):
    with pytest.raises(WorkerError):
        validate(recipe([{**layer(), **change}]))


@pytest.mark.parametrize("key", ["id", "kind", "version", "enabled", "params", "mask"])
def test_missing_layer_fields(key):
    node = layer()
    del node[key]
    with pytest.raises(WorkerError):
        validate(recipe([node]))


@pytest.mark.parametrize("mode", ["TRANSPARENT", "SOLID"])
def test_disabled_background_reference_and_unique_mixed_ids(mode):
    node = layer(id="😀"*100, enabled=False, amount=0)
    validate(recipe([node], background(mode, node["id"])))
    with pytest.raises(WorkerError):
        validate(recipe([node, color_layer(id=node["id"])]))
    with pytest.raises(WorkerError):
        validate(recipe([node], background(mode, "deleted")))


def test_eight_layers_and_all_point_budgets_include_noops():
    s = stroke([[.5, .5]]*256, opacity=0, mode="ERASE")
    nodes = [layer(id=str(i), enabled=False, amount=0, mask=brush([deepcopy(s) for _ in range(4)])) for i in range(8)]
    validate(recipe(nodes))  # 8 layers / 8192 points, invisible but still counted.
    too_many = deepcopy(nodes)
    too_many[0]["mask"]["strokes"].append(stroke([[.5, .5]], opacity=0))
    with pytest.raises(WorkerError):
        validate(recipe(too_many))
    with pytest.raises(WorkerError):
        validate(recipe(nodes+[layer(id="9")]))
    validate(recipe([layer(mask=brush([deepcopy(s) for _ in range(8)]))]))
    with pytest.raises(WorkerError):
        validate(recipe([layer(mask=brush([deepcopy(s) for _ in range(9)]))]))
    with pytest.raises(WorkerError):
        validate(recipe([layer(mask=brush([stroke([[.5, .5]]*257)]))]))
    validate(recipe([layer(mask=brush([stroke([[.5, .5]]) for _ in range(64)]))]))
    with pytest.raises(WorkerError):
        validate(recipe([layer(mask=brush([stroke([[.5, .5]]) for _ in range(65)]))]))


@pytest.mark.parametrize("change", [{"opacity": True}, {"mode": "INVALID"}, {"points": []}, {"radius": 0}])
def test_disabled_zero_amount_still_validates_strokes(change):
    with pytest.raises(WorkerError):
        validate(recipe([layer(enabled=False, amount=0, mask=brush([stroke(**change)]))]))
