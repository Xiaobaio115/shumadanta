"""v4 explicitly opts into supported raw connections; legacy solvers stay frozen."""
import cv2
import numpy as np
from PIL import Image
import pytest
from conftest import make_task
from studio_worker import object_refine as obj
from studio_worker.rendering import execute_task
from studio_worker.errors import WorkerError
from test_r46_object_hints import hint, ROUGH, selected, assert_error, ring_image

@pytest.fixture(autouse=True)
def deterministic():
    before = cv2.getNumThreads()
    cv2.setNumThreads(1)
    cv2.setRNGSeed(0)
    yield
    cv2.setNumThreads(before)


def bridge(mode="RGBA", gap=False, width=2):
    pixels = np.zeros((240,240,4), np.uint8)
    pixels[40:200,30:105] = (35,76,181,255)
    pixels[60:180,145:205] = (35,76,181,255)
    pixels[119:119+width,105:145] = (35,76,181,255)
    if gap: pixels[119:119+width,124:126] = 0
    if mode in ("RGB", "opaque"):
        pixels[pixels[...,3] == 0,:3] = 236
        if mode == "opaque": pixels[...,3] = 255
        else: pixels = pixels[...,:3]
    if mode == "translucent": pixels[pixels[...,3] != 0,3] = 170
    return pixels

MARKS = [hint(x=.28,y=.5),hint(x=.73,y=.5)]

@pytest.mark.parametrize("mode", ["RGB","RGBA","opaque","translucent"])
def test_marked_thin_connection_is_retained_without_inventing_foreground(mode):
    pixels=bridge(mode)
    with Image.fromarray(pixels) as image:
        result=obj._refine_photo(image,ROUGH,hints=MARKS,preserve_connections=True)
    mask=selected(result,(240,240))
    truth=bridge()[...,3] != 0
    assert mask[120,70] and mask[120,175]
    assert cv2.connectedComponents(mask.astype(np.uint8),connectivity=8)[0] == 2
    assert (mask & truth).sum() / (mask | truth).sum() > .97
    # Existing polygon approximation / pixel-center mapping may differ by
    # one boundary pixel. The cleanup itself is tested as an exact subset below.
    boundary_band=cv2.dilate(truth.astype(np.uint8),np.ones((3,3),np.uint8)) != 0
    assert not np.any(mask & ~boundary_band)
    assert not result[2]

@pytest.mark.parametrize("mode", ["RGB","RGBA"])
def test_disconnected_marked_bodies_are_not_stitched(mode):
    with Image.fromarray(bridge(mode,gap=True)) as image:
        assert_error("OBJECT_HINTS_UNSATISFIED",lambda:obj._refine_photo(image,ROUGH,hints=MARKS,preserve_connections=True))


def test_opening_only_filters_unsupported_components_and_never_adds_pixels():
    raw=bridge()[...,3].copy()
    raw[20:22,30:120]=255  # detached two-pixel strip has no 3x3 body
    raw[211,180]=255
    restored=obj._supported_components(raw)
    np.testing.assert_array_equal(restored[40:200],raw[40:200])
    assert not np.any(restored[:30]) and not restored[211,180]
    assert not np.any((restored != 0)&(raw == 0))


def test_diagonal_point_contact_is_not_repaired_into_a_valid_ring():
    raw=np.zeros((120,120),np.uint8)
    raw[20:60,20:60]=255;raw[60:90,60:90]=255
    rough=np.array([[5,5],[115,5],[115,115],[5,115]],np.int32)
    assert_error("OBJECT_SELECTION_TOO_COMPLEX",lambda:obj._contour_polygon(raw,rough,preserve_holes=True,preserve_connections=True))

@pytest.mark.parametrize("version", [obj.VERSION,obj.VERSION_V2,obj.VERSION_V3])
def test_legacy_versions_never_enter_fine_component_path(data,limits,monkeypatch,version):
    def forbidden(*args): raise AssertionError("legacy cleanup changed")
    monkeypatch.setattr(obj,"_supported_components",forbidden)
    task=make_task(data,ring_image(mode="RGBA"),kind="ANALYZE")
    task["job"]["request"]={"analysisVersion":version,"points":ROUGH}
    if version==obj.VERSION_V3: task["job"]["request"]["hints"]=[hint()]
    result=execute_task(task,data,limits)
    assert result["metrics"]["objectSelection"]["version"] == version


def test_v3_still_refuses_the_original_bridge():
    with Image.fromarray(bridge()) as image:
        assert_error("OBJECT_HINTS_UNSATISFIED",lambda:obj._refine_photo(image,ROUGH,hints=MARKS))

@pytest.mark.parametrize("mode",["RGB","RGBA"])
def test_v4_dispatch_and_exif_result_binding(data,limits,mode):
    task=make_task(data,np.rot90(bridge(mode)),kind="ANALYZE",orientation=6)
    task["job"]["request"]={"analysisVersion":obj.VERSION_V4,"points":ROUGH,"hints":MARKS}
    original=(data/task["input"]["storageKey"]).read_bytes()
    result=execute_task(task,data,limits)
    selection=result["metrics"]["objectSelection"]
    assert result["outputs"]==[] and selection["version"]==obj.VERSION_V4
    assert selection["inputHintCount"]==2 and selection["inputPointCount"]==4
    assert (selection["width"],selection["height"])==(240,240)
    assert selection["sourceSha256"]==task["input"]["sha256"]
    assert (data/task["input"]["storageKey"]).read_bytes()==original
    assert "hints" not in selection

@pytest.mark.parametrize("kind",["foreground","background"])
def test_alpha_shortcut_still_checks_every_hint_core(kind):
    mark=hint(kind,.5,.5 if kind=="foreground" else .3)
    with Image.fromarray(ring_image(mode="RGBA")) as image:
        assert_error("OBJECT_HINTS_UNSATISFIED",lambda:obj._refine_photo(image,ROUGH,hints=[mark],preserve_connections=True))

@pytest.mark.parametrize("missing",["hints","points"])
def test_v4_envelope_is_strict(missing):
    req={"analysisVersion":obj.VERSION_V4,"points":ROUGH,"hints":MARKS}
    del req[missing]
    assert_error("INVALID_OBJECT_HINTS" if missing=="hints" else "INVALID_OBJECT_REQUEST",lambda:obj.validate_request(req))


def test_holes_and_open_gap_remain_background():
    pixels=ring_image(mode="RGBA")
    pixels[118:122,120:230,3]=0
    marks=[hint(x=.27,y=.5),hint("background",.5,.5)]
    with Image.fromarray(pixels) as image:
        result=obj._refine_photo(image,ROUGH,hints=marks,preserve_connections=True)
    mask=selected(result,(240,240))
    assert mask[120,65] and not mask[120,120] and not mask[120,185]
    assert result[2]==[]

@pytest.mark.parametrize("scale",[1,3,6])
def test_source_crop_and_resize_keep_coordinate_ownership(scale,monkeypatch):
    tile=Image.fromarray(bridge()).resize((240*scale,240*scale),Image.Resampling.NEAREST)
    size=(4800,3600) if scale==6 else (2400,1800)
    observed=[]
    solve=obj._refine_work
    def capture(work,*args,**kwargs):
        observed.append(work.size)
        return solve(work,*args,**kwargs)
    monkeypatch.setattr(obj,"_refine_work",capture)
    with Image.new("RGBA",size) as image:
        xmax,ymax=size[0]-1,size[1]-1
        x,y=1100,600
        image.paste(tile,(x,y));tile.close()
        points=[[(x+u*(240*scale-1))/xmax,(y+v*(240*scale-1))/ymax] for u,v in ROUGH]
        marks=[hint(x=(x+u*(240*scale-1))/xmax,y=(y+.5*(240*scale-1))/ymax,radius=.002) for u in (.28,.73)]
        result=obj._refine_photo(image,points,hints=marks,preserve_connections=True)
        box=obj._analysis_box(size,points)
        assert box != (0,0,*size)
        assert observed==[obj._resize_edge(box[2]-box[0],box[3]-box[1])]
        assert (max(observed[0]) < max(box[2]-box[0],box[3]-box[1])) == (scale==6)
        mask=selected(result,image.size)
        assert mask[y+120*scale,x+70*scale] and mask[y+120*scale,x+175*scale]
        assert not np.any(mask[:y]) and not np.any(mask[:,:x])


def test_hole_budget_and_tiny_foreground_support_are_not_relaxed():
    pixels=np.zeros((300,300,4),np.uint8);pixels[25:275,25:275]=(35,76,181,255)
    for n in range(17):cv2.circle(pixels,(45+n%5*48,45+n//5*55),9,(0,0,0,0),-1)
    with Image.fromarray(pixels) as image:
        assert_error("OBJECT_SELECTION_TOO_COMPLEX",lambda:obj._refine_photo(image,[[.04,.04],[.96,.04],[.96,.96],[.04,.96]],hints=[hint(x=.5,y=.85)],preserve_connections=True))
    pixels=np.zeros((1000,1000,4),np.uint8);cv2.circle(pixels,(500,500),3,(35,76,181,255),-1)
    with Image.fromarray(pixels) as image:
        assert_error("OBJECT_NOT_FOUND",lambda:obj._refine_photo(image,ROUGH,hints=[hint(x=500/999,y=500/999,radius=.001)],preserve_connections=True))
