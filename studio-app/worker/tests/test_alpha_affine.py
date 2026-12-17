from copy import deepcopy
import numpy as np
import pytest
from studio_worker.imaging import mask_weights, prepared_mask, render
from studio_worker.masks import image_tiles
from studio_worker.recipe import validate_mask
from studio_worker.errors import WorkerError
from studio_worker import alpha_affine, segment
from test_alpha_transform import moved
from test_alpha_refine import recipe, stroke
from test_segment import sample_image


def affine(**over):
    return {**moved(0, 0), "version": 4, "scale": 1, "rotation": 0, **over}


def test_identity_retains_legacy_pixels_and_input_data():
    table = np.arange(221, dtype=np.uint8).reshape(13, 17)
    m = moved(.127, -.217, [stroke("ERASE", .5, .5), stroke("ADD", -.2, .4)], alphaTable=table)
    before = deepcopy(m)
    out = mask_weights({**m, "version": 4, "scale": 1, "rotation": 0}, 221, 79, 0, 79)
    np.testing.assert_array_equal(out, mask_weights(m, 221, 79, 0, 79))
    np.testing.assert_array_equal(table, before.pop("alphaTable"))
    assert {k:v for k,v in m.items() if k != "alphaTable"} == before


def test_clockwise_rotation_on_wide_image_uses_pixels_not_square_coordinates():
    table = np.zeros((60, 100), np.uint8); table[20:30, 60:70] = 255
    actual = mask_weights(affine(rotation=90, alphaTable=table), 100, 60, 0, 60)
    expected = np.zeros((60, 100), np.float32); expected[40:50, 50:60] = 1
    np.testing.assert_allclose(actual, expected, atol=1e-7, rtol=0)
    restored = mask_weights(affine(rotation=0, alphaTable=table), 100, 60, 0, 60)
    np.testing.assert_array_equal(restored, table/np.float32(255))


def test_scale_translation_clipping_and_repairs_are_composed_without_mutation():
    table = np.zeros((60, 100), np.uint8)
    m = affine(scale=2, rotation=90, offsetX=.1, offsetY=-.1,
               strokes=[stroke(x=.6,y=.5,radius=.04)], alphaTable=table)
    result = mask_weights(m, 100, 60, 0, 60)
    assert result[44,60] == 1
    assert result[30,60] == 0
    path = alpha_affine.strokes(m, 100, 60)[0]
    assert path["radius"] == .08
    assert path["points"][0] == pytest.approx([.6, .4+1/3])
    assert m["strokes"][0]["points"] == [[.6,.5]]
    np.testing.assert_array_equal(mask_weights({**m,"inverted":True},100,60,0,60),1-result)


@pytest.mark.parametrize("width,height", [(2111,259),(31,2200),(2200,31)])
@pytest.mark.parametrize("angle,scale", [(73,.25),(-127,4)])
def test_affine_tiles_match_whole_image(width,height,angle,scale):
    m = affine(rotation=angle, scale=scale, offsetX=.27, offsetY=-.14,
        strokes=[dict(stroke(radius=.08, hardness=.35), points=[[-2,.9],[3,-.1]]), stroke("ERASE",.5,.5,.2,.5)],
        alphaTable=np.arange(221,dtype=np.uint8).reshape(13,17))
    whole = mask_weights(m,width,height,0,height); actual = np.empty_like(whole)
    ready = prepared_mask(m,width,height)
    for l,t,r,b in image_tiles(width,height): actual[t:b,l:r] = mask_weights(ready,width,height,t,b,l,r)
    np.testing.assert_array_equal(actual,whole)


@pytest.mark.parametrize("key,values", [("scale",[None,True,"1",float("nan"),float("inf"),.249,4.001]), ("rotation",[None,True,"1",float("nan"),float("inf"),-180.01,180.01])])
def test_strict_affine_fields(key,values):
    for value in values:
        with pytest.raises(WorkerError): validate_mask(affine(**{key:value}))
    m = affine(); del m[key]
    with pytest.raises(WorkerError): validate_mask(m)


def test_only_affine_allows_inverse_mapped_points_and_radius():
    m = affine(strokes=[stroke(x=-100,y=100,radius=.0005)])
    assert validate_mask(m) == 1
    with pytest.raises(WorkerError): validate_mask(moved(strokes=m["strokes"]))
    assert validate_mask(affine(strokes=[stroke(radius=2)])) == 1
    for radius in [.00000249,2.001]:
        with pytest.raises(WorkerError): validate_mask(affine(strokes=[stroke(radius=radius)]))
    with pytest.raises(WorkerError): validate_mask(affine(strokes=[stroke(x=1e10)]))


def test_affine_transparent_render_preserves_rgb_and_source_alpha(monkeypatch):
    from PIL import Image
    decoded=sample_image(); original=decoded.image.convert("RGBA"); decoded.image.close(); decoded.image=original
    array=np.array(original); array[:,:80,3]=0; array[:,80:160,3]=128
    original.paste(Image.fromarray(array,"RGBA"))
    table=np.zeros((512,512),np.uint8);table[100:400,100:400]=255
    monkeypatch.setattr(segment,"alpha_table",lambda *a,**kw:table)
    try:
        with render(decoded,recipe(affine(rotation=25,scale=.8)),lambda *_:None) as result: out=np.array(result)
        assert not out[:,:80,3].any()
        assert (out[:,80:160,3]<=128).all()
        assert out[:,:,3].max()==255
        np.testing.assert_array_equal(out[:,:,:3],array[:,:,:3])
    finally: decoded.image.close()


@pytest.mark.parametrize("rotation,first,last", [(90,83,583),(-90,84,584)])
def test_quarter_turn_half_scale_has_stable_half_open_source_frame(rotation,first,last):
    table=np.full((512,512),255,np.uint8)
    actual=mask_weights(affine(rotation=rotation,scale=.5,alphaTable=table),1000,667,0,667)
    expected=np.zeros((667,1000),np.float32)
    expected[first:last,333:667]=1
    np.testing.assert_array_equal(actual,expected)
