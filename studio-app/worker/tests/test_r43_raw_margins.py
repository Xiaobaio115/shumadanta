"""RAW margins are allocations, not additional working pixels. No RAW fixture mocked as camera QA."""
from types import SimpleNamespace
import numpy as np
import pytest
from studio_worker.config import Limits
from studio_worker.errors import WorkerError
from studio_worker.imaging import decode_raw

@pytest.fixture(autouse=True)
def available_memory(monkeypatch):
    monkeypatch.setattr('studio_worker.config.psutil.virtual_memory',
                        lambda: SimpleNamespace(available=8 * 1024**3))

def test_real_eos_m5_header_fits_working_pixel_limit():
    Limits().check_raw_dimensions(6288, 4056, 6024, 4020)

def test_sensor_allocation_is_accounted_for_even_when_working_image_fits():
    # Budget between the visible and full-sensor estimates must still reject.
    budget = 6024 * 4020 * 64 + 128 * 1024**2
    Limits(memory_bytes=budget).check_dimensions(6024, 4020, raw=True)
    with pytest.raises(WorkerError, match='MEMORY_BUDGET_EXCEEDED'):
        Limits(memory_bytes=budget).check_raw_dimensions(6288, 4056, 6024, 4020)

@pytest.mark.parametrize('sensor,visible', [((6288,4056),(6024,4020)), ((5100,5100),(5001,5000))])
def test_explicit_working_pixel_budget_cannot_be_bypassed(sensor,visible):
    with pytest.raises(WorkerError, match='IMAGE_TOO_LARGE'):
        Limits(max_pixels=24_000_000).check_raw_dimensions(*sensor,*visible)

def test_excessive_sensor_with_tiny_output_cannot_bypass_memory_limit():
    with pytest.raises(WorkerError, match='MEMORY_BUDGET_EXCEEDED'):
        Limits().check_raw_dimensions(50000,50000,10,10)

@pytest.mark.parametrize('dimensions', [(0,5,3,3),(5,-1,3,3),(5,5,0,3),(5,5,3,-1),(5.5,5,3,3),(True,5,3,3)])
def test_invalid_sensor_and_working_sizes_fail_before_decode(dimensions):
    with pytest.raises(WorkerError, match='IMAGE_TOO_LARGE'):
        Limits().check_raw_dimensions(*dimensions)

def test_available_ram_limits_full_sensor_not_just_working_pixels(monkeypatch):
    visible = 6024*4020*64 + 128*1024**2
    monkeypatch.setattr('studio_worker.config.psutil.virtual_memory',
                        lambda: SimpleNamespace(available=int((visible+1000)/.8)))
    with pytest.raises(WorkerError, match='MEMORY_BUDGET_EXCEEDED'):
        Limits().check_raw_dimensions(6288,4056,6024,4020)

@pytest.mark.parametrize('kind', ['pixel', 'sensor-memory'])
def test_header_rejection_precedes_unpack_and_lazy_white_balance(tmp_path,monkeypatch,kind):
    import rawpy
    seen=[]
    class HeaderOnly:
        sizes=SimpleNamespace(raw_width=50000 if kind=='sensor-memory' else 6288,
                              raw_height=50000 if kind=='sensor-memory' else 4056,
                              width=6024,height=4020,flip=0)
        def __enter__(self):return self
        def __exit__(self,*args):pass
        def open_file(self,path):seen.append('header')
        def unpack(self):raise AssertionError('unpack before budget check')
        @property
        def camera_whitebalance(self):raise AssertionError('lazy WB before budget check')
    monkeypatch.setattr(rawpy,'RawPy',HeaderOnly)
    limits=Limits(max_pixels=24_000_000) if kind=='pixel' else Limits()
    with pytest.raises(WorkerError,match='IMAGE_TOO_LARGE' if kind=='pixel' else 'MEMORY_BUDGET_EXCEEDED'):
        decode_raw(tmp_path/'unused.raw',limits)
    assert seen==['header']

def test_actual_postprocess_output_is_checked_even_if_header_understates_size(tmp_path,monkeypatch):
    import rawpy
    class Misreported:
        sizes=SimpleNamespace(raw_width=10,raw_height=10,width=2,height=2,flip=0)
        camera_whitebalance=[2,1,1.5,1]
        def __enter__(self):return self
        def __exit__(self,*args):pass
        def open_file(self,path):pass
        def unpack(self):pass
        def postprocess(self,**kwargs):return np.zeros((11,11,3),np.uint16)
    monkeypatch.setattr(rawpy,'RawPy',Misreported)
    with pytest.raises(WorkerError,match='IMAGE_TOO_LARGE'):
        decode_raw(tmp_path/'unused.raw',Limits(max_pixels=100))
