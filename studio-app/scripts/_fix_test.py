from pathlib import Path
p = Path("worker/tests/test_segment.py")
t = p.read_text(encoding="utf-8")
start = t.index("def test_render_rejects_alpha_mask_without_table():")
new = '''def test_alpha_mask_without_table_fails_and_render_attaches_one():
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
'''
p.write_text(t[:start] + new, encoding="utf-8")
print("ok")
