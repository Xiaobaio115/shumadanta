import json
import os
from pathlib import Path
import queue
import subprocess
import sys
import threading
import tempfile
import time

import psutil
from .errors import WorkerError
from .face import VERSION as FACE_VERSION
from .landmarks import VERSION as LANDMARK_VERSION
from .process_guard import ProcessGuard


def child_environment(face_task: bool) -> dict:
    """Minimal environment for image code: no tokens, but MediaPipe needs a writable MPL cache."""
    allowed = {"SYSTEMROOT", "WINDIR", "PATH", "TEMP", "TMP", "LANG", "LC_ALL"}
    env = {k: v for k, v in os.environ.items() if k.upper() in allowed}
    env.update(PYTHONUTF8="1", PYTHONUNBUFFERED="1", PYTHONDONTWRITEBYTECODE="1",
               OMP_NUM_THREADS="1" if face_task else "4", OPENBLAS_NUM_THREADS="1",
               MPLBACKEND="Agg",
               MPLCONFIGDIR=str(Path(tempfile.gettempdir()) / "studio-mpl-cache"))
    return env


class ChildProcess:
    def command(self):
        return [sys.executable, "-B", "-X", "utf8", "-m", "studio_worker.child"]

    def __init__(self, task, settings, deadline):
        self.events = queue.Queue(maxsize=256)
        self.process = None
        self.guard = None
        self.closed = threading.Event()
        self.lock = threading.Lock()
        self.deadline = deadline
        self.timeout = time.monotonic() + settings.limits.max_seconds
        self.memory_bytes = settings.limits.memory_bytes
        self.failure = None
        self.peak_rss = 0
        self.mpl_cache = None
        request = task.get("job", {}).get("request")
        face_task = (task.get("job", {}).get("type") == "ANALYZE" and isinstance(request, dict)
                     and request.get("analysisVersion") in {FACE_VERSION, LANDMARK_VERSION})
        env = child_environment(face_task)
        flags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
        try:
            if face_task and request.get("analysisVersion") == LANDMARK_VERSION:
                self.mpl_cache = tempfile.TemporaryDirectory(prefix="studio-landmark-task-")
                env.update(MPLCONFIGDIR=self.mpl_cache.name, MPLBACKEND="Agg")
            self.process = subprocess.Popen(self.command(),
                                            cwd=Path(__file__).resolve().parent.parent, env=env,
                                            stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                            stderr=subprocess.DEVNULL, creationflags=flags)
        except OSError:
            if self.mpl_cache is not None:
                self.mpl_cache.cleanup()
            raise WorkerError("CHILD_START_FAILED") from None
        try:
            self.guard = ProcessGuard(self.process, self.memory_bytes)
            self.reader = threading.Thread(target=self._read, daemon=True)
            self.reader.start()
            self.watchdog = threading.Thread(target=self._watch, daemon=True)
            self.watchdog.start()
            # No lease token, worker id or attempt credentials cross into image code.
            payload = {"task": {key: task[key] for key in ("job", "input", "outputPrefix")},
                       "dataDir": str(settings.data_dir), "limits": settings.limits.to_dict()}
            if task.get("backgroundInput") is not None:
                payload["task"]["backgroundInput"] = task["backgroundInput"]
            self.process.stdin.write((json.dumps(payload, allow_nan=False)+"\n").encode("utf-8"))
            self.process.stdin.close()
        except (OSError, ValueError, TypeError):
            self.close()
            raise WorkerError("CHILD_START_FAILED") from None
        except BaseException:
            self.close()
            raise

    def _read(self):
        for line in self.process.stdout:
            try:
                event = json.loads(line)
                self.events.put(event, timeout=1)
            except (ValueError, queue.Full):
                self.failure = "CHILD_PROTOCOL_ERROR"
                self.stop()
                break

    def _watch(self):
        try:
            probe = psutil.Process(self.process.pid)
        except psutil.NoSuchProcess:
            return
        while not self.closed.wait(.05):
            now = time.monotonic()
            if now >= self.deadline:
                self.failure = "LEASE_EXPIRED"
                self.stop()
                return
            if now >= self.timeout:
                self.failure = "JOB_TIMEOUT"
                self.stop()
                return
            try:
                # Windows venv python.exe may only be a small launcher. Account
                # for the actual interpreter and all task descendants as well.
                rss = probe.memory_info().rss
                for descendant in probe.children(recursive=True):
                    try:
                        rss += descendant.memory_info().rss
                    except psutil.NoSuchProcess:
                        pass  # A child may exit between enumeration and sampling.
                self.peak_rss = max(self.peak_rss, rss)
                if rss > self.memory_bytes:
                    self.failure = "MEMORY_BUDGET_EXCEEDED"
                    self.stop()
                    return
            except psutil.NoSuchProcess:
                return

    def extend(self, deadline):
        self.deadline = deadline

    def stop(self):
        with self.lock:
            if self.process is not None and self.process.poll() is None:
                self.process.terminate()
                try:
                    self.process.wait(timeout=1)
                except subprocess.TimeoutExpired:
                    self.process.kill()
                    try:
                        self.process.wait(timeout=1)
                    except subprocess.TimeoutExpired:
                        raise WorkerError("CHILD_DID_NOT_STOP") from None

    def drain(self):
        result = []
        while True:
            try:
                result.append(self.events.get_nowait())
            except queue.Empty:
                return result

    def close(self):
        self.closed.set()
        self.stop()
        if self.guard:
            self.guard.close()
        if hasattr(self, "reader") and self.reader is not threading.current_thread():
            self.reader.join(timeout=1)
        if hasattr(self, "watchdog") and self.watchdog is not threading.current_thread():
            self.watchdog.join(timeout=1)
        if self.process:
            for stream in (self.process.stdin, self.process.stdout):
                if stream and not stream.closed:
                    stream.close()

        if self.mpl_cache is not None:
            self.mpl_cache.cleanup()
