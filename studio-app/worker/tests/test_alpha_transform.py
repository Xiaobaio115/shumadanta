from copy import deepcopy
import numpy as np
import pytest
from studio_worker.imaging import mask_weights, prepared_mask, render
from studio_worker.masks import image_tiles
from studio_worker.recipe import validate_mask, validate_recipe
from studio_worker.errors import WorkerError
from studio_worker import segment
from test_alpha_refine import mask as refined, recipe, stroke
from test_segment import sample_image


def moved(dx=.2, dy=0, strokes=None, **over):
    return {**refined(strokes), "version":3, "offsetX":dx, "offsetY":dy, **over}


def test_move_model_and_repairs_together_without_wrap_or_clipping_paths():
    table=np.zeros((100,100),np.uint8); table[30:70,30:70]=255
    strokes=[stroke("ERASE",.5,.5,.05),stroke("ADD",.1,.1,.05)]
    base=mask_weights(refined(strokes,alphaTable=table),100,100,0,100)
    m=moved(.2,-.1,strokes,alphaTable=table)
    result=mask_weights(m,100,100,0,100)
    expected=np.zeros_like(base);expected[:90,20:]=base[10:,:80]
    np.testing.assert_allclose(result,expected,atol=1e-7,rtol=0)
    np.testing.assert_array_equal(mask_weights({**m,"inverted":True},100,100,0,100),1-result)
    assert m["strokes"]==strokes
    restored=mask_weights({**m,"offsetX":0,"offsetY":0},100,100,0,100)
    np.testing.assert_array_equal(restored,base)


@pytest.mark.parametrize("width,height",[(2111,259),(31,2200),(2200,31)])
def test_fractional_translations_match_across_tiles(width,height):
    m=moved(.127,-.217,[dict(stroke(radius=.08,hardness=.35),points=[[-.1,.9],[.9,-.1]]),stroke("ERASE",.5,.5,.2,.5)],alphaTable=np.arange(221,dtype=np.uint8).reshape(13,17))
    whole=mask_weights(m,width,height,0,height);actual=np.empty_like(whole)
    ready=prepared_mask(m,width,height)
    for l,t,r,b in image_tiles(width,height):actual[t:b,l:r]=mask_weights(ready,width,height,t,b,l,r)
    np.testing.assert_array_equal(actual,whole)


@pytest.mark.parametrize("value",[None,True,".2",float("nan"),float("inf"),-1.001,1.001])
def test_invalid_offsets_rejected_even_when_layer_disabled(value):
    with pytest.raises(WorkerError):validate_recipe(recipe(moved(value)),"p","r19-alpha")


def test_schema_only_allows_local_outside_points_on_v3():
    local=stroke(x=-.8,y=1.8);m=moved(.8,-.8,[local]); assert validate_mask(m)==1
    with pytest.raises(WorkerError):validate_mask(refined([local]))
    with pytest.raises(WorkerError):validate_mask(moved(strokes=[stroke(x=-1.01)]))
    for key in ("offsetX","offsetY","strokes"):
        bad=m.copy();del bad[key]
        with pytest.raises(WorkerError):validate_mask(bad)
    with pytest.raises(WorkerError):validate_mask({**m,"version":2})


def test_add_after_move_uses_visible_destination_and_survives_reset():
    table=np.zeros((80,100),np.uint8)
    m=moved(.8,0,[stroke(x=-.7,y=.5,radius=.05)],alphaTable=table)
    assert mask_weights(m,100,80,0,80)[40,10]==1
    assert not mask_weights({**m,"offsetX":0},100,80,0,80).any()
    assert mask_weights(m,100,80,0,80)[40,10]==1


def test_zero_offset_is_identical_to_v2_and_does_not_mutate_model_cache():
    table=np.arange(80,dtype=np.uint8).reshape(8,10);before=table.copy();strokes=[stroke()]
    np.testing.assert_array_equal(mask_weights(moved(0,0,strokes,alphaTable=table),100,70,0,70),mask_weights(refined(strokes,alphaTable=table),100,70,0,70))
    mask_weights(moved(-.6,.7,strokes,alphaTable=table),100,70,0,70)
    np.testing.assert_array_equal(table,before)


def test_render_preserves_source_alpha_and_rgb_at_destination(monkeypatch):
    from PIL import Image
    decoded=sample_image(); original=decoded.image.convert("RGBA"); decoded.image.close(); decoded.image=original
    array=np.array(original); array[:,:80,3]=0; array[:,80:160,3]=128
    original.paste(Image.fromarray(array,"RGBA"))
    table=np.zeros((512,512),np.uint8);table[100:400,100:400]=255
    monkeypatch.setattr(segment,"alpha_table",lambda *a,**kw:table)
    try:
        r=recipe(moved(-.15,0));validate_recipe(r,"p","r19-alpha")
        with render(decoded,deepcopy(r),lambda *_:None) as result:out=np.array(result)
        assert not out[:,:80,3].any()
        assert out[200,100,3]==128 and out[200,200,3]==255
        np.testing.assert_array_equal(out[:,:,:3],array[:,:,:3])
    finally:decoded.image.close()
