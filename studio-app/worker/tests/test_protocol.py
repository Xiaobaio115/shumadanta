from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import threading
import time
import uuid

import psutil
import pytest

from conftest import make_task
from studio_worker.client import APIError, Client, local_deadline
from studio_worker.config import Limits, Settings
from studio_worker.errors import WorkerError
from studio_worker.process import ChildProcess
from studio_worker.supervisor import Supervisor


def deadline(seconds=30):
    return (datetime.now(timezone.utc)+timedelta(seconds=seconds)).isoformat()


class SlowChild(ChildProcess):
    """Real OS process simulating a blocking native decode, never a fake RAW result."""
    def command(self):
        return [sys.executable, "-c", '''import json,sys,os,time
p=json.loads(sys.stdin.readline())
assert 'STUDIO_WORKER_TOKEN' not in os.environ
assert 'leaseToken' not in p['task'] and 'attemptId' not in p['task']
print(json.dumps({'event':'progress','stage':'DECODE','progress':0.1}),flush=True)
time.sleep(30)
''']


class State:
    def __init__(self, tasks):
        self.tasks = list(tasks)
        self.calls = []
        self.heartbeats = 0
        self.registrations = 0
        self.behavior = "normal"
        self.lease_seconds = 30
        self.complete_bodies = []
        self.children = []
        self.idle_claims = 0
        self.cancelled_after_exit = False
        self.heartbeat_payload = None
        self.release_response = threading.Event()

    def child(self, task, settings, expires):
        c = SlowChild(task, settings, expires)
        self.children.append(c)
        return c


@contextmanager
def server(tasks=()):
    state = State(tasks)
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_): pass
        def respond(self, code, body):
            raw = json.dumps(body).encode()
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            try: self.wfile.write(raw)
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError): pass
        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            state.calls.append((self.path, body, self.headers.get("Authorization")))
            if self.headers.get("Authorization") != "Bearer test-secret":
                self.respond(401, {"error": {"code": "FORBIDDEN"}})
                return
            route = self.path.rsplit("/", 1)[-1]
            if route == "register":
                state.registrations += 1
                if state.behavior == "reconnect" and state.registrations == 1:
                    self.respond(503, {"error": {"code": "UNAVAILABLE"}})
                    return
                data = {"workerId": body["workerId"], "heartbeatSeconds": .1,
                        "leaseSeconds": 30, "maxConcurrency": 1}
            elif route == "claim":
                assert all(c.process.poll() is not None for c in state.children)
                if state.idle_claims:
                    state.idle_claims -= 1
                    data = None
                else:
                    data = state.tasks.pop(0) if state.tasks else None
                    if data: data["deadline"] = deadline(state.lease_seconds)
            elif route == "heartbeat":
                state.heartbeats += 1
                if state.heartbeats >= 2:
                    if state.behavior in ("stale", "auth"):
                        self.respond(409 if state.behavior == "stale" else 401,
                                     {"error": {"code": "STALE_ATTEMPT" if state.behavior == "stale" else "FORBIDDEN"}})
                        return
                    if state.behavior == "disconnect":
                        self.connection.shutdown(socket.SHUT_RDWR)
                        self.connection.close()
                        return
                if state.behavior == "stall" and state.heartbeats >= 2:
                    state.release_response.wait(5)
                data = {"cancelRequested": state.behavior == "cancel" and state.heartbeats >= 2,
                        "deadline": deadline(state.lease_seconds)}
                if state.behavior == "malformed" and state.heartbeats >= 2:
                    data = state.heartbeat_payload
            elif route == "cancelled":
                state.cancelled_after_exit = all(c.process.poll() is not None for c in state.children)
                data = {"state": "CANCELLED"}
            elif route == "complete":
                state.complete_bodies.append(body)
                if state.behavior == "complete-cancel":
                    self.respond(409, {"error": {"code": "CANCEL_REQUESTED"}})
                    return
                if state.behavior == "lost-complete" and len(state.complete_bodies) == 1:
                    self.connection.shutdown(socket.SHUT_RDWR)
                    self.connection.close()
                    return
                data = {"state": "SUCCEEDED"}
            elif route == "fail":
                data = {"state": "FAILED"}
            else:
                self.respond(404, {"error": {"code": "NOT_FOUND"}})
                return
            self.respond(200, {"data": data})
    http = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=http.serve_forever, kwargs={"poll_interval": .05}, daemon=True)
    thread.start()
    try:
        yield state, f"http://127.0.0.1:{http.server_port}"
    finally:
        state.release_response.set()
        http.shutdown()
        http.server_close()
        thread.join(timeout=2)
        for child in state.children: child.close()


def settings(data, url, **kwargs):
    return Settings(data, url, "test-secret", "test-"+str(uuid.uuid4()), kwargs.get("limits", Limits()), .02)


def test_real_process_ingest_claim_heartbeat_complete(data, monkeypatch):
    monkeypatch.setenv("STUDIO_WORKER_TOKEN", "test-secret")
    task = make_task(data, kind="INGEST")
    with server([task]) as (state, url):
        state.idle_claims = 2
        supervisor = Supervisor(settings(data, url))
        supervisor.run(max_jobs=1)
        assert state.registrations == 1 and state.heartbeats >= 2
        assert len(state.complete_bodies) == 1
        body = state.complete_bodies[0]
        assert {o["role"] for o in body["outputs"]} == {"THUMBNAIL", "PROXY"}
        assert body["metrics"]["metadata"]["width"] == 8
        assert body["metrics"]["peakRssBytes"] > 0
        assert all((data / o["tempKey"]).is_file() for o in body["outputs"])
        assert supervisor.active is None
        assert all(auth == "Bearer test-secret" for _, _, auth in state.calls)


def test_cancellation_stops_child_before_ack_and_next_claim(data):
    tasks = [make_task(data, kind="INGEST"), make_task(data, kind="INGEST")]
    with server(tasks) as (state, url):
        state.behavior = "cancel"
        worker = Supervisor(settings(data, url), child_factory=state.child)
        worker.run(max_jobs=2)
        assert state.cancelled_after_exit and not state.complete_bodies
        assert all(c.process.poll() is not None for c in state.children)
        assert len(state.children) == 1  # Second task is cancelled before starting image work.
        assert sum(p.endswith("/cancelled") for p, _, _ in state.calls) == 2
        # Repeated heartbeats during blocked decode report fixed actual progress, never a timer ramp.
        progress = [b["progress"] for p,b,_ in state.calls if p.endswith("/heartbeat")]
        assert all(p in (0, .1) for p in progress)


@pytest.mark.parametrize("behavior", ["stale", "auth", "disconnect"])
def test_lease_auth_disconnect_stop_process_no_output_submission(data, behavior):
    task = make_task(data, kind="INGEST")
    with server([task]) as (state, url):
        state.behavior = behavior
        worker = Supervisor(settings(data, url), child_factory=state.child)
        worker.register()
        task = worker.client.post("/jobs/claim", {"workerId": worker.settings.worker_id})
        try:
            if behavior == "stale": worker.handle(task)
            else:
                with pytest.raises(APIError): worker.handle(task)
        finally:
            worker.client.close()
        assert state.children and state.children[0].process.poll() is not None
        assert not any(p.endswith(("/complete", "/fail", "/cancelled")) for p,_,_ in state.calls)


def test_watchdog_stops_at_local_lease_even_without_supervisor_calls(data):
    task = make_task(data)
    child = SlowChild(task, settings(data, "http://127.0.0.1:8080"), time.monotonic()+.5)
    try:
        child.process.wait(timeout=3)
        assert child.failure == "LEASE_EXPIRED"
    finally: child.close()


def test_timeout_fails_after_child_exit(data):
    with server([make_task(data)]) as (state, url):
        worker = Supervisor(settings(data, url, limits=Limits(max_seconds=1)), child_factory=state.child)
        worker.run(max_jobs=1)
        failures = [b for p,b,_ in state.calls if p.endswith("/fail")]
        assert failures[0]["errorCode"] == "JOB_TIMEOUT"
        assert not state.complete_bodies and state.children[0].process.poll() is not None


def test_registration_reconnect_and_idle_null(data):
    with server([make_task(data)]) as (state, url):
        state.behavior = "reconnect"
        worker = Supervisor(settings(data, url))
        worker.run(max_jobs=1)
        assert state.registrations == 2 and len(state.complete_bodies) == 1


def test_lost_completion_replays_identical_manifest(data):
    with server([make_task(data)]) as (state, url):
        state.behavior = "lost-complete"
        Supervisor(settings(data, url)).run(max_jobs=1)
        assert len(state.complete_bodies) == 2
        assert state.complete_bodies[0] == state.complete_bodies[1]


def test_completion_cancellation_race_acks_without_success(data):
    with server([make_task(data)]) as (state, url):
        state.behavior = "complete-cancel"
        Supervisor(settings(data, url)).run(max_jobs=1)
        assert state.cancelled_after_exit
        assert sum(p.endswith("/cancelled") for p,_,_ in state.calls) == 1


def test_child_decode_error_goes_to_fail(data):
    task = make_task(data)
    task["job"]["request"]["recipe"]["schemaVersion"] = 1
    with server([task]) as (state, url):
        Supervisor(settings(data, url)).run(max_jobs=1)
        fail = [b for p,b,_ in state.calls if p.endswith("/fail")]
        assert fail[0]["errorCode"] == "UNSUPPORTED_RECIPE_VERSION" and not fail[0]["retryable"]
        assert not state.complete_bodies


def test_shutdown_stops_active_process_without_claiming_more(data):
    with server([make_task(data), make_task(data)]) as (state, url):
        worker = Supervisor(settings(data, url), child_factory=state.child)
        timer = threading.Timer(.5, worker.stopping.set)
        timer.start()
        try: worker.run()
        finally: timer.cancel()
        assert len(state.tasks) == 1
        assert state.children[0].process.poll() is not None
        assert not state.complete_bodies


def test_invalid_claim_does_not_start_process(data):
    task = make_task(data)
    task.update(deadline=deadline(), outputPrefix="tmp/wrong/attempt/")
    with pytest.raises(WorkerError, match="INVALID_CLAIM"):
        Supervisor(settings(data, "http://127.0.0.1:1")).handle(task)


def test_token_missing_cli_and_check(data):
    env = {k:v for k,v in os.environ.items() if k != "STUDIO_WORKER_TOKEN"}
    env["PYTHONUTF8"] = "1"
    result = subprocess.run([sys.executable, "-m", "studio_worker"], env=env, capture_output=True, timeout=10)
    assert result.returncode == 2 and b"WORKER_TOKEN_REQUIRED" in result.stderr
    check = subprocess.run([sys.executable, "-m", "studio_worker", "--check"], capture_output=True, timeout=10)
    assert check.returncode == 0
    assert set(json.loads(check.stdout)["decoders"]) == {"JPEG", "PNG", "RAW"}


def test_bad_env_rejected(data, monkeypatch):
    monkeypatch.setenv("STUDIO_WORKER_TOKEN", "test-secret")
    monkeypatch.setenv("STUDIO_DATA_DIR", str(data))
    monkeypatch.setenv("STUDIO_API_URL", "https://example.com")
    with pytest.raises(WorkerError, match="INVALID_API_URL"): Settings.from_env()
    monkeypatch.setenv("STUDIO_API_URL", "http://127.0.0.1:8080")
    monkeypatch.setenv("STUDIO_WORKER_MEMORY_MB", "-1")
    with pytest.raises(WorkerError, match="INVALID_RESOURCE_LIMIT"): Settings.from_env()
