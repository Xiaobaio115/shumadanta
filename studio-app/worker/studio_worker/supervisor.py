import logging
import json
import uuid
import threading
import time

from .client import APIError, Client, local_deadline, runtime_info
from .errors import WorkerError
from .face import face_detection_available
from .landmarks import landmarks_available
from .process import ChildProcess
from .object_refine import available as object_refine_available
from .segment import available as segmentation_available
from .super_resolution import available as super_resolution_available

LOG = logging.getLogger("studio_worker")


class Supervisor:
    def __init__(self, settings, child_factory=ChildProcess):
        self.settings = settings
        self.client = Client(settings.api_url, settings.token)
        self.child_factory = child_factory
        self.stopping = threading.Event()
        self.heartbeat_seconds = 5
        self.active = None

    def register(self):
        decoders, runtime = runtime_info(self.settings.limits)
        # Geometry and sampled chroma are built in; only detection needs a model probe.
        capabilities = ["INGEST", "PREVIEW", "EXPORT", "ANALYZE", "FACE_PROTECTION", "SKIN_RANGE", "SHARED_FACE_PROTECTION", "PARAMETRIC_RESHAPE", "ADVANCED_COLOR", "IMAGE_BACKGROUND", "COLOR_DENOISE_V1", "CLARITY_PROTECTED_V1"]
        if super_resolution_available():
            capabilities.append("SUPER_RESOLUTION")
        if object_refine_available():
            capabilities.extend(["OBJECT_REFINE", "OBJECT_REFINE_HINTS", "OBJECT_REFINE_FINE_HINTS"])
        if segmentation_available():
            capabilities.extend(["SUBJECT_SEGMENT", "MASK_REFINE", "MASK_TRANSFORM", "MASK_AFFINE", "MASK_FINE_REFINE"])
        if face_detection_available():
            capabilities.append("FACE_DETECT")
            if landmarks_available():
                capabilities.append("FACE_LANDMARKS")
        result = self.client.post("/workers/register", {"workerId": self.settings.worker_id,
                                  "capabilities": capabilities,
                                  "runtime": runtime, "decoders": decoders})
        if (not isinstance(result, dict) or result.get("maxConcurrency") != 1
                or type(result.get("heartbeatSeconds")) not in (float, int)
                or not 0 < result["heartbeatSeconds"] <= 5 or result.get("leaseSeconds") != 30):
            raise WorkerError("INVALID_WORKER_CONFIGURATION")
        self.heartbeat_seconds = result["heartbeatSeconds"]

    def run(self, max_jobs=None):
        completed, registered = 0, False
        try:
            while not self.stopping.is_set() and (max_jobs is None or completed < max_jobs):
                try:
                    if not registered:
                        self.register()
                        registered = True
                        LOG.info("WORKER_REGISTERED")
                    started = time.monotonic()
                    task = self.client.post("/jobs/claim", {"workerId": self.settings.worker_id})
                    if task is None:
                        self.stopping.wait(self.settings.poll_seconds)
                        continue
                    self.handle(task, started)
                    completed += 1
                except APIError as error:
                    registered = False
                    LOG.warning("%s", error.code)
                    if error.code == "AUTH_FAILED":
                        raise
                    self.stopping.wait(2)
        finally:
            if self.active:
                self.active.close()
                self.active = None
            self.client.close()

    def handle(self, task, claim_started=None):
        child = None
        try:
            if (not isinstance(task, dict) or not isinstance(task.get("job"), dict)
                    or not isinstance(task["job"].get("request"), dict)
                    or not isinstance(task.get("input"), dict)):
                raise ValueError
            for ident in (task["job"]["id"], task["attemptId"]):
                if str(uuid.UUID(ident)) != ident:
                    raise ValueError
            if (not isinstance(task["leaseToken"], str) or not task["leaseToken"]
                    or task["outputPrefix"] != "tmp/" + task["job"]["id"] + "/" + task["attemptId"] + "/"
                    or len(json.dumps(task, allow_nan=False)) > 256 * 1024):
                raise ValueError
            deadline = local_deadline(task["deadline"], claim_started)
        except (ValueError, KeyError, TypeError, AttributeError, WorkerError):
            raise WorkerError("INVALID_CLAIM") from None
        prefix = "/jobs/" + task["job"]["id"]
        credentials = {"attemptId": task["attemptId"], "leaseToken": task["leaseToken"]}
        stage, progress, result, child_error = "STARTING", 0, None, None
        peak = 0

        def heartbeat():
            nonlocal deadline
            if time.monotonic() >= deadline:
                raise APIError("STALE_ATTEMPT", 409)
            started = time.monotonic()
            state = self.client.post(prefix + "/heartbeat", {**credentials, "stage": stage, "progress": progress,
                                      "metrics": {"peakRssBytes": child.peak_rss if child else 0}})
            if (not isinstance(state, dict) or type(state.get("cancelRequested")) is not bool
                    or not isinstance(state.get("deadline"), str)):
                raise APIError("INVALID_API_RESPONSE")
            try:
                renewed = local_deadline(state["deadline"], started)
            except WorkerError:
                raise APIError("INVALID_API_RESPONSE") from None
            if time.monotonic() >= renewed:
                raise APIError("STALE_ATTEMPT", 409)
            deadline = renewed
            if child:
                child.extend(deadline)
            return state["cancelRequested"]

        def cancelled():
            if child:
                child.stop()
            if time.monotonic() < deadline:
                self.client.post(prefix + "/cancelled", credentials)

        try:
            if heartbeat():
                cancelled()
                return
            try:
                child = self.child_factory(task, self.settings, deadline)
                self.active = child
            except WorkerError as error:
                if time.monotonic() < deadline:
                    self.client.post(prefix + "/fail", {**credentials, "errorCode": error.code, "retryable": False})
                return
            next_heartbeat = time.monotonic() + self.heartbeat_seconds
            while not self.stopping.is_set():
                if time.monotonic() >= deadline or child.failure == "LEASE_EXPIRED":
                    raise APIError("STALE_ATTEMPT", 409)
                if time.monotonic() >= next_heartbeat:
                    if heartbeat():
                        cancelled()
                        return
                    next_heartbeat = time.monotonic() + self.heartbeat_seconds
                for event in child.drain():
                    if event.get("event") == "progress":
                        stage, progress = event["stage"], event["progress"]
                    elif event.get("event") == "result":
                        result = {"outputs": event["outputs"], "metrics": event["metrics"]}
                    elif event.get("event") == "error":
                        child_error = event
                if child.process.poll() is not None:
                    child.reader.join(timeout=1)
                    for event in child.drain():
                        if event.get("event") == "result":
                            result = {"outputs": event["outputs"], "metrics": event["metrics"]}
                        elif event.get("event") == "error":
                            child_error = event
                    peak = child.peak_rss
                    break
                self.stopping.wait(.05)
            if self.stopping.is_set():
                child.stop()
                # Shutdown leaves the server to recover the lease; do not misreport user cancellation.
                return
            if heartbeat():
                cancelled()
                return
            if child.failure or child_error or result is None or child.process.returncode != 0:
                code = child.failure or (child_error or {}).get("errorCode", "CHILD_PROCESS_FAILED")
                self.client.post(prefix + "/fail", {**credentials, "errorCode": code, "retryable": False,
                                                  "metrics": {"peakRssBytes": peak}})
                return
            result["metrics"]["peakRssBytes"] = peak
            body = {**credentials, **result}
            # Identical manifest permits safe retry if complete succeeded but its response was lost.
            for attempt in range(2):
                if time.monotonic() >= deadline:
                    raise APIError("STALE_ATTEMPT", 409)
                try:
                    self.client.post(prefix + "/complete", body)
                    LOG.info("JOB_COMPLETED")
                    return
                except APIError as error:
                    if error.code == "CANCEL_REQUESTED":
                        cancelled()
                        return
                    if error.code != "CONNECTION_LOST" or attempt == 1:
                        raise
        except APIError as error:
            if child:
                child.stop()
            if error.code == "CANCEL_REQUESTED":
                cancelled()
            elif error.code != "STALE_ATTEMPT":
                raise
            else:
                LOG.warning("STALE_ATTEMPT")
        finally:
            if child:
                child.close()
            self.active = None
