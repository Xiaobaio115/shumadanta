from copy import deepcopy
import numpy as np
import pytest
from studio_worker.imaging import mask_weights, prepared_mask, render
from studio_worker.masks import image_tiles
from studio_worker.recipe import validate_mask, validate_recipe, DEFAULTS
from studio_worker.errors import WorkerError
from studio_worker import segment
from test_segment import sample_image


def stroke(mode="ADD", x=.2, y=.2, radius=.05, opacity=1, hardness=1):
    return dict(mode=mode, radius=radius, hardness=hardness, opacity=opacity, points=[[x, y]])


def mask(strokes=None, **over):
    return dict(kind="ALPHA", version=2, inverted=False, feather=0, classes=[],
                strokes=strokes or [], **over)


def recipe(m):
    r=deepcopy(DEFAULTS)
    r["source"]={"photoId":"p", "originalSha256":"r19-alpha", "orientation":1}
    r["localAdjustments"]=[dict(id="subject", kind="LOCAL_EXPOSURE", version=1, enabled=False, exposureEv=0, mask=m)]
    r["background"]=dict(mode="TRANSPARENT", foregroundMaskId="subject", backgroundBlobId=None)
    return r


def test_ordered_repairs_restore_erase_and_invert_without_changing_model_cache():
    table=np.full((80, 120), 128, np.uint8)
    m=mask([stroke("ERASE", .5, .5, .2), stroke("ADD", .5, .5, .1, .5)], alphaTable=table)
    w=mask_weights(m,120,80,0,80)
    assert w[40,60] == .5
    assert w[40,70] == 0
    assert w[0,0] == pytest.approx(128/255)
    assert np.all(table == 128)
    inverted=mask_weights({**m,"inverted":True},120,80,0,80)
    np.testing.assert_array_equal(inverted,1-w)


@pytest.mark.parametrize("width,height", [(2111,259),(31,2200),(2200,31)])
def test_repairs_cross_tiles_without_seams(width,height):
    m=mask([dict(stroke(radius=.08,hardness=.35,opacity=.6),points=[[.02,.03],[.9,.8]]),
            stroke("ERASE",.5,.5,.3,.4,.6)], alphaTable=np.arange(221,dtype=np.uint8).reshape(13,17))
    whole=mask_weights(m,width,height,0,height)
    actual=np.empty_like(whole)
    ready=prepared_mask(m,width,height)
    for l,t,r,b in image_tiles(width,height): actual[t:b,l:r]=mask_weights(ready,width,height,t,b,l,r)
    np.testing.assert_allclose(actual,whole,atol=1e-7,rtol=0)


def test_legacy_and_empty_refinements_are_identical():
    m=mask(alphaTable=np.arange(80,dtype=np.uint8).reshape(8,10))
    legacy={k:v for k,v in m.items() if k!="strokes"}; legacy["version"]=1
    np.testing.assert_array_equal(mask_weights(m,100,70,0,70),mask_weights(legacy,100,70,0,70))


@pytest.mark.parametrize("bad", [None, {}, [stroke(radius=0)], [stroke(opacity=2)], [dict(stroke(),points=[])],
    [dict(stroke(),points=[[float("nan"),.5]])], [dict(stroke(),unknown=True)], [stroke()]*65,
    [dict(stroke(),points=[[.2,.2]]*256)]*9])
def test_invalid_strokes_are_rejected_even_on_disabled_background_layer(bad):
    m=mask(); m["strokes"]=bad
    with pytest.raises(WorkerError): validate_recipe(recipe(m), "p", "r19-alpha")


@pytest.mark.parametrize("version", [True,2.0,"2",3])
def test_version_is_strict(version):
    m=mask(); m["version"]=version
    with pytest.raises(WorkerError): validate_mask(m)


def test_version_one_must_not_carry_repairs_and_version_two_requires_them():
    m=mask(); m["version"]=1
    with pytest.raises(WorkerError): validate_mask(m)
    m["version"]=2; del m["strokes"]
    with pytest.raises(WorkerError): validate_mask(m)


def test_aggregate_budget_counts_alpha_and_brush_layers():
    m=mask([dict(stroke(),points=[[.2,.2]]*256)]*8)
    assert validate_mask(m)==2048
    r=recipe(m)
    r["localAdjustments"]=[dict(deepcopy(r["localAdjustments"][0]),id=f"s{i}") for i in range(5)]
    with pytest.raises(WorkerError): validate_recipe(r, "p", "r19-alpha")


def test_real_model_background_repairs_only_change_brush_footprints():
    decoded=sample_image()
    try:
        initial=recipe(mask())
        validate_recipe(initial, "p", "r19-alpha")
        with render(decoded,deepcopy(initial),lambda *_:None) as im: before=np.asarray(im).copy()
        repaired=recipe(mask([stroke("ADD",.08,.08,.04),stroke("ERASE",.5,.5,.04)]))
        with render(decoded,repaired,lambda *_:None) as im: after=np.asarray(im).copy()
        assert before[41,41,3] < 50 and after[41,41,3] == 255
        assert before[256,256,3] > 200 and after[256,256,3] == 0
        y,x=np.ogrid[:512,:512]
        outside=((x+.5-40.96)**2+(y+.5-40.96)**2>20.48**2)&((x+.5-256)**2+(y+.5-256)**2>20.48**2)
        np.testing.assert_array_equal(before[outside],after[outside])
        np.testing.assert_array_equal(before[:,:,:3],after[:,:,:3])
    finally: decoded.image.close()


def test_failed_model_is_not_replaced_by_brush_fallback(monkeypatch):
    def fail(*a,**kw): raise WorkerError("SUBJECT_NOT_FOUND")
    monkeypatch.setattr(segment,"alpha_table",fail)
    decoded=sample_image()
    try:
        with pytest.raises(WorkerError,match="SUBJECT_NOT_FOUND"):
            render(decoded,recipe(mask([stroke()])),lambda *_:None)
    finally: decoded.image.close()


@pytest.mark.parametrize("inverted", [False, True])
def test_refinement_never_resurrects_transparent_source_pixels(monkeypatch, inverted):
    from PIL import Image
    decoded=sample_image()
    alpha=np.full((512,512),128,np.uint8); alpha[:128,:]=0; alpha[384:,:]=255
    decoded.image.putalpha(Image.fromarray(alpha))
    monkeypatch.setattr(segment,"alpha_table",lambda *args,**kwargs: np.full((512,512),255,np.uint8))
    m=mask([stroke("ERASE",.5,.5,.1)]); m["inverted"]=inverted
    try:
        with render(decoded,recipe(m),lambda *_:None) as im: output=np.array(im)
        assert not output[:128,:,3].any()
        assert output[256,256,3] == (128 if inverted else 0)
        assert output[200,20,3] == (0 if inverted else 128)
        assert output[450,20,3] == (0 if inverted else 255)
        np.testing.assert_array_equal(output[:,:,:3],np.asarray(decoded.image)[:,:,:3])
    finally: decoded.image.close()
