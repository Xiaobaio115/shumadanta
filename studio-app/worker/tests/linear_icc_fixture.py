"""Linear-light sRGB-primary chart and reference transfer function for A16 checks."""
import struct

import numpy as np
from PIL import ImageCms


def linear_rgb_profile():
    # Preserve the sRGB colorants and white point; replace all three TRCs with gamma=1.
    profile = bytearray(ImageCms.ImageCmsProfile(ImageCms.createProfile('sRGB')).tobytes())
    count, = struct.unpack_from('>I', profile, 128)
    offset = len(profile)
    profile.extend(struct.pack('>4sIHHI', b'para', 0, 0, 0, 65536))
    struct.pack_into('>I', profile, 0, len(profile))
    profile[84:100] = bytes(16)  # Unset optional digest after editing profile data.
    for index in range(count):
        entry = 132 + index * 12
        if profile[entry:entry+4] in (b'rTRC', b'gTRC', b'bTRC'):
            struct.pack_into('>II', profile, entry+4, offset, 16)
    return bytes(profile)


def chart_pixels():
    # Sixteen 16-pixel squares. Translucent areas have independent colour and opacity.
    levels = np.array([0,1,2,4,8,16,32,48,64,80,96,128,160,192,224,255], np.uint8)
    chart = np.stack([levels, levels[::-1], np.roll(levels, 5), np.resize([0,64,160,255],16)], axis=-1)
    chart = np.repeat(np.repeat(chart.astype(np.uint8).reshape(2,8,4),16,axis=0),16,axis=1)
    return chart


def reference_pixels(chart, orientation):
    rgb = chart[..., :3].astype(np.float64)/255
    encoded = np.rint(255 * np.where(rgb <= 0.0031308, 12.92*rgb, 1.055*rgb**(1/2.4)-0.055)).astype(np.uint8)
    expected = np.dstack([encoded,chart[...,3]])
    if orientation == 6:
        expected = np.rot90(expected, -1)
    return expected
