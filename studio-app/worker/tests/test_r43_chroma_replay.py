"""Frozen pre-optimization outputs cover opaque fast path and alpha fallback."""
from pathlib import Path
import hashlib
import json
import numpy as np
from PIL import Image
import pytest
from studio_worker.chroma_denoise import apply

CASES = json.loads((Path(__file__).parent/'fixtures/r43-chroma-replay.json').read_text('utf8'))['cases']

@pytest.mark.parametrize('case', CASES, ids=lambda c: f"{c['mode']}-{c['size']}-{c['amount']}")
def test_frozen_pixels_before_opaque_optimization(case):
    w,h = case['size']; y,x = np.indices((h,w))
    rgb = np.stack(((x*37+y*91)%256, (x*11+y*47+13)%256, (x*83+y*17+51)%256), axis=-1).astype(np.uint8)
    if case['mode'] != 'RGB':
        alpha = np.full((h,w),255,np.uint8)
        if case['mode'] == 'RGBA-mixed':
            alpha[:,w//2:] = ((x[:,w//2:]*13+y[:,w//2:]*17)%256).astype(np.uint8)
        rgb = np.dstack((rgb,alpha))
    image = Image.fromarray(rgb)
    assert hashlib.sha256(apply(image,case['amount']).tobytes()).hexdigest() == case['pixelsSha256']
    np.testing.assert_array_equal(np.asarray(image),rgb)


def test_transparency_only_in_halo_preserves_hidden_rgb_isolation():
    # The first tile's core is opaque, but its halo crosses the transparent column.
    y,x = np.indices((27,271))
    rgba = np.dstack(((x*37+y*91)%256,(x*11+y*47)%256,(x*83+y*17)%256,np.full_like(x,255))).astype(np.uint8)
    rgba[:,256,3] = 0
    source = Image.fromarray(rgba)
    result = np.asarray(apply(source,.75))
    alternate = rgba.copy(); alternate[:,256,:3] = 255-alternate[:,256,:3]
    np.testing.assert_array_equal(result[rgba[...,3]>0],np.asarray(apply(Image.fromarray(alternate),.75))[rgba[...,3]>0])
    np.testing.assert_array_equal(result[...,3],rgba[...,3])


@pytest.mark.parametrize('opaque', [True, False])
def test_progress_interrupt_keeps_input_immutable(opaque):
    pixels = np.random.default_rng(4310).integers(0,256,(267,517,4),dtype=np.uint8)
    if opaque:
        pixels[...,3] = 255
    image = Image.fromarray(pixels)
    class Cancelled(Exception):
        pass
    calls = []
    def stop(stage,value):
        calls.append((stage,value))
        raise Cancelled()
    with pytest.raises(Cancelled):
        apply(image,.75,stop)
    assert len(calls) == 1 and calls[0][0] == 'DETAIL'
    np.testing.assert_array_equal(np.asarray(image),pixels)
