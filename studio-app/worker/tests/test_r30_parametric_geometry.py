from copy import deepcopy
import math
import numpy as np
from PIL import Image
import pytest
from studio_worker.parametric_geometry import validate_targets, control_points, FEATURES
from studio_worker.geometry import apply_geometry
from studio_worker.errors import WorkerError
from studio_worker.recipe import DEFAULTS, validate_recipe
from r5_oracle import reshape as oracle, point

def target(**kw):
    return dict(id="person-width",kind="PAIRED_RESHAPE",version=1,enabled=True,groupId="person",feature="FACE_WIDTH",anchors=[[.3,.5],[.7,.5]],amount=.7,**{}) | kw

def recipe(targets):
    r=deepcopy(DEFAULTS)
    r["source"]=dict(photoId="photo",originalSha256="a"*64,orientation=1)
    r["geometry"]["targets"]=targets
    return r

@pytest.mark.parametrize("field",list(target()))
def test_every_field_required(field):
    t=target();del t[field]
    with pytest.raises(WorkerError):validate_targets([t])

@pytest.mark.parametrize("field,bad",[("id",""),("id","　"),("groupId",""),("id","🙂"*101),("groupId",2),("id",[]),("version",True),("version",1.0),("version",2),("enabled",1),("feature",[]),("feature","UNKNOWN"),("anchors",[]),("anchors",[[.2,.2],[.2,.2]]),("anchors",[[0,0],[1,1,1]]),("anchors",[[0,False],[1,1]]),("anchors",[[0,0],[2,1]]),("anchors",[[0,0],[10**1000,1]]),("anchors",[[0,0],[float("nan"),1]]),("extra",0)])
def test_malformed_target(field,bad):
    with pytest.raises(WorkerError):validate_targets([target(**{field:bad})])

@pytest.mark.parametrize("bad",[True,False,None,"0",{},[],float("nan"),float("inf"),10**1000,-1.001,1.001])
@pytest.mark.parametrize("enabled",[True,False])
def test_amount_strict_even_disabled(bad,enabled):
    with pytest.raises(WorkerError):validate_targets([target(amount=bad,enabled=enabled)])

def test_unknown_kind_is_not_silently_dropped():
    for t in [None,{},"face",target(kind="FUTURE")]:
        with pytest.raises(WorkerError) as error:validate_targets([t])
        assert error.value.code=="UNSUPPORTED_FEATURE"

def test_capacity_uniqueness_and_deep_copy():
    a=[target(id=str(i),groupId=str(i)) for i in range(32)]
    validate_targets(a)
    for bad in [a+[target()], [target(),target(id="another")],[target(),target(groupId="another")]]:
        with pytest.raises(WorkerError):validate_targets(bad)
    r=recipe([target(id="🙂"*100,groupId="​")]);copy=deepcopy(r)
    out=validate_recipe(r,"photo","a"*64);assert out==copy and r==copy
    out["geometry"]["targets"][0]["anchors"][0][0]=0;assert r==copy

@pytest.mark.parametrize("feature,count",FEATURES.items())
def test_all_features_and_required_pairs(feature,count):
    t=target(feature=feature,anchors=[[.2,.3],[.4,.3],[.6,.3],[.8,.3]][:count])
    validate_targets([t]);points=list(control_points([t],601,401))
    assert len(points)==(1 if feature=="CHIN_LENGTH" else count)
    for p in points:assert math.hypot(p["dx"],p["dy"])<=p["radius"]*.25+1e-12

@pytest.mark.parametrize("size",[(1,1),(1,101),(101,1),(97,61),(61,97),(599,61)])
def test_zero_and_disabled_are_exact_identity(size):
    im=Image.new("RGBA",size,(173,47,231,0))
    assert apply_geometry(im,dict(targets=[],manualControlPoints=[])) is im
    for t in [target(amount=0),target(enabled=False)]:
        assert apply_geometry(im,dict(targets=[t],manualControlPoints=[])) is im

def reference_points(t,w,h):
    # Independent physical pixel construction, independent of production generator.
    short=min(w,h);out=[]
    for i in range(0,len(t["anchors"]),2):
        left,right=t["anchors"][i:i+2]
        vector=np.array([(right[0]-left[0])*(w-1),(right[1]-left[1])*(h-1)],float)
        length=np.linalg.norm(vector);chin=t["feature"]=="CHIN_LENGTH"
        if not length:continue
        radius=min(short*.25,max(short*.006,length*(.22 if chin else .45)))
        motion=min(length*(.035 if chin else .08),radius*.25)*t["amount"]
        for index in ([1] if chin else [0,1]):
            delta=vector/length*motion*(1 if index else -1)
            out.append(point(id="ref",x=t["anchors"][i+index][0],y=t["anchors"][i+index][1],dx=delta[0]/short,dy=delta[1]/short,radius=radius/short,strength=1))
    return out

@pytest.mark.parametrize("feature,anchors",[("FACE_WIDTH",[[.3,.5],[.7,.5]]),("CHIN_LENGTH",[[.5,.1],[.5,.8]]),("EYE_HEIGHT",[[.3,.3],[.3,.4],[.7,.3],[.7,.4]]),("WAIST",[[.2,.4],[.8,.6]])])
@pytest.mark.parametrize("mode",["RGB","RGBA"])
def test_pixels_match_independent_scalar_oracle_and_tiling(feature,anchors,mode,monkeypatch):
    h,w=43,67;rng=np.random.default_rng(981);source=rng.integers(0,256,(h,w,4 if mode=="RGBA" else 3),dtype=np.uint8)
    if mode=="RGBA":source[20:25,22:30,3]=0
    t=target(feature=feature,anchors=anchors,amount=-.85)
    p=reference_points(t,w,h);expected=oracle(source,p)
    g=dict(targets=[t],manualControlPoints=[])
    actual=np.asarray(apply_geometry(Image.fromarray(source),g));assert np.array_equal(actual,expected)
    monkeypatch.setattr("studio_worker.geometry.TILE_SIZE",7)
    assert np.array_equal(np.asarray(apply_geometry(Image.fromarray(source),g)),actual)

def test_axis_direction_and_chin_moves_only_tip():
    t=target(feature="CHIN_LENGTH",anchors=[[.4,.1],[.6,.8]],amount=1)
    p=list(control_points([t],601,401));assert len(p)==1 and (p[0]["x"],p[0]["y"])==(.6,.8)
    assert p[0]["dx"]>0 and p[0]["dy"]>0
    assert p[0]["dx"]/p[0]["dy"]==pytest.approx(.2*600/(.7*400))

def test_separate_people_are_independent_and_manual_order_preserved():
    source=np.random.default_rng(31).integers(0,256,(41,81,3),dtype=np.uint8)
    a=target(anchors=[[.12,.3],[.28,.3]])
    b=target(id="b",groupId="b",anchors=[[.72,.7],[.88,.7]],amount=-.9)
    g=lambda ts,ps=[]:dict(targets=ts,manualControlPoints=ps)
    image=Image.fromarray(source);left=np.asarray(apply_geometry(image,g([a])));both=np.asarray(apply_geometry(image,g([a,b])))
    assert np.array_equal(left[:,:40],both[:,:40]);assert np.array_equal(left[:,40:],source[:,40:]);assert not np.array_equal(both[:,40:],source[:,40:])
    manual=point(x=.2,y=.3,dx=.03,dy=0,radius=.16,strength=1)
    expected=oracle(source,reference_points(a,81,41)+[manual])
    assert np.array_equal(np.asarray(apply_geometry(image,g([a],[manual]))),expected)
