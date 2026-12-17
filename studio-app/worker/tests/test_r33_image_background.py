from copy import deepcopy
import numpy as np
from PIL import Image
import pytest
from studio_worker.recipe import DEFAULTS, validate_background
from studio_worker.errors import WorkerError
from studio_worker.image_background import CoverSampler, composite
from studio_worker.imaging import srgb_to_linear, linear_to_srgb


def setting():
    return dict(mode="IMAGE",foregroundMaskId="mask",backgroundBlobId="background-1",positionX=.5,positionY=.5)


def layers(inverted=False):
    return [dict(id="mask",mask=dict(kind="BRUSH",version=1,inverted=inverted,strokes=[]))]


@pytest.mark.parametrize("key,bad", [("backgroundBlobId",None),("backgroundBlobId","../x"),("backgroundBlobId","https://x"),("backgroundBlobId","x"*101),("positionX",True),("positionX",float("nan")),("positionY",-.1),("positionY",1.1),("foregroundMaskId","missing"),("color","#ffffff")])
def test_strict_background_contract(key,bad):
    p=setting();p[key]=bad
    with pytest.raises(WorkerError): validate_background(p,{"mask"})


@pytest.mark.parametrize("key",list(setting()))
def test_missing_fields(key):
    p=setting();del p[key]
    with pytest.raises(WorkerError):validate_background(p,{"mask"})


def test_roundtrip_and_legacy():
    p=setting();assert validate_background(p,{"mask"})==p
    assert validate_background(DEFAULTS["background"],set())==DEFAULTS["background"]
    for mode in ("KEEP","TRANSPARENT","SOLID"):
        bad={**p,"mode":mode}
        with pytest.raises(WorkerError):validate_background(bad,{"mask"})


@pytest.mark.parametrize("position,expected",[(0,[255,0,0]),(1,[0,0,255])])
def test_cover_horizontal_and_vertical_focus(position,expected):
    a=np.zeros((2,6,3),np.uint8);a[:,:2,0]=255;a[:,2:4,1]=255;a[:,4:,2]=255
    for arr in (a,a.transpose(1,0,2)):
        bg=Image.fromarray(arr);p=setting();p.update(positionX=position,positionY=position)
        out=composite(Image.new("RGB",(2,2)),p,layers(),lambda *_:None,bg)
        np.testing.assert_array_equal(np.asarray(out)[...,:3],np.tile(expected,(2,2,1)))
        assert np.all(np.asarray(out)[...,3]==255)


def test_premultiplied_interpolation_has_no_hidden_color_bleed():
    bg=Image.fromarray(np.array([[[255,0,0,0],[0,0,255,255]]],np.uint8))
    sampled=CoverSampler(bg,(4,2)).sample((0,0,4,2))
    assert not sampled[...,0].any()
    np.testing.assert_allclose(sampled[0,:,3],[0,.25,.75,1],atol=1e-7)
    out=np.asarray(composite(Image.new("RGB",(4,2)),setting(),layers(),lambda *_:None,bg))
    assert not out[...,0].any();assert tuple(out[0,1])==(0,0,255,64)


def test_source_over_alpha_and_linear_numeric_oracle():
    front=Image.new("RGBA",(3,3),(255,0,0,128));bg=Image.new("RGBA",(3,3),(0,0,255,64))
    before=front.tobytes(),bg.tobytes()
    out=np.asarray(composite(front,setting(),layers(True),lambda *_:None,bg))
    a=128/255;b=64/255;total=a+b*(1-a)
    # Independent scalar sRGB transfer, rather than the production conversion.
    encode=lambda x:12.92*x if x<=.0031308 else 1.055*x**(1/2.4)-.055
    expected=[round(encode(a/total)*255),0,round(encode(b*(1-a)/total)*255),round(total*255)]
    np.testing.assert_array_equal(out,np.tile(expected,(3,3,1)))
    assert before==(front.tobytes(),bg.tobytes())


def test_opaque_foreground_and_fully_transparent_edges():
    a=np.random.default_rng(33).integers(0,256,(7,11,3),dtype=np.uint8)
    front=Image.fromarray(a);bg=Image.new("RGBA",(13,5),(12,99,21,0))
    out=np.asarray(composite(front,setting(),layers(True),lambda *_:None,bg))
    np.testing.assert_array_equal(out[...,:3],a);assert np.all(out[...,3]==255)
    out=np.asarray(composite(front,setting(),layers(),lambda *_:None,bg));assert not out.any()


def test_sampler_tile_invariance():
    bg=Image.fromarray(np.random.default_rng(33).integers(0,256,(17,33,4),dtype=np.uint8))
    sampler=CoverSampler(bg,(43,29),.3,.7);full=sampler.sample((0,0,43,29));tiles=np.zeros_like(full)
    for top in range(0,29,7):
        for left in range(0,43,11):
            right,bottom=min(43,left+11),min(29,top+7);tiles[top:bottom,left:right]=sampler.sample((left,top,right,bottom))
    np.testing.assert_array_equal(full,tiles)


def background_task(data,kind="PREVIEW"):
    from conftest import make_task
    from studio_worker.storage import file_hash
    task=make_task(data,np.full((70,100,3),128,np.uint8),kind=kind)
    path=data/"originals"/"background.png";Image.new("RGBA",(24,48),(60,130,240,128)).save(path)
    task["backgroundInput"]=dict(blobId="background-1",storageKey="originals/background.png",size=path.stat().st_size,sha256=file_hash(path),mime="image/png")
    r=task["job"]["request"]["recipe"];r["background"]=setting()
    r["localAdjustments"]=[dict(id="mask",kind="LOCAL_EXPOSURE",version=1,enabled=False,exposureEv=0,mask=layers()[0]["mask"])]
    return task


def test_task_exact_preview_export_replay_and_integrity(data,limits):
    from conftest import output_image
    from test_r7_preview import fresh
    from studio_worker.rendering import execute_task
    task=background_task(data);task["job"]["request"].update(previewQuality="FAST",maxEdge=64)
    a=execute_task(task,data,limits);exact=fresh(task);exact["job"]["request"]["previewQuality"]="EXACT"
    b=execute_task(exact,data,limits);np.testing.assert_array_equal(output_image(data,a),output_image(data,b))
    assert a["metrics"]["effectivePreviewQuality"]=="EXACT";assert a["metrics"]["workingWidth"]==100
    export=fresh(task);export["job"]["type"]="EXPORT";export["job"]["request"]["options"]={"format":"PNG"}
    c=execute_task(export,data,limits);d=execute_task(fresh(export),data,limits)
    np.testing.assert_array_equal(output_image(data,c),output_image(data,d));assert output_image(data,c).shape==(70,100,4)
    assert tuple(output_image(data,c)[0,0])==(60,130,240,128)
    (data/"originals"/"background.png").write_bytes(b"changed")
    with pytest.raises(WorkerError,match="INPUT_INTEGRITY_FAILED"):execute_task(fresh(task),data,limits)


@pytest.mark.parametrize("mutation",["absent","id","mime","hash","path","format"])
def test_reject_untrusted_background_input(data,limits,mutation):
    from studio_worker.rendering import execute_task
    task=background_task(data)
    if mutation=="absent":del task["backgroundInput"]
    else:
        key,value={"id":("blobId","other"),"mime":("mime","image/tiff"),"hash":("sha256","0"*64),"path":("storageKey","../background.png"),"format":("mime","image/jpeg")}[mutation]
        task["backgroundInput"][key]=value
    expected={"absent":"BACKGROUND_INPUT_REQUIRED","id":"BACKGROUND_INPUT_REQUIRED","mime":"BACKGROUND_INPUT_REQUIRED","hash":"INPUT_INTEGRITY_FAILED","path":"UNSAFE_STORAGE_PATH","format":"BACKGROUND_FORMAT_MISMATCH"}[mutation]
    with pytest.raises(WorkerError,match=expected):execute_task(task,data,limits)


def test_background_changed_during_processing_not_published(data,limits):
    from studio_worker.rendering import execute_task
    task=background_task(data)
    def progress(stage,value):
        if stage=="BACKGROUND":(data/"originals"/"background.png").write_bytes(b"changed")
    with pytest.raises(WorkerError,match="INPUT_INTEGRITY_FAILED"):execute_task(task,data,limits,progress)


def test_combined_memory_budget_rejects_before_decoding_background(data, monkeypatch):
    from studio_worker.config import Limits
    import studio_worker.rendering as rendering
    task = background_task(data)
    budget = Limits(memory_bytes=128*1024**2+225000)
    calls = []
    decode = rendering.decode_image
    def observe(path, limits):
        calls.append(path)
        return decode(path, limits)
    monkeypatch.setattr(rendering, "decode_image", observe)
    with pytest.raises(WorkerError, match="MEMORY_BUDGET_EXCEEDED"):
        rendering.execute_task(task, data, budget)
    assert len(calls) == 1  # Foreground and background each fit alone, not together.


def test_real_isolated_child_receives_background_without_credentials(data, monkeypatch):
    from studio_worker.supervisor import Supervisor
    from test_protocol import server, settings
    monkeypatch.setenv("STUDIO_WORKER_TOKEN", "parent-secret-must-not-cross")
    for probe in ("face_detection_available", "landmarks_available", "segmentation_available"):
        monkeypatch.setattr("studio_worker.supervisor."+probe, lambda: False)
    task = background_task(data, "EXPORT")
    with server([task]) as (state, url):
        Supervisor(settings(data, url)).run(max_jobs=1)
        failures = [body for route, body, _ in state.calls if route.endswith("/fail")]
        assert not failures, failures
        assert len(state.complete_bodies) == 1
        body = state.complete_bodies[0]
        assert body["metrics"]["backgroundSha256"] == task["backgroundInput"]["sha256"]
        assert body["metrics"]["peakRssBytes"] > 0
        with Image.open(data/body["outputs"][0]["tempKey"]) as result:
            assert result.mode == "RGBA" and result.size == (100,70)
            assert result.getpixel((0,0)) == (60,130,240,128)
