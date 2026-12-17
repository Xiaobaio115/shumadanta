"""Resource and protocol boundaries exercised with real local processes/sockets."""
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import subprocess
import sys
import threading
import time

import numpy as np
from PIL import Image, ImageOps
import psutil
import pytest

from conftest import make_task, output_image
from test_protocol import deadline, server, settings
from studio_worker.client import APIError, Client
from studio_worker.errors import WorkerError
from studio_worker.process import ChildProcess
from studio_worker.process_guard import ProcessGuard
from studio_worker.rendering import execute_task
from studio_worker.supervisor import Supervisor


@pytest.mark.parametrize("payload", [None, [], {}, {"deadline": deadline(), "cancelRequested": "false"},
                                    {"deadline": "bad-date", "cancelRequested": False}])
def test_malformed_heartbeat_stops_child_and_submits_nothing(data, payload):
    with server([make_task(data)]) as (state, url):
        state.behavior, state.heartbeat_payload = "malformed", payload
        worker = Supervisor(settings(data, url), child_factory=state.child)
        worker.register()
        task = worker.client.post("/jobs/claim", {"workerId": worker.settings.worker_id})
        try:
            with pytest.raises(APIError, match="INVALID_API_RESPONSE"):
                worker.handle(task)
        finally:
            worker.client.close()
        assert state.children[0].process.poll() is not None
        assert not any(p.endswith(("/complete", "/cancelled", "/fail")) for p,_,_ in state.calls)


@pytest.mark.parametrize("change", [{"deadline": None}, {"deadline": "invalid"}, {"job": []}, {"attemptId": 123}])
def test_malformed_claim_rejected_before_process(data, change):
    task = make_task(data)
    task["deadline"] = deadline()
    task.update(change)
    worker = Supervisor(settings(data, "http://127.0.0.1:1"))
    with pytest.raises(WorkerError, match="INVALID_CLAIM"):
        worker.handle(task)
    assert worker.active is None


def test_stalled_heartbeat_cannot_outlive_local_lease(data):
    with server([make_task(data)]) as (state, url):
        state.behavior, state.lease_seconds = "stall", 2
        worker = Supervisor(settings(data, url), child_factory=state.child)
        worker.register()
        task = worker.client.post("/jobs/claim", {"workerId": worker.settings.worker_id})
        started = time.monotonic()
        try:
            with pytest.raises(APIError, match="CONNECTION_LOST"):
                worker.handle(task)
        finally:
            worker.client.close()
        assert time.monotonic() - started < 3.5
        assert state.children[0].failure == "LEASE_EXPIRED"
        assert state.children[0].process.poll() is not None
        assert not state.complete_bodies


@contextmanager
def streaming_server(mode):
    release = threading.Event()
    finished = threading.Event()
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_): pass
        def do_POST(self):
            self.rfile.read(int(self.headers["Content-Length"]))
            try:
                if mode == "auth":
                    self.send_response(401)
                    self.end_headers()
                    self.wfile.write(b"not JSON and must never leak into logs")
                    return
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                if mode == "compressed": self.send_header("Content-Encoding", "gzip")
                self.end_headers()
                if mode == "drip":
                    while not release.wait(.1):
                        self.wfile.write(b" ")
                        self.wfile.flush()
                elif mode == "oversized":
                    self.wfile.write(b" " * (2 * 1024 * 1024 + 1))
                elif mode == "invalid-json":
                    self.wfile.write(b"private server diagnostic")
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                pass
            finally:
                finished.set()
    http = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=http.serve_forever, kwargs={"poll_interval": .05}, daemon=True)
    thread.start()
    client = Client(f"http://127.0.0.1:{http.server_port}", "test-secret")
    try:
        yield client, finished
    finally:
        release.set()
        client.close()
        http.shutdown()
        http.server_close()
        thread.join(timeout=2)


def test_slow_body_has_total_deadline_and_releases_request_thread():
    with streaming_server("drip") as (client, finished):
        started = time.monotonic()
        with pytest.raises(APIError, match="CONNECTION_LOST"):
            client.post("/workers/register", {})
        assert time.monotonic() - started < 4
        client.pending.join(timeout=2)
        assert not client.pending.is_alive()
        assert finished.wait(2)


@pytest.mark.parametrize("mode,code", [("auth", "AUTH_FAILED"), ("compressed", "INVALID_API_RESPONSE"),
                                      ("oversized", "INVALID_API_RESPONSE"), ("invalid-json", "INVALID_API_RESPONSE")])
def test_api_error_handling_is_bounded_and_redacted(mode, code):
    with streaming_server(mode) as (client, _):
        with pytest.raises(APIError, match="^" + code + "$"):
            client.post("/workers/register", {})


def test_spawn_failure_is_sanitized_and_reported(data):
    class MissingExecutable(ChildProcess):
        def command(self): return [str(data / "secret-private-missing.exe")]
    with server([make_task(data)]) as (state, url):
        Supervisor(settings(data, url), child_factory=MissingExecutable).run(max_jobs=1)
        failures = [b for p,b,_ in state.calls if p.endswith("/fail")]
        assert failures[0]["errorCode"] == "CHILD_START_FAILED"
        assert "secret-private-missing" not in json.dumps(failures)
        assert not state.complete_bodies


@pytest.mark.skipif(os.name != "nt", reason="Windows Job Object")
def test_windows_job_memory_limit_blocks_native_allocation():
    code = """import sys
sys.stdin.readline()
try:
    large = bytearray(256 * 1024 * 1024)
except MemoryError:
    print('MEMORY_BLOCKED', flush=True)
else:
    raise SystemExit(3)
"""
    process = subprocess.Popen([sys.executable, "-c", code], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                               stderr=subprocess.PIPE, creationflags=subprocess.CREATE_NO_WINDOW)
    guard = None
    try:
        guard = ProcessGuard(process, 128 * 1024 * 1024)
        out, _ = process.communicate(b"start\n", timeout=5)
        assert process.returncode == 0 and out.strip() == b"MEMORY_BLOCKED"
    finally:
        if guard: guard.close()
        if process.poll() is None: process.kill()
        process.communicate(timeout=3)


@pytest.mark.skipif(os.name != "nt", reason="Windows Job Object")
def test_windows_parent_crash_kills_owned_child():
    code = """import subprocess,sys,time
from studio_worker.process_guard import ProcessGuard
p=subprocess.Popen([sys.executable,'-c','import time; time.sleep(30)'],
                   stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,
                   creationflags=subprocess.CREATE_NO_WINDOW)
g=ProcessGuard(p,128*1024*1024)
print(p.pid,flush=True)
time.sleep(30)
"""
    parent = subprocess.Popen([sys.executable, "-c", code], stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                              creationflags=subprocess.CREATE_NO_WINDOW)
    pid_queue = __import__('queue').Queue()
    reader = threading.Thread(target=lambda: pid_queue.put(parent.stdout.readline()), daemon=True)
    reader.start()
    child = None
    try:
        pid = int(pid_queue.get(timeout=5))
        child = psutil.Process(pid)
        parent.kill()
        parent.wait(timeout=3)
        child.wait(timeout=3)
        assert not child.is_running()
    finally:
        if parent.poll() is None: parent.kill()
        parent.communicate(timeout=3)
        if child and child.is_running():
            child.kill()
            child.wait(timeout=3)


@pytest.mark.parametrize("orientation", [6, 8])
def test_real_jpeg_exif_normalization_is_single_rotation(data, limits, orientation):
    rgb = np.arange(8*10*3, dtype=np.uint8).reshape((8,10,3))
    task = make_task(data, rgb, image_format="JPEG", orientation=orientation)
    with Image.open(data / task["input"]["storageKey"]) as original:
        expected = np.asarray(ImageOps.exif_transpose(original).convert("RGB")).copy()
    result = execute_task(task, data, limits)
    assert np.array_equal(output_image(data, result), expected)
    assert (result["outputs"][0]["width"], result["outputs"][0]["height"]) == (8,10)
