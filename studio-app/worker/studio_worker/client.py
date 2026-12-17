from datetime import datetime, timezone
import importlib.metadata
import platform
import time
import queue
import threading
import requests
from urllib3.exceptions import HTTPError
from .errors import WorkerError


class APIError(WorkerError):
    def __init__(self, code, status=0):
        super().__init__(code)
        self.status = status


class Client:
    def __init__(self, url, token):
        self.base = url + "/internal/v1"
        self.token = token
        self.pending = None

    def post(self, path, body):
        # A hostile/stalled streaming response cannot hold the supervisor past a lease.
        # At most one request thread exists; a timed-out request must finish before reuse.
        if self.pending is not None and self.pending.is_alive():
            raise APIError("CONNECTION_LOST")
        outcome = queue.Queue(maxsize=1)
        expires = time.monotonic() + 3
        def request():
            try:
                with requests.Session() as session:
                    session.trust_env = False
                    session.headers.update(Authorization="Bearer " + self.token,
                                           **{"Accept-Encoding": "identity"})
                    with session.post(self.base + path, json=body, timeout=(.5, 1.5),
                                      allow_redirects=False, stream=True) as response:
                        if response.status_code in (401, 403):
                            raise APIError("AUTH_FAILED", response.status_code)
                        if response.headers.get("Content-Encoding", "identity").lower() != "identity":
                            raise APIError("INVALID_API_RESPONSE")
                        content = bytearray()
                        while True:
                            if time.monotonic() >= expires:
                                raise APIError("CONNECTION_LOST")
                            # read1 returns available bytes, so a drip feed cannot reset the
                            # total response deadline forever. No compressed body is accepted.
                            block = response.raw.read1(16384, decode_content=False)
                            if time.monotonic() >= expires:
                                raise APIError("CONNECTION_LOST")
                            if not block:
                                break
                            content.extend(block)
                            if len(content) > 2 * 1024 * 1024:
                                raise APIError("INVALID_API_RESPONSE")
                        import json
                        payload = json.loads(content)
                        if not 200 <= response.status_code < 300:
                            code = payload.get("error", {}).get("code") if isinstance(payload, dict) else None
                            known = {"STALE_ATTEMPT", "CANCEL_REQUESTED", "WORKER_NOT_REGISTERED"}
                            code = code if code in known else "AUTH_FAILED" if response.status_code in (401, 403) else "API_REJECTED"
                            raise APIError(code, response.status_code)
                        if not isinstance(payload, dict) or "data" not in payload:
                            raise APIError("INVALID_API_RESPONSE")
                        outcome.put((True, payload["data"]))
            except APIError as error:
                outcome.put((False, error))
            except (requests.RequestException, HTTPError):
                outcome.put((False, APIError("CONNECTION_LOST")))
            except (ValueError, TypeError, AttributeError):
                outcome.put((False, APIError("INVALID_API_RESPONSE")))
        self.pending = threading.Thread(target=request, daemon=True)
        self.pending.start()
        try:
            success, value = outcome.get(timeout=3)
        except queue.Empty:
            raise APIError("CONNECTION_LOST") from None
        self.pending.join(timeout=.05)
        if not success:
            raise value
        return value

    def close(self):
        # Requests already sent remain guarded by the Java lease. No new request is issued.
        if self.pending:
            self.pending.join(timeout=.05)


def local_deadline(value, request_started=None):
    try:
        target = datetime.fromisoformat(value.replace("Z", "+00:00"))
        if target.tzinfo is None:
            raise ValueError
        seconds = (target-datetime.now(timezone.utc)).total_seconds()
        # Reserve one second to kill a process before the server's expiration.
        deadline = time.monotonic() + seconds - 1
        if request_started is not None:
            deadline = min(deadline, request_started + 29)
        return deadline
    except (ValueError, TypeError, AttributeError):
        raise WorkerError("INVALID_LEASE") from None


def runtime_info(limits):
    from PIL import features
    decoders = []
    if features.check("jpg"):
        decoders.append("JPEG")
    if features.check("zlib"):
        decoders.append("PNG")
    versions = {name: importlib.metadata.version(name) for name in ("Pillow", "numpy", "requests", "psutil")}
    try:
        import rawpy
        versions.update(rawpy=rawpy.__version__, libraw=".".join(map(str, rawpy.libraw_version)))
        decoders.append("RAW")
    except ImportError:
        pass
    return decoders, {"python": platform.python_version(), "executor": "CPU", "versions": versions,
                      "pipelineVersion": "dual-v2", "decoderVersion": "cpu-m1", "recipeVersions": [2],
                      "colorNodes": ["BASIC_COLOR@1"], "limits": limits.to_dict(), "rawCameraAcceptance": "UNVERIFIED"}
