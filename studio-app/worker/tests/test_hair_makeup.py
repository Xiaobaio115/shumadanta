from copy import deepcopy
import numpy as np
import pytest
from studio_worker import segment
from studio_worker.errors import WorkerError
from studio_worker.imaging import render
from studio_worker.recipe import DEFAULTS
from test_segment import sample_image


def recipe(enabled=True, amount=.5, background=False):
    value = deepcopy(DEFAULTS)
    value["source"] = {"photoId": "p1", "originalSha256": "hair-r18", "orientation": 1}
    value["localAdjustments"] = [{
        "id": "auto-hair", "kind": "LOCAL_TINT", "version": 1, "enabled": enabled,
        "mask": {"kind": "ALPHA", "version": 1, "inverted": False, "feather": 0, "classes": ["HAIR"]},
        "params": {"color": "#76503B", "amount": amount, "preserveLuminance": True}}]
    if background:
        value["background"] = {"mode": "TRANSPARENT", "foregroundMaskId": "auto-hair", "backgroundBlobId": None}
    return value


@pytest.mark.parametrize("enabled,amount", [(False, .5), (True, 0), (False, 0)])
def test_noop_hair_restores_pixels_without_requiring_segmentation(monkeypatch, enabled, amount):
    def unavailable(*args, **kwargs):
        pytest.fail("Inactive hair layer should not run segmentation")
    monkeypatch.setattr(segment, "alpha_table", unavailable)
    decoded = sample_image()
    try:
        base = recipe(); base["localAdjustments"] = []
        with render(decoded, base, lambda *_: None) as expected:
            with render(decoded, recipe(enabled, amount), lambda *_: None) as actual:
                assert np.array_equal(np.asarray(actual), np.asarray(expected))
    finally:
        decoded.image.close()


@pytest.mark.parametrize("enabled,amount,background", [(True, .5, False), (False, .5, True), (True, 0, True)])
def test_active_tint_or_background_still_requires_real_alpha(monkeypatch, enabled, amount, background):
    def unavailable(*args, **kwargs):
        raise WorkerError("SUBJECT_NOT_FOUND")
    monkeypatch.setattr(segment, "alpha_table", unavailable)
    decoded = sample_image()
    try:
        with pytest.raises(WorkerError) as caught:
            render(decoded, recipe(enabled, amount, background), lambda *_: None)
        assert caught.value.code == "SUBJECT_NOT_FOUND"
    finally:
        decoded.image.close()
