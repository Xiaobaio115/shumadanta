from copy import deepcopy
import numpy as np
from PIL import Image
import pytest
from conftest import make_task, output_image
from r10_oracle import config, node, source, retouch, range_image
from r9_oracle import protected, core_image, framing
from test_r9_pipeline import fresh, install_metadata
from test_protocol import server, settings
from studio_worker.imaging import decode_image, resized, SRGB_PROFILE
from studio_worker.rendering import execute_task
from studio_worker.supervisor import Supervisor
from studio_worker.process import ChildProcess
from studio_worker.storage import file_hash


@pytest.mark.parametrize('quality',['FAST','EXACT'])
@pytest.mark.parametrize('transparent',[False,True],ids=['opaque','transparent'])
def test_preview_uses_oriented_working_input_then_framing(data,limits,quality,transparent):
    pixels = source(103,77)
    if not transparent:
        pixels[...,3] = 255
    task = make_task(data,pixels,kind='PREVIEW',orientation=6)
    n = node(mask=protected(),skinRange=config(sampleX=.2,sampleY=.75,tolerance=.15))
    request = task['job']['request']
    request.update(maxEdge=64,previewQuality=quality)
    request['recipe']['localAdjustments'] = [n]
    request['recipe']['framing'].update(crop=dict(x=.1,y=.15,width=.8,height=.7),rotateQuarterTurns=1,flipX=True)
    decoded = decode_image(data/task['input']['storageKey'],limits)
    # R43 keeps the original sampling grid for transparent crops. Opaque
    # RGBA still uses FAST; test both paths against the independent oracle.
    effective_quality = 'EXACT' if transparent else quality
    working = resized(decoded.image,64) if effective_quality=='FAST' else decoded.image
    expected = framing(retouch(np.array(working),n),request['recipe']['framing'])
    expected = np.array(resized(Image.fromarray(expected),64))
    result = execute_task(task,data,limits)
    np.testing.assert_allclose(output_image(data,result),expected,atol=1,rtol=0)
    assert result['metrics']['requestedPreviewQuality']==quality
    assert result['metrics']['effectivePreviewQuality']==effective_quality
    assert (result['metrics']['workingWidth'],result['metrics']['workingHeight'])==working.size
    assert (result['metrics']['sourceWidth'],result['metrics']['sourceHeight'])==decoded.image.size


def test_png_export_exact_preview_identical_and_alpha_core_metadata_preserved(data,limits):
    task = make_task(data,source(77,101),orientation=8)
    path = install_metadata(task,data)
    original = path.read_bytes(),path.stat().st_mtime_ns
    n = node(mask=protected())
    task['job']['request']['recipe']['localAdjustments']=[n]
    normalized = np.array(decode_image(path,limits).image)
    exported = execute_task(task,data,limits)
    preview = fresh(task)
    preview['job']['type']='PREVIEW'
    preview['job']['request'].update(maxEdge=1600,previewQuality='EXACT')
    viewed = execute_task(preview,data,limits)
    a,b = (data/x['outputs'][0]['tempKey'] for x in (exported,viewed))
    assert a.read_bytes()==b.read_bytes()
    with Image.open(a) as image:
        assert image.info['icc_profile']==SRGB_PROFILE and not image.getexif()
        got = np.array(image)
    np.testing.assert_allclose(got,retouch(normalized,n),atol=1,rtol=0)
    core = core_image(n['mask'],normalized.shape[1],normalized.shape[0])
    excluded = range_image(normalized,n['params']['skinRange'])==0
    np.testing.assert_array_equal(got[core|excluded],normalized[core|excluded])
    np.testing.assert_array_equal(got[...,3],normalized[...,3])
    np.testing.assert_array_equal(got[normalized[...,3]==0],normalized[normalized[...,3]==0])
    assert original==(path.read_bytes(),path.stat().st_mtime_ns)
    assert file_hash(a)==exported['outputs'][0]['sha256']


@pytest.mark.parametrize('kind,quality',[('EXPORT',None),('PREVIEW','FAST'),('PREVIEW','EXACT')])
def test_encoded_absent_vs_disabled_identical(data,limits,kind,quality):
    task = make_task(data,source(99,121),kind=kind)
    n = node()
    del n['params']['skinRange']
    task['job']['request']['recipe']['localAdjustments']=[n]
    if quality: task['job']['request'].update(maxEdge=64,previewQuality=quality)
    old = execute_task(task,data,limits)
    disabled = fresh(task)
    disabled['job']['request']['recipe']['localAdjustments'][0]['params']['skinRange']=config(enabled=False)
    new = execute_task(disabled,data,limits)
    assert (data/old['outputs'][0]['tempKey']).read_bytes()==(data/new['outputs'][0]['tempKey']).read_bytes()


def test_jpeg_export_dimensions_metadata_and_no_source_changes(data,limits):
    task = make_task(data,source(),fmt='JPEG')
    task['job']['request']['recipe']['localAdjustments']=[node()]
    path = data/task['input']['storageKey']
    before=path.read_bytes()
    result=execute_task(task,data,limits)
    with Image.open(data/result['outputs'][0]['tempKey']) as image:
        assert image.format=='JPEG' and image.mode=='RGB' and image.size==(39,27)
        assert image.info['icc_profile']==SRGB_PROFILE and not image.getexif()
    assert path.read_bytes()==before


@pytest.mark.parametrize('kind',['PREVIEW','EXPORT'])
def test_real_child_range_and_protection_without_model(data,limits,monkeypatch,kind):
    monkeypatch.setattr('studio_worker.supervisor.face_detection_available',lambda:False)
    task=make_task(data,source(49,63),kind=kind)
    n=node(mask=protected())
    task['job']['request']['recipe']['localAdjustments']=[n]
    expected=retouch(np.array(decode_image(data/task['input']['storageKey'],limits).image),n)
    with server([task]) as (state,url):
        def spawn(task,config,expires):
            child=ChildProcess(task,config,expires)
            state.children.append(child)
            return child
        worker=Supervisor(settings(data,url),child_factory=spawn)
        worker.run(max_jobs=1)
        reg=next(body for route,body,_ in state.calls if route.endswith('/register'))
        assert {'SKIN_RANGE','FACE_PROTECTION',kind}<=set(reg['capabilities'])
        assert 'FACE_DETECT' not in reg['capabilities']
        assert {'PNG','JPEG'}<=set(reg['decoders'])
        assert len(state.complete_bodies)==1 and state.heartbeats>=2
        completed=state.complete_bodies[0]
        np.testing.assert_allclose(output_image(data,completed),expected,atol=1,rtol=0)
        assert completed['attemptId']==task['attemptId'] and completed['leaseToken']==task['leaseToken']
        assert completed['metrics']['peakRssBytes']>0
        assert all(c.process.poll() is not None for c in state.children)
        assert worker.active is None


def test_retry_completion_keeps_range_result(data):
    task=make_task(data,source(23,31))
    task['job']['request']['recipe']['localAdjustments']=[node()]
    with server([task]) as (state,url):
        state.behavior='lost-complete'
        Supervisor(settings(data,url)).run(max_jobs=1)
        assert len(state.complete_bodies)==2 and state.complete_bodies[0]==state.complete_bodies[1]
        assert not any(route.endswith('/fail') for route,_,_ in state.calls)
