from copy import deepcopy

import pytest

from studio_worker.errors import WorkerError
from studio_worker.recipe import DEFAULTS, validate_recipe
from r3_oracle import PARAMETERS, background, brush, color_layer, stroke


def recipe(layers=None, bg=None):
    value = deepcopy(DEFAULTS)
    value["source"] = {"photoId": "photo", "originalSha256": "digest", "orientation": 1}
    value["localAdjustments"] = [color_layer()] if layers is None else layers
    value["background"] = background("KEEP") if bg is None else bg
    return value


def validate(r):
    return validate_recipe(r, "photo", "digest")


@pytest.mark.parametrize("key", list(PARAMETERS))
@pytest.mark.parametrize("bad", [True, False, None, "0", float("nan"), float("inf"), -float("inf"), 10**400])
def test_all_local_parameters_reject_non_finite_non_json_numbers(key, bad):
    n = color_layer(enabled=False)
    n["params"][key] = bad
    with pytest.raises(WorkerError):
        validate(recipe([n]))


@pytest.mark.parametrize("key", list(PARAMETERS))
def test_all_seven_parameters_required_and_bounds(key):
    for value in (-5, 5) if key == "exposureEv" else (-1, 1):
        validate(recipe([color_layer(**{key: value})]))
    for value in (-5.00001, 5.00001) if key == "exposureEv" else (-1.00001, 1.00001):
        with pytest.raises(WorkerError):
            validate(recipe([color_layer(**{key: value})]))
    r = recipe()
    del r["localAdjustments"][0]["params"][key]
    with pytest.raises(WorkerError):
        validate(r)


@pytest.mark.parametrize("change", [
    {"version": True}, {"version": 1.0}, {"version": 2}, {"enabled": 1},
    {"id": ""}, {"id": " \t\n"}, {"id": "\u2003\u00a0"}, {"id": "😀"*101},
    {"kind": []}, {"params": []}, {"params": {**PARAMETERS, "unknown": 1}},
    {"exposureEv": 1}, {"unknown": 1},
])
def test_strict_layer_fields_and_unicode_id(change):
    with pytest.raises(WorkerError):
        validate(recipe([{**color_layer(), **change}]))


@pytest.mark.parametrize("key", ["id", "kind", "version", "enabled", "params", "mask"])
def test_layer_missing_fields(key):
    n = color_layer()
    del n[key]
    with pytest.raises(WorkerError):
        validate(recipe([n]))


def test_id_codepoints_uniqueness_and_disabled_reference():
    n = color_layer(id="😀"*100, enabled=False)
    r = recipe([n], background("SOLID", n["id"], "#aB12ef"))
    result = validate(r)
    assert result["background"]["color"] == "#AB12EF"
    assert result["localAdjustments"][0]["id"] == n["id"]
    assert r["background"]["color"] == "#aB12ef"
    result["localAdjustments"][0]["mask"]["strokes"][0]["points"][0][0] = .9
    assert r["localAdjustments"][0]["mask"]["strokes"][0]["points"][0][0] == .15
    with pytest.raises(WorkerError):
        validate(recipe([n, deepcopy(n)]))
    validate(recipe([color_layer(id=str(i)) for i in range(8)]))
    with pytest.raises(WorkerError):
        validate(recipe([color_layer(id=str(i)) for i in range(9)]))


@pytest.mark.parametrize("change", [
    {"version": True}, {"version": 1.0}, {"version": 0}, {"inverted": 0},
    {"strokes": None}, {"strokes": {}}, {"unknown": 0}, {"x1": 0},
])
def test_brush_fields(change):
    with pytest.raises(WorkerError):
        validate(recipe([color_layer(mask={**brush(), **change}, enabled=False)]))


@pytest.mark.parametrize("key", ["kind", "version", "inverted", "strokes"])
def test_brush_missing_fields(key):
    m = brush()
    del m[key]
    with pytest.raises(WorkerError):
        validate(recipe([color_layer(mask=m)]))


@pytest.mark.parametrize("key", ["radius", "hardness", "opacity"])
@pytest.mark.parametrize("bad", [True, None, "0.5", float("nan"), float("inf"), -1, 1.001])
def test_stroke_numbers(key, bad):
    with pytest.raises(WorkerError):
        validate(recipe([color_layer(mask=brush([stroke(**{key: bad})]), enabled=False)]))


@pytest.mark.parametrize("change", [
    {"mode": "add"}, {"mode": []}, {"radius": .001999}, {"radius": .500001},
    {"unknown": 0}, {"points": []}, {"points": None}, {"points": [[0]]},
    {"points": [[0, 0, 0]]}, {"points": [[True, 0]]}, {"points": [[0, "1"]]},
    {"points": [[0, float("nan")]]}, {"points": [[-0.001, 0]]}, {"points": [[0, 1.001]]},
    {"points": [(0, 0)]}, {"points": [[0, 0]]*257},
])
def test_stroke_structure_and_points(change):
    with pytest.raises(WorkerError):
        validate(recipe([color_layer(mask=brush([{**stroke(), **change}]))]))


@pytest.mark.parametrize("key", ["mode", "radius", "hardness", "opacity", "points"])
def test_stroke_missing_fields(key):
    s = stroke()
    del s[key]
    with pytest.raises(WorkerError):
        validate(recipe([color_layer(mask=brush([s]))]))


def test_exact_budget_limits_count_disabled_zero_opacity_and_erasers():
    validate(recipe([color_layer(mask=brush([]))]))
    validate(recipe([color_layer(mask=brush([stroke([[0, 0]], radius=.002, hardness=0, opacity=0),
                                           stroke([[1, 1]], radius=.5, hardness=1, opacity=1)]))]))
    max_mask = brush([stroke([[.5, .5]]*32, opacity=0, mode="ERASE") for _ in range(64)])
    layers = [color_layer(mask=deepcopy(max_mask), id=str(i), enabled=False) for i in range(4)]
    assert len(validate(recipe(layers))["localAdjustments"]) == 4  # 8192 total, 2048 per mask.
    with pytest.raises(WorkerError):
        validate(recipe(layers+[color_layer(mask=brush([stroke([[.5, .5]])]))]))  # 8193
    max_mask["strokes"][0]["points"].append([.5, .5])
    with pytest.raises(WorkerError):
        validate(recipe([color_layer(mask=max_mask, enabled=False)]))  # 2049
    with pytest.raises(WorkerError):
        validate(recipe([color_layer(mask=brush([stroke([[0, 0]])]*65))]))
    validate(recipe([color_layer(mask=brush([stroke([[0, 0]]*256)]))]))
    eight = [color_layer(id=str(i), mask=brush([stroke([[0, 0]]*256)]*4)) for i in range(8)]
    validate(recipe(eight))  # All eight layers can consume 8192 points.


@pytest.mark.parametrize("bg", [
    None, [], {}, {"mode": "KEEP"}, {**background("KEEP"), "color": "#FFFFFF"},
    {**background("KEEP"), "foregroundMaskId": "r3"},
    {**background("TRANSPARENT"), "color": "#FFFFFF"},
    {**background("SOLID"), "backgroundBlobId": "asset"},
    background("TRANSPARENT", "missing"), background("SOLID", None),
    background("SOLID", ["r3"]), background("SOLID", color="#123"),
    background("SOLID", color="336699"), background("SOLID", color="#12345678"),
    background("SOLID", color="#12345G"), background("SOLID", color="#123456\n"),
    background("SOLID", color=True), {**background("KEEP"), "unknown": 1},
])
def test_exact_background_fields_and_references(bg):
    r = recipe()
    r["background"] = bg
    with pytest.raises(WorkerError):
        validate(r)


@pytest.mark.parametrize("mode", ["KEEP", "TRANSPARENT", "SOLID"])
@pytest.mark.parametrize("key", ["mode", "foregroundMaskId", "backgroundBlobId"])
def test_missing_background_fields(mode, key):
    bg = background(mode)
    del bg[key]
    with pytest.raises(WorkerError):
        validate(recipe(bg=bg))


def test_legacy_omission_and_brush_with_old_exposure_kind():
    r = recipe([])
    del r["background"]
    assert validate(r)["background"] == background("KEEP")
    old = {"id": "old", "kind": "LOCAL_EXPOSURE", "version": 1, "enabled": True,
           "exposureEv": 1, "mask": brush()}
    validate(recipe([old], background("TRANSPARENT", "old")))


def test_solid_requires_color():
    bg = background("SOLID")
    del bg["color"]
    with pytest.raises(WorkerError):
        validate(recipe(bg=bg))
