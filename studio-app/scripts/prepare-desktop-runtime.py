from __future__ import annotations

import hashlib
import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RUNTIME = ROOT / "src-tauri" / "resources" / "runtime"
PY_SOURCE = ROOT / ".runtime" / "python" / "cpython-3.12-windows-x86_64-none"
SITE_SOURCE = ROOT / ".venv" / "Lib" / "site-packages"
JAR = ROOT / "backend" / "target" / "studio-backend-0.1.0.jar"
WORKER = ROOT / "worker"
RESOURCES = ROOT / "src-tauri" / "resources"
JLINK = Path(r"C:\Program Files\Zulu\zulu-17\bin\jlink.exe")

SKIP_NAMES = {
    "Scripts", "include", "libs", "tcl", "__pycache__", "pytest", "_pytest",
    "pluggy", "pygments", "iniconfig", "_virtualenv.pth", "_virtualenv.py",
}
SITE_SKIP = {
    "pytest", "_pytest", "pluggy", "pygments", "iniconfig", "__pycache__",
    "_virtualenv.pth", "_virtualenv.py",
}


def clean_env():
    env = dict(os.environ)
    env.pop("PYTHONHOME", None)
    env.pop("PYTHONPATH", None)
    # Keep the bundled runtime free of .pyc caches: verification imports would
    # otherwise recreate __pycache__ after the copy skip.
    env["PYTHONDONTWRITEBYTECODE"] = "1"
    return env


def log(message: str) -> None:
    print(f"[runtime] {message}", flush=True)


def copy_tree(source: Path, target: Path, skip=None) -> None:
    skip = skip or set()
    target.mkdir(parents=True, exist_ok=True)
    for entry in source.iterdir():
        if entry.name in skip:
            continue
        destination = target / entry.name
        if entry.is_dir():
            copy_tree(entry, destination, skip)
        elif entry.is_file():
            shutil.copy2(entry, destination)


def dir_size(path: Path) -> int:
    return sum(item.stat().st_size for item in path.rglob("*") if item.is_file())


def main() -> int:
    started = time.time()
    for required in (PY_SOURCE, SITE_SOURCE, JAR, WORKER):
        if not required.exists():
            raise SystemExit(f"missing: {required}")

    log("copying portable CPython")
    python_target = RUNTIME / "python"
    if python_target.exists():
        shutil.rmtree(python_target)
    copy_tree(PY_SOURCE, python_target, SKIP_NAMES)

    log("copying worker dependencies")
    site_target = python_target / "Lib" / "site-packages"
    site_target.mkdir(parents=True, exist_ok=True)
    for entry in SITE_SOURCE.iterdir():
        if entry.name in SITE_SKIP:
            continue
        destination = site_target / entry.name
        if entry.is_dir():
            copy_tree(entry, destination, {"__pycache__"})
        elif entry.is_file() and entry.suffix in {".py", ".pyd", ".pth", ".txt", ".json"}:
            shutil.copy2(entry, destination)

    log("copying worker")
    worker_target = RESOURCES / "worker"
    if worker_target.exists():
        shutil.rmtree(worker_target)
    worker_target.mkdir(parents=True)
    copy_tree(WORKER / "studio_worker", worker_target / "studio_worker", {"__pycache__"})
    copy_tree(WORKER / "models", worker_target / "models", {"__pycache__"})
    for name in ("README.md", "INTEGRATION.md", "requirements.txt"):
        source = WORKER / name
        if source.is_file():
            shutil.copy2(source, worker_target / name)

    log("copying backend jar")
    backend_target = RESOURCES / "backend"
    backend_target.mkdir(parents=True, exist_ok=True)
    shutil.copy2(JAR, backend_target / JAR.name)

    log("building trimmed JRE with jlink")
    jre_target = RUNTIME / "jre"
    if jre_target.exists():
        shutil.rmtree(jre_target)
    modules = ",".join([
        "java.base", "java.compiler", "java.desktop", "java.instrument",
        "java.management", "java.naming", "java.net.http", "java.prefs",
        "java.rmi", "java.scripting", "java.security.jgss", "java.security.sasl",
        "java.sql", "java.transaction.xa", "java.xml", "jdk.crypto.ec",
        "jdk.unsupported", "jdk.zipfs", "jdk.management",
    ])
    subprocess.run([
        str(JLINK), "--add-modules", modules, "--strip-debug",
        "--no-header-files", "--no-man-pages", "--compress=2",
        "--output", str(jre_target),
    ], check=True)

    log("verifying bundled Python imports")
    time.sleep(3)
    check = subprocess.run([
        str(python_target / "python.exe"), "-c",
        "import numpy, PIL, rawpy, psutil, requests, cv2, mediapipe; print('python-runtime-ok')",
    ], cwd=ROOT, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=180, env=clean_env())
    if check.returncode != 0:
        print(check.stdout)
        print(check.stderr)
        print(subprocess.run([str(python_target / "python.exe"), "-c", "import sys;print(sys.path)"], capture_output=True, text=True, env=clean_env()).stdout)
        raise SystemExit("bundled Python verification failed")
    log(check.stdout.strip().splitlines()[-1])
    for cache in python_target.rglob("__pycache__"):
        shutil.rmtree(cache, ignore_errors=True)

    log("verifying bundled JRE")
    java_check = subprocess.run([str(jre_target / "bin" / "java.exe"), "-version"], capture_output=True, text=True)
    if java_check.returncode != 0:
        raise SystemExit("bundled JRE verification failed")
    version_line = next(
        (line.strip() for line in (java_check.stderr or java_check.stdout).splitlines() if "version" in line.lower()),
        "unknown",
    )

    manifest = {
        "generatedAt": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        "python": {
            "source": str(PY_SOURCE.relative_to(ROOT)),
            "version": subprocess.run([str(python_target / "python.exe"), "-c", "import sys;print(sys.version.split()[0])"], capture_output=True, text=True).stdout.strip(),
            "bytes": dir_size(python_target),
        },
        "jre": {"version": version_line, "bytes": dir_size(jre_target)},
        "worker": {"bytes": dir_size(worker_target)},
        "backend": {"jar": JAR.name, "sha256": hashlib.sha256(JAR.read_bytes()).hexdigest(), "bytes": JAR.stat().st_size},
    }
    (RUNTIME / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    total = dir_size(RESOURCES)
    log(f"done in {time.time() - started:.1f}s; resources={total / 1024 / 1024:.1f} MB")
    return 0


if __name__ == "__main__":
    sys.exit(main())
