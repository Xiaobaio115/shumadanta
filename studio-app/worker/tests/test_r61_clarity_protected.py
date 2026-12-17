"""R61 versioned clarity: frozen pixels, protections and full render semantics."""
from copy import deepcopy
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import uuid

import numpy as np
from PIL import Image
import pytest

from conftest import make_task, output_image
from studio_worker import clarity_protected as protected
from studio_worker import chroma_denoise
from studio_worker.creative import apply_detail, _box
from studio_worker.errors import WorkerError
from studio_worker.recipe import DEFAULTS, validate_recipe
from studio_worker.rendering import execute_task

METHOD = "CLARITY_PROTECTED_V1"
FIXTURE = json.loads((Path(__file__).parent / "fixtures/r61-clarity-replay.json").read_text("utf8"))


def pixels(size=(321, 289), mode="RGBA"):
    w, h = size
    y, x = np.mgrid[:h, :w]
    rgb = np.stack([(3*x+y)%256, (x+2*y)%256, ((x//19+y//23)%2)*180+35], axis=-1).astype("uint8")
    if mode == "RGB":
        return rgb
    alpha = np.full((h,w),255,dtype="uint8")
    alpha[:,w//2-4:w//2+4] = 128
    alpha[:,:11] = 0
    alpha[h//2:h//2+2,:] = 0
    return np.dstack([rgb,alpha])


def recipe():
    result = deepcopy(DEFAULTS)
    result["source"] = dict(photoId="p", originalSha256="a"*64, orientation=1)
    return result


def validate(value):
    return validate_recipe(value, "p", "a"*64)


def digest(image):
    return hashlib.sha256(image.tobytes()).hexdigest()


def next_attempt(task):
    task = deepcopy(task)
    task["attemptId"] = str(uuid.uuid4())
    task["outputPrefix"] = f"tmp/{task['job']['id']}/{task['attemptId']}/"
    return task


def test_omitted_method_preserves_preintegration_normalization_and_hash():
    value = recipe()
    value["detail"].update(denoise=.35, clarity=.3)
    normalized = validate(value)
    assert normalized == FIXTURE["legacyNormalizedRecipe"]
    canonical = json.dumps(normalized, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()
    assert hashlib.sha256(canonical).hexdigest() == FIXTURE["legacyNormalizedRecipeSha256"]
    assert "clarityMethod" not in normalized["detail"]
    assert "clarityMethod" not in DEFAULTS["detail"]


@pytest.mark.parametrize("amount", [0, .3, 1])
def test_optional_method_roundtrips_without_injecting_defaults(amount):
    value = recipe()
    value["detail"].update(clarity=amount, clarityMethod=METHOD)
    normalized = validate(value)
    assert normalized["detail"]["clarityMethod"] == METHOD
    assert validate(normalized) == normalized
    normalized["detail"]["clarity"] = .7
    assert value["detail"]["clarity"] == amount


@pytest.mark.parametrize("amount", [0, .3])
@pytest.mark.parametrize("bad", [None, True, False, 0, 1, [], {}, "", "RESIDUAL_BOUNDED_V1", "CLARITY_PROTECTED_V2"])
def test_explicit_invalid_method_rejected_even_at_zero(amount, bad):
    value = recipe()
    value["detail"].update(clarity=amount, clarityMethod=bad)
    with pytest.raises(WorkerError) as error:
        validate(value)
    assert error.value.code == "INVALID_RECIPE_PARAMETER"


@pytest.mark.parametrize("case", FIXTURE["cases"], ids=lambda c: f"{c['mode']}-{c['size']}")
def test_frozen_candidate_equivalence_and_legacy_pixel_replay(case):
    source = Image.fromarray(pixels(case["size"], case["mode"]))
    assert digest(apply_detail(source, dict(clarity=.3, clarityMethod=METHOD))) == case["candidateSha256"]
    assert digest(apply_detail(source, dict(clarity=.3))) == case["legacyClaritySha256"]
    assert digest(apply_detail(source, dict(denoise=.35, clarity=.3))) == case["legacyDenoiseAndClaritySha256"]


@pytest.mark.parametrize("mode", ["RGB", "RGBA"])
def test_zero_identity_and_input_metadata(mode):
    source = Image.fromarray(pixels(mode=mode))
    source.info["icc_profile"] = b"fixture-profile"
    before = source.tobytes()
    original_info = deepcopy(source.info)
    assert protected.apply(source, 0) is source
    assert apply_detail(source, dict(clarity=0, clarityMethod=METHOD)) is source
    result = protected.apply(source, .3)
    assert result.info == original_info
    assert source.info == original_info
    assert source.tobytes() == before


@pytest.mark.parametrize("mode", ["RGB", "RGBA"])
def test_whole_frame_and_alternate_tile_boundaries_match(monkeypatch, mode):
    source = Image.fromarray(pixels(mode=mode))
    expected = np.asarray(protected.apply(source, .3))
    monkeypatch.setattr(protected, "tiles", lambda w,h: iter([(0,0,w,h)]))
    np.testing.assert_array_equal(expected, np.asarray(protected.apply(source,.3)))
    monkeypatch.setattr(protected, "tiles", lambda w,h: ((x,y,min(x+73,w),min(y+73,h)) for y in range(0,h,73) for x in range(0,w,73)))
    np.testing.assert_array_equal(expected, np.asarray(protected.apply(source,.3)))


@pytest.mark.parametrize("amount", [.3, 1])
def test_direction_gain_alpha_fallback_and_hidden_rgb(amount):
    array = pixels()
    source = Image.fromarray(array)
    actual = np.asarray(protected.apply(source, amount))
    legacy = np.asarray(apply_detail(source, dict(clarity=amount)))
    delta = actual[...,:3].astype("int32") - array[...,:3]
    old_delta = legacy[...,:3].astype("int32") - array[...,:3]
    assert np.all(delta * old_delta >= 0)
    assert np.all(np.abs(delta) <= np.abs(old_delta))
    assert np.any(delta != 0)  # Protection must not silently disable enhancement.
    alpha = array[...,3]
    np.testing.assert_array_equal(actual[...,3], alpha)
    np.testing.assert_array_equal(actual[alpha==0], array[alpha==0])
    unsafe = _box(alpha.astype(float)/255, 5) < 1-1e-12
    np.testing.assert_array_equal(actual[unsafe], legacy[unsafe])
    alternate = array.copy()
    alternate[alpha==0,:3] = 255-alternate[alpha==0,:3]
    changed = np.asarray(protected.apply(Image.fromarray(alternate),amount))
    np.testing.assert_array_equal(changed[alpha>0], actual[alpha>0])


@pytest.mark.parametrize("size", [(1,1), (1,37), (33,1)])
def test_small_images_and_flat_fields(size):
    source = Image.new("RGBA", size, (83,127,191,255))
    np.testing.assert_array_equal(np.asarray(source), np.asarray(protected.apply(source,.3)))


def test_color_then_legacy_denoise_then_protected_clarity_order():
    source = Image.fromarray(pixels((93,71)))
    color = dict(method="CHROMA_LOCAL_V1", amount=.75)
    first = chroma_denoise.apply(source,.75)
    second = apply_detail(first,dict(denoise=.35))
    expected = protected.apply(second,.3)
    actual = apply_detail(source,dict(colorDenoise=color,denoise=.35,clarity=.3,clarityMethod=METHOD))
    np.testing.assert_array_equal(np.asarray(actual),np.asarray(expected))
    np.testing.assert_array_equal(np.asarray(apply_detail(source,dict(denoise=.35))),
                                  np.asarray(apply_detail(source,dict(denoise=.35,clarity=0,clarityMethod=METHOD))))


def test_progress_cancellation_propagates_and_input_stays_immutable():
    source = Image.fromarray(pixels())
    before = source.tobytes()
    calls = []
    class Cancelled(Exception):
        pass
    def stop(stage, value):
        calls.append((stage,value))
        raise Cancelled()
    with pytest.raises(Cancelled):
        apply_detail(source,dict(clarity=.3,clarityMethod=METHOD),stop)
    assert len(calls) == 1 and calls[0][0] == "DETAIL"
    assert .749 <= calls[0][1] <= .75
    assert source.tobytes() == before


@pytest.mark.parametrize("mode", ["RGB", "RGBA"])
@pytest.mark.parametrize("amount", [0, .3])
def test_fast_uses_native_grid_only_for_positive_amount_and_matches_exact(data, limits, mode, amount):
    task = make_task(data,pixels((321,289),mode),kind="PREVIEW")
    request = task["job"]["request"]
    request.update(previewQuality="FAST",maxEdge=64)
    request["recipe"]["detail"].update(clarity=amount,clarityMethod=METHOD)
    fast = execute_task(task,data,limits)
    assert fast["metrics"]["requestedPreviewQuality"] == "FAST"
    assert fast["metrics"]["effectivePreviewQuality"] == ("EXACT" if amount else "FAST")
    assert fast["metrics"]["workingWidth"] == (321 if amount else 64)
    if amount:
        exact_task = next_attempt(task)
        exact_task["job"]["request"]["previewQuality"] = "EXACT"
        exact = execute_task(exact_task,data,limits)
        np.testing.assert_array_equal(output_image(data,fast),output_image(data,exact))


def test_exact_preview_matches_full_export_and_fresh_process_saved_recipe(data, limits, tmp_path):
    task = make_task(data,pixels((321,289)),kind="EXPORT")
    task["job"]["request"]["recipe"]["detail"].update(denoise=.35,clarity=.3,clarityMethod=METHOD)
    exported = execute_task(task,data,limits)
    with Image.open(data/exported["outputs"][0]["tempKey"]) as image:
        expected = image.copy()
    expected.thumbnail((64,64),Image.Resampling.LANCZOS)
    preview = next_attempt(task)
    preview["job"]["type"] = "PREVIEW"
    preview["job"]["request"].update(previewQuality="FAST",maxEdge=64)
    np.testing.assert_array_equal(output_image(data,execute_task(preview,data,limits)),np.asarray(expected))
    # Persist the actual normalized recipe, reload it in an independent interpreter.
    saved = tmp_path/"saved-recipe.json"
    saved.write_text(json.dumps(validate_recipe(task["job"]["request"]["recipe"],task["job"]["photoId"],task["input"]["sha256"])),encoding="utf8")
    replay = next_attempt(task)
    replay["job"]["request"]["recipe"] = json.loads(saved.read_text("utf8"))
    env = os.environ.copy()
    env["PYTHONPATH"] = str(Path(__file__).resolve().parents[1])
    code = "import json,sys;from studio_worker.rendering import execute_task;from studio_worker.config import Limits;p=json.load(sys.stdin);print(json.dumps(execute_task(p['task'],p['root'],Limits())))"
    done = subprocess.run([sys.executable,"-B","-c",code],input=json.dumps(dict(task=replay,root=str(data))),text=True,capture_output=True,env=env,timeout=60)
    assert done.returncode == 0, done.stderr
    result = json.loads(done.stdout)
    np.testing.assert_array_equal(output_image(data,result),output_image(data,exported))
    with Image.open(data/exported["outputs"][0]["tempKey"]) as first, Image.open(data/result["outputs"][0]["tempKey"]) as second:
        assert first.mode == second.mode and first.size == second.size
        a, b = first.info["icc_profile"], second.info["icc_profile"]
        # Existing imaging.SRGB_PROFILE is generated per interpreter with an ICC
        # creation timestamp (bytes 24:36). Pixel replay is exact; this pre-existing
        # metadata variability prevents a claim of byte-identical PNG files.
        assert a[:24] + a[36:] == b[:24] + b[36:]
