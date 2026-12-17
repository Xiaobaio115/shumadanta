"""Subprocess entry. No API credential or HTTP session exists in this process."""
import json
import os
import sys
import time
from pathlib import Path

from .config import Limits
from .errors import WorkerError
from .rendering import execute_task


def main():
    last_update = 0.0
    last_stage = ""
    def emit(value):
        print(json.dumps(value, separators=(",", ":"), allow_nan=False), flush=True)
    def progress(stage, value):
        nonlocal last_update, last_stage
        now = time.monotonic()
        if stage != last_stage or now-last_update >= .2:
            emit({"event": "progress", "stage": stage, "progress": value})
            last_update, last_stage = now, stage
    try:
        if os.environ.get("STUDIO_WORKER_TOKEN"):
            raise WorkerError("CHILD_CREDENTIAL_LEAK")
        line = sys.stdin.buffer.readline(1024 * 1024 + 1)
        if len(line) > 1024 * 1024:
            raise WorkerError("TASK_TOO_LARGE")
        payload = json.loads(line)
        result = execute_task(payload["task"], Path(payload["dataDir"]), Limits(**payload["limits"]), progress)
        emit({"event": "result", **result})
    except WorkerError as error:
        emit({"event": "error", "errorCode": error.code, "retryable": error.retryable})
    except MemoryError:
        emit({"event": "error", "errorCode": "MEMORY_BUDGET_EXCEEDED", "retryable": False})
    except Exception:
        # Do not forward filenames, EXIF, or arbitrary library exception messages.
        emit({"event": "error", "errorCode": "IMAGE_PROCESSING_FAILED", "retryable": False})


if __name__ == "__main__":
    main()
