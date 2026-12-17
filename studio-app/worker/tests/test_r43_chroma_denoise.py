"""Native-pixel chroma denoising: invariants, compatibility and preview/export parity."""
from copy import deepcopy
import numpy as np
import pytest
import uuid
from PIL import Image
from conftest import make_task, output_image
from studio_worker import chroma_denoise as chroma
from studio_worker.creative import apply_detail
from studio_worker.rendering import execute_task
from studio_worker.errors import WorkerError
from test_r6_recipe import recipe, validate

CONFIG = dict(method='CHROMA_LOCAL_V1', amount=.75)
LUMA709 = np.array([.2126, .7152, .0722])

@pytest.mark.parametrize('bad', [None, True, 0, [], {}, {'amount':0}, {'method':'CHROMA_LOCAL_V1'},
    {'method':'CHROMA_LOCAL_V2','amount':0}, {**CONFIG,'extra':0}, {**CONFIG,'amount':None},
    {**CONFIG,'amount':False}, {**CONFIG,'amount':'0.5'}, {**CONFIG,'amount':-.01},
    {**CONFIG,'amount':1.01}, {**CONFIG,'amount':float('nan')}, {**CONFIG,'amount':float('inf')}])
def test_strict_contract_even_when_zero(bad):
    r=recipe();r['detail']['colorDenoise']=bad
    with pytest.raises(WorkerError): validate(r)

@pytest.mark.parametrize('amount', [0,.75,1])
def test_optional_versioned_contract_is_stable(amount):
    old=validate(recipe()); assert 'colorDenoise' not in old['detail']
    r=deepcopy(old);r['detail']['colorDenoise']={**CONFIG,'amount':amount}
    assert validate(r)==r
    assert validate(validate(r))==r
    assert 'colorDenoise' not in old['detail']

@pytest.mark.parametrize('size', [(1,1),(1,37),(33,1),(53,39),(517,267)])
def test_alpha_hidden_rgb_luma_and_immutable_input(size):
    w,h=size;rng=np.random.default_rng(4301);a=rng.integers(0,256,(h,w,4),dtype=np.uint8)
    a[...,3]=rng.choice([0,53,128,255],(h,w));image=Image.fromarray(a)
    b=np.asarray(chroma.apply(image,1));np.testing.assert_array_equal(a,np.asarray(image))
    np.testing.assert_array_equal(b[...,3],a[...,3])
    np.testing.assert_array_equal(b[a[...,3]==0],a[a[...,3]==0])
    assert np.abs((b[...,:3].astype(float)-a[...,:3])@LUMA709).max()<=1
    alternate=a.copy();alternate[a[...,3]==0,:3]=rng.integers(0,256,(int((a[...,3]==0).sum()),3),dtype=np.uint8)
    c=np.asarray(chroma.apply(Image.fromarray(alternate),1))
    np.testing.assert_array_equal(b[a[...,3]>0],c[a[...,3]>0])
    assert chroma.apply(image,0) is image

@pytest.mark.parametrize('tile', [1,13,37,256])
def test_complete_halo_matches_whole_frame_at_seams(monkeypatch,tile):
    a=np.random.default_rng(4302).integers(0,256,(47,59,4),dtype=np.uint8);image=Image.fromarray(a)
    whole=np.asarray(chroma.apply(image,.83))
    monkeypatch.setattr(chroma,'tiles',lambda w,h:((x,y,min(w,x+tile),min(h,y+tile)) for y in range(0,h,tile) for x in range(0,w,tile)))
    np.testing.assert_array_equal(whole,np.asarray(chroma.apply(image,.83)))

@pytest.mark.parametrize('color', [(0,0,0),(255,255,255),(255,0,0),(0,255,0),(0,0,255),(23,71,139)])
def test_flat_fields_and_grayscale_texture_unchanged(color):
    a=np.full((27,41,3),color,dtype=np.uint8)
    np.testing.assert_array_equal(a,np.asarray(chroma.apply(Image.fromarray(a),1)))
    gray=np.random.default_rng(4303).integers(0,256,(27,41),dtype=np.uint8);a=np.repeat(gray[...,None],3,axis=-1)
    np.testing.assert_array_equal(a,np.asarray(chroma.apply(Image.fromarray(a),1)))

def test_synthetic_noise_reduction_preserves_luminance_texture():
    y,x=np.mgrid[:91,:123];luma=.45+.13*np.sin(x*.6)+.04*np.cos(y*.2)
    clean=np.repeat(luma[...,None],3,axis=-1)
    noise=np.random.default_rng(4304).normal(0,.025,(*luma.shape,2));r,b=noise[...,0],noise[...,1]
    noisy=np.rint(np.clip(clean+np.stack((r,-(.2126*r+.0722*b)/.7152,b),axis=-1),0,1)*255).astype(np.uint8)
    result=np.asarray(chroma.apply(Image.fromarray(noisy),.75)).astype(float)
    target=np.rint(clean*255)
    assert np.mean((result-target)**2)<np.mean((noisy-target)**2)*.3
    assert np.max(np.abs((result-noisy)@LUMA709))<=1

def test_color_boundary_does_not_change_remote_colors():
    a=np.empty((31,80,3),np.uint8);a[:,:40]=(180,30,60);a[:,40:]=(30,160,90)
    out=np.asarray(chroma.apply(Image.fromarray(a),1))
    np.testing.assert_array_equal(out[:,:34],a[:,:34]);np.testing.assert_array_equal(out[:,46:],a[:,46:])
    # Saturated boundaries retain their side's dominant channel at the edge.
    assert np.all(out[:,39,0]>out[:,39,1]+60)
    assert np.all(out[:,40,1]>out[:,40,0]+60)

@pytest.mark.parametrize('amount', [0,.75])
def test_fast_preview_uses_native_grid_only_when_enabled_and_matches_exact(data,limits,amount):
    a=np.random.default_rng(4305).integers(0,256,(141,189,3),dtype=np.uint8)
    task=make_task(data,a,kind='PREVIEW');request=task['job']['request'];request.update(maxEdge=64,previewQuality='FAST');request['recipe']['detail']['colorDenoise']={**CONFIG,'amount':amount}
    result=execute_task(task,data,limits)
    assert result['metrics']['effectivePreviewQuality']==('EXACT' if amount else 'FAST')
    if amount:
        assert result['metrics']['workingWidth']==189
        fast=output_image(data,result);request['previewQuality']='EXACT'
        task['attemptId']=str(uuid.uuid4());task['outputPrefix']=f"tmp/{task['job']['id']}/{task['attemptId']}/"
        exact=execute_task(task,data,limits)
        np.testing.assert_array_equal(fast,output_image(data,exact))

def test_legacy_detail_and_zero_output_replay_identical():
    image=Image.fromarray(np.random.default_rng(4306).integers(0,256,(39,51,4),dtype=np.uint8))
    params=dict(denoise=.35,clarity=.3)
    expected=np.asarray(apply_detail(image,params))
    np.testing.assert_array_equal(expected,np.asarray(apply_detail(image,{**params,'colorDenoise':{**CONFIG,'amount':0}})))
    # Lock ordering independently: colour step precedes the existing detail stages.
    np.testing.assert_array_equal(np.asarray(apply_detail(chroma.apply(image,.75),params)),np.asarray(apply_detail(image,{**params,'colorDenoise':CONFIG})))
