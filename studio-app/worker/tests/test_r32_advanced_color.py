from copy import deepcopy
import colorsys
import json
from pathlib import Path
import numpy as np
from PIL import Image
import pytest
from studio_worker.advanced_color import default_color, validate, apply, lut_block
from studio_worker.errors import WorkerError
from studio_worker.recipe import DEFAULTS, validate_recipe

def pixels(mode="RGB"):
    a=np.random.default_rng(139).integers(0,256,(73,109,4 if mode=="RGBA" else 3),dtype=np.uint8)
    if mode=="RGBA":a[0,:,3]=0
    return Image.fromarray(a)

def lut(swap=False,n=2):
    return dict(size=n,title="identity",amount=1,data=[[b/(n-1),g/(n-1),r/(n-1)] if swap else [r/(n-1),g/(n-1),b/(n-1)] for b in range(n) for g in range(n) for r in range(n)])

@pytest.mark.parametrize("mode",["RGB","RGBA"])
def test_neutral_disabled_and_zero_exact(mode):
    img=pixels(mode);p=default_color();before=img.tobytes()
    for settings in (None,p,{**p,"enabled":False,"grain":1,"vignette":1,"lut":lut(True)}, {**p,"lut":{**lut(True),"amount":0}}):
        assert apply(img,settings).tobytes()==before
    assert img.tobytes()==before

def test_shared_fixture_and_omitted_block():
    assert json.loads((Path(__file__).resolve().parents[2]/"contracts/fixtures/advanced-color-v1.json").read_text())==default_color()
    r=deepcopy(DEFAULTS);r["source"]=dict(photoId="p",originalSha256="h",orientation=1)
    assert "advancedColor" not in validate_recipe(r,"p","h")
    r["advancedColor"]=default_color();out=validate_recipe(r,"p","h");assert out["advancedColor"]==r["advancedColor"]
    out["advancedColor"]["grain"]=.5;assert r["advancedColor"]["grain"]==0

@pytest.mark.parametrize("key",list(default_color()))
def test_every_key_required(key):
    p=default_color();del p[key]
    with pytest.raises(WorkerError):validate(p)

@pytest.mark.parametrize("bad",[None,[],True,1,"x",{},float("nan")])
def test_bad_container(bad):
    with pytest.raises(WorkerError):validate(bad)

@pytest.mark.parametrize("key,bad",[("version",True),("version",1.),("enabled",1),("grain",-.1),("grain",True),("grain",float("nan")),("grain",10**1000),("vignette",1.01),("grainSeed",1.5),("grainSeed",True),("grainSeed",2147483648),("extra",1),("curves",{}),("hsl",{}),("grading",{})])
def test_reject_invalid_fields_even_disabled(key,bad):
    p=default_color();p["enabled"]=False;p[key]=bad
    with pytest.raises(WorkerError):validate(p)

@pytest.mark.parametrize("bad",[[],[0,1], [0,.25,.5,.75,True], [0,.25,.5,.75,float("inf")], [0,.25,.5,.75,1.01]])
def test_curve_rejection(bad):
    p=default_color();p["curves"]["red"]=bad
    with pytest.raises(WorkerError):validate(p)

@pytest.mark.parametrize("key,bad",[("size",1),("size",18),("size",True),("size",2.0),("title",""),("title","🙂"*81),("amount",-1),("data",[]),("data",[[0,0,0]]*7+[[0,0,True]])])
def test_lut_rejection(key,bad):
    p=default_color();p["lut"]={**lut(),key:bad}
    with pytest.raises(WorkerError):validate(p)

@pytest.mark.parametrize("size",[2,3,17])
def test_red_fastest_cube_and_identity(size):
    img=pixels();p=default_color();p["lut"]=lut(n=size)
    assert apply(img,p).tobytes()==img.tobytes()
    p["lut"]=lut(True,size);expected=np.asarray(img)[...,[2,1,0]]
    np.testing.assert_array_equal(np.asarray(apply(img,p)),expected)
    p["lut"]["amount"]=.5
    expected=np.rint((np.asarray(img).astype(float)+expected)/2).astype(np.uint8)
    assert np.abs(np.asarray(apply(img,p)).astype(int)-expected).max()<=1

def test_five_point_curve_independent_reference():
    img=np.arange(256,dtype=np.uint8).reshape(1,256,1).repeat(3,axis=2);p=default_color();p["curves"]["master"]=[0,.4,.55,.6,1]
    actual=np.asarray(apply(Image.fromarray(img),p))[0,:,0]
    expected=[]
    ys=p["curves"]["master"]
    for v in range(256):
        at=v/255*4;lo=min(3,int(at));expected.append(round(255*(ys[lo]+(ys[lo+1]-ys[lo])*(at-lo))))
    assert np.abs(actual.astype(int)-expected).max()<=1
    np.testing.assert_array_equal(np.asarray(apply(Image.fromarray(img),p))[...,0],np.asarray(apply(Image.fromarray(img),p))[...,1])

def test_hsl_independent_primary_reference_and_grey_neutral():
    p=default_color();p["hsl"]["red"]={"hue":1,"saturation":0,"lightness":0}
    result=np.asarray(apply(Image.new("RGB",(1,1),(255,0,0)),p))[0,0]
    np.testing.assert_allclose(result,[255,128,0],atol=1)
    grey=Image.fromarray(np.arange(256,dtype=np.uint8).reshape(1,256,1).repeat(3,axis=2))
    for b in p["hsl"]:p["hsl"][b]={"hue":1,"saturation":1,"lightness":1}
    assert apply(grey,p).tobytes()==grey.tobytes()

def test_grading_preserves_neutral_hue_only_and_clamps():
    p=default_color();p["grading"]["shadows"]["hue"]=250
    img=pixels();assert apply(img,p).tobytes()==img.tobytes()
    for g in p["grading"].values():g["luminance"]=.1
    expected=np.rint(np.clip(np.asarray(img).astype(np.float32)/255+.1,0,1)*255).astype(np.uint8)
    assert np.abs(np.asarray(apply(img,p)).astype(int)-expected).max()<=1

@pytest.mark.parametrize("mode",["RGB","RGBA"])
def test_tiles_restart_alpha_and_source_invariance(mode):
    p=default_color();p["curves"]["blue"][2]=.63;p["hsl"]["aqua"]["lightness"]=-.3;p["grading"]["midtones"].update(hue=260,saturation=.8);p.update(lut=lut(True),vignette=-.7,grain=.4,grainSeed=123)
    img=pixels(mode);source=img.tobytes();whole=apply(img,p,rows=1000)
    for rows in (1,7,32):assert apply(img,p,rows=rows).tobytes()==whole.tobytes()
    assert apply(img,deepcopy(p)).tobytes()==whole.tobytes();assert source==img.tobytes()
    if mode=="RGBA":
        a=np.asarray(whole);np.testing.assert_array_equal(a[...,3],np.asarray(img)[...,3]);assert not a[0,:,:3].any()

def test_vignette_center_corners_and_grain_seed():
    image=Image.new("RGB",(101,101),(128,128,128));p=default_color();p["vignette"]=-1
    dark=np.asarray(apply(image,p));assert tuple(dark[50,50])==(128,128,128);assert np.all(dark[0,0]<dark[50,50]);np.testing.assert_array_equal(dark[0,0],dark[-1,-1])
    p["vignette"]=1;assert np.all(np.asarray(apply(image,p))[0,0]>128)
    p.update(vignette=0,grain=.8);a=apply(image,p);p["grainSeed"]=1;b=apply(image,p);assert a.tobytes()!=b.tobytes()

@pytest.mark.parametrize("channels",[3,4])
def test_fast_advanced_color_matches_exact_full_size_grain(data,limits,channels):
    from conftest import make_task,output_image
    from studio_worker.rendering import execute_task
    from test_r7_preview import fresh
    array=np.random.default_rng(32).integers(0,256,(220,330,channels),dtype=np.uint8)
    task=make_task(data,array,kind="PREVIEW")
    p=default_color();p.update(grain=.55,grainSeed=97,vignette=-.2)
    task["job"]["request"]["recipe"]["advancedColor"]=p
    task["job"]["request"].update(previewQuality="FAST",maxEdge=64)
    fast=execute_task(task,data,limits)
    exact_task=fresh(task);exact_task["job"]["request"]["previewQuality"]="EXACT"
    exact=execute_task(exact_task,data,limits)
    np.testing.assert_array_equal(output_image(data,fast),output_image(data,exact))
    assert fast["metrics"]["effectivePreviewQuality"]=="EXACT"
    assert fast["metrics"]["requestedPreviewQuality"]=="FAST"
    assert (fast["metrics"]["workingWidth"],fast["metrics"]["workingHeight"])==(330,220)
    disabled=fresh(task);disabled["job"]["request"]["recipe"]["advancedColor"]["enabled"]=False
    result=execute_task(disabled,data,limits)
    assert result["metrics"]["effectivePreviewQuality"]=="FAST"
    assert result["metrics"]["workingWidth"]==64
