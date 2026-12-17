"""Frozen V1 replay and small, directed V2 boundary-safety regressions.

These synthetic checks do not certify natural-photo or portrait quality.
"""
from copy import deepcopy
import hashlib
import json

import numpy as np
import pytest
from PIL import Image

import studio_worker.creative as creative
from studio_worker.imaging import mask_weights, prepared_mask
from test_r6_pixels import draw, layer, source
from test_r6_recipe import recipe, validate

V2_METHODS = ('TEXTURE_V2', 'BOUNDARY_V2')
LEGACY_METHODS = (None, 'TEXTURE_V1', 'BOUNDARY_V1')


def repair(method='TEXTURE_V2', **params):
    item = layer('LOCAL_HEAL', **{'amount': 1, **params})
    if method is not None:
        item['params']['method'] = method
    item['mask'] = dict(kind='RADIAL', x1=.1, x2=.45, y1=.2, y2=.8,
                        feather=.2, inverted=False)
    return item


def edge_case(edge='left', edge_alpha=255, h=33, w=49):
    a = np.full((h, w, 4), 160, dtype=np.uint8)
    a[..., 3] = 255
    a[:, 0, :3] = 20
    a[:, -1, :3] = 230
    a[:, 0, 3] = edge_alpha
    item = repair(sourceOffsetX=0, sourceOffsetY=1/h)
    item['mask'].update(x1=0, x2=.35, y1=.15, y2=.85)
    if edge in ('right', 'bottom'):
        a = a[:, ::-1].copy()
        item['mask'].update(x1=.65, x2=1)
    if edge in ('top', 'bottom'):
        a = a.transpose(1, 0, 2).copy()
        mask = item['mask']
        mask.update(x1=mask['y1'], x2=mask['y2'], y1=mask['x1'], y2=mask['x2'])
        item['params'].update(sourceOffsetX=1/h, sourceOffsetY=0)
    return a, item


def frontier_case(h=101, w=161, diameter=24, alpha=None):
    a = np.full((h, w, 3), 120, dtype=np.uint8)
    ramp = w//2
    # The original F02 fixture is exactly 30 + 2*x for w=161.
    a[:, :ramp] = np.rint(30+np.arange(ramp)*160/ramp).astype(np.uint8)[None, :, None]
    if alpha is not None:
        a = np.concatenate((a, np.full((h, w, 1), alpha, dtype=np.uint8)), axis=2)
    cx, cy = int(w*.2), h//2
    item = repair('BOUNDARY_V2', sourceOffsetX=round(w*.53)/w, sourceOffsetY=0)
    item['mask'].update(x1=(cx-diameter/2)/w, x2=(cx+diameter/2)/w,
                        y1=(cy-diameter/2)/h, y2=(cy+diameter/2)/h)
    return a, item


def render_direct(a, item, mask=None, module=creative):
    h, w = a.shape[:2]
    mask = item['mask'] if mask is None else mask
    if isinstance(mask, dict):
        mask = prepared_mask(mask, w, h)
    return np.asarray(module.local_edit(Image.fromarray(a), item, mask))


def legacy_cases():
    """Deterministic bytes; no files or installed image codecs are involved."""
    cases = []
    for edge, alpha in [('left', 255), ('bottom', 128)]:
        a, item = edge_case(edge, alpha)
        cases.append((f'edge-{edge}-{alpha}', a, item, None))
    a, item = frontier_case()
    cases.append(('frontier', a, item, None))
    a = source(37, 53)
    item = repair(sourceOffsetX=.173, sourceOffsetY=-.237)
    cases.append(('rgba-radial-fractional', a, item, None))
    table = np.zeros(a.shape[:2], dtype=np.uint8)
    table[1:28, :29] = 255
    table[10:15, 8:12] = 0
    table[28:31, 5:20] = 64
    mask = dict(kind='ALPHA', version=1, inverted=False, alphaTable=table)
    cases.append(('rgba-alpha-hole-clamp', a, repair(sourceOffsetX=-1, sourceOffsetY=1), mask))
    item = repair(sourceOffsetX=.5/281, sourceOffsetY=-1.5/273)
    item['mask'].update(x1=.02, x2=.99, y1=.01, y2=.99)
    cases.append(('rgb-cross-256', source(273, 281, 3), item, None))
    for h, w in [(1, 19), (19, 1)]:
        item = repair(sourceOffsetX=.173, sourceOffsetY=-.237)
        item['mask'] = dict(kind='BRUSH', version=1, inverted=True, strokes=[])
        cases.append((f'degenerate-{h}x{w}', source(h, w), item, None))
    return cases


# Filled once from the independently captured pre-change creative.py (SHA below),
# never from the V2 implementation. Decoded array SHA-256, C order, uint8.
# b4a82050281b65cc1e63ac0fe4886f4b9cd6849da5e70356204a81817383b88a
LEGACY_SHA256 = {
    "edge-left-255:omitted": "87cffeae33b0c92fe925701e28d9eb93d6fde4685b3b02e6418d05a5488d8725",
    "edge-left-255:TEXTURE_V1": "ccadbac02c5587c28be63cf1de482a696a247f1d148d50b678582dd8494272d2",
    "edge-left-255:BOUNDARY_V1": "af236fafdcb26852a66fa08ad0f8fc65c1b3d959e64d56f6961407e366991e09",
    "edge-bottom-128:omitted": "4777e5e8b510c252de79909beac603c1b6aaa2aafddc49e9c0d75b286b128197",
    "edge-bottom-128:TEXTURE_V1": "ca253c7930df15b46e4eb7ecde559378e1d19dd3ce1ad9145264966b21904de1",
    "edge-bottom-128:BOUNDARY_V1": "610f26fe754c3571a79afd4156f16c740589fbfa314527ec8f9153c8ffe5b6a4",
    "frontier:omitted": "b9443e2f74a68fa8f5a3f3bd42c8c22e3befff7ecb5a53e7896331aeb003de1d",
    "frontier:TEXTURE_V1": "2dfb010aa70fec777a2ffaa66158bb89b5e3c7cfeb616103f9851f11f3d50e73",
    "frontier:BOUNDARY_V1": "335bbfe0cad49d2f1f2e01f642877abcb2332aab69f7f83b89fb93ee03034004",
    "rgba-radial-fractional:omitted": "41ef0803879476f974319347a5b24af4cc6a5970130c89407d099479d7dcc8b4",
    "rgba-radial-fractional:TEXTURE_V1": "2ad30df8de34fb97ea132f0ba4f74cb7de99443a2e54c684fad72592a8e7a043",
    "rgba-radial-fractional:BOUNDARY_V1": "1053705e06d5c3d313c2a547c25738ea318d3c12e6edc88132a3698a7eb34df0",
    "rgba-alpha-hole-clamp:omitted": "135b5fbdf7a4d5aaf2dfe381fc62a10fa3e50fb74e31749bf759b091841fa6f7",
    "rgba-alpha-hole-clamp:TEXTURE_V1": "135b5fbdf7a4d5aaf2dfe381fc62a10fa3e50fb74e31749bf759b091841fa6f7",
    "rgba-alpha-hole-clamp:BOUNDARY_V1": "135b5fbdf7a4d5aaf2dfe381fc62a10fa3e50fb74e31749bf759b091841fa6f7",
    "rgb-cross-256:omitted": "6841bc76f0cbb528352e7de72a01fe702e4cdb79564d5bb31fbac76c6f0ef5a8",
    "rgb-cross-256:TEXTURE_V1": "5cdb896fe335ca954ce70daec881104995319503ad784f24cac300d883c347c0",
    "rgb-cross-256:BOUNDARY_V1": "372324616fcd069ad3841f912ccea6b9003eefbbdb5ef68481ac41d58d14d81b",
    "degenerate-1x19:omitted": "3d6c2ef8d2be074f19d63d8e2e43f27619b3c2746c05a127a00909da48241e5f",
    "degenerate-1x19:TEXTURE_V1": "05b1bb5da1325438b258c1f5842cced527c3c745096486ce56509e65d69da7c6",
    "degenerate-1x19:BOUNDARY_V1": "05b1bb5da1325438b258c1f5842cced527c3c745096486ce56509e65d69da7c6",
    "degenerate-19x1:omitted": "0c2bb67ba5d1109eeb20263f4f58145933626225ba41585c7c136beb38fefc9e",
    "degenerate-19x1:TEXTURE_V1": "1ce15ce674b9453ecb0dc5d25bae9b2763b259d964b96aa7fa8bb484404ace92",
    "degenerate-19x1:BOUNDARY_V1": "1ce15ce674b9453ecb0dc5d25bae9b2763b259d964b96aa7fa8bb484404ace92"
}


@pytest.mark.parametrize('case', legacy_cases(), ids=lambda case: case[0])
@pytest.mark.parametrize('method', LEGACY_METHODS)
def test_legacy_decoded_pixels_replay_frozen_pre_v2_snapshot(case, method):
    name, a, original, mask = case
    item = deepcopy(original)
    item['params'].pop('method', None)
    if method:
        item['params']['method'] = method
    out = render_direct(a, item, mask)
    assert hashlib.sha256(out.tobytes()).hexdigest() == LEGACY_SHA256[f'{name}:{method or "omitted"}']


@pytest.mark.parametrize('method', (*LEGACY_METHODS, *V2_METHODS))
def test_explicit_versions_roundtrip_without_upgrading_old_recipes(method):
    item = repair(method)
    normalized = validate(recipe(localAdjustments=[item]))
    assert normalized['localAdjustments'][0] == item
    assert validate(json.loads(json.dumps(normalized))) == normalized
    assert ('method' in normalized['localAdjustments'][0]['params']) == (method is not None)


@pytest.mark.parametrize('method', V2_METHODS)
@pytest.mark.parametrize('neutral', ['zero', 'disabled', 'unsampled', 'empty'])
def test_neutral_v2_is_byte_identity_and_keeps_pending_pipeline(method, neutral):
    item = repair(method)
    if neutral == 'zero':
        item['params']['amount'] = 0
    elif neutral == 'disabled':
        item['enabled'] = False
    else:
        item['params'].update(sourceOffsetX=0, sourceOffsetY=0)
    a = source(31, 43)
    np.testing.assert_array_equal(draw(a, localAdjustments=[item]), a)
    exposures = [dict(id=str(i), kind='LOCAL_EXPOSURE', version=1, enabled=True, exposureEv=ev,
                      mask=dict(kind='BRUSH', version=1, inverted=True, strokes=[]))
                 for i, ev in enumerate((.37, -.29))]
    np.testing.assert_array_equal(draw(a, localAdjustments=[exposures[0], item, exposures[1]]),
                                  draw(a, localAdjustments=exposures))


@pytest.mark.parametrize('method', V2_METHODS)
@pytest.mark.parametrize('edge', ['left', 'right', 'top', 'bottom'])
@pytest.mark.parametrize('edge_alpha', [0, 1, 128, 255])
def test_f01_identical_displaced_content_is_identity_at_all_photo_edges(method, edge, edge_alpha):
    a, item = edge_case(edge, edge_alpha)
    item['params']['method'] = method
    np.testing.assert_array_equal(draw(a, localAdjustments=[item]), a)


@pytest.mark.parametrize('method', V2_METHODS)
@pytest.mark.parametrize('size', [(33, 49), (173, 211), (433, 449)])
def test_f01_different_filter_radii_and_partial_alpha(method, size):
    a, item = edge_case('left', 128, *size)
    item['params']['method'] = method
    np.testing.assert_array_equal(draw(a, localAdjustments=[item]), a)


def test_f02_original_zero_support_frontier_step_is_at_most_four():
    a, item = frontier_case()
    out = draw(a, localAdjustments=[item])
    assert a[50, 27, 0] == 84 and a[50, 28, 0] == 86
    assert abs(int(out[50, 28, 0])-int(out[50, 27, 0])) <= 4
    # This assertion concerns the old zero-support frontier, not the whole row.
    item['params']['method'] = 'TEXTURE_V2'
    np.testing.assert_array_equal(draw(a, localAdjustments=[item]), a)


def controlled_support(delta):
    """Known column is 3 pixels away: three radius-1 boxes give mass 1/27.

    Displacement 30+delta interpolates source alpha 0 -> 1 at that column,
    hence exact known mass delta/27. Core source stays opaque constant RGB90;
    the unselected target column is RGB170. No filter/sampler is mocked.
    """
    a = np.full((19, 73, 4), 170, dtype=np.uint8)
    a[..., 3] = 255
    a[:, 30:, :3] = 90
    a[:, 37, 3] = 0
    a[:, 10, :3] = 80
    table = np.full(a.shape[:2], 255, dtype=np.uint8)
    table[:, 7] = 0
    mask = dict(kind='ALPHA', version=1, inverted=False, alphaTable=table)
    image = Image.fromarray(a)
    box = (10, 9, 11, 10)
    out, alpha = creative._boundary_sample_v2(image, box, 30+delta, 0, mask)
    fallback, _ = creative._texture_sample_v2(image, box, 30+delta, 0)
    return out[0, 0], fallback[0, 0], alpha[0, 0]


@pytest.mark.parametrize('ratio', [0, 1e-6, .01, .25, .5, .75, .999999, 1, 1.000001, 2])
def test_boundary_v2_frozen_confidence_has_continuous_zero_and_full_support(ratio):
    # Frozen policy: full known mass = 1/256; spatial kernel here gives 1/27.
    out, fallback, alpha = controlled_support(ratio*27/256)
    x = min(ratio, 1)
    confidence = x*x*(3-2*x)
    boundary_tone = ((170/255+.055)/1.055)**2.4
    np.testing.assert_allclose(out, fallback*(1-confidence)+boundary_tone*confidence, rtol=0, atol=2e-12)
    assert alpha == 1 and np.isfinite(out).all()


@pytest.mark.parametrize('size', [(101, 161, 18), (101, 161, 24), (201, 321, 48),
                                  (301, 481, 72), (501, 601, 100)])
@pytest.mark.parametrize('alpha', [None, 128])
def test_f02_weak_support_and_large_mask_frontiers_scale_without_hard_jump(size, alpha):
    a, item = frontier_case(*size, alpha=alpha)
    h, w = a.shape[:2]
    image = Image.fromarray(a)
    radius = min(64, max(1, int(min(h, w)*.015+.5)))
    support = mask_weights(item['mask'], w, h, 0, h)
    known = (support == 0)*(1 if alpha is None else (alpha/255)**2)
    # Identify geometric support frontiers; ignore tiny cumsum round-off.
    denominator = creative._smooth(known, radius)
    row = h//2
    zero = denominator[row] < 1e-12
    frontiers = np.flatnonzero(zero[:-1] != zero[1:])
    assert len(frontiers) >= 2 or size[2] == 18  # small mask can retain support everywhere
    out = draw(a, localAdjustments=[item])
    target, _ = creative._boundary_sample_v2(image, (0, 0, w, h), item['params']['sourceOffsetX']*w, 0, item['mask'])
    fallback, _ = creative._texture_sample_v2(image, (0, 0, w, h), item['params']['sourceOffsetX']*w, 0)
    assert np.isfinite(target).all()
    np.testing.assert_allclose(target[denominator < 1e-12], fallback[denominator < 1e-12], atol=1e-10, rtol=0)
    for x in frontiers:
        assert abs(int(out[row, x+1, 0])-int(out[row, x, 0])) <= 4
    np.testing.assert_array_equal(out[support == 0], a[support == 0])
    if alpha is not None:
        np.testing.assert_array_equal(out[..., 3], a[..., 3])


@pytest.mark.parametrize('method', V2_METHODS)
@pytest.mark.parametrize('kind', ['RADIAL', 'ALPHA', 'BRUSH', 'POLYGON', 'LINEAR'])
def test_sparse_support_alpha_hidden_rgb_and_immutable_input(method, kind):
    a = source(41, 59)
    original = a.copy()
    item = repair(method, sourceOffsetX=-.173, sourceOffsetY=.237)
    mask = deepcopy(item['mask'])
    if kind == 'ALPHA':
        table = np.zeros(a.shape[:2], dtype=np.uint8)
        table[0:32, 0:37] = 255
        table[12:17, 9:14] = 0
        table[32:36, 5:20] = 64
        mask = dict(kind=kind, version=1, inverted=False, alphaTable=table)
    elif kind == 'BRUSH':
        mask = dict(kind=kind, inverted=False, strokes=[dict(mode='ADD', radius=.12,
                    hardness=.7, opacity=1, points=[[.02, .3], [.5, .5]])])
    elif kind == 'POLYGON':
        mask = dict(kind=kind, points=[[0, .2], [.6, .2], [.4, .8]], feather=.01, inverted=False)
    elif kind == 'LINEAR':
        mask = dict(kind=kind, x1=.2, y1=.3, x2=.7, y2=.6, feather=.2, inverted=False)
    mask = prepared_mask(mask, a.shape[1], a.shape[0])
    out = render_direct(a, item, mask)
    selected = mask_weights(mask, a.shape[1], a.shape[0], 0, a.shape[0]) > 0
    np.testing.assert_array_equal(out[~selected], a[~selected])
    np.testing.assert_array_equal(out[..., 3], a[..., 3])
    np.testing.assert_array_equal(out[a[..., 3] == 0], a[a[..., 3] == 0])
    np.testing.assert_array_equal(a, original)
    other = a.copy()
    other[other[..., 3] == 0, :3] = [255, 0, 255]
    changed = render_direct(other, item, mask)
    np.testing.assert_array_equal(changed[a[..., 3] > 0], out[a[..., 3] > 0])
    assert np.any(out[selected] != a[selected])


@pytest.mark.parametrize('method', V2_METHODS)
@pytest.mark.parametrize('offset', [(.173, -.237), (1, -1), (-1, 1), (.5/281, -1.5/273)])
def test_v2_partition_independence_across_actual_256_junction(monkeypatch, method, offset):
    a = source(273, 281)
    item = repair(method, sourceOffsetX=offset[0], sourceOffsetY=offset[1])
    item['mask'].update(x1=0, x2=1, y1=0, y2=1)
    outputs = []
    for tile in [83, 256, 1024]:
        monkeypatch.setattr(creative, 'TILE', tile)
        outputs.append(draw(a, localAdjustments=[item]))
    np.testing.assert_array_equal(outputs[0], outputs[1])
    np.testing.assert_array_equal(outputs[1], outputs[2])


@pytest.mark.parametrize('method', V2_METHODS)
def test_v2_small_tiles_with_halos_bigger_than_tile(monkeypatch, method):
    a, item = frontier_case()
    item['params']['method'] = method
    outputs = []
    for tile in [7, 31, 256]:
        monkeypatch.setattr(creative, 'TILE', tile)
        outputs.append(draw(a, localAdjustments=[item]))
    for out in outputs[1:]:
        np.testing.assert_array_equal(outputs[0], out)


@pytest.mark.parametrize('method', V2_METHODS)
@pytest.mark.parametrize('size', [(1, 1), (1, 19), (19, 1)])
def test_degenerate_dimensions_and_full_mask_fallback(method, size):
    a = source(*size)
    item = repair(method)
    item['mask'] = dict(kind='BRUSH', version=1, inverted=True, strokes=[])
    out = draw(a, localAdjustments=[item])
    item['params']['method'] = 'TEXTURE_V2'
    np.testing.assert_array_equal(out, draw(a, localAdjustments=[item]))
    np.testing.assert_array_equal(out[..., 3], a[..., 3])
    np.testing.assert_array_equal(out[a[..., 3] == 0], a[a[..., 3] == 0])


def test_full_image_mask_boundary_v2_is_exact_texture_v2_fallback():
    a = source(97, 113)
    item = repair('BOUNDARY_V2')
    table = np.full(a.shape[:2], 255, dtype=np.uint8)
    mask = dict(kind='ALPHA', version=1, inverted=False, alphaTable=table)
    out = render_direct(a, item, mask)
    item['params']['method'] = 'TEXTURE_V2'
    np.testing.assert_array_equal(out, render_direct(a, item, mask))


@pytest.mark.parametrize('method', V2_METHODS)
def test_flat_target_tone_survives_different_source_tone(method):
    a = np.full((161, 401, 3), [175, 130, 110], dtype=np.uint8)
    a[:, 220:] = [70, 90, 140]
    item = repair(method, sourceOffsetX=.55, sourceOffsetY=0)
    item['mask'].update(x1=.12, x2=.38, y1=.25, y2=.75)
    np.testing.assert_array_equal(draw(a, localAdjustments=[item]), a)


def test_texture_v2_small_spot_recovers_detail_without_copying_source_tone():
    yy, xx = np.mgrid[:241, :401]
    texture = ((xx%2)*2-1)*4+((yy%2)*2-1)*3
    clean = np.stack([160+texture, 135+texture, 115+texture], axis=-1).astype(np.uint8)
    a = clean.copy()
    a[:, 220:, :] -= 35
    a[119:122, 99:102] = [50, 40, 30]
    item = repair(sourceOffsetX=200/401, sourceOffsetY=0)
    item['mask'].update(x1=85/401, x2=115/401, y1=105/241, y2=135/241)
    out = draw(a, localAdjustments=[item])
    region = np.s_[119:122, 99:102]
    assert abs(out[region].astype(float)-clean[region]).mean() < abs(a[region].astype(float)-clean[region]).mean()*.5
    assert out[110:116, 92:98, 0].std() > 2


def test_boundary_v2_large_spot_retains_known_clean_tone_and_detail():
    yy, xx = np.mgrid[:501, :601]
    detail = ((xx%2)*2-1)*.006+((yy%2)*2-1)*.004
    linear = np.stack([.38+detail, .25+detail, .18+detail], axis=-1)
    def encode(v):
        return np.rint(np.where(v <= .0031308, v*12.92, 1.055*np.power(v, 1/2.4)-.055)*255).astype(np.uint8)
    clean = encode(linear)
    damaged = linear.copy()
    damaged[:, 350:] -= .08
    spot = (xx-150)**2+(yy-250)**2 <= 12**2
    damaged[spot] *= .35
    a = encode(damaged)
    item = repair('BOUNDARY_V2', sourceOffsetX=300/601, sourceOffsetY=0)
    item['mask'].update(x1=125/601, x2=175/601, y1=225/501, y2=275/501, feather=.3)
    out = draw(a, localAdjustments=[item])
    item['params']['method'] = 'TEXTURE_V2'
    texture = draw(a, localAdjustments=[item])
    error = lambda value: abs(value[spot].astype(float)-clean[spot]).mean()
    assert error(out) < 2
    assert error(out) < error(texture)*.2
    assert out[spot, 0].std() > 1