from copy import deepcopy
from importlib.machinery import SourceFileLoader
from importlib.util import module_from_spec, spec_from_loader
from pathlib import Path
import numpy as np
from PIL import Image
import pytest
from r10_oracle import config, node, source, scalar_chroma, sample, range_image, retouch, weights
from r4_oracle import convolution_sum
from r9_oracle import protected, core_image, framing
from r3_oracle import brush, stroke, color_layer, pixels, background
from r6_reference import local as creative_reference
from studio_worker.imaging import Decoded, render, prepared_mask
from studio_worker.recipe import DEFAULTS, PARAMS
import studio_worker.retouch as impl


def actual(a,n):
    image = Image.fromarray(a)
    return np.array(impl.retouch(image,n['params'],prepared_mask(n['mask'],*image.size)))


def draw(a,nodes,**extra):
    r = deepcopy(DEFAULTS)
    r.update(extra)
    r['localAdjustments'] = nodes
    return np.array(render(Decoded(Image.fromarray(a),dict(width=a.shape[1],height=a.shape[0])),r))


def test_chroma_and_alpha_sample_against_scalar_not_unweighted():
    a = source(9,13)
    a[3:6,5:8] = [[210,90,60,1],[50,150,225,255],[255,0,255,0]]
    p = config(sampleX=.5,sampleY=.5)
    cb,cr = impl.chroma(a)
    expected = np.array([[scalar_chroma(px) for px in row] for row in a])
    np.testing.assert_allclose(np.dstack((cb,cr)),expected,atol=2e-16,rtol=0)
    np.testing.assert_allclose(impl.sample_chroma(Image.fromarray(a),p),sample(a,p),atol=2e-16,rtol=0)
    assert np.linalg.norm(np.array(sample(a,p))-sample(a[...,:3],p))>.05
    changed = a.copy()
    changed[changed[...,3]==0,:3] = [0,255,0]
    assert impl.sample_chroma(Image.fromarray(changed),p) == impl.sample_chroma(Image.fromarray(a),p)


@pytest.mark.parametrize('size,point,radius',[((1,1),(1,1),1),((7,1),(0,1),1),
    ((9,7),(1,0),1),((300,400),(.499,.501),2),((3300,3200),(1,1),16)])
def test_sampling_bounds_floor_round_cap(size,point,radius,monkeypatch):
    image = Image.new('RGB',size,(140,90,65))
    x,y = min(size[0]-1,int(point[0]*size[0])),min(size[1]-1,int(point[1]*size[1]))
    image.putpixel((x,y),(0,200,250))
    crops = []
    original = image.crop
    def crop(box):
        crops.append(box)
        return original(box)
    monkeypatch.setattr(image,'crop',crop)
    box = (max(0,x-radius),max(0,y-radius),min(size[0],x+radius+1),min(size[1],y+radius+1))
    expected = np.mean([scalar_chroma(px) for px in np.array(original(box)).reshape(-1,3)],axis=0)
    np.testing.assert_allclose(impl.sample_chroma(image,config(sampleX=point[0],sampleY=point[1])),expected,atol=1e-14,rtol=0)
    assert crops == [box]


def test_smoothstep_inner_outer_midpoint_and_luminance_independence():
    a = np.array([[[100,100,100],[160,160,160],[60,100,140]]],dtype=np.uint8)
    zero = scalar_chroma(a[0,0])
    d = np.linalg.norm(np.array(scalar_chroma(a[0,2]))-zero)
    for t,soft,expected in [(d,1,0),(d*2,.5,1),(d/.75,.5,.5)]:
        got = impl.range_weights(a,zero,config(tolerance=t,softness=soft))
        np.testing.assert_allclose(got,[[1,1,expected]],atol=5e-15,rtol=0)
    n = node(skinRange=config(sampleX=0,sampleY=0))
    for rgb in ([0,0,0],[255,255,255],[100,101,100]):
        a = np.tile(np.array(rgb,np.uint8),(11,17,1))
        np.testing.assert_array_equal(actual(a,n),a)


@pytest.mark.parametrize('channels,mask',[(3,brush([],True)),(4,protected()),
    (4,dict(kind='LINEAR',x1=.1,y1=.2,x2=.8,y2=.7,feather=.3,inverted=False)),
    (4,brush([stroke([[.1,.2],[.9,.8]],radius=.4),stroke([[.3,.4]],mode='ERASE',radius=.08)]))])
def test_pixels_match_independent_two_pass_reference_and_zero_regions(channels,mask):
    a = source(channels=channels)
    n = node(mask=mask)
    got = actual(a,n)
    expected = retouch(a,n)
    np.testing.assert_allclose(got,expected,atol=1,rtol=0)
    zero = (weights(mask,a.shape[1],a.shape[0])==0) | (range_image(a,n['params']['skinRange'])==0)
    np.testing.assert_array_equal(got[zero],a[zero])
    if channels==4:
        np.testing.assert_array_equal(got[...,3],a[...,3])
        np.testing.assert_array_equal(got[a[...,3]==0],a[a[...,3]==0])
    if mask['kind']=='PROTECTED_RADIAL':
        core = core_image(mask,a.shape[1],a.shape[0])
        assert core.any()
        np.testing.assert_array_equal(got[core],a[core])
    assert np.any(got[...,:3]!=a[...,:3])


def test_alpha_weighting_in_both_filter_passes_rejects_foreign_chroma():
    a = source(41,45)
    # Alternating alien chroma near same-chroma textured pixels makes both
    # wrong-denominator and wrong-second-pass implementations observably fail.
    a[:,20:23,:3] = [15,190,245]
    n = node(skinRange=config(tolerance=.08))
    expected = retouch(a,n)
    got = actual(a,n)
    np.testing.assert_allclose(got,expected,atol=1,rtol=0)
    assert np.max(np.abs(expected.astype(int)-retouch(a,n,filter_range=False).astype(int)))>=2
    assert np.max(np.abs(expected.astype(int)-retouch(a,n,second_range=False).astype(int)))>=2


def test_empty_alpha_sample_keeps_whole_layer_and_no_fallback(monkeypatch):
    a = source(31,43)
    a[14:17,20:23,3] = 0
    n = node(skinRange=config(sampleX=.5,sampleY=.5))
    assert sample(a,n['params']['skinRange']) is None
    def forbidden(*args,**kwargs): raise AssertionError('empty sample must bypass filtering')
    monkeypatch.setattr(impl,'guided_channel',forbidden)
    np.testing.assert_array_equal(actual(a,n),a)
    np.testing.assert_array_equal(draw(a,[n]),a)


def test_sample_position_independent_of_mask_transform(monkeypatch):
    a = source()
    n = node(mask=protected())
    targets = []
    old = impl.sample_chroma
    def collect(image,p):
        target = old(image,p)
        targets.append(target)
        return target
    monkeypatch.setattr(impl,'sample_chroma',collect)
    actual(a,n)
    n['mask'].update(x1=.5,y1=.2,x2=1,y2=.9,inverted=True)
    actual(a,n)
    assert targets[0] == targets[1] == old(Image.fromarray(a),n['params']['skinRange'])


@pytest.mark.parametrize('radius',[3,64])
def test_tile_halo_immutable_sample_and_reverse_order(radius,monkeypatch):
    a = source(133,1059)
    n = node(skinRange=config(sampleX=511/1059,sampleY=.6))
    monkeypatch.setattr(impl,'pixel_radius',lambda *_: radius)
    image = Image.fromarray(a)
    before = image.tobytes()
    targets,blocks = [],[]
    sampler,weigher = impl.sample_chroma,impl.range_weights
    def capture(image,p):
        result = sampler(image,p)
        targets.append(result)
        return result
    def weigh(block,*args):
        blocks.append(block.shape)
        return weigher(block,*args)
    monkeypatch.setattr(impl,'sample_chroma',capture)
    monkeypatch.setattr(impl,'range_weights',weigh)
    got = np.array(impl.retouch(image,n['params'],prepared_mask(n['mask'],*image.size)))
    expected = retouch(a,n,sums=convolution_sum,radius_override=radius)
    np.testing.assert_allclose(got,expected,atol=1,rtol=0)
    all_tiles = list(impl.tiles(*image.size))
    monkeypatch.setattr(impl,'tiles',lambda *_: iter(reversed(all_tiles)))
    np.testing.assert_array_equal(actual(a,n),got)
    assert len(targets)==2 and targets[0]==targets[1]
    assert image.tobytes()==before
    assert all(h<=768 and w<=768 for h,w,*_ in blocks)


@pytest.mark.parametrize('channels',[3,4])
def test_absent_and_disabled_are_byte_identical_to_frozen_r9(channels,monkeypatch):
    path = Path(__file__).resolve().parents[1]/'verification/r10/legacy-retouch.py.txt'
    loader = SourceFileLoader('studio_worker._r10_old_retouch',str(path))
    old = module_from_spec(spec_from_loader(loader.name,loader))
    loader.exec_module(old)
    a = source(79,1071,channels)
    n = node(mask=protected())
    del n['params']['skinRange']
    image = Image.fromarray(a)
    expected = old.retouch(image,n['params'],prepared_mask(n['mask'],*image.size)).tobytes()
    def forbidden(*args,**kwargs): raise AssertionError('legacy path sampled')
    monkeypatch.setattr(impl,'sample_chroma',forbidden)
    monkeypatch.setattr(impl,'range_weights',forbidden)
    assert actual(a,n).tobytes()==expected
    n['params']['skinRange']=config(enabled=False)
    assert actual(a,n).tobytes()==expected


def test_amount_zero_disabled_and_empty_mask_preserve_pending_accumulation(monkeypatch):
    a = source()
    before = dict(id='first',kind='LOCAL_EXPOSURE',version=1,enabled=True,
                  exposureEv=.23,mask=brush([],True))
    after = dict(before,id='last',exposureEv=-.31)
    expected = draw(a,[before,after])
    def forbidden(*args,**kwargs): raise AssertionError('noop called retouch')
    monkeypatch.setattr(impl,'retouch',forbidden)
    for n in (node(amount=0),node(enabled=False),node(mask=brush([]))):
        np.testing.assert_array_equal(draw(a,[before,n,after]),expected)


def test_eight_layer_order_samples_upstream_color_and_each_new_layer(monkeypatch):
    a = source(25,33,3)
    mask = brush([],True)
    exposure = dict(id='e',kind='LOCAL_EXPOSURE',version=1,enabled=True,exposureEv=.21,mask=mask)
    color = color_layer(id='c',mask=mask,temperatureOffset=.12,tint=-.07)
    first = node(id='r1',skinRange=config(tolerance=.14))
    tint = dict(id='tint',kind='LOCAL_TINT',version=1,enabled=True,mask=mask,
                params=dict(amount=.27,color='#C77943',preserveLuminance=True))
    second = node(id='r2',skinRange=config(sampleX=.8,sampleY=.4,tolerance=.17))
    last = dict(exposure,id='e2',exposureEv=-.11)
    color2 = color_layer(id='c2',mask=mask,saturation=.1)
    blur = dict(id='blur',kind='LOCAL_BLUR',version=1,enabled=True,mask=mask,params=dict(amount=.12,radius=.02))
    layers = [exposure,color,first,tint,second,last,color2,blur]
    global_p = dict(PARAMS,exposureEv=.14,saturation=.09)
    frame = dict(crop=dict(x=.15,y=.16,width=.7,height=.64),rotateQuarterTurns=1,flipX=True,flipY=False)
    expected = pixels(a,[],global_params=global_p)
    expected = pixels(expected,[exposure,color])
    targets = [sample(expected,first['params']['skinRange'])]
    expected = creative_reference(retouch(expected,first),tint)
    targets.append(sample(expected,second['params']['skinRange']))
    expected = retouch(expected,second)
    expected = creative_reference(pixels(expected,[last,color2]),blur)
    expected = framing(expected,frame)
    seen = []
    sampler = impl.sample_chroma
    def capture(image,p):
        value = sampler(image,p)
        seen.append(value)
        return value
    monkeypatch.setattr(impl,'sample_chroma',capture)
    got = draw(a,layers,colorNodes=[dict(enabled=True,params=global_p)],framing=frame)
    np.testing.assert_allclose(got,expected,atol=2,rtol=0)
    np.testing.assert_allclose(seen,targets,atol=.002,rtol=0)
    assert len(seen)==2 and np.linalg.norm(np.array(seen[0])-sample(a,first['params']['skinRange']))>.005
    assert np.linalg.norm(np.array(seen[1])-sample(a,second['params']['skinRange']))>.01


def test_background_uses_geometric_mask_not_skin_range():
    a = source()
    n = node(mask=brush([stroke([[.5,.5]],radius=.35)]))
    bg = background('TRANSPARENT',n['id'])
    expected = pixels(retouch(a,n),[dict(n,enabled=False)],bg)
    got = draw(a,[n],background=bg)
    np.testing.assert_allclose(got,expected,atol=1,rtol=0)


@pytest.mark.parametrize('empty',['transparent-sample','disjoint-range','transparent-mask'])
def test_range_no_coverage_does_not_quantize_pending_color_run(empty):
    a=source(31,43)
    before=dict(id='first',kind='LOCAL_EXPOSURE',version=1,enabled=True,
                exposureEv=.23,mask=brush([],True))
    after=dict(before,id='last',exposureEv=-.31)
    n=node(skinRange=config(sampleX=.25,sampleY=.5))
    if empty=='transparent-sample':
        a[14:17,9:12,3]=0
    elif empty=='disjoint-range':
        n['mask']=brush([stroke([[.85,.5]],radius=.10)])
    else:
        n['mask']=brush([stroke([[.25,.5]],radius=.06)])
        a[11:20,6:15,3]=0
        n['params']['skinRange'].update(sampleX=.4,sampleY=.3)
    expected=draw(a,[before,after])
    split=draw(draw(a,[before]),[after])
    assert np.any(expected!=split), 'fixture must expose an extra quantization'
    staged=draw(a,[before])
    image=Image.fromarray(staged)
    assert impl.retouch(image,n['params'],prepared_mask(n['mask'],*image.size)) is image
    np.testing.assert_array_equal(draw(a,[before,n,after]),expected)
