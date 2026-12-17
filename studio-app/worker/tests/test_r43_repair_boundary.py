"""Natural-sized spot repair gates with independent clean pixels and old-mode replay."""
from copy import deepcopy
import numpy as np
import pytest
from PIL import Image
import studio_worker.creative as creative
from studio_worker.errors import WorkerError
from studio_worker.imaging import mask_weights, prepared_mask
from test_r6_pixels import draw, source
from test_r6_recipe import recipe, validate
from test_r43_repair_texture import repair as texture_repair


def repair(**params):
    return texture_repair(**{'method': 'BOUNDARY_V1', **params})


def test_normalization_keeps_methods_explicit_and_does_not_upgrade_old_recipes():
    for method in [None, 'TEXTURE_V1', 'BOUNDARY_V1']:
        item = repair(amount=0); item['enabled'] = False
        if method is None: item['params'].pop('method')
        else: item['params']['method'] = method
        result = validate(recipe(localAdjustments=[item]))
        assert result['localAdjustments'][0] == item
        assert validate(result) == result


@pytest.mark.parametrize('bad', [None, True, False, 1, [], {}, '', 'BOUNDARY_V3'])
def test_unknown_method_is_rejected_even_when_inactive(bad):
    item = repair(method=bad, amount=0); item['enabled'] = False
    with pytest.raises(WorkerError): validate(recipe(localAdjustments=[item]))


@pytest.mark.parametrize('neutral', ['zero', 'disabled', 'unsampled'])
def test_neutral_and_removed_repair_keep_every_byte(neutral):
    a = source(73,89); item = repair()
    if neutral == 'zero': item['params']['amount'] = 0
    elif neutral == 'disabled': item['enabled'] = False
    else: item['params'].update(sourceOffsetX=0, sourceOffsetY=0)
    np.testing.assert_array_equal(draw(a, localAdjustments=[item]), a)
    np.testing.assert_array_equal(draw(a, localAdjustments=[]), a)


@pytest.mark.parametrize('size', [(1,1),(1,31),(31,1),(97,113),(273,531)])
def test_alpha_support_and_hidden_colours_are_preserved(size):
    a=source(*size); pristine=a.copy(); item=repair()
    out=draw(a,localAdjustments=[item]); support=mask_weights(item['mask'],a.shape[1],a.shape[0],0,a.shape[0])>0
    np.testing.assert_array_equal(a, pristine)
    np.testing.assert_array_equal(out[~support],a[~support])
    np.testing.assert_array_equal(out[...,3],a[...,3])
    np.testing.assert_array_equal(out[a[...,3]==0],a[a[...,3]==0])
    other=a.copy(); other[other[...,3]==0,:3]=[255,0,255]
    second=draw(other,localAdjustments=[item])
    np.testing.assert_array_equal(second[a[...,3]>0],out[a[...,3]>0])


@pytest.mark.parametrize('offset',[(.173,-.237),(1,-1),(-1,1)])
def test_complete_halo_makes_tile_partition_exact(monkeypatch,offset):
    a=source(273,531);item=repair(sourceOffsetX=offset[0],sourceOffsetY=offset[1]); outputs=[]
    for tile in [83,256,1024]:
        monkeypatch.setattr(creative,'TILE',tile);outputs.append(draw(a,localAdjustments=[item]))
    np.testing.assert_array_equal(outputs[0],outputs[1]);np.testing.assert_array_equal(outputs[1],outputs[2])


def test_large_spot_does_not_contaminate_the_surrounding_tone_estimate():
    # Independent known-clean target: repeated detail and a mismatched source tone.
    yy,xx=np.mgrid[:501,:601];detail=((xx%2)*2-1)*.006+((yy%2)*2-1)*.004
    linear=np.stack([.38+detail,.25+detail,.18+detail],axis=-1)
    encode=lambda v:np.rint(np.where(v<=.0031308,v*12.92,1.055*np.power(v,1/2.4)-.055)*255).astype(np.uint8)
    clean=encode(linear); damaged=linear.copy();damaged[:,350:]-=.08
    spot=(xx-150)**2+(yy-250)**2<=12**2;damaged[spot]*=.35; a=encode(damaged)
    item=repair(amount=1,sourceOffsetX=300/601,sourceOffsetY=0)
    item['mask'].update(x1=125/601,x2=175/601,y1=225/501,y2=275/501,feather=.3)
    out=draw(a,localAdjustments=[item]); old=deepcopy(item);old['params']['method']='TEXTURE_V1'
    legacy=draw(a,localAdjustments=[old])
    error=lambda v:abs(v[spot].astype(float)-clean[spot]).mean()
    assert error(out)<2
    assert error(out)<error(legacy)*.2
    assert out[spot,0].std()>1  # real sampled microtexture, not a flat paint fill
    np.testing.assert_array_equal(out[~(mask_weights(item['mask'],601,501,0,501)>0)],a[~(mask_weights(item['mask'],601,501,0,501)>0)])


@pytest.mark.parametrize('kind',['BRUSH','POLYGON','ALPHA','LINEAR'])
def test_non_radial_masks_keep_support_and_alpha(kind):
    a=source(97,113);im=Image.fromarray(a);item=repair()
    if kind=='BRUSH':mask=dict(kind='BRUSH',inverted=False,strokes=[dict(mode='ADD',radius=.08,hardness=.7,opacity=1,points=[[.3,.4],[.45,.5]])])
    elif kind=='POLYGON':mask=dict(kind='POLYGON',points=[[.2,.2],[.6,.2],[.4,.6]],feather=.01,inverted=False)
    elif kind=='ALPHA':
        table=np.zeros((97,113),dtype=np.float32);table[20:45,20:50]=1
        mask=dict(kind='ALPHA',version=1,inverted=False,alphaTable=table)
    else:mask=dict(kind='LINEAR',x1=.2,y1=.3,x2=.7,y2=.6,feather=.2,inverted=False)
    mask=prepared_mask(mask,113,97);out=np.asarray(creative.local_edit(im,item,mask));support=mask_weights(mask,113,97,0,97)>0
    np.testing.assert_array_equal(out[~support],a[~support]);np.testing.assert_array_equal(out[...,3],a[...,3])
    assert np.any(out[support]!=a[support])


def test_no_unselected_neighbours_has_explicit_legacy_texture_fallback():
    a=source(97,113);item=repair()
    mask=dict(kind='ALPHA',version=1,inverted=False,alphaTable=np.ones((97,113),dtype=np.float32))
    out=np.asarray(creative.local_edit(Image.fromarray(a),item,mask));item['params']['method']='TEXTURE_V1'
    expected=np.asarray(creative.local_edit(Image.fromarray(a),item,mask));np.testing.assert_array_equal(out,expected)
