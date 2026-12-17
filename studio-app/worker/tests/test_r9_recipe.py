"""Strict PROTECTED_RADIAL@1 schema and unchanged recipe/layer budgets."""
from copy import deepcopy

import pytest

from r9_oracle import protected, radial, layer
from studio_worker.errors import WorkerError
from studio_worker.recipe import DEFAULTS, validate_mask, validate_recipe

KINDS = ["LOCAL_EXPOSURE", "LOCAL_COLOR", "LOCAL_RETOUCH", "LOCAL_TINT", "LOCAL_BLUR", "LOCAL_HEAL"]


def recipe(layers):
    result = deepcopy(DEFAULTS)
    result.update(source=dict(photoId="photo", originalSha256="a"*64, orientation=1),
                  localAdjustments=layers)
    return result


def validate(value):
    return validate_recipe(value, "photo", "a"*64)


def reject(mask):
    # Bad data must be rejected even if both the layer and all visible effects
    # are disabled, and even when a background references the disabled layer.
    for enabled, strength in [(True, None), (False, None), (False, 0)]:
        candidate = deepcopy(mask)
        if strength is not None and isinstance(candidate, dict) and "protection" in candidate:
            candidate["protection"] = strength
        r = recipe([layer(mask=candidate, enabled=enabled)])
        if not enabled:
            r["background"] = dict(mode="TRANSPARENT", foregroundMaskId="local", backgroundBlobId=None)
        with pytest.raises(WorkerError):
            validate(r)


@pytest.mark.parametrize("kind", KINDS)
@pytest.mark.parametrize("enabled", [True, False])
def test_roundtrip_all_local_kinds_background_and_no_mutation(kind, enabled):
    r = recipe([layer(kind, enabled=enabled)])
    r["background"] = dict(mode="TRANSPARENT", foregroundMaskId="local", backgroundBlobId=None)
    original = deepcopy(r)
    result = validate(r)
    assert result == original == r
    assert result["localAdjustments"][0]["mask"] is not r["localAdjustments"][0]["mask"]
    assert validate_mask(protected()) == 0


@pytest.mark.parametrize("key", list(protected()))
def test_missing_mask_field(key):
    mask = protected()
    del mask[key]
    reject(mask)


@pytest.mark.parametrize("key", list(protected()["features"][0]))
def test_missing_feature_field(key):
    mask = protected()
    del mask["features"][0][key]
    reject(mask)


@pytest.mark.parametrize("value", [None, True, False, 0, 2, -1, 1.0, "1", [], {}, float("nan"), float("inf")])
def test_strict_integer_mask_version(value):
    reject(protected(version=value))


@pytest.mark.parametrize("key", ["x1", "y1", "x2", "y2", "feather", "protection"])
@pytest.mark.parametrize("value", [True, False, None, "0.5", [], {}, float("nan"), float("inf"), -float("inf"), -.0001, 1.0001])
def test_outer_numeric_values(key, value):
    mask = protected(**{key: value})
    # Strength-zero masking is covered separately; do not overwrite the bad value.
    if key == "protection":
        for enabled in (True, False):
            with pytest.raises(WorkerError):
                validate(recipe([layer(mask=mask, enabled=enabled)]))
    else:
        reject(mask)


@pytest.mark.parametrize("key", ["x", "y", "rx", "ry", "angle"])
@pytest.mark.parametrize("value", [True, False, None, "0.1", [], {}, float("nan"), float("inf"), -float("inf")])
def test_feature_numeric_types_and_finiteness(key, value):
    mask = protected()
    mask["features"][1].update({key: value}, enabled=False)
    reject(mask)


@pytest.mark.parametrize("key,value", [("x", -.00001), ("x", 1.00001), ("y", -.01), ("y", 1.01),
    ("rx", 0), ("rx", .00999), ("rx", 1.00001), ("ry", 0), ("ry", .00999), ("ry", 1.00001),
    ("angle", -180.0001), ("angle", 180.0001)])
def test_feature_numeric_ranges(key, value):
    mask = protected()
    mask["features"][2][key] = value
    reject(mask)


@pytest.mark.parametrize("value", [None, 0, 1, "true", [], {}])
@pytest.mark.parametrize("field", ["inverted", "enabled"])
def test_boolean_fields(field, value):
    mask = protected()
    if field == "enabled":
        mask["features"][0][field] = value
    else:
        mask[field] = value
    reject(mask)


@pytest.mark.parametrize("value", [None, {}, "features", (), [], [protected()["features"][0]],
    protected()["features"][:2], protected()["features"]*2])
def test_exact_three_element_feature_list(value):
    reject(protected(features=value))


@pytest.mark.parametrize("value", [None, False, 1, "eye", [], {}])
def test_feature_must_be_object(value):
    mask = protected()
    mask["features"][1] = value
    reject(mask)


@pytest.mark.parametrize("ids", [("eye-2", "eye-1", "mouth"), ("eye-1", "eye-1", "mouth"),
    ("eye-1", "eye-2", "nose"), ("eye-1", "eye-2", None), (1, "eye-2", "mouth"),
    ([], "eye-2", "mouth"), ("EYE-1", "eye-2", "mouth")])
def test_exact_feature_ids_and_order(ids):
    mask = protected()
    for feature, name in zip(mask["features"], ids):
        feature["id"] = name
    reject(mask)


@pytest.mark.parametrize("where", ["mask", "feature"])
def test_unknown_fields(where):
    mask = protected()
    (mask if where == "mask" else mask["features"][0])["surprise"] = 1
    reject(mask)


@pytest.mark.parametrize("coords", [(0, 0, .0099, 1), (0, 0, 1, .0099), (.5, .5, .4, .8), (.2, .8, .9, .4)])
def test_invalid_radial_geometry(coords):
    reject(protected(**dict(zip(("x1", "y1", "x2", "y2"), coords))))


@pytest.mark.parametrize("start", [0, .1, .45, .99])
def test_minimum_box_uses_same_radial_boundary_tolerance(start):
    for span in (.01, .01-5e-13, .01-2e-12):
        m = protected(x1=start, y1=start, x2=start+span, y2=start+span)
        for candidate in (m, radial(m)):
            if span < .01-1e-12:
                with pytest.raises(WorkerError, match="INVALID_MASK_GEOMETRY"):
                    validate_mask(candidate)
            else:
                assert validate_mask(candidate) == 0


def test_closed_feature_extremes_and_holes_crossing_box_are_legal():
    m = protected(protection=0, feather=1)
    for i, feature in enumerate(m["features"]):
        feature.update(x=i % 2, y=(i+1) % 2, rx=1 if i else .01,
                       ry=.01 if i else 1, angle=-180 if i else 180, enabled=False)
    assert validate(recipe([layer(mask=m)]))["localAdjustments"][0]["mask"] == m


@pytest.mark.parametrize("kind", ["RADIAL", "LINEAR", "BRUSH"])
@pytest.mark.parametrize("extra", ["version", "protection", "features"])
def test_old_masks_not_upgraded_or_given_new_fields(kind, extra):
    m = radial(protected()) if kind != "BRUSH" else dict(kind="BRUSH", version=1, inverted=False, strokes=[])
    m["kind"] = kind
    expected = deepcopy(m)
    assert validate(recipe([layer(mask=m)]))["localAdjustments"][0]["mask"] == expected
    if kind == "BRUSH" and extra == "version":
        return
    m[extra] = protected()[extra]
    with pytest.raises(WorkerError):
        validate(recipe([layer(mask=m)]))


def test_eight_layer_limit_and_protection_does_not_consume_extra_layers():
    layers = [layer(id=f"face-{i}") for i in range(8)]
    assert len(validate(recipe(layers))["localAdjustments"]) == 8
    with pytest.raises(WorkerError):
        validate(recipe(layers+[layer(id="ninth")]))


def test_brush_point_budget_is_unchanged_in_mixed_recipe():
    stroke = dict(mode="ADD", radius=.1, hardness=.5, opacity=0, points=[[.5, .5]]*256)
    brush = dict(kind="BRUSH", version=1, inverted=False, strokes=[deepcopy(stroke) for _ in range(8)])
    layers = [layer(id=f"brush-{i}", mask=brush, enabled=False) for i in range(4)]+[layer()]
    assert len(validate(recipe(layers))["localAdjustments"]) == 5
    extra = dict(kind="BRUSH", version=1, inverted=False, strokes=[dict(stroke, points=[[.5, .5]])])
    with pytest.raises(WorkerError):
        validate(recipe(layers+[layer(id="extra", mask=extra, enabled=False)]))
