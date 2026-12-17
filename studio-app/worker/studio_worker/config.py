from dataclasses import asdict, dataclass
import os
from pathlib import Path
from urllib.parse import urlsplit
import uuid

import psutil
from .errors import WorkerError


# Pixel limit applies to the decoded working image. RAW sensor margins have
# a separate allocation check before unpacking; memory/time guards still apply.
DEFAULT_MAX_PIXELS = 25_000_000


@dataclass(frozen=True)
class Limits:
    max_pixels: int = DEFAULT_MAX_PIXELS
    max_file_bytes: int = 100 * 1024 * 1024
    memory_bytes: int = 2 * 1024**3
    max_seconds: int = 300

    def check_dimensions(self, width: int, height: int, raw: bool = False):
        if width < 1 or height < 1 or width * height > self.max_pixels:
            raise WorkerError("IMAGE_TOO_LARGE")
        self._check_memory(width, height, raw)

    def check_raw_dimensions(self, sensor_width: int, sensor_height: int,
                             width: int, height: int):
        """Bound usable pixels and the complete sensor allocation independently.

        Some 24 MP cameras store >25 MP including optical-black margins. Those
        margins are not output pixels, but must still fit the RAW memory budget.
        This check only reads LibRaw header sizes, before unpack/lazy properties.
        """
        if any(type(value) is not int or value < 1 for value in
               (sensor_width, sensor_height, width, height)):
            raise WorkerError("IMAGE_TOO_LARGE")
        self.check_dimensions(width, height, raw=True)
        self._check_memory(sensor_width, sensor_height, raw=True)

    def _check_memory(self, width: int, height: int, raw: bool):
        estimate = width * height * (64 if raw else 32) + 128 * 1024**2
        if estimate > self.memory_bytes or estimate > psutil.virtual_memory().available * .8:
            raise WorkerError("MEMORY_BUDGET_EXCEEDED")

    def to_dict(self):
        return asdict(self)


@dataclass(frozen=True)
class Settings:
    data_dir: Path
    api_url: str
    token: str
    worker_id: str
    limits: Limits
    poll_seconds: float = 1.0

    @classmethod
    def from_env(cls):
        token = os.environ.get("STUDIO_WORKER_TOKEN", "").strip()
        if not token:
            raise WorkerError("WORKER_TOKEN_REQUIRED")
        if "\r" in token or "\n" in token:
            raise WorkerError("INVALID_WORKER_TOKEN")
        root = os.environ.get("STUDIO_DATA_DIR", "")
        if not root or not Path(root).is_absolute() or not Path(root).is_dir():
            raise WorkerError("DATA_DIR_REQUIRED")
        url = os.environ.get("STUDIO_API_URL", "http://127.0.0.1:8080").rstrip("/")
        try:
            parsed = urlsplit(url)
            valid = (parsed.scheme == "http" and parsed.hostname in {"127.0.0.1", "localhost", "::1"}
                     and not parsed.username and not parsed.password and not parsed.query
                     and not parsed.fragment and parsed.path in {"", "/"} and parsed.port is not None)
        except ValueError:
            valid = False
        if not valid:
            raise WorkerError("INVALID_API_URL")
        memory_default = min(2048, int(psutil.virtual_memory().available * .35 / 1024**2))
        def number(key, default, minimum, maximum):
            try:
                value = int(os.environ.get(key, default))
                if not minimum <= value <= maximum:
                    raise ValueError
                return value
            except ValueError:
                raise WorkerError("INVALID_RESOURCE_LIMIT") from None
        limits = Limits(
            number("STUDIO_MAX_PIXELS", DEFAULT_MAX_PIXELS, 1, 80_000_000),
            number("STUDIO_MAX_FILE_MB", 100, 1, 100) * 1024**2,
            number("STUDIO_WORKER_MEMORY_MB", memory_default, 256, 8192) * 1024**2,
            number("STUDIO_JOB_TIMEOUT_SECONDS", 300, 1, 3600),
        )
        return cls(Path(root), url, token, "cpu-" + str(uuid.uuid4()), limits)
