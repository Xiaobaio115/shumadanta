"""Oracle-focused checks; product code is used only to produce integration inputs."""
from copy import deepcopy
import importlib.util
from io import BytesIO
import json
import math
from pathlib import Path
import subprocess
import sys
import uuid

import numpy as np
from PIL import Image, ImageCms
import pytest


ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / 'scripts' / 'r43-composite-pixels.py'
_spec = importlib.util.spec_from_file_location('r43_composite_oracle', SCRIPT)
oracle = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(oracle)


def scalar_sample(background, size, px, py):
    """Small slow scalar reference with no helper or product math calls."""
    width, height = size
    bh, bw = background.shape[:2]
    scale = max(width / bw, height / bh)
    result = np.empty((height, width, 4), dtype=np.float64)
    for y in range(height):
        for x in range(width):
            sx = min(bw - 1, max(0, (x + .5) / scale + (bw - width / scale) * px - .5))
            sy = min(bh - 1, max(0, (y + .5) / scale + (bh - height / scale) * py - .5))
            ix, iy = math.floor(sx), math.floor(sy)
            values = [0., 0., 0., 0.]
            for ox, wx in ((0, 1 - (sx - ix)), (1, sx - ix)):
                for oy, wy in ((0, 1 - (sy - iy)), (1, sy - iy)):
                    sample = background[min(iy + oy, bh - 1), min(ix + ox, bw - 1)]
                    alpha = int(sample[3]) / 255
                    values[3] += alpha * wx * wy
                    for c in range(3):
                        v = int(sample[c]) / 255
                        linear = v / 12.92 if v <= .04045 else ((v + .055) / 1.055) ** 2.4
                        values[c] += linear * alpha * wx * wy
            result[y, x] = values
    return result


@pytest.mark.parametrize('shape,size,position', [
    ((3, 10), (6, 4), (.8, .5)), ((9, 3), (6, 4), (.5, .2)),
    ((1, 1), (7, 5), (1., 0.)), ((3, 7), (2, 1), (0., 1.)),
])
def test_cover_matches_independent_scalar(shape, size, position):
    background = np.random.default_rng(43).integers(0, 256, (*shape, 4), dtype=np.uint8)
    actual = oracle.cover_sample(background, size, *position)
    assert actual.dtype == np.float64
    np.testing.assert_allclose(actual, scalar_sample(background, size, *position), atol=3e-16, rtol=2e-15)


def test_hidden_transparent_color_never_bleeds_into_bilinear_sample():
    background = np.array([[[255, 0, 0, 0], [0, 0, 255, 255]]], np.uint8)
    actual = oracle.cover_sample(background, (4, 2))
    np.testing.assert_array_equal(actual[..., 0], 0)
    np.testing.assert_allclose(actual[0, :, 3], [0, .25, .75, 1], atol=0, rtol=0)
    np.testing.assert_array_equal(actual[..., 2], actual[..., 3])


def test_linear_source_over_matches_known_scalar_case():
    foreground = np.array([[[255, 0, 0, 128]]], np.uint8)
    background = np.array([[[0, 0, 255, 64]]], np.uint8)
    a, b = 128 / 255, 64 / 255
    total = a + b * (1 - a)
    def encode(v):
        return 12.92 * v if v <= .0031308 else 1.055 * v ** (1 / 2.4) - .055
    known = [round(encode(a / total) * 255), 0, round(encode(b * (1 - a) / total) * 255), round(total * 255)]
    nominal, _, _ = oracle.expected_interval(foreground, oracle.cover_sample(background, (1, 1)))
    assert nominal[0, 0].tolist() == known


def test_alpha_rounding_requires_interval_not_nominal_two_byte_claim():
    # True white-foreground alpha is .49/255; its transparent reference rounds to 0.
    # Linear-light compositing yields byte 6, versus nominal byte 0.
    foreground = np.array([[[255, 255, 255, 0]]], np.uint8)
    background = np.array([[[0, 0, 0, 255]]], np.uint8)
    actual = np.array([[[6, 6, 6, 255]]], np.uint8)
    result = oracle.compare_png(actual, foreground, background, tolerance=0)
    assert result['passed'] and not result['nominal']['within2Bytes']
    assert result['nominal']['maxByteError'] == 6
    assert result['interval']['maxOutsideBytes'] == 0
    wrong = actual.copy()
    wrong[0, 0, 0] = 20
    assert not oracle.compare_png(wrong, foreground, background)['passed']


@pytest.mark.parametrize('alpha_byte', [0, 1, 127, 128, 254, 255])
@pytest.mark.parametrize('bg_alpha', [0, 1, 128, 255])
def test_interval_contains_all_scalar_alpha_samples(alpha_byte, bg_alpha):
    foreground = np.array([[[211, 17, 89, alpha_byte]]], np.uint8)
    background = np.array([[[19, 253, 66, bg_alpha]]], np.uint8)
    _, low, high = oracle.expected_interval(foreground, oracle.cover_sample(background, (1, 1)))
    decode = lambda v: v / 12.92 if v <= .04045 else ((v + .055) / 1.055) ** 2.4
    encode = lambda v: v * 12.92 if v <= .0031308 else 1.055 * v ** (1 / 2.4) - .055
    b = bg_alpha / 255
    for a in np.linspace(max(0, (alpha_byte - .5) / 255), min(1, (alpha_byte + .5) / 255), 41):
        total = a + b * (1 - a)
        channels = [round(255 * encode((decode(f / 255) * a + decode(c / 255) * b * (1 - a)) / total))
                    if total else 0 for f, c in zip((211, 17, 89), (19, 253, 66))]
        channels.append(round(total * 255))
        assert np.all(low[0, 0] <= channels) and np.all(channels <= high[0, 0])


def test_wrong_gamma_blend_and_wrong_alpha_are_rejected():
    foreground = np.array([[[255, 255, 255, 128]]], np.uint8)
    background = np.array([[[0, 0, 0, 128]]], np.uint8)
    sampled = oracle.cover_sample(background, (1, 1))
    nominal, _, _ = oracle.expected_interval(foreground, sampled)
    assert oracle.compare_png(nominal, foreground, background)['passed']
    wrong_gamma = nominal.copy()
    wrong_gamma[..., :3] = 170
    assert not oracle.compare_png(wrong_gamma, foreground, background)['passed']
    wrong_alpha = nominal.copy()
    wrong_alpha[..., 3] = 255
    assert not oracle.compare_png(wrong_alpha, foreground, background)['passed']


def test_white_flatten_matches_paste_for_every_byte_and_alpha():
    rgb, alpha = np.meshgrid(np.arange(256, dtype=np.uint8), np.arange(256, dtype=np.uint8))
    rgba = np.stack((rgb, 255 - rgb, np.full_like(rgb, 31), alpha), axis=2)
    expected = Image.new('RGB', (256, 256), 'white')
    image = Image.fromarray(rgba)
    expected.paste(image, mask=image.getchannel('A'))
    np.testing.assert_array_equal(oracle.flatten_white(rgba), np.asarray(expected))


def gradients(kind):
    width, height = (1000, 300) if kind == 'RGB' else (300, 900)
    yy, xx = np.mgrid[:height, :width]
    rgb = np.stack((np.rint(xx / (width - 1) * 255), np.rint(yy / (height - 1) * 255),
                    np.rint((.7 * xx / (width - 1) + .3 * yy / (height - 1)) * 255)), axis=2).astype(np.uint8)
    if kind == 'RGBA':
        rgb = np.dstack((rgb, np.rint(yy / (height - 1) * 255).astype(np.uint8)))
    return rgb


def fresh(task, fmt='PNG', kind='EXPORT'):
    result = deepcopy(task)
    result['outputPrefix'] = f'tmp/{uuid.uuid4()}/{uuid.uuid4()}/'
    result['job']['type'] = kind
    result['job']['request']['options'] = {'format': fmt, 'quality': 95}
    return result


@pytest.fixture(params=['RGB', 'RGBA'])
def rendered_case(request, data, limits):
    from conftest import make_task
    from studio_worker.rendering import execute_task
    from studio_worker.storage import file_hash
    yy, xx = np.mgrid[:400, :600]
    source = np.stack((30 + xx * .3, 12 + yy * .37, 4 + (xx + yy) * .15), axis=2).astype(np.uint8)
    task = make_task(data, source)
    background = gradients(request.param)
    bg_path = data / 'originals' / 'background.png'
    Image.fromarray(background).save(bg_path)
    task['backgroundInput'] = dict(blobId='test-background', storageKey='originals/background.png',
                                  size=bg_path.stat().st_size, sha256=file_hash(bg_path), mime='image/png')
    position = (.8, .5) if request.param == 'RGB' else (.5, .2)
    recipe = task['job']['request']['recipe']
    recipe['background'] = dict(mode='IMAGE', foregroundMaskId='brush', backgroundBlobId='test-background',
                                positionX=position[0], positionY=position[1])
    recipe['localAdjustments'] = [dict(id='brush', kind='LOCAL_EXPOSURE', version=1, enabled=True, exposureEv=.3,
        mask=dict(kind='BRUSH', version=1, inverted=False, strokes=[dict(mode='ADD', radius=.23, hardness=.65,
        opacity=1, points=[[.52, .48], [.6, .6]])]))]
    result = execute_task(task, data, limits)
    png_path = data / result['outputs'][0]['tempKey']
    transparent_task = fresh(task)
    transparent_task['job']['request']['recipe']['background'] = dict(mode='TRANSPARENT', foregroundMaskId='brush', backgroundBlobId=None)
    reference_result = execute_task(transparent_task, data, limits)
    foreground_path = data / reference_result['outputs'][0]['tempKey']
    jpeg_result = execute_task(fresh(task, 'JPEG'), data, limits)
    jpeg_path = data / jpeg_result['outputs'][0]['tempKey']
    return dict(data=data, limits=limits, task=task, png=png_path, foreground=foreground_path,
                jpeg=jpeg_path, background=bg_path, source=data / task['input']['storageKey'], position=position)


def cli_args(case, *, source=True):
    args = ['--foreground', str(case['foreground']), '--background', str(case['background']),
            '--output', str(case['png']), '--position-x', str(case['position'][0]),
            '--position-y', str(case['position'][1]), '--jpeg', str(case['jpeg']),
            '--expected-size', '600', '400', '--require-opaque', '--require-intermediate']
    if source:
        args += ['--source', str(case['source'])]
    return args


def test_real_render_soft_brush_local_edit_png_jpeg_and_red_controls(rendered_case):
    case = rendered_case
    args = oracle.parser().parse_args(cli_args(case))
    result = oracle.validate(args)
    assert result['passed'], result
    assert all(value > 0 for value in result['png']['foregroundCounts'].values())
    assert result['png']['interval']['maxOutsideBytes'] <= 1
    assert result['jpeg']['codecReplay']['maxByteError'] == 0
    # Focus changes affect genuinely empty foreground pixels as well as the edge.
    if case['position'][0] == .8:
        args.position_x = .2
    else:
        args.position_y = .8
    wrong_focus = oracle.validate(args)
    assert not wrong_focus['passed']
    assert wrong_focus['png']['interval']['byForegroundAlpha']['background']['failingPixels'] > 1000
    # Corrupt opacity on a translucent background; RGB case remains opaque by design.
    rgba, _ = oracle.load_png(case['png'], exported=True)
    foreground, _ = oracle.load_png(case['foreground'], exported=True)
    background, _ = oracle.load_png(case['background'])
    if case['position'][1] == .2:
        damaged = rgba.copy()
        damaged[..., 3] = 255
        assert not oracle.compare_png(damaged, foreground, background,
                                      position_x=case['position'][0], position_y=case['position'][1])['passed']
        bad_path = case['data'] / 'wrong-black-flatten.jpg'
        values = rgba.astype(np.int64)
        black = ((values[..., :3] * values[..., 3:] + 127) // 255).astype(np.uint8)
        Image.fromarray(black).save(bad_path, quality=95, subsampling=0)
        bad_jpeg = oracle.compare_jpeg(bad_path, rgba)
        assert not bad_jpeg['passed'] and bad_jpeg['codecReplay']['maxByteError'] > 30


def test_cli_stdout_json_exit_and_source_optional_alias(rendered_case):
    case = rendered_case
    report_path = case['data'] / 'report.json'
    command = [sys.executable, '-B', str(SCRIPT), *cli_args(case, source=False), '--report', str(report_path)]
    passed = subprocess.run(command, capture_output=True, text=True, check=False)
    assert passed.returncode == 0, passed.stderr + passed.stdout
    report = json.loads(passed.stdout)
    assert report['passed'] and not report['scope']['sourceGridVerified']
    assert json.loads(report_path.read_text()) == report
    axis = '--position-x' if case['position'][0] == .8 else '--position-y'
    command[command.index(axis) + 1] = '0.1' if axis == '--position-x' else '0.9'
    failed = subprocess.run(command, capture_output=True, text=True, check=False)
    assert failed.returncode == 1
    assert not json.loads(failed.stdout)['passed']


def test_fullres_preview_equality_and_small_preview_rejected(rendered_case):
    from studio_worker.rendering import execute_task
    case = rendered_case
    task = fresh(case['task'], kind='PREVIEW')
    task['job']['request'].update(maxEdge=600, previewQuality='EXACT')
    result = execute_task(task, case['data'], case['limits'])
    pixels, _ = oracle.load_png(case['data'] / result['outputs'][0]['tempKey'], exported=True)
    exported, _ = oracle.load_png(case['png'], exported=True)
    np.testing.assert_array_equal(pixels, exported)
    args = oracle.parser().parse_args(cli_args(case))
    resized = case['data'] / 'preview.png'
    Image.fromarray(pixels).resize((300, 200)).save(resized)
    args.export_path = resized
    with pytest.raises(ValueError, match='resized previews'):
        oracle.validate(args)


def small_files(tmp_path, alpha=(0, 128, 255)):
    source = np.full((2, 3, 4), 255, np.uint8)
    foreground = source.copy()
    foreground[..., 3] = alpha
    background = np.zeros_like(source)
    background[..., 3] = 255
    nominal, _, _ = oracle.expected_interval(foreground, oracle.cover_sample(background, (3, 2)))
    paths = {}
    for name, pixels in [('source', source), ('foreground', foreground), ('background', background), ('output', nominal)]:
        paths[name] = tmp_path / f'{name}.png'
        Image.fromarray(pixels).save(paths[name])
    args = [item for key, path in paths.items() for item in ('--' + key, str(path))]
    return paths, args


@pytest.mark.parametrize('alpha,failed_gate', [((0, 0, 0), 'foregroundNonempty'), ((255, 255, 255), 'foregroundHasBackground')])
def test_empty_or_trivial_foreground_rejected(tmp_path, alpha, failed_gate):
    _, args = small_files(tmp_path, alpha)
    result = oracle.validate(oracle.parser().parse_args(args))
    assert not result['passed'] and not result['gates'][failed_gate]


@pytest.mark.parametrize('position', ['nan', 'inf', '-0.01', '1.01'])
def test_invalid_position_emits_json_error(tmp_path, capsys, position):
    _, args = small_files(tmp_path)
    assert oracle.main(args + ['--position-x', position]) == 2
    assert 'finite' in json.loads(capsys.readouterr().out)['error']


def test_wrong_expected_size_and_report_cannot_overwrite_input(tmp_path, capsys):
    paths, args = small_files(tmp_path)
    assert oracle.main(args + ['--expected-size', '300', '200']) == 2
    assert 'reference grid' in json.loads(capsys.readouterr().out)['error']
    original = paths['source'].read_bytes()
    assert oracle.main(args + ['--report', str(paths['source'])]) == 2
    assert paths['source'].read_bytes() == original
    assert 'overwrite' in json.loads(capsys.readouterr().out)['error']


@pytest.mark.parametrize('change', ['crop', 'rotation', 'flip', 'warp', 'detail', 'superResolution', 'overlay'])
def test_recipe_rejects_unsupported_geometry_or_postprocessing(tmp_path, change):
    recipe = {'framing': {'crop': {'x': 0, 'y': 0, 'width': 1, 'height': 1},
                         'rotateQuarterTurns': 0, 'flipX': False, 'flipY': False}}
    if change == 'crop':
        recipe['framing']['crop']['width'] = .9
    elif change == 'rotation':
        recipe['framing']['rotateQuarterTurns'] = 1
    elif change == 'flip':
        recipe['framing']['flipX'] = True
    elif change == 'warp':
        recipe['geometry'] = {'manualControlPoints': [{}]}
    elif change == 'detail':
        recipe['detail'] = {'clarity': 1}
    elif change == 'superResolution':
        recipe['detail'] = {'superResolution': {'enabled': True}}
    else:
        recipe['overlays'] = [{}]
    path = tmp_path / 'recipe.json'
    path.write_text(json.dumps(recipe))
    with pytest.raises(ValueError, match='unsupported'):
        oracle.check_recipe(path)


def test_loader_8bit_mode_srgb_and_orientation_contract(tmp_path):
    path = tmp_path / 'image.png'
    Image.fromarray(np.array([[100]], dtype=np.uint16)).save(path)
    with pytest.raises(ValueError, match='8-bit PNG'):
        oracle.load_png(path)
    Image.new('RGB', (3, 2), (23, 45, 67)).save(path)
    with pytest.raises(ValueError, match='RGBA export'):
        oracle.load_png(path, exported=True)
    image = Image.new('RGBA', (3, 2), (23, 45, 67, 128))
    exif = Image.Exif()
    exif[274] = 6
    profile = ImageCms.ImageCmsProfile(ImageCms.createProfile('sRGB')).tobytes()
    image.save(path, exif=exif, icc_profile=profile)
    pixels, metadata = oracle.load_png(path)
    assert pixels.shape == (3, 2, 4)
    np.testing.assert_array_equal(pixels, np.tile([23, 45, 67, 128], (3, 2, 1)))
    assert metadata['iccProfile'] and metadata['orientation'] == 6
    with pytest.raises(ValueError, match='EXIF orientation'):
        oracle.load_png(path, exported=True)


def test_jpeg_quality_and_subsampling_controls(tmp_path):
    yy, xx = np.mgrid[:24, :32]
    rgba = np.stack((xx * 8, yy * 10, (xx + yy) * 4, np.full_like(xx, 128)), axis=2).astype(np.uint8)
    flat = oracle.flatten_white(rgba)
    path = tmp_path / 'image.jpg'
    Image.fromarray(flat).save(path, quality=95, subsampling=2)
    assert not oracle.compare_jpeg(path, rgba)['gates']['subsampling444']
    Image.fromarray(flat).save(path, quality=90, subsampling=0)
    assert not oracle.compare_jpeg(path, rgba)['gates']['qualityTablesMatch']
    Image.fromarray(flat).save(path, quality=95, subsampling=0)
    assert oracle.compare_jpeg(path, rgba)['passed']
