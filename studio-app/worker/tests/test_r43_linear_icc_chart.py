"""A16 checks with a linear-light RGB chart and an independent sRGB pixel oracle."""
from io import BytesIO

import numpy as np
from PIL import Image, ImageCms
import pytest

from linear_icc_fixture import chart_pixels, linear_rgb_profile, reference_pixels
from conftest import make_task
from studio_worker.rendering import execute_task
from studio_worker.storage import file_hash


@pytest.mark.parametrize('kind', ['INGEST', 'PREVIEW', 'EXPORT'])
@pytest.mark.parametrize('orientation', [1, 6])
def test_linear_rgb_chart_converts_and_keeps_straight_alpha(data, limits, kind, orientation):
    chart = chart_pixels()
    task = make_task(data, chart, kind=kind, orientation=orientation)
    path = data/task['input']['storageKey']
    exif = Image.Exif()
    exif[274] = orientation
    Image.fromarray(chart).save(path, icc_profile=linear_rgb_profile(), exif=exif)
    task['input'].update(sha256=file_hash(path), size=path.stat().st_size)
    if kind != 'INGEST':
        task['job']['request']['recipe']['source']['originalSha256'] = task['input']['sha256']
    result = execute_task(task, data, limits)
    expected = reference_pixels(chart, orientation)
    assert result['outputs']
    if kind == 'INGEST':
        assert result['metrics']['metadata']['colorPolicy'] == 'embedded-icc-to-srgb'
    for output in result['outputs']:
        with Image.open(data/output['tempKey']) as image:
            assert image.mode == 'RGBA' and image.getexif().get(274,1) == 1
            profile = ImageCms.ImageCmsProfile(BytesIO(image.info['icc_profile']))
            assert 'sRGB' in ImageCms.getProfileDescription(profile)
            actual = np.array(image)
        np.testing.assert_array_equal(actual[...,3],expected[...,3])
        np.testing.assert_allclose(actual[...,:3],expected[...,:3],atol=1,rtol=0)
    assert file_hash(path)==task['input']['sha256']
