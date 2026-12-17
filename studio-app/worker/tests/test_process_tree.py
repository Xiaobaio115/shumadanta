"""Windows launcher descendants must contribute to worker resource accounting."""
import os
import sys
import time

import psutil
import pytest

from conftest import make_task
from studio_worker.config import Limits
from studio_worker.process import ChildProcess
from test_protocol import settings

MIB = 1024 ** 2
pytestmark = pytest.mark.skipif(os.name != "nt", reason="Real Windows venv launch chain and Job Object")


class AllocatingChild(ChildProcess):
    def command(self):
        return [sys.executable, "-c", """import sys,time
sys.stdin.readline()
buffer=bytearray(64*1024*1024)
time.sleep(20)
"""]


class FanoutChild(ChildProcess):
    def command(self):
        return [sys.executable, "-c", """import sys,time,subprocess
sys.stdin.readline()
buffer=bytearray(16*1024*1024)
children=[]
for _ in range(2):
    children.append(subprocess.Popen([sys.executable,'-c',
        'import time; buffer=bytearray(48*1024*1024); time.sleep(20)'],
        stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,
        creationflags=subprocess.CREATE_NO_WINDOW))
time.sleep(20)
"""]


def test_real_launcher_descendant_is_in_peak_rss(data):
    child = AllocatingChild(make_task(data), settings(data, "http://127.0.0.1:1",
                            limits=Limits(memory_bytes=256*MIB)), time.monotonic()+10)
    try:
        deadline = time.monotonic()+5
        while child.peak_rss < 64*MIB and time.monotonic() < deadline:
            time.sleep(.02)
        assert child.failure is None
        assert child.peak_rss >= 64*MIB
        # The Windows venv launcher itself does not own the large allocation.
        assert psutil.Process(child.process.pid).memory_info().rss < 64*MIB
    finally:
        child.close()


def test_combined_descendants_trigger_rss_budget_and_are_cleaned_up(data):
    child = FanoutChild(make_task(data), settings(data, "http://127.0.0.1:1",
                       limits=Limits(memory_bytes=128*MIB)), time.monotonic()+10)
    observed = {}
    try:
        root = psutil.Process(child.process.pid)
        deadline = time.monotonic()+5
        while not child.failure and time.monotonic() < deadline:
            try:
                for process in root.children(recursive=True):
                    observed[process.pid] = process
            except psutil.NoSuchProcess:
                pass
            time.sleep(.02)
        assert child.failure == "MEMORY_BUDGET_EXCEEDED"
        assert child.peak_rss > 128*MIB
        child.process.wait(timeout=3)
    finally:
        child.close()
        _, alive = psutil.wait_procs(list(observed.values()), timeout=3)
    assert not alive
