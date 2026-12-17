"""Real encoded MPF headers: do not silently choose a view or decode thumbnails."""
from io import BytesIO
import struct
from pathlib import Path
import numpy as np
from PIL import Image, ImageOps, JpegImagePlugin
import pytest
from studio_worker.imaging import decode_image, SRGB_PROFILE
from studio_worker.config import Limits
from studio_worker.errors import WorkerError
from studio_worker.storage import file_hash


def mpf_file(tmp_path, types=(0x030000, 0x010002), orientation=1, truncate=False):
    pixels=np.random.default_rng(25).integers(0,256,(36,52,3),dtype=np.uint8)
    buffer=BytesIO();exif=Image.Exif();exif[274]=orientation
    Image.fromarray(pixels).save(buffer,format='JPEG',quality=95,exif=exif,icc_profile=SRGB_PROFILE)
    jpeg=buffer.getvalue();count=len(types)
    entries=b''.join(struct.pack('<LLLHH',kind,len(jpeg),0 if index==0 else 0x7fffffff,0,0) for index,kind in enumerate(types))
    directory=struct.pack('<H',3)+struct.pack('<HHI4s',0xB000,7,4,b'0100')+struct.pack('<HHII',0xB001,4,1,count)+struct.pack('<HHII',0xB002,7,len(entries),50)+struct.pack('<I',0)
    payload=b'MPF\0II'+struct.pack('<HI',42,8)+directory+entries
    encoded=jpeg[:2]+b'\xff\xe2'+struct.pack('>H',len(payload)+2)+payload+jpeg[2:]
    if truncate: encoded=encoded[:-60]
    path=tmp_path/'mpf.jpg';path.write_bytes(encoded)
    return path,jpeg


@pytest.mark.parametrize('orientation',range(1,9))
def test_primary_jpeg_pixels_icc_orientation_and_original_unchanged(tmp_path,orientation):
    path,original=mpf_file(tmp_path,orientation=orientation);before=file_hash(path)
    # The thumbnail offset deliberately points outside the file. Never seek it.
    with Image.open(path) as container: assert container.format=='MPO' and container.n_frames==2
    result=decode_image(path,Limits())
    with Image.open(BytesIO(original)) as primary:
        expected=ImageOps.exif_transpose(primary).convert('RGB')
        assert np.array_equal(np.asarray(result.image),np.asarray(expected))
        assert result.image.size==expected.size
    assert result.metadata['format']=='JPEG' and result.metadata['orientation']==orientation
    assert result.metadata['containerPolicy']=='mpf-primary-jpeg'
    assert result.metadata['auxiliaryThumbnailsIgnored']==1
    assert result.metadata['colorPolicy']=='embedded-icc-to-srgb'
    assert file_hash(path)==before


@pytest.mark.parametrize('kind',[0,0x020001,0x020002,0x020003,0x030000,0x040000])
def test_non_thumbnail_multi_image_is_rejected(tmp_path,kind):
    path,_=mpf_file(tmp_path,types=(0x030000,kind))
    with pytest.raises(WorkerError,match='UNSUPPORTED_MULTI_IMAGE'):decode_image(path,Limits())


def test_multiple_auxiliary_thumbnail_types(tmp_path):
    path,_=mpf_file(tmp_path,types=(0x030000,0x010001,0x010002))
    assert decode_image(path,Limits()).metadata['auxiliaryThumbnailsIgnored']==2


def test_first_image_must_be_primary(tmp_path):
    path,_=mpf_file(tmp_path,types=(0x020003,0x010001))
    with pytest.raises(WorkerError,match='UNSUPPORTED_MULTI_IMAGE'):decode_image(path,Limits())


def test_main_jpeg_truncation_is_not_hidden_by_thumbnail_policy(tmp_path):
    path,_=mpf_file(tmp_path,truncate=True)
    with pytest.raises(WorkerError,match='IMAGE_DECODE_FAILED'):decode_image(path,Limits())


def test_budget_checks_main_dimensions_before_decode(tmp_path,monkeypatch):
    path,_=mpf_file(tmp_path)
    monkeypatch.setattr(JpegImagePlugin.JpegImageFile,'load',lambda *a:pytest.fail('pixels loaded before budget'))
    with pytest.raises(WorkerError,match='IMAGE_TOO_LARGE'):decode_image(path,Limits(max_pixels=100))


def test_animated_png_remains_rejected(tmp_path):
    path=tmp_path/'animated.png';a=Image.new('RGB',(32,32),'red');b=Image.new('RGB',(32,32),'blue')
    a.save(path,save_all=True,append_images=[b],duration=100)
    with pytest.raises(WorkerError,match='UNSUPPORTED_IMAGE_FORMAT'):decode_image(path,Limits())
