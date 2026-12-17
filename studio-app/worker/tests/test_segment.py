"""M3 subject/hair segmentation: real model, real alpha, real tiles."""
from copy import deepcopy
from pathlib import Path

import numpy as np
import pytest

from studio_worker import segment
from studio_worker.config import Limits
from studio_worker.errors import WorkerError
from studio_worker.imaging import decode_image, mask_weights, render
from studio_worker.recipe import DEFAULTS, validate_mask, validate_recipe

SAMPLE = Path(__file__).resolve().parent.parent.parent / "assets" / "samples" / "astronaut.png"


def sample_image():
    return decode_image(SAMPLE, Limits())


def test_large_frames_are_downscaled_before_inference():
    from PIL import Image
    big = Image.new("RGB", (6000, 4000), (120, 130, 140))
    try:
        pixels = segment._inference_pixels(big)
        assert pixels.shape == (683, 1024, 3)
        assert pixels.dtype == np.uint8
        assert pixels[0, 0].tolist() == [120, 130, 140]
    finally:
        big.close()


def test_model_is_verified_before_use():
    assert segment.MODEL_PATH.stat().st_size == segment.MODEL_BYTES
    segment._verified_model()


def test_subject_alpha_is_high_on_person_and_zero_in_sky():
    decoded = sample_image()
    try:
        table = segment.alpha_table("sha-subject", decoded.image)
        assert table.shape == (512, 512) and table.dtype == np.uint8
        assert int(table[4, 4]) < 40           # sky corner
        assert int(table[256, 256]) > 200      # torso
        assert 0.30 < float((table > 200).mean()) < 0.60
        assert float(table.mean()) / 255 < 0.55
    finally:
        decoded.image.close()


def test_hair_class_selects_a_smaller_region_than_the_subject():
    decoded = sample_image()
    try:
        subject = segment.alpha_table("sha-hair", decoded.image)
        hair = segment.alpha_table("sha-hair", decoded.image, ["hair"])
        assert hair.shape == subject.shape
        assert float(hair.mean()) < float(subject.mean())
        assert float(hair.mean()) > 0
    finally:
        decoded.image.close()


def test_alpha_is_cached_per_source_and_classes():
    decoded = sample_image()
    try:
        first = segment.alpha_table("sha-cache", decoded.image)
        second = segment.alpha_table("sha-cache", decoded.image)
        assert first is second
        other = segment.alpha_table("sha-cache-2", decoded.image)
        assert other is not first
    finally:
        decoded.image.close()


def test_empty_frame_reports_subject_not_found():
    from PIL import Image
    flat = Image.new("RGB", (256, 256), (240, 240, 240))
    try:
        with pytest.raises(WorkerError) as error:
            segment.alpha_table("sha-blank", flat)
        assert error.value.code == "SUBJECT_NOT_FOUND"
    finally:
        flat.close()


def test_recipe_accepts_alpha_mask_and_rejects_unknown_class():
    good = {"kind": "ALPHA", "version": 1, "inverted": False, "feather": .01, "classes": ["HAIR"]}
    assert validate_mask(good) == 0
    assert validate_mask({**good, "classes": []}) == 0
    for bad in ({**good, "classes": ["SKY"]}, {**good, "classes": "HAIR"},
                {**good, "version": 2}, {**good, "feather": .5}, {**good, "extra": 1}):
        with pytest.raises(WorkerError):
            validate_mask(bad)


def test_tile_sampling_matches_full_frame():
    table = (np.arange(64 * 64).reshape(64, 64) % 251).astype(np.uint8)
    mask = {"kind": "ALPHA", "version": 1, "inverted": False, "feather": 0,
            "classes": [], "alphaTable": table}
    full = mask_weights(mask, 256, 256, 0, 256, 0, 256)
    assert full.shape == (256, 256)
    for left, top, right, bottom in ((0, 0, 100, 40), (120, 60, 256, 128), (200, 200, 256, 256)):
        tile = mask_weights(mask, 256, 256, top, bottom, left, right)
        assert np.allclose(tile, full[top:bottom, left:right], atol=1e-6)
    inverted = mask_weights({**mask, "inverted": True}, 256, 256, 0, 256, 0, 256)
    assert np.allclose(inverted, 1 - full, atol=1e-6)


def test_render_with_alpha_background_keeps_person_and_clears_sky():
    decoded = sample_image()
    try:
        recipe = deepcopy(DEFAULTS)
        recipe["source"] = {"photoId": "p1", "originalSha256": "sha-render", "orientation": 1}
        recipe["localAdjustments"] = [{
            "id": "subject", "kind": "LOCAL_EXPOSURE", "version": 1, "enabled": False,
            "exposureEv": 0,
            "mask": {"kind": "ALPHA", "version": 1, "inverted": False, "feather": .01,
                     "classes": []}}]
        recipe["background"] = {"mode": "TRANSPARENT", "foregroundMaskId": "subject",
                                "backgroundBlobId": None}
        output = render(decoded, recipe, lambda stage, value: None)
        alpha = np.asarray(output)[..., 3]
        assert output.mode == "RGBA"
        assert int(alpha[4, 300]) <= 5          # sky above the head
        assert int(alpha[256, 256]) >= 250      # torso stays fully opaque
        assert int(alpha[4, 4]) < 60            # extreme corner is a soft, not solid, edge
        assert float((alpha > 250).mean()) > 0.25
        assert float((alpha < 5).mean()) > 0.40
    finally:
        decoded.image.close()


def test_alpha_mask_without_table_fails_and_render_attaches_one():
    mask = {"kind": "ALPHA", "version": 1, "inverted": False, "feather": 0, "classes": []}
    with pytest.raises(WorkerError) as error:
        mask_weights(mask, 32, 32, 0, 32, 0, 32)
    assert error.value.code == "SUBJECT_SEGMENT_MISSING"

    decoded = sample_image()
    try:
        recipe = deepcopy(DEFAULTS)
        recipe["source"] = {"photoId": "p1", "originalSha256": "sha-attach", "orientation": 1}
        recipe["localAdjustments"] = [{
            "id": "subject", "kind": "LOCAL_EXPOSURE", "version": 1, "enabled": False,
            "exposureEv": 0,
            "mask": dict(mask)}]
        recipe["background"] = {"mode": "TRANSPARENT", "foregroundMaskId": "subject",
                                "backgroundBlobId": None}
        output = render(decoded, recipe, lambda stage, value: None)
        attached = recipe["localAdjustments"][0]["mask"]["alphaTable"]
        assert attached.shape == (512, 512)
        assert np.asarray(output)[..., 3].max() >= 250
    finally:
        decoded.image.close()

def test_worker_child_environment_can_import_mediapipe():
    import subprocess
    import sys
    from studio_worker.process import child_environment
    result = subprocess.run(
        [sys.executable, "-c", "from mediapipe.tasks.python import vision; print('OK')"],
        cwd=Path(__file__).resolve().parent.parent, env=child_environment(False),
        capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=120)
    assert result.returncode == 0, result.stderr[-2000:]
    assert "OK" in result.stdout
