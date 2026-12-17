"""Keep visible chromatic edges eligible without accepting flat colour/noise."""
import cv2
import numpy as np
import pytest
from conftest import make_task
from studio_worker import object_refine
from studio_worker.config import Limits
from studio_worker.errors import WorkerError
from studio_worker.storage import Storage

COLOURS = [((255, 0, 0), (0, 130, 0)), ((0, 0, 255), (98, 0, 0)),
           ((255, 89, 0), (0, 169, 255))]


def scene(foreground=COLOURS[0][0], background=COLOURS[0][1], large=False):
    width, height = (2400, 1800) if large else (300, 240)
    cx, cy, radius, margin = (1731, 1097, 26, 13) if large else (147, 117, 63, 18)
    image = np.empty((height, width, 3), np.uint8)
    image[:] = background
    truth = np.zeros((height, width), np.uint8)
    cv2.circle(truth, (cx, cy), radius, 1, -1)
    image[truth > 0] = foreground
    extent = radius + margin
    rough = [[(cx+x)/(width-1), (cy+y)/(height-1)] for x,y in
             [(-extent,-extent),(extent,-extent),(extent,extent),(-extent,extent)]]
    return image, rough, truth


def iou(contour, truth):
    height,width = truth.shape
    found = np.zeros_like(truth)
    cv2.fillPoly(found, [np.rint(np.array(contour)*[width-1,height-1]).astype(np.int32)], 1)
    return float(np.count_nonzero((found>0)&(truth>0))/np.count_nonzero((found>0)|(truth>0)))


@pytest.mark.parametrize('colours', COLOURS)
@pytest.mark.parametrize('swap', [False, True])
def test_chromatic_circle_fits_edge_even_when_grayscale_is_flat(colours, swap):
    fg,bg = colours[::-1] if swap else colours
    image,rough,truth = scene(fg,bg)
    gray = cv2.cvtColor(image, cv2.COLOR_RGB2GRAY)
    assert float(gray.std()) < 1
    before = image.copy()
    cv2.setRNGSeed(0)
    contour,ratio = object_refine.refine_polygon(image,rough)
    assert iou(contour,truth) >= .98
    assert .15 < ratio < .19
    np.testing.assert_array_equal(image,before)


@pytest.mark.parametrize('colour', [(255,0,0),(0,130,0),(0,0,255),(100,100,100)])
def test_solid_coloured_region_is_still_rejected_before_grabcut(colour, monkeypatch):
    image,rough,_ = scene(colour,colour)
    def forbidden(*args, **kwargs):
        raise AssertionError('Flat colour must not enter GrabCut')
    monkeypatch.setattr(cv2,'grabCut',forbidden)
    with pytest.raises(WorkerError, match='OBJECT_NOT_FOUND'):
        object_refine.refine_polygon(image,rough)


def test_small_colour_noise_is_not_an_object(monkeypatch):
    image,rough,_ = scene((140,100,60),(140,100,60))
    image = (image.astype(np.int16)+np.random.default_rng(29).integers(-2,3,image.shape)).astype(np.uint8)
    def forbidden(*args,**kwargs):
        raise AssertionError('Low colour contrast must be rejected before GrabCut')
    monkeypatch.setattr(cv2,'grabCut',forbidden)
    with pytest.raises(WorkerError, match='OBJECT_NOT_FOUND'):
        object_refine.refine_polygon(image,rough)


def test_outside_colour_does_not_make_a_flat_selection_valid():
    image,_,_ = scene()
    rough = [[.01,.01],[.10,.01],[.10,.10],[.01,.10]]
    with pytest.raises(WorkerError, match='OBJECT_NOT_FOUND'):
        object_refine.refine_polygon(image,rough)


@pytest.mark.parametrize('orientation', [1,6])
def test_chromatic_small_circle_survives_local_crop_and_exif(data, orientation):
    image,rough,truth = scene(large=True)
    if orientation == 6:
        # Build a clockwise-upright reference from the original sensor pixels.
        truth = np.rot90(truth,3).copy()
        rough = [[1-y,x] for x,y in rough]
    task = make_task(data,image,kind='ANALYZE',orientation=orientation)
    task['job']['request']={'analysisVersion':object_refine.VERSION,'points':rough}
    cv2.setRNGSeed(0)
    result = object_refine.execute_object_refine(task,Storage(data),Limits(),lambda *_:None)
    selected = result['metrics']['objectSelection']
    assert result['outputs'] == []
    assert [selected['height'], selected['width']] == list(truth.shape)
    assert selected['sourceSha256'] == task['input']['sha256']
    assert iou(selected['points'],truth) >= .97


def test_tiny_chromatic_speck_keeps_whole_photo_area_guard(data):
    image,rough,_=scene(large=True)
    image[:]=COLOURS[0][1]
    cv2.circle(image,(1731,1097),8,COLOURS[0][0],-1)
    task=make_task(data,image,kind='ANALYZE')
    task['job']['request']={'analysisVersion':object_refine.VERSION,'points':rough}
    with pytest.raises(WorkerError, match='OBJECT_NOT_FOUND'):
        object_refine.execute_object_refine(task,Storage(data),Limits(),lambda *_:None)
