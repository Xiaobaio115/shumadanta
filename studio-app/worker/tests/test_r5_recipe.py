from copy import deepcopy
import hashlib
from importlib.machinery import SourceFileLoader
from importlib.util import module_from_spec, spec_from_loader
import json
from pathlib import Path

import pytest
from studio_worker.errors import WorkerError
from studio_worker.recipe import DEFAULTS, validate_recipe
from r5_oracle import point


def recipe(points=None):
    r = deepcopy(DEFAULTS)
    r["source"] = dict(photoId="photo", originalSha256="a"*64, orientation=1)
    r["geometry"]["manualControlPoints"] = [point()] if points is None else points
    return r


def validate(r):
    return validate_recipe(r, "photo", "a"*64)


@pytest.mark.parametrize("key", ["x", "y", "dx", "dy", "radius", "strength"])
@pytest.mark.parametrize("bad", [True, False, None, "0.1", [], {}, float("nan"), float("inf"), -float("inf"), 10**1000])
@pytest.mark.parametrize("enabled", [False, True])
def test_strict_number_types_even_disabled(key, bad, enabled):
    with pytest.raises(WorkerError):
        validate(recipe([point(**{key: bad, "enabled": enabled})]))


@pytest.mark.parametrize("key,bad", [("x", -.00001), ("x", 1.00001), ("y", -.00001), ("y", 1.00001),
    ("dx", -.150001), ("dx", .150001), ("dy", -.150001), ("dy", .150001),
    ("radius", .019999), ("radius", .500001), ("strength", -.00001), ("strength", 1.00001)])
def test_numeric_ranges(key, bad):
    with pytest.raises(WorkerError):
        validate(recipe([point(**{key: bad, "enabled": False})]))


@pytest.mark.parametrize("key", list(point()))
def test_every_field_required(key):
    p = point(enabled=False)
    del p[key]
    with pytest.raises(WorkerError):
        validate(recipe([p]))


@pytest.mark.parametrize("key,bad", [("id", ""), ("id", " \t\n"), ("id", "\u3000"), ("id", None),
    ("id", 123), ("id", "🙂"*101), ("id", []), ("kind", "translate"), ("kind", "WARP"),
    ("kind", None), ("kind", []), ("version", True), ("version", 1.0), ("version", "1"),
    ("version", 2), ("version", None), ("enabled", 1), ("enabled", 0), ("enabled", "true"),
    ("enabled", None), ("future", 0)])
def test_strict_metadata_unknown_fields(key, bad):
    with pytest.raises(WorkerError):
        validate(recipe([point(**{key: bad})]))


@pytest.mark.parametrize("bad", [None, [], 0, {}, {"targets": []}, {"manualControlPoints": []},
    {"targets": [], "manualControlPoints": [], "future": []},
    {"targets": {}, "manualControlPoints": []}, {"targets": [], "manualControlPoints": {}},
    {"targets": [], "manualControlPoints": None}, {"targets": [], "manualControlPoints": [None]}])
def test_geometry_structure(bad):
    r = recipe()
    r["geometry"] = bad
    with pytest.raises(WorkerError):
        validate(r)


def test_nonempty_targets_still_unsupported():
    r = recipe()
    r["geometry"]["targets"] = [{}]
    with pytest.raises(WorkerError) as caught:
        validate(r)
    assert caught.value.code == "UNSUPPORTED_FEATURE"


@pytest.mark.parametrize("p", [point(x=0, y=1, dx=-.15, dy=0, radius=.5, strength=0),
    point(x=1, y=0, dx=0, dy=.15, radius=.3, strength=1),
    point(dx=.01, dy=0, radius=.02), point(dx=.09, dy=.12, radius=.5),
    point(dx=.05+5e-13, dy=0, radius=.1), point(id="🙂"*100)])
def test_valid_inclusive_bounds_and_unicode(p):
    r = recipe([p])
    assert validate(r) == r
    output = validate(r)
    output["geometry"]["manualControlPoints"][0]["x"] = .12345
    assert r["geometry"]["manualControlPoints"][0]["x"] == p["x"]


@pytest.mark.parametrize("p", [point(dx=.05+2e-12, dy=0, radius=.1),
    point(dx=.11, dy=.11, radius=.5), point(dx=.011, dy=0, radius=.02)])
def test_displacement_norm(p):
    with pytest.raises(WorkerError):
        validate(recipe([p]))


def test_sixteen_limit_duplicate_and_order():
    points = [point(id=str(i), x=i/16) for i in range(16)]
    assert validate(recipe(points))["geometry"]["manualControlPoints"] == points
    with pytest.raises(WorkerError):
        validate(recipe(points+[point(id="17", enabled=False)]))
    with pytest.raises(WorkerError):
        validate(recipe([point(id="🙂"), point(id="🙂", enabled=False)]))


def test_omitted_defaults_and_old_canonical_hash():
    path = Path(__file__).resolve().parents[1]/"verification/r5/r4-recipe.py.txt"
    loader = SourceFileLoader("studio_worker.r4_recipe", str(path))
    old = module_from_spec(spec_from_loader(loader.name, loader))
    loader.exec_module(old)
    for nodes in ([], [{"id": "color", "kind": "BASIC_COLOR", "version": 1, "params": {"exposureEv": .3}}]):
        r = recipe([])
        r["colorNodes"] = nodes
        for omitted in (False, True):
            if omitted:
                del r["geometry"]
            before, after = old.validate_recipe(r, "photo", "a"*64), validate(r)
            assert before == after
            canonical = lambda v: hashlib.sha256(json.dumps(v, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()).hexdigest()
            assert canonical(before) == canonical(after)
