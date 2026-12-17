from copy import deepcopy
from unittest.mock import patch

import numpy as np
import pytest
from PIL import Image

from conftest import make_task, output_image
from test_r68_detail_region import draft, pixels
from studio_worker import rendering, super_resolution as sr
from studio_worker.config import Limits
from studio_worker.errors import WorkerError
from studio_worker.storage import file_hash

CONFIG = dict(enabled=True, scale=2, modelId=sr.MODEL_ID)


@pytest.mark.parametrize('black,white', [(128, 128), (64, 192), (255, 1), (0, 128)])
def test_translucent_transition_in_linear_light(black, white):
    # The black/white boundary straddles a tile seam. Two output samples mix
    # 25% and 75% white, with independent normalization for unequal coverage.
    src = np.zeros((5, 18, 4), dtype=np.uint8)
    src[:, :9, 3] = black
    src[:, 9:] = [255, 255, 255, white]
    if not black:
        src[:, :9, :3] = [210, 31, 9]
    before = src.copy()
    out = np.asarray(sr.apply(Image.fromarray(src), CONFIG, tile_size=9))
    for x, weight in [(17, .25), (18, .75)]:
        a = black * (1 - weight) + white * weight
        v = weight * white / a
        expected = round(255 * (12.92*v if v <= .0031308 else 1.055*v**(1/2.4) - .055))
        assert out[4, x].tolist() == [expected]*3 + [round(a)]
    assert not out[out[..., 3] == 0, :3].any()
    np.testing.assert_array_equal(before, src)


@pytest.mark.parametrize('channels', [3, 4])
def test_region_skips_tiles_and_matches_export(data, limits, channels):
    job = make_task(data, pixels(527, 519, channels))
    job['job']['request']['recipe']['detail']['superResolution'] = CONFIG.copy()
    source = data / job['input']['storageKey']
    with patch.object(sr, '_predict', wraps=sr._predict) as predict:
        export = rendering.execute_task(job, data, limits)
        assert predict.call_count == 9
        full = output_image(data, export)
        for point, origin, count in [((0, 0), (0, 0), 1), ((1, 0), (798, 0), 2),
                                     ((0, 1), (0, 782), 2), ((1, 1), (798, 782), 4),
                                     ((.5, .5), (399, 391), 4)]:
            predict.reset_mock()
            preview = draft(job, *point)
            before = deepcopy(preview)
            result = rendering.execute_task(preview, data, limits)
            assert predict.call_count == count
            assert preview == before
            left, top = origin
            assert result['metrics']['detailRegion'] == dict(left=left, top=top, width=256,
                                                              height=256, fullWidth=1054, fullHeight=1038)
            np.testing.assert_array_equal(output_image(data, result), full[top:top+256, left:left+256])
            assert result['metrics']['superResolutionAlphaPolicy'] == export['metrics']['superResolutionAlphaPolicy'] == sr.ALPHA_POLICY
    assert file_hash(source) == job['input']['sha256']


@pytest.mark.parametrize('visible', [False, True])
def test_final_grid_after_rotation_flip_crop_and_sticker(data, limits, visible):
    task = make_task(data, pixels(800, 480, 4))
    recipe = task['job']['request']['recipe']
    recipe['framing'].update(crop=dict(x=.125, y=.125, width=.75, height=.75),
                             rotateQuarterTurns=3, flipX=True, flipY=True)
    recipe['detail']['superResolution'] = CONFIG.copy()
    recipe['overlays'] = [dict(id='star', kind='STICKER', version=1, enabled=visible, shape='STAR',
                               x=.18, y=.11, size=.25, rotation=23, opacity=.8, color='#FFCC88')]
    full = output_image(data, rendering.execute_task(task, data, limits))
    assert full.shape == (1200, 720, 4)
    with patch.object(sr, '_predict', wraps=sr._predict) as predict:
        result = rendering.execute_task(draft(task, 0, 0), data, limits)
        assert predict.call_count == 1
    np.testing.assert_array_equal(output_image(data, result), full[:256, :256])


def test_detail_does_not_bypass_full_output_limit(data, monkeypatch):
    task = make_task(data, pixels(350, 350))
    task['job']['request']['recipe']['detail']['superResolution'] = CONFIG.copy()
    monkeypatch.setattr(sr, '_load_net', lambda: pytest.fail('model loaded before budget'))
    with pytest.raises(WorkerError, match='SUPER_RESOLUTION_TOO_LARGE'):
        rendering.execute_task(draft(task), data, Limits(max_pixels=489999))


def test_clipped_text_and_sticker_on_offset_viewport(data, limits):
    task = make_task(data, pixels(399, 387, 4))
    recipe = task['job']['request']['recipe']
    recipe['detail']['superResolution'] = CONFIG.copy()
    recipe['overlays'] = [
        dict(id='circle', kind='STICKER', version=1, enabled=True, shape='CIRCLE',
             x=.36, y=.5, size=.32, rotation=30, opacity=.8, color='#FFCC88'),
        dict(id='caption', kind='TEXT', version=1, enabled=True, text='Test', font='SYSTEM_SANS',
             x=.45, y=.5, size=.35, rotation=-13, opacity=1, color='#123456')]
    full = output_image(data, rendering.execute_task(task, data, limits))
    preview = rendering.execute_task(draft(task), data, limits)
    window = output_image(data, preview)
    np.testing.assert_array_equal(window, full[259:515, 271:527])
    recipe['overlays'].pop()
    assert np.any(window != output_image(data, rendering.execute_task(draft(task), data, limits)))


def test_cancel_detail_before_second_tile(data, limits):
    task = make_task(data, pixels(513, 513))
    task['job']['request']['recipe']['detail']['superResolution'] = CONFIG.copy()
    preview = draft(task)
    calls = []

    def stop(stage, progress):
        if stage == 'SUPER_RESOLUTION':
            calls.append(progress)
            if len(calls) == 2:
                raise WorkerError('CANCELLED')

    with pytest.raises(WorkerError, match='CANCELLED'):
        rendering.execute_task(preview, data, limits, stop)
    assert calls == pytest.approx([.76, .76 + .13 / 4])
    assert not (data / preview['outputPrefix'] / 'preview.png').exists()


@pytest.mark.parametrize('size', [(1, 1), (7, 515), (517, 39)])
def test_narrow_or_tiny_final_image(data, limits, size):
    task = make_task(data, pixels(*size, 4))
    task['job']['request']['recipe']['detail']['superResolution'] = CONFIG.copy()
    full = output_image(data, rendering.execute_task(task, data, limits))
    result = rendering.execute_task(draft(task, 1, 1), data, limits)
    np.testing.assert_array_equal(output_image(data, result), full[-256:, -256:])
