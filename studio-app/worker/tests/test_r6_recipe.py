from copy import deepcopy
import pytest
from studio_worker.recipe import DEFAULTS, validate_recipe
from studio_worker.errors import WorkerError
from test_r6_pixels import layer, overlay


def recipe(**changes):
    return {**deepcopy(DEFAULTS),'source':dict(photoId='p',originalSha256='a'*64,orientation=1),**changes}


def validate(r):
    return validate_recipe(r,'p','a'*64)


NUMBERS=[True,False,None,'0.5',[],{},float('nan'),float('inf'),-float('inf'),10**1000]


@pytest.mark.parametrize('kind,key',[('LOCAL_TINT','amount'),('LOCAL_BLUR','amount'),('LOCAL_BLUR','radius'),('LOCAL_HEAL','amount'),('LOCAL_HEAL','sourceOffsetX'),('LOCAL_HEAL','sourceOffsetY')])
@pytest.mark.parametrize('bad',NUMBERS)
def test_local_numbers_are_finite_json_numbers_even_disabled(kind,key,bad):
    item=layer(kind,**{key:bad}); item['enabled']=False
    with pytest.raises(WorkerError): validate(recipe(localAdjustments=[item]))


@pytest.mark.parametrize('kind',['LOCAL_TINT','LOCAL_BLUR','LOCAL_HEAL'])
@pytest.mark.parametrize('bad',[None,[],{},0,'bad'])
def test_local_params_complete_even_disabled_zero(kind,bad):
    item=layer(kind,amount=0); item['enabled']=False; item['params']=bad
    with pytest.raises(WorkerError): validate(recipe(localAdjustments=[item]))


@pytest.mark.parametrize('kind',['LOCAL_TINT','LOCAL_BLUR','LOCAL_HEAL'])
def test_local_required_and_unknown_fields_even_zero(kind):
    item=layer(kind,amount=0)
    for key in list(item):
        bad=deepcopy(item); del bad[key]
        with pytest.raises(WorkerError): validate(recipe(localAdjustments=[bad]))
    for key in list(item['params']):
        bad=deepcopy(item); del bad['params'][key]
        with pytest.raises(WorkerError): validate(recipe(localAdjustments=[bad]))
    bad=deepcopy(item); bad['params']['future']=0
    with pytest.raises(WorkerError): validate(recipe(localAdjustments=[bad]))


@pytest.mark.parametrize('kind,key,bad',[('LOCAL_TINT','amount',-.001),('LOCAL_TINT','amount',1.001),('LOCAL_TINT','color','#fff'),('LOCAL_TINT','color',[]),('LOCAL_TINT','preserveLuminance',1),('LOCAL_TINT','preserveLuminance','false'),('LOCAL_BLUR','radius',.00099),('LOCAL_BLUR','radius',.030001),('LOCAL_HEAL','sourceOffsetX',-1.00001),('LOCAL_HEAL','sourceOffsetY',1.00001)])
def test_local_ranges_and_color_boolean(kind,key,bad):
    item=layer(kind,**{key:bad}); item['enabled']=False
    with pytest.raises(WorkerError): validate(recipe(localAdjustments=[item]))


@pytest.mark.parametrize('bad',[[],{},None,1])
def test_kind_never_raises_unhashable_typeerror(bad):
    item=layer(); item['kind']=bad
    with pytest.raises(WorkerError): validate(recipe(localAdjustments=[item]))
    item=overlay(); item['kind']=bad
    with pytest.raises(WorkerError): validate(recipe(overlays=[item]))


@pytest.mark.parametrize('key',['denoise','clarity'])
@pytest.mark.parametrize('bad',NUMBERS+[-.0001,1.0001])
def test_detail_types_ranges(key,bad):
    with pytest.raises(WorkerError): validate(recipe(detail={key:bad}))


@pytest.mark.parametrize('sr',[None,[],{'enabled':0},{'enabled':True},{'scale':True},{'scale':3},{'modelId':'x'},{'future':0}])
def test_super_resolution_remains_strictly_unsupported(sr):
    with pytest.raises(WorkerError): validate(recipe(detail={'superResolution':sr}))


def test_detail_defaults_and_copy():
    assert validate(recipe(detail={}))['detail']==DEFAULTS['detail']
    r=recipe(detail=dict(clarity=1,superResolution=dict(enabled=False,scale=2,modelId=None)))
    out=validate(r)
    assert out['detail']['denoise']==0
    out['detail']['superResolution']['scale']=99
    assert r['detail']['superResolution']['scale']==2
    with pytest.raises(WorkerError): validate(recipe(detail={'future':0}))


@pytest.mark.parametrize('key',['x','y','size','rotation','opacity'])
@pytest.mark.parametrize('bad',NUMBERS)
def test_overlay_numbers_even_disabled_zero(key,bad):
    item=overlay(enabled=False,opacity=0,**({key:bad} if key!='opacity' else {}))
    item[key]=bad
    with pytest.raises(WorkerError): validate(recipe(overlays=[item]))


@pytest.mark.parametrize('kind',['TEXT','STICKER'])
def test_overlay_every_field_required_no_unknown(kind):
    item=overlay(kind,enabled=False,opacity=0)
    for key in list(item):
        bad=deepcopy(item); del bad[key]
        with pytest.raises(WorkerError): validate(recipe(overlays=[bad]))
    with pytest.raises(WorkerError): validate(recipe(overlays=[{**item,'url':'https://invalid.test'}]))


@pytest.mark.parametrize('key,bad',[('id',''),('id','　'),('id','🙂'*101),('id',[]),('version',True),('version',1.),('enabled',0),('color','#123456\n'),('color',[]),('shape',[]),('shape','square'),('x',-1e-9),('y',1.0001),('size',.04999),('size',1.0001),('rotation',-180.001),('rotation',180.001),('opacity',1.0001)])
def test_overlay_metadata_ranges(key,bad):
    with pytest.raises(WorkerError): validate(recipe(overlays=[overlay(**{key:bad})]))


@pytest.mark.parametrize('key,bad',[('text',''),('text','　\n '),('text','🙂'*81),('text','a\nb\nc\nd'),('text',[]),('font',[]),('font','C:/font.ttf'),('font','URL')])
def test_text_limits_and_no_external_font(key,bad):
    with pytest.raises(WorkerError): validate(recipe(overlays=[overlay('TEXT',enabled=False,**{key:bad})]))


def test_limits_ids_unicode_inclusive_boundaries_and_deepcopy():
    items=[overlay(id=str(i),enabled=False) for i in range(16)]
    r=recipe(overlays=items)
    assert len(validate(r)['overlays'])==16
    with pytest.raises(WorkerError): validate(recipe(overlays=items+[overlay(id='17')]))
    with pytest.raises(WorkerError): validate(recipe(overlays=[overlay(),overlay(enabled=False)]))
    text=overlay('TEXT',id='🙂'*100,text='🙂'*80,x=0,y=1,size=.05,rotation=-180,opacity=0)
    r=recipe(overlays=[text]); out=validate(r)
    out['overlays'][0]['text']='changed'
    assert r['overlays'][0]['text']=='🙂'*80
    items=[{**layer(),'id':str(i)} for i in range(8)]
    assert len(validate(recipe(localAdjustments=items))['localAdjustments'])==8
    with pytest.raises(WorkerError): validate(recipe(localAdjustments=items+[dict(layer(),id='9')]))
    with pytest.raises(WorkerError): validate(recipe(localAdjustments=[layer(),layer('LOCAL_HEAL')]))
