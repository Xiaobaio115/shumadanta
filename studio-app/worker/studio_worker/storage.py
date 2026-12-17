"""Storage keys are local capabilities, never arbitrary filesystem paths."""
import hashlib
import os
from pathlib import Path
import re
import stat
from .errors import WorkerError


class Storage:
    def __init__(self, root: Path):
        self.root = Path(os.path.abspath(root))
        self._check_chain(self.root)
        if not self.root.is_dir():
            raise WorkerError("DATA_DIR_REQUIRED")

    @staticmethod
    def _check_chain(path: Path):
        for item in [*reversed(path.parents), path]:
            try:
                info = item.lstat()
            except FileNotFoundError:
                continue
            if stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & 0x400:
                raise WorkerError("UNSAFE_STORAGE_PATH")

    @staticmethod
    def parts(key: str):
        if not isinstance(key, str) or not key or len(key) > 500 or "\\" in key:
            raise WorkerError("UNSAFE_STORAGE_PATH")
        parts = key.split("/")
        for part in parts:
            if (part in {"", ".", ".."} or not re.fullmatch(r"[A-Za-z0-9_.-]+", part)
                    or part.endswith((".", " "))
                    or re.fullmatch(r"(?i:CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])", part.split(".")[0])):
                raise WorkerError("UNSAFE_STORAGE_PATH")
        return parts

    def resolve(self, key: str, *, create_parent=False):
        path = self.root.joinpath(*self.parts(key))
        self._check_chain(path)
        if create_parent:
            # Build one directory at a time, validating any existing reparse point.
            for directory in reversed(path.parent.parents):
                if directory == self.root or self.root in directory.parents:
                    directory.mkdir(exist_ok=True)
                    self._check_chain(directory)
            path.parent.mkdir(exist_ok=True)
            self._check_chain(path)
        if not path.resolve().is_relative_to(self.root):
            raise WorkerError("UNSAFE_STORAGE_PATH")
        if path.exists() and path.is_file() and path.stat().st_nlink != 1:
            raise WorkerError("UNSAFE_STORAGE_PATH")
        return path

    def output_key(self, prefix: str, filename: str):
        if not isinstance(prefix, str) or not prefix.endswith("/"):
            raise WorkerError("INVALID_OUTPUT_PREFIX")
        parts = self.parts(prefix[:-1])
        if len(parts) != 3 or parts[0] != "tmp" or "/" in filename:
            raise WorkerError("INVALID_OUTPUT_PREFIX")
        key = prefix + filename
        self.parts(key)
        return key

    def verify_input(self, spec: dict, max_bytes: int):
        key = spec.get("storageKey")
        parts = self.parts(key)
        if len(parts) < 2 or parts[0] != "originals":
            raise WorkerError("UNSAFE_STORAGE_PATH")
        path = self.resolve(key)
        if not path.is_file():
            raise WorkerError("INPUT_MISSING")
        size, digest = spec.get("size"), spec.get("sha256")
        if type(size) is not int or size <= 0 or size > max_bytes:
            raise WorkerError("INPUT_TOO_LARGE")
        if not isinstance(digest, str) or not re.fullmatch("[a-f0-9]{64}", digest):
            raise WorkerError("INVALID_INPUT_HASH")
        if path.stat().st_size != size or file_hash(path) != digest:
            raise WorkerError("INPUT_INTEGRITY_FAILED")
        self._check_chain(path)
        return path


def file_hash(path: Path):
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for block in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()
