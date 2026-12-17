from copy import deepcopy
import numpy as np
from PIL import Image
import pytest
from conftest import make_task, output_image
from studio_worker import super_resolution as sr
from studio_worker.config import Limits
from studio_worker.errors import WorkerError
from studio_worker.recipe import DEFAULTS, validate_recipe, crop_box
from studio_worker.rendering import execute_task
from studio_worker.creative_validation import detail
from studio_worker.storage import file_hash

CONFIG = dict(enabled=True, scale=2, modelId=sr.MODEL_ID)

@pytest.mark.parametrize('bad', [None,[],True,{'enabled':1},{'enabled':True}, {'enabled':True,'modelId':'other'}, {'enabled':False,'modelId':sr.MODEL_ID}, {'scale':True}, {'scale':4}, {'extra':0}])
def test_strict_config(bad):
    with pytest.raises(WorkerError):detail({'superResolution':bad})

def test_default_and_enabled_contract():
    assert detail({})==DEFAULTS['detail']
    assert detail({'superResolution':{}})==DEFAULTS['detail']
    assert detail({'superResolution':{'enabled':True,'modelId':sr.MODEL_ID}})['superResolution']==CONFIG

def test_absent_model_and_tampered_model_do_not_fallback(tmp_path,monkeypatch):
    path=tmp_path/'model.pb';monkeypatch.setattr(sr,'MODEL_PATH',path)
    assert not sr.available()
    with pytest.raises(WorkerError,match='SUPER_RESOLUTION_UNAVAILABLE'):sr.apply(Image.new('RGB',(4,5)),CONFIG)
    path.write_bytes(b'bad')
    assert not sr.available()
    with pytest.raises(WorkerError,match='SUPER_RESOLUTION_MODEL_INVALID'):sr.apply(Image.new('RGB',(4,5)),CONFIG)

def test_disabled_identity_and_no_model_load(monkeypatch):
    monkeypatch.setattr(sr,'_load_net',lambda:pytest.fail('disabled model loaded'))
    image=Image.new('RGBA',(3,5),(50,100,150,0))
    assert sr.apply(image,DEFAULTS['detail']['superResolution']) is image

@pytest.mark.parametrize('shape',[(1,1),(1,7),(7,1),(37,33),(81,73)])
def test_odd_tiny_dimensions_and_model_not_interpolation(shape):
    image=Image.fromarray(np.random.default_rng(28).integers(0,256,(*shape,3),dtype=np.uint8))
    result=sr.apply(image,CONFIG,tile_size=32)
    assert result.size==(image.width*2,image.height*2)
    assert result.mode=='RGB'
    if min(shape)>2:assert not np.array_equal(result,image.resize(result.size,Image.Resampling.BICUBIC))

@pytest.mark.parametrize('alpha',[False,True])
def test_tiles_match_full_image_without_seams(alpha):
    a=np.random.default_rng(28).integers(0,256,(89,93,4 if alpha else 3),dtype=np.uint8)
    if alpha:a[:30,:,3]=255
    image=Image.fromarray(a)
    full=np.asarray(sr.apply(image,CONFIG,tile_size=256))
    tiled=np.asarray(sr.apply(image,CONFIG,tile_size=31))
    assert np.max(np.abs(full.astype(int)-tiled.astype(int)))<=1
    # Different partitions cannot create a seam-sized concentration of error.
    assert np.mean(np.abs(full.astype(int)-tiled.astype(int)))<.005

def test_transparency_hidden_rgb_and_alpha_safe_edges():
    a=np.full((60,80,4),[70,120,190,255],np.uint8);a[:,:20,3]=0;a[:,20:25,3]=128
    b=a.copy();b[:,:20,:3]=[255,1,210]
    x=np.asarray(sr.apply(Image.fromarray(a),CONFIG,tile_size=23));y=np.asarray(sr.apply(Image.fromarray(b),CONFIG,tile_size=23))
    np.testing.assert_array_equal(x,y)
    assert not x[x[...,3]==0,:3].any()
    edge=(x[...,3]>0)&(x[...,3]<255)
    assert edge.any();assert np.max(np.abs(x[edge,:3].astype(int)-[70,120,190]))<=1

def test_opaque_rgba_same_as_rgb():
    a=np.random.default_rng(28).integers(0,256,(33,37,3),dtype=np.uint8)
    rgb=np.asarray(sr.apply(Image.fromarray(a),CONFIG));rgba=np.asarray(sr.apply(Image.fromarray(np.dstack([a,np.full((33,37),255,np.uint8)])),CONFIG))
    np.testing.assert_array_equal(rgb,rgba[...,:3]);assert (rgba[...,3]==255).all()

def test_output_limits_before_allocation(monkeypatch):
    monkeypatch.setattr(sr,'_load_net',lambda:pytest.fail('model loaded before budget'))
    with pytest.raises(WorkerError,match='SUPER_RESOLUTION_TOO_LARGE'):sr.apply(Image.new('RGB',(100,100)),CONFIG,limits=Limits(max_pixels=39999))
    sr.check_output(100,100,Limits(max_pixels=40000))  # Exact output-pixel boundary.
    with pytest.raises(WorkerError,match='SUPER_RESOLUTION_TOO_LARGE'):
        sr.check_output(101,100,Limits(max_pixels=40000))
    with pytest.raises(WorkerError,match='MEMORY_BUDGET_EXCEEDED'):sr.apply(Image.new('RGB',(100,100)),CONFIG,limits=Limits(memory_bytes=100*1024**2))

def test_callback_cancellation_propagates():
    def cancel(*args):raise WorkerError('CANCEL_REQUESTED')
    with pytest.raises(WorkerError,match='CANCEL_REQUESTED'):sr.apply(Image.new('RGB',(32,32)),CONFIG,progress=cancel)

def test_nonfinite_model_rejected(monkeypatch):
    class Bad:
        def setInput(self,x):self.shape=x.shape
        def forward(self):return np.full((1,1,8,10),np.nan,np.float32)
    monkeypatch.setattr(sr,'_load_net',lambda:Bad())
    with pytest.raises(WorkerError,match='SUPER_RESOLUTION_FAILED'):sr.apply(Image.new('RGB',(5,4)),CONFIG)

def test_real_pipeline_crop_rotate_overlay_and_immutable_original(data,limits):
    a=np.random.default_rng(28).integers(0,256,(63,97,3),dtype=np.uint8)
    task=make_task(data,a);r=task['job']['request']['recipe'];r['detail']['superResolution']=CONFIG
    r['framing'].update(crop=dict(x=.1,y=.2,width=.6,height=.7),rotateQuarterTurns=1)
    r['overlays']=[dict(id='circle',kind='STICKER',version=1,enabled=True,shape='CIRCLE',x=.5,y=.5,size=.25,rotation=0,opacity=1,color='#FF0000')]
    original=data/task['input']['storageKey'];before=file_hash(original)
    result=execute_task(task,data,limits);out=output_image(data,result)
    x0,y0,x1,y1=crop_box(97,63,r['framing']['crop'])
    assert out.shape==((x1-x0)*2,(y1-y0)*2,3)
    assert result['metrics']['superResolutionModel']==sr.MODEL_ID
    assert file_hash(original)==before
    center=out[out.shape[0]//2,out.shape[1]//2];np.testing.assert_array_equal(center,[255,0,0])
    with Image.open(data/result['outputs'][0]['tempKey']) as img:assert img.info['icc_profile']

def test_fast_request_promotes_to_exact_before_model(data,limits):
    task=make_task(data,np.random.default_rng(28).integers(0,256,(129,193,3),dtype=np.uint8),kind='PREVIEW')
    task['job']['request'].update(previewQuality='FAST',maxEdge=64)
    task['job']['request']['recipe']['detail']['superResolution']=CONFIG
    result=execute_task(task,data,limits);m=result['metrics']
    assert m['requestedPreviewQuality']=='FAST' and m['effectivePreviewQuality']=='EXACT'
    assert (m['workingWidth'],m['workingHeight'])==(193,129)
    assert max(output_image(data,result).shape[:2])==64

@pytest.mark.parametrize('available',[True,False])
def test_registration_only_adds_capability_after_probe(data,monkeypatch,available):
    from test_protocol import server, settings
    from studio_worker.supervisor import Supervisor
    monkeypatch.setattr('studio_worker.supervisor.super_resolution_available',lambda:available)
    with server() as (state,url):
        w=Supervisor(settings(data,url))
        try:w.register()
        finally:w.client.close()
        registration=next(b for p,b,_ in state.calls if p.endswith('/register'))
        assert ('SUPER_RESOLUTION' in registration['capabilities'])==available


@pytest.mark.parametrize('raw,source_cost', [(False, 32), (True, 64)])
def test_budget_uses_full_source_and_each_output_pixel(monkeypatch, raw, source_cost):
    from types import SimpleNamespace
    monkeypatch.setattr(sr.psutil, 'virtual_memory', lambda: SimpleNamespace(available=4 * 1024**3))
    source = 3088 * 2316
    budget = 192 * 1024**2 + source * source_cost + 1544 * 1158 * 4 * 16
    sr.check_output(1544, 1158, Limits(memory_bytes=budget), source, raw)
    with pytest.raises(WorkerError, match='MEMORY_BUDGET_EXCEEDED'):
        sr.check_output(1544, 1158, Limits(memory_bytes=budget - 1), source, raw)
    with pytest.raises(WorkerError, match='SUPER_RESOLUTION_TOO_LARGE'):
        sr.check_output(3088, 2316, Limits(), source, raw)
