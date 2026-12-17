from copy import deepcopy
import numpy as np
from PIL import Image
import pytest
import studio_worker.creative as creative
import studio_worker.imaging as imaging
from studio_worker.errors import WorkerError
from studio_worker.recipe import DEFAULTS
from r6_reference import local as reference_local, detail as reference_detail, mask_image


def full_mask():
    return dict(kind='BRUSH',version=1,inverted=True,strokes=[])


def layer(kind='LOCAL_BLUR', **params):
    defaults = {'LOCAL_BLUR':dict(amount=.71,radius=.03),
                'LOCAL_TINT':dict(amount=.63,color='#bc315e',preserveLuminance=True),
                'LOCAL_HEAL':dict(amount=.81,sourceOffsetX=.173,sourceOffsetY=-.237)}
    return dict(id='edit',kind=kind,version=1,enabled=True,mask=full_mask(),params={**defaults[kind],**params})


def overlay(kind='STICKER', **changes):
    item = dict(id='overlay',kind=kind,version=1,enabled=True,x=.5,y=.5,size=.5,rotation=0,opacity=1,color='#ff0000')
    item.update(dict(text='中文 Abc',font='SYSTEM_SANS') if kind=='TEXT' else dict(shape='CIRCLE'))
    return {**item,**changes}


def source(h=19,w=27,c=4):
    a = np.random.default_rng(606).integers(0,256,(h,w,c),dtype=np.uint8)
    if c==4:
        a[::3,::2,3]=0
        a[1::3,1::2,3]=255
    return a


def draw(a, **changes):
    r = {**deepcopy(DEFAULTS),**changes}
    return np.array(imaging.render(imaging.Decoded(Image.fromarray(a),dict(width=a.shape[1],height=a.shape[0])),r))


@pytest.mark.parametrize('kind',['LOCAL_TINT','LOCAL_BLUR','LOCAL_HEAL'])
@pytest.mark.parametrize('c',[3,4])
@pytest.mark.parametrize('size',[(19,27),(1,1),(1,17),(17,1)])
def test_independent_full_array_reference(kind,c,size):
    a=source(*size,c)
    item=layer(kind)
    np.testing.assert_array_equal(draw(a,localAdjustments=[item]),reference_local(a,item))


@pytest.mark.parametrize('color,preserve',[('#000000',True),('#ffffff',True),('#e31807',False),('#020102',True)])
def test_tint_linear_luminance_extremes(color,preserve):
    a=source()
    item=layer('LOCAL_TINT',color=color,preserveLuminance=preserve,amount=1)
    np.testing.assert_array_equal(draw(a,localAdjustments=[item]),reference_local(a,item))


@pytest.mark.parametrize('offset',[(1,-1),(-1,1),(.5/27,.5/19),(0,0)])
def test_heal_bilinear_clamped_and_immutable(offset):
    a=source()
    item=layer('LOCAL_HEAL',sourceOffsetX=offset[0],sourceOffsetY=offset[1],amount=1)
    np.testing.assert_array_equal(draw(a,localAdjustments=[item]),reference_local(a,item))


@pytest.mark.parametrize('kind',['LOCAL_TINT','LOCAL_BLUR','LOCAL_HEAL'])
def test_exact_outside_selection_alpha_and_hidden_rgb(kind):
    a=source(41,59)
    item=layer(kind)
    item['mask']=dict(kind='RADIAL',x1=.2,y1=.1,x2=.8,y2=.9,feather=0,inverted=False)
    out=draw(a,localAdjustments=[item])
    selected=mask_image(item['mask'],a.shape[1],a.shape[0])>0
    np.testing.assert_array_equal(out[~selected],a[~selected])
    np.testing.assert_array_equal(out[...,3],a[...,3])
    np.testing.assert_array_equal(out[a[...,3]==0],a[a[...,3]==0])
    np.testing.assert_array_equal(out,reference_local(a,item))
    assert np.any(out[selected,:3]!=a[selected,:3])


@pytest.mark.parametrize('mode',['blur','heal','denoise','clarity','both'])
def test_hidden_rgb_does_not_contaminate_visible_neighbors(mode):
    a=source(31,37)
    b=a.copy()
    b[b[...,3]==0,:3]=[255,0,255]
    kwargs = dict(localAdjustments=[layer('LOCAL_BLUR' if mode=='blur' else 'LOCAL_HEAL')]) if mode in ('blur','heal') else dict(detail=dict(denoise=.8 if mode in ('denoise','both') else 0,clarity=.9 if mode in ('clarity','both') else 0))
    out,other=draw(a,**kwargs),draw(b,**kwargs)
    np.testing.assert_array_equal(out[a[...,3]>0],other[a[...,3]>0])
    np.testing.assert_array_equal(out[a[...,3]==0],a[a[...,3]==0])
    np.testing.assert_array_equal(other[b[...,3]==0],b[b[...,3]==0])


@pytest.mark.parametrize('mode',['blur','clarity','denoise','both'])
def test_256_boundaries_against_independent_convolution(mode):
    a=source(271,529)
    if mode=='blur':
        item=layer(radius=.03)
        out=draw(a,localAdjustments=[item])
        expected=reference_local(a,item)
    else:
        params=dict(denoise=.7 if mode in ('denoise','both') else 0,clarity=.8 if mode in ('clarity','both') else 0)
        out=draw(a,detail=params)
        expected=reference_detail(a,**params)
    np.testing.assert_array_equal(out,expected)
    np.testing.assert_array_equal(out[:,254:259],expected[:,254:259])
    np.testing.assert_array_equal(out[254:259],expected[254:259])


@pytest.mark.parametrize('c',[3,4])
@pytest.mark.parametrize('denoise,clarity',[(0,0),(1,0),(0,1),(.3,.8)])
def test_detail_reference_and_zero_identity(c,denoise,clarity):
    a=source(c=c)
    np.testing.assert_array_equal(draw(a,detail=dict(denoise=denoise,clarity=clarity)),reference_detail(a,denoise,clarity))


@pytest.mark.parametrize('kind',['LOCAL_TINT','LOCAL_BLUR','LOCAL_HEAL'])
@pytest.mark.parametrize('noop',['disabled','zero','empty','erase_all'])
def test_noop_between_old_exposures_retains_quantization(kind,noop):
    a=source(29,31)
    exposures=[dict(id=str(i),kind='LOCAL_EXPOSURE',version=1,enabled=True,exposureEv=ev,mask=full_mask()) for i,ev in enumerate((.37,-.29))]
    item=layer(kind)
    if noop=='disabled': item['enabled']=False
    if noop=='zero': item['params']['amount']=0
    if noop=='empty': item['mask']=dict(kind='BRUSH',version=1,inverted=False,strokes=[])
    if noop=='erase_all': item['mask']=dict(kind='BRUSH',version=1,inverted=False,strokes=[dict(mode=m,radius=.5,hardness=1,opacity=1,points=[[.5,.5]]) for m in ('ADD','ERASE')])
    np.testing.assert_array_equal(draw(a,localAdjustments=[exposures[0],item,exposures[1]]),draw(a,localAdjustments=exposures))


def test_zero_offset_heal_does_not_split_old_exposures():
    a=source()
    exposures=[dict(id=str(i),kind='LOCAL_EXPOSURE',version=1,enabled=True,exposureEv=ev,mask=full_mask()) for i,ev in enumerate((.19,-.13))]
    item=layer('LOCAL_HEAL',sourceOffsetX=0,sourceOffsetY=0)
    np.testing.assert_array_equal(draw(a,localAdjustments=[exposures[0],item,exposures[1]]),draw(a,localAdjustments=exposures))


def test_active_layer_order_and_fresh_input_per_layer():
    a=source()
    first,second=layer('LOCAL_TINT'),layer('LOCAL_HEAL')
    expected=reference_local(reference_local(a,first),second)
    np.testing.assert_array_equal(draw(a,localAdjustments=[first,second]),expected)
    assert not np.array_equal(expected,draw(a,localAdjustments=[second,first]))


def test_fixed_pipeline_stage_order(monkeypatch):
    called=[]
    def spy(name):
        def apply(image,*args,**kwargs):
            called.append(name)
            return image
        return apply
    for name in ('local_adjustments','apply_background','apply_geometry'):
        monkeypatch.setattr(imaging,name,spy(name))
    monkeypatch.setattr(creative,'apply_detail',spy('detail'))
    monkeypatch.setattr(creative,'apply_overlays',spy('overlays'))
    events=[]
    a=source()
    imaging.render(imaging.Decoded(Image.fromarray(a),dict(width=27,height=19)),deepcopy(DEFAULTS),lambda stage,v:events.append((stage,len(called))))
    assert called==['local_adjustments','apply_background','apply_geometry','detail','overlays']
    assert ('COLOR',0) in events and ('FRAMING',4) in events


@pytest.mark.parametrize('shape',['STAR','HEART','CIRCLE','RING'])
def test_vectors_after_crop_rotate_flip_and_hidden_rgb(shape):
    a=np.zeros((80,120,4),np.uint8)
    a[...,:3]=[77,111,203]
    framing=dict(crop=dict(x=.25,y=.25,width=.5,height=.5),rotateQuarterTurns=1,flipX=True,flipY=True)
    item=overlay(shape=shape,x=.25,y=.7,size=.5)
    out=draw(a,framing=framing,overlays=[item])
    assert out.shape==(60,40,4)
    yy,xx=np.where(out[...,3]>0)
    assert len(xx)>0 and 0<=xx.min()<=5 and 31<=yy.min()<=36
    assert 15<=xx.max()<20 and 45<=yy.max()<51
    np.testing.assert_array_equal(out[out[...,3]==0,:3],np.tile([77,111,203],(np.count_nonzero(out[...,3]==0),1)))
    assert np.all(out[out[...,3]==255,:3]==[255,0,0])


def test_overlay_source_over_order_alpha_and_clipping():
    a=np.full((50,50,4),[20,40,60,64],np.uint8)
    red=overlay(opacity=.5,size=1)
    blue=overlay(id='blue',color='#0000ff',opacity=.5,size=1)
    out=draw(a,overlays=[red,blue])
    expected=np.array([20.,40.,60.]); alpha=64/255
    for rgb in ([255,0,0],[0,0,255]):
        sa=128/255
        oa=sa+alpha*(1-sa)
        expected=np.rint((np.array(rgb)*sa+expected*alpha*(1-sa))/oa)
        alpha=round(oa*255)/255
    np.testing.assert_allclose(out[25,25,:3],expected,atol=1)
    assert out[25,25,3]==round(alpha*255)
    assert not np.array_equal(out,draw(a,overlays=[blue,red]))
    clipped=draw(a,overlays=[overlay(x=0,y=0,rotation=37,size=1)])
    assert clipped.shape==a.shape
    np.testing.assert_array_equal(clipped[-5:,-5:],a[-5:,-5:])


def test_text_real_font_and_rotation():
    a=np.zeros((160,240,4),np.uint8)
    out=draw(a,overlays=[overlay('TEXT',text='数码蛋挞\nR6',rotation=29,size=.9)])
    assert np.count_nonzero(out[...,3])>100
    assert np.all(out[out[...,3]>0,0]==255)


def test_missing_font_explicit_failure_and_inactive_bypass(monkeypatch):
    monkeypatch.setattr(creative.Path,'is_file',lambda path:False)
    a=source()
    with pytest.raises(WorkerError,match='SYSTEM_FONT_UNAVAILABLE'):
        draw(a,overlays=[overlay('TEXT')])
    for item in (overlay('TEXT',enabled=False),overlay('TEXT',opacity=0)):
        np.testing.assert_array_equal(draw(a,overlays=[item]),a)
    assert np.any(draw(a,overlays=[overlay()])!=a)


def test_unreadable_font_has_same_explicit_failure(monkeypatch):
    monkeypatch.setattr(creative.Path,'is_file',lambda path:True)
    def unavailable(*args,**kwargs):
        raise OSError('unreadable font')
    monkeypatch.setattr(creative.ImageFont,'truetype',unavailable)
    with pytest.raises(WorkerError,match='SYSTEM_FONT_UNAVAILABLE'):
        draw(source(),overlays=[overlay('TEXT')])
