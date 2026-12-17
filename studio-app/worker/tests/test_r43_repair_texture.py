"""Behavioral gates for explicit texture repair; legacy pixel oracle stays independent."""
from copy import deepcopy
import numpy as np
import pytest
from PIL import Image
import studio_worker.creative as creative
from studio_worker.errors import WorkerError
from test_r6_pixels import draw, layer, source
from test_r6_recipe import recipe, validate
from r6_reference import mask_image, local as reference_local


def repair(**params):
    item = layer('LOCAL_HEAL', **{'method':'TEXTURE_V1', **params})
    item['mask'] = dict(kind='RADIAL', x1=.1, y1=.2, x2=.45, y2=.8, feather=.5, inverted=False)
    return item


def test_legacy_absence_survives_validation_and_keeps_independent_pixel_oracle():
    item = layer('LOCAL_HEAL')
    out = validate(recipe(localAdjustments=[item]))
    assert 'method' not in out['localAdjustments'][0]['params']
    a = source()
    np.testing.assert_array_equal(draw(a, localAdjustments=[item]), reference_local(a,item))
    item['params']['method'] = 'TEXTURE_V1'
    out = validate(recipe(localAdjustments=[item]))
    assert out['localAdjustments'][0] == item
    assert validate(out) == out


@pytest.mark.parametrize('bad',[None, True, 1, [], {}, '', 'CLONE', 'TEXTURE_V3'])
def test_unknown_method_rejected_even_zero_disabled(bad):
    item = repair(method=bad, amount=0)
    item['enabled'] = False
    with pytest.raises(WorkerError):
        validate(recipe(localAdjustments=[item]))


@pytest.mark.parametrize('condition',['zero', 'disabled', 'unsampled'])
def test_neutral_texture_keeps_every_original_byte(condition):
    item = repair()
    if condition == 'zero': item['params']['amount'] = 0
    if condition == 'disabled': item['enabled'] = False
    if condition == 'unsampled': item['params'].update(sourceOffsetX=0,sourceOffsetY=0)
    a = source(31,43)
    np.testing.assert_array_equal(draw(a, localAdjustments=[item]), a)


@pytest.mark.parametrize('size',[(1,1),(1,19),(19,1),(31,43),(273,531)])
def test_support_alpha_hidden_rgb_and_input_immutability(size):
    a = source(*size); untouched = a.copy(); item = repair()
    out = draw(a, localAdjustments=[item]); selected = mask_image(item['mask'],a.shape[1],a.shape[0])>0
    np.testing.assert_array_equal(out[~selected], a[~selected])
    np.testing.assert_array_equal(out[...,3], a[...,3])
    np.testing.assert_array_equal(out[a[...,3]==0], a[a[...,3]==0])
    np.testing.assert_array_equal(a, untouched)
    other = a.copy(); other[other[...,3]==0,:3] = [255,0,255]
    changed = draw(other, localAdjustments=[item])
    np.testing.assert_array_equal(changed[a[...,3]>0], out[a[...,3]>0])


@pytest.mark.parametrize('offset',[(.173,-.237),(1,-1),(-1,1)])
def test_tile_partition_does_not_change_output(monkeypatch,offset):
    a=source(273,531); item=repair(sourceOffsetX=offset[0],sourceOffsetY=offset[1])
    outputs=[]
    for tile in [83,256,1024]:
        monkeypatch.setattr(creative,'TILE',tile)
        outputs.append(draw(a,localAdjustments=[item]))
    np.testing.assert_array_equal(outputs[0],outputs[1])
    np.testing.assert_array_equal(outputs[1],outputs[2])


def test_flat_target_tone_is_retained_despite_different_source_color():
    a=np.full((161,401,3),[175,130,110],dtype=np.uint8)
    a[:,220:]=[70,90,140]
    item=repair(amount=1,sourceOffsetX=.55,sourceOffsetY=0)
    item['mask'].update(x1=.12,x2=.38,y1=.25,y2=.75)
    out=draw(a,localAdjustments=[item])
    np.testing.assert_array_equal(out,a)
    legacy=deepcopy(item); legacy['params'].pop('method')
    assert np.mean(abs(draw(a,localAdjustments=[legacy]).astype(float)-a))>1


def test_small_spot_removed_without_copying_source_tone_and_source_detail_is_retained():
    # Repeated microtexture gives a separate, known clean target; source is darker.
    yy,xx=np.mgrid[:241,:401]
    texture=((xx%2)*2-1)*4+((yy%2)*2-1)*3
    clean=np.stack([160+texture,135+texture,115+texture],axis=-1).astype(np.uint8)
    a=clean.copy(); a[:,220:,:]-=35
    a[119:122,99:102]=[50,40,30]
    item=repair(amount=1,sourceOffsetX=200/401,sourceOffsetY=0)
    item['mask'].update(x1=85/401,x2=115/401,y1=105/241,y2=135/241,feather=.2)
    out=draw(a,localAdjustments=[item]); legacy=deepcopy(item); legacy['params'].pop('method')
    clone=draw(a,localAdjustments=[legacy])
    region=np.s_[119:122,99:102]
    before=abs(a[region].astype(float)-clean[region]).mean()
    after=abs(out[region].astype(float)-clean[region]).mean()
    assert after < before*.5
    assert after < abs(clone[region].astype(float)-clean[region]).mean()
    assert out[110:116,92:98,0].std()>2  # actual detail remains; not a solid fill
