"""Resource boundaries reproduced from the R23 24 MP camera sample headers."""
from types import SimpleNamespace
import pytest
from studio_worker.config import Limits, Settings
from studio_worker.errors import WorkerError


@pytest.fixture
def plenty_of_ram(monkeypatch):
    monkeypatch.setattr("studio_worker.config.psutil.virtual_memory",
                        lambda: SimpleNamespace(available=8 * 1024**3))


@pytest.mark.parametrize("width,height", [(6048, 4024), (6024, 4024), (6000, 4000)])
def test_nominal_24mp_sensor_and_active_area_fit_default(width, height, plenty_of_ram):
    Limits().check_dimensions(width, height, raw=True)


def test_pixel_boundary_still_rejects_oversized_sensor(plenty_of_ram):
    Limits().check_dimensions(5000, 5000, raw=True)
    with pytest.raises(WorkerError, match="IMAGE_TOO_LARGE"):
        Limits().check_dimensions(5001, 5000, raw=True)


def test_sensor_margin_allowance_does_not_bypass_memory_guard(plenty_of_ram):
    with pytest.raises(WorkerError, match="MEMORY_BUDGET_EXCEEDED"):
        Limits(memory_bytes=1024**3).check_dimensions(6048, 4024, raw=True)


def test_low_available_ram_remains_an_independent_guard(monkeypatch):
    monkeypatch.setattr("studio_worker.config.psutil.virtual_memory",
                        lambda: SimpleNamespace(available=1024**3))
    with pytest.raises(WorkerError, match="MEMORY_BUDGET_EXCEEDED"):
        Limits().check_dimensions(6048, 4024, raw=True)


def test_environment_default_and_explicit_lower_limit(tmp_path, monkeypatch, plenty_of_ram):
    for key in ("STUDIO_MAX_PIXELS", "STUDIO_MAX_FILE_MB", "STUDIO_WORKER_MEMORY_MB", "STUDIO_JOB_TIMEOUT_SECONDS"):
        monkeypatch.delenv(key, raising=False)
    monkeypatch.setenv("STUDIO_WORKER_TOKEN", "resource-test")
    monkeypatch.setenv("STUDIO_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("STUDIO_API_URL", "http://127.0.0.1:8080")
    configured = Settings.from_env().limits
    assert configured.max_pixels == Limits().max_pixels
    configured.check_dimensions(6048, 4024, raw=True)
    assert configured.memory_bytes == 2 * 1024**3 and configured.max_seconds == 300
    monkeypatch.setenv("STUDIO_MAX_PIXELS", "24000000")
    configured = Settings.from_env().limits
    with pytest.raises(WorkerError, match="IMAGE_TOO_LARGE"):
        configured.check_dimensions(6048, 4024, raw=True)
