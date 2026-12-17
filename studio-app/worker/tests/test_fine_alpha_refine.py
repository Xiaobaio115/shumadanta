from copy import deepcopy
import numpy as np
import pytest
from studio_worker.imaging import mask_weights, prepared_mask
from studio_worker.masks import image_tiles
from studio_worker.recipe import validate_mask
from studio_worker.errors import WorkerError
from test_alpha_refine import mask, stroke
from test_alpha_affine import affine
from studio_worker import alpha_affine


@pytest.mark.parametrize("version,minimum", [(2,.00001),(3,.00001),(4,.0000025)])
def test_fine_radius_bounds_are_versioned_and_leave_ordinary_brush_unchanged(version,minimum):
    m=mask([stroke(radius=minimum)])
    if version>=3: m.update(version=version,offsetX=0,offsetY=0)
    if version==4: m.update(scale=4,rotation=0)
    assert validate_mask(m)==1
    bad=deepcopy(m); bad["strokes"][0]["radius"]=minimum*.999
    with pytest.raises(WorkerError): validate_mask(bad)
    with pytest.raises(WorkerError): validate_mask(dict(kind="BRUSH",version=1,inverted=False,strokes=m["strokes"]))


@pytest.mark.parametrize("mode", ["ADD","ERASE"])
@pytest.mark.parametrize("scale,rotation", [(1,0),(4,37),(.25,-90)])
def test_one_pixel_refinement_only_changes_its_footprint_across_tiles(mode,scale,rotation):
    width,height=4097,1300
    # Center the brush over a pixel near both horizontal and vertical tile boundaries.
    x,y=2048.5,640.5
    visible=np.array([x/width,y/height])
    m=affine(scale=scale,rotation=rotation,offsetX=.03,offsetY=-.02)
    # Invert physical-pixel affine transform to store the original one-pixel gesture.
    angle=np.deg2rad(rotation); center=np.array([width/2,height/2])
    v=np.array([x,y])-center-np.array([.03*width,-.02*height])
    local=np.array([np.cos(angle)*v[0]+np.sin(angle)*v[1],-np.sin(angle)*v[0]+np.cos(angle)*v[1]])/scale+center
    s=stroke(mode,float(local[0]/width),float(local[1]/height),1/height/scale)
    m["strokes"]=[s];validate_mask(m)
    path=alpha_affine.strokes(m,width,height)[0]
    assert path["radius"]==pytest.approx(1/height)
    assert path["points"][0]==pytest.approx(visible)
    m["alphaTable"]=np.full((height,width),128,np.uint8)
    before=mask_weights({**m,"strokes":[]},width,height,0,height)
    actual=mask_weights(m,width,height,0,height)
    yy,xx=np.ogrid[:height,:width]; outside=(xx+.5-x)**2+(yy+.5-y)**2>1.000001
    np.testing.assert_array_equal(actual[outside],before[outside])
    assert actual[640,2048]==(1 if mode=="ADD" else 0)
    assert np.count_nonzero(actual!=before)>0
    tiled=np.empty_like(actual); prepared=prepared_mask(m,width,height)
    for l,t,r,b in image_tiles(width,height): tiled[t:b,l:r]=mask_weights(prepared,width,height,t,b,l,r)
    np.testing.assert_array_equal(tiled,actual)
    np.testing.assert_array_equal(m["alphaTable"],128)
