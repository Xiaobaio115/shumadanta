"""Remove only the embedded preview from the pinned Panasonic fixture."""
import hashlib
import io
import json
import struct
import sys
from pathlib import Path

import rawpy
from PIL import Image


def digest(data):
    return hashlib.sha256(data).hexdigest()


def prepare(run, sample):
    original = Path(sample['raw']['path'])
    data = bytearray(original.read_bytes())
    assert digest(data) == sample['raw']['sha256'] == 'a01e20f8b3ef99283210c2996608973e22964a41b1ff78b05731f1666cdb965b'
    assert data[:4] == b'IIU\x00'
    first, = struct.unpack_from('<I',data,4)
    count, = struct.unpack_from('<H',data,first)
    fields = {}
    for index in range(count):
        entry = first + 2 + 12 * index
        tag, kind, size, offset = struct.unpack_from('<HHII',data,entry)
        fields[tag] = entry, kind, size, offset
    def text(tag):
        _, kind, size, offset = fields[tag]
        assert kind == 2 and size > 4
        return data[offset:offset+size].rstrip(b'\x00').decode('ascii')
    camera = text(272)
    _, kind, count, iso = fields[23]
    assert (kind, count) == (3, 1)
    entry, kind, length, start = fields[46]
    assert kind == 7 and start + length <= len(data)
    with rawpy.imread(str(original)) as raw:
        jpeg = raw.extract_thumb()
        assert jpeg.format == rawpy.ThumbFormat.JPEG and jpeg.data == data[start:start+length]
        with Image.open(io.BytesIO(jpeg.data)) as img:
            tags = img.getexif()
            assert (text(271), camera, iso) == (tags.get(271), tags.get(272), tags.get_ifd(34665)[34855])
        sensor = digest(raw.raw_image_visible.tobytes())
        sizes, balance = raw.sizes, raw.camera_whitebalance
    struct.pack_into('<HHII', data, entry, 46, 7, 0, 0)
    data[start:start+length] = bytes(length)
    out = run / 'rowan-no-preview.rw2'
    out.write_bytes(data)
    with rawpy.imread(str(out)) as raw:
        try:
            raw.extract_thumb()
        except rawpy.LibRawNoThumbnailError:
            pass
        else:
            raise ValueError('Derived fixture still has an embedded thumbnail')
        assert sizes == raw.sizes and balance == raw.camera_whitebalance
        assert sensor == digest(raw.raw_image_visible.tobytes())
    return {'camera':camera,'iso':iso,'nativeAndEmbeddedMetadataAgree':True,'original':sample['raw']['path'],'originalSha256':sample['raw']['sha256'],'modifiedSha256':digest(data),'sensorPixelsSha256':sensor,'embeddedJpegBytesRemoved':length,'thumbnailProbe':'LibRawNoThumbnailError','source':sample['sourceUrl'],'credit':sample['author'],'license':sample['license']}


def compare(run, sample):
    references = {'export.png':sample['neutral']['outputs'][0],
                  'thumbnail.jpg':sample['ingest']['outputs'][0],
                  'proxy.jpg':sample['ingest']['outputs'][1]}
    info = {}
    for filename, ref in references.items():
        with Image.open(run / filename) as web, Image.open(ref['path']) as original:
            pixels = digest(web.tobytes())
            assert web.mode == original.mode and web.size == original.size
            assert web.info.get('icc_profile') and pixels == digest(original.tobytes()) == ref['pixelsSha256']
            info[filename] = {'size':web.size,'mode':web.mode,'pixelsSha256':pixels,'originalPixelsEqual':True}
    return info


if __name__ == '__main__':
    sample = json.loads(Path('.run/r43-detail-prepare-ff7e79c9-c9cb-4d8f-99d5-62357c715d3f/report.json').read_text('utf8'))['samples'][0]
    print(json.dumps({'prepare':prepare,'compare':compare}[sys.argv[1]](Path(sys.argv[2]), sample)))
