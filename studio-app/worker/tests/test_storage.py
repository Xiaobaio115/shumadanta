import os
import subprocess
import pytest
from conftest import make_task
from studio_worker.errors import WorkerError
from studio_worker.storage import Storage
from studio_worker.rendering import execute_task

@pytest.mark.parametrize("key", ["../outside", "originals/../x", "/etc/x", "C:/secret.png", "C:\\secret.png",
    "//host/share", "originals//x", "originals/./x", "originals/x:stream", "originals/NUL.png",
    "originals/CON", "originals/foo.", "originals/aux.png", "originals/%2e%2e/x", ""])
def test_reject_storage_escape(data, key):
    with pytest.raises(WorkerError, match="UNSAFE_STORAGE_PATH"): Storage(data).resolve(key)

def test_reparse_point_escape(data, tmp_path):
    outside = tmp_path / "outside"
    outside.mkdir()
    link = data / "originals" / "redirect"
    try: link.symlink_to(outside, target_is_directory=True)
    except OSError:
        if os.name != "nt": raise
        env = dict(os.environ, TEST_LINK=str(link), TEST_TARGET=str(outside))
        result = subprocess.run(["powershell", "-NoProfile", "-Command",
             'New-Item -ItemType Junction -Path $env:TEST_LINK -Target $env:TEST_TARGET | Out-Null'],
             env=env, capture_output=True, creationflags=subprocess.CREATE_NO_WINDOW)
        assert result.returncode == 0
    with pytest.raises(WorkerError, match="UNSAFE_STORAGE_PATH"):
        Storage(data).resolve("originals/redirect/secret.png")

def test_existing_output_and_prefix_rejected(data, limits):
    task = make_task(data)
    execute_task(task, data, limits)
    with pytest.raises(WorkerError, match="OUTPUT_ALREADY_EXISTS"): execute_task(task, data, limits)
    task["outputPrefix"] = "exports/elsewhere/"
    with pytest.raises(WorkerError, match="INVALID_OUTPUT_PREFIX"): execute_task(task, data, limits)

def test_input_hardlink_rejected(data):
    original = data / "originals/a.png"
    original.write_bytes(b"x")
    os.link(original, data / "originals/b.png")
    with pytest.raises(WorkerError, match="UNSAFE_STORAGE_PATH"): Storage(data).resolve("originals/b.png")
