"""R27: independently checked union, pixel safety and legacy replay."""
from copy import deepcopy
import math
import numpy as np
from PIL import Image
import pytest
from studio_worker.imaging import local_adjustments, mask_weights
from studio_worker.retouch import protected_weights, retouch
from studio_worker.recipe import validate_recipe
from studio_worker.errors import WorkerError
from conftest import make_task
from r9_oracle import protected, layer, core_image
from test_r9_pixels import source


def nodes(shared=True):
    a = layer(id='back', mask=protected(x1=.0,y1=.0,x2=.8,y2=.95))
    b = layer(id='front', mask=protected(x1=.3,y1=.05,x2=1.,y2=1.))
    if shared:
        for n in (a,b): n['params']['sharedProtection'] = dict(version=1, enabled=True)
    return [a,b]


def draw(a, ns):
    return np.asarray(local_adjustments(Image.fromarray(a), ns, lambda *a:None))


def factor(m,x,y):
    u=(x-m['x1'])/(m['x2']-m['x1']); v=(y-m['y1'])/(m['y2']-m['y1']); f=1.
    for h in m['features']:
        if not h['enabled']: continue
        a=math.radians(h['angle']); dx=u-h['x']; dy=v-h['y']
        r=math.hypot((math.cos(a)*dx+math.sin(a)*dy)/h['rx'],(-math.sin(a)*dx+math.cos(a)*dy)/h['ry'])
        f*=1-m['protection']*max(0,min(1,(1-r)/.35))
    return f


@pytest.mark.parametrize('inverted',[False,True])
@pytest.mark.parametrize('strength',[0,.37,1])
def test_independent_scalar_union_and_duplicate_idempotence(inverted,strength):
    w,h=73,61; ns=nodes(); m=ns[0]['mask']; m['inverted']=inverted
    other=ns[1]['mask']; other['protection']=strength; other['features'][0]['angle']=37
    result=protected_weights(m,[other],w,h,0,h,0,w)
    expected=np.empty((h,w))
    for y in range(h):
        for x in range(w):
            px=(x+.5)/w; py=(y+.5)/h
            u=(px-m['x1'])/(m['x2']-m['x1']); v=(py-m['y1'])/(m['y2']-m['y1'])
            base=max(0,min(1,(1-math.hypot(2*u-1,2*v-1))/m['feather']))
            own=factor(m,px,py); foreign=factor(other,px,py)
            expected[y,x]=(1-base*own)*foreign if inverted else base*min(own,foreign)
    np.testing.assert_allclose(result,expected,atol=6e-7,rtol=0)
    np.testing.assert_array_equal(result,protected_weights(m,[other,deepcopy(other)],w,h,0,h,0,w))


def test_shared_faces_protect_all_cores_legacy_reproduces_leak():
    a=source(239,181); ns=nodes()
    protected_pixels=np.logical_or.reduce([core_image(n['mask'],239,181) for n in ns])
    current=draw(a,ns); old=draw(a,nodes(False))
    assert np.count_nonzero(old[protected_pixels]!=a[protected_pixels])>0
    np.testing.assert_array_equal(current[protected_pixels],a[protected_pixels])
    assert np.count_nonzero(current[...,:3]!=a[...,:3])>0
    np.testing.assert_array_equal(current[...,3],a[...,3])
    np.testing.assert_array_equal(current[a[...,3]==0],a[a[...,3]==0])
    for n in ns: n['params']['sharedProtection']['enabled']=False
    np.testing.assert_array_equal(draw(a,ns),old)


def test_single_face_opt_in_is_byte_identical_and_never_mutates_recipe():
    a=source(); old=nodes(False)[:1]; new=deepcopy(old)
    new[0]['params']['sharedProtection']=dict(version=1,enabled=True)
    before=deepcopy(new)
    np.testing.assert_array_equal(draw(a,new),draw(a,old)); assert new==before


@pytest.mark.parametrize('state',['disabled','zero','inverted','unprotected','all-features-disabled'])
def test_inactive_foreign_faces_do_not_guard(state):
    a=source(139,111); ns=nodes()
    if state=='disabled': ns[1]['enabled']=False
    if state=='zero': ns[1]['params']['amount']=0
    if state=='inverted': ns[1]['mask']['inverted']=True
    if state=='unprotected': ns[1]['mask']['protection']=0
    if state=='all-features-disabled':
        for f in ns[1]['mask']['features']: f['enabled']=False
    # Disable opt-in on the foreign layer; only first layer is under test.
    del ns[1]['params']['sharedProtection']
    old=deepcopy(ns); del old[0]['params']['sharedProtection']
    np.testing.assert_array_equal(draw(a,ns),draw(a,old))


def test_moving_neighbor_moves_protection_and_tile_stitching():
    ns=nodes(); m=ns[0]['mask']; other=ns[1]['mask']; w,h=1031,601
    full=protected_weights(m,[other],w,h,0,h,0,w)
    stitched=np.empty_like(full)
    for y in range(0,h,127):
        for x in range(0,w,233):
            b,r=min(h,y+127),min(w,x+233)
            stitched[y:b,x:r]=protected_weights(m,[other],w,h,y,b,x,r)
    np.testing.assert_array_equal(full,stitched)
    other['x1']-=.2; other['x2']-=.2
    assert np.count_nonzero(full!=protected_weights(m,[other],w,h,0,h,0,w))>500


def test_fully_guarded_retouch_is_identity_preserving_noop():
    image=Image.fromarray(source(19,17)); ns=nodes(); other=ns[1]['mask']
    other.update(x1=0,y1=0,x2=1,y2=1)
    other['features'][0].update(x=.5,y=.5,rx=2,ry=2)
    assert retouch(image,ns[0]['params'],ns[0]['mask'],shared_masks=[other]) is image


@pytest.mark.parametrize('value',[None,True,[],{},dict(version=True,enabled=True),dict(version=1.,enabled=True),dict(version=2,enabled=True),dict(version=1,enabled=1),dict(version=1,enabled='true'),dict(version=1,enabled=False,unknown=0)])
def test_strict_recipe_rejects_bad_shared_extension_even_when_inactive(data,value):
    task=make_task(data); r=task['job']['request']['recipe']; r['localAdjustments']=nodes()[:1]
    r['localAdjustments'][0]['enabled']=False
    r['localAdjustments'][0]['params']['sharedProtection']=value
    with pytest.raises(WorkerError): validate_recipe(r,r['source']['photoId'],r['source']['originalSha256'])


def test_recipe_roundtrip_and_absence(data):
    r=make_task(data)['job']['request']['recipe']; r['localAdjustments']=nodes()
    before=deepcopy(r); result=validate_recipe(r,r['source']['photoId'],r['source']['originalSha256'])
    assert result==before and r==before
    del r['localAdjustments'][0]['params']['sharedProtection']
    assert 'sharedProtection' not in validate_recipe(r,r['source']['photoId'],r['source']['originalSha256'])['localAdjustments'][0]['params']
