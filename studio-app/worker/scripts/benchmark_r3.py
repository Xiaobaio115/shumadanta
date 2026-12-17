"""Offline bounded R3 benchmark; synthetic inputs/output remain under worker/verification/r3.

Uses production ChildProcess/ProcessGuard/watchdog with an instrumented child
entry calling the unchanged execute_task, to measure process CPU time inside the
task. No server, database, model, network, user original, or main-agent oracle.
"""
from __future__ import annotations

import argparse
from copy import deepcopy
from datetime import datetime, timezone
import gc
import hashlib
import importlib.metadata
import json
import math
from pathlib import Path
import platform
import sys
import time
import uuid

import numpy as np
from PIL import Image
import psutil

WORKER = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER))
from studio_worker.config import Limits, Settings
from studio_worker.errors import WorkerError
from studio_worker.process import ChildProcess
from studio_worker.recipe import DEFAULTS, PARAMS, validate_recipe
from studio_worker.rendering import execute_task
from studio_worker.storage import file_hash


def emit(event):
    print(json.dumps(event, allow_nan=False), flush=True)


def child_main():
    payload = json.loads(sys.stdin.buffer.readline(1024*1024+1))
    last = 0.
    def progress(stage, value):
        nonlocal last
        now = time.monotonic()
        if now-last >= .25:
            emit({"event": "progress", "stage": stage, "progress": value})
            last = now
    wall, cpu = time.perf_counter(), time.process_time()
    try:
        result = execute_task(payload["task"], Path(payload["dataDir"]), Limits(**payload["limits"]), progress)
        memory = psutil.Process().memory_info()
        emit({"event": "result", **result, "benchmark": {
            "taskWallSeconds": time.perf_counter()-wall,
            "taskCpuSeconds": time.process_time()-cpu,
            "childLifetimeCpuSeconds": time.process_time(),
            "childOsPeakRssBytes": getattr(memory, "peak_wset", None),
            "childRssAtResultBytes": memory.rss}})
    except WorkerError as error:
        emit({"event": "error", "errorCode": error.code})
    except MemoryError:
        emit({"event": "error", "errorCode": "MEMORY_BUDGET_EXCEEDED"})


class MeasuredChild(ChildProcess):
    def command(self):
        return [sys.executable, str(Path(__file__).resolve()), "--child"]


def sample_recipe(photo_id, digest, mode):
    def points(n, offset=0.):
        return [[.05+.9*i/(n-1), .5+.24*math.sin(i/(n-1)*math.pi*3)+offset] for i in range(n)]
    def stroke(points, mode="ADD", radius=.12, hardness=.35, opacity=.8):
        return dict(mode=mode, radius=radius, hardness=hardness, opacity=opacity, points=points)
    def layer(id, strokes, inverted=False, **p):
        return dict(id=id, kind="LOCAL_COLOR", version=1, enabled=True, params={**PARAMS, **p},
                    mask=dict(kind="BRUSH", version=1, inverted=inverted, strokes=strokes))
    recipe = deepcopy(DEFAULTS)
    recipe["source"] = dict(photoId=photo_id, originalSha256=digest, orientation=1)
    recipe["localAdjustments"] = [
        layer("foreground", [stroke(points(32)), stroke(points(24, .03), "ERASE", .045, .2, .7),
                              stroke([[.8, .25]], radius=.14, hardness=1, opacity=.5)],
              exposureEv=.45, temperatureOffset=.2, tint=-.1, contrast=.15,
              highlights=-.3, shadows=.25, saturation=.2),
        layer("secondary", [stroke(points(16, -.1), radius=.065),
                             stroke(points(16, .08), "ERASE", .04)], inverted=True,
              exposureEv=-.15, temperatureOffset=-.1, tint=.08, contrast=-.1,
              highlights=-.12, shadows=.1, saturation=-.15),
    ]
    recipe["background"] = dict(mode=mode, foregroundMaskId="foreground", backgroundBlobId=None)
    if mode == "SOLID":
        recipe["background"]["color"] = "#336699"
    return validate_recipe(recipe, photo_id, digest)


def make_source(root, width, height, name):
    (root/"originals").mkdir(exist_ok=True)
    image = np.empty((height, width, 4), np.uint8)
    x = np.arange(width, dtype=np.uint32)[None, :]
    y = np.arange(height, dtype=np.uint32)[:, None]
    image[..., 0] = (x*255//max(1, width-1))
    image[..., 1] = (y*255//max(1, height-1))
    image[..., 2] = ((x//19+y//17)%128+64)
    image[..., 3] = ((x//23+y//29)%192+64)
    path = root/"originals"/(name+".png")
    Image.fromarray(image).save(path)
    del image, x, y
    gc.collect()
    return {"storageKey": "originals/"+path.name, "sha256": file_hash(path),
            "size": path.stat().st_size, "mime": "image/png", "displayName": name}


def run_case(root, source, width, height, mode, fmt, limits):
    task_id, photo_id, attempt = str(uuid.uuid4()), str(uuid.uuid4()), str(uuid.uuid4())
    recipe = sample_recipe(photo_id, source["sha256"], mode)
    task = {"job": {"id": task_id, "photoId": photo_id, "type": "EXPORT",
            "request": {"recipe": recipe, "options": {"format": fmt, "quality": 95}}},
            "input": source, "outputPrefix": f"tmp/{task_id}/{attempt}/"}
    record = {"name": f"{width}x{height}-{mode}-{fmt}", "width": width, "height": height,
              "pixels": width*height, "recipe": recipe, "task": task,
              "strokeCount": sum(len(n["mask"]["strokes"]) for n in recipe["localAdjustments"]),
              "pointCount": sum(len(s["points"]) for n in recipe["localAdjustments"] for s in n["mask"]["strokes"]),
              "availableRamBeforeBytes": psutil.virtual_memory().available,
              "peakTreeRssBytes": 0, "rssSeries": [], "sampleIntervalSeconds": .02,
              "maxSampleGapSeconds": 0, "errors": [], "passed": False}
    settings = Settings(root, "http://127.0.0.1:1", "", "r3-offline-benchmark", limits)
    child = None
    started = time.perf_counter()
    last_sample = started
    def collect():
        for event in child.drain():
            if event.get("event") == "result":
                record["result"] = event
            elif event.get("event") == "error":
                record["errors"].append(event)
    try:
        child = MeasuredChild(task, settings, time.monotonic()+limits.max_seconds+5)
        probe = psutil.Process(child.process.pid)
        while True:
            now = time.perf_counter()
            record["maxSampleGapSeconds"] = max(record["maxSampleGapSeconds"], now-last_sample)
            last_sample = now
            rss = 0
            try:
                processes = [probe, *probe.children(recursive=True)]
            except psutil.NoSuchProcess:
                processes = []
            for process in processes:
                try:
                    rss += process.memory_info().rss
                except psutil.NoSuchProcess:
                    pass
            record["rssSeries"].append([round(now-started, 6), rss])
            record["peakTreeRssBytes"] = max(record["peakTreeRssBytes"], rss)
            collect()
            if child.process.poll() is not None:
                child.reader.join(timeout=2)
                collect()
                break
            if now-started > limits.max_seconds+5:
                raise RuntimeError("Outer benchmark deadline")
            time.sleep(.02)
        record.update(returnCode=child.process.returncode, watchdogFailure=child.failure,
                      workerReportedPeakTreeRssBytes=child.peak_rss,
                      processWallSeconds=time.perf_counter()-started)
        assert child.process.returncode == 0 and not child.failure and not record["errors"] and "result" in record
        artifact = record["result"]["outputs"][0]
        path = root/artifact["tempKey"]
        assert path.stat().st_size == artifact["size"] and file_hash(path) == artifact["sha256"]
        with Image.open(path) as image:
            image.load()
            assert image.size == (width, height) and image.format == fmt
            assert image.mode == ("RGBA" if mode == "TRANSPARENT" and fmt == "PNG" else "RGB")
            record["artifact"] = {**artifact, "mode": image.mode, "extrema": image.getextrema(),
                                  "iccPresent": bool(image.info.get("icc_profile")),
                                  "exifOrientationAbsent": 274 not in image.getexif()}
        record["sourceUnchanged"] = file_hash(root/source["storageKey"]) == source["sha256"]
        assert record["sourceUnchanged"]
        record["passed"] = True
    except Exception as error:
        record["failure"] = f"{type(error).__name__}: {error}"
    finally:
        if child:
            child.close()
        record["totalBenchmarkCaseWallSeconds"] = time.perf_counter()-started
    return record


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--child", action="store_true")
    parser.add_argument("--small-only", action="store_true")
    args = parser.parse_args()
    if args.child:
        return child_main()
    root = WORKER/"verification/r3"/("benchmark-"+datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")+"-"+uuid.uuid4().hex[:6])
    root.mkdir(parents=True)
    limits = Limits(memory_bytes=1024*1024**2, max_seconds=60)
    report = {"startedUtc": datetime.now(timezone.utc).isoformat(), "root": str(root),
              "limits": limits.to_dict(), "synthetic": True, "samplesPerCase": 1,
              "method": "Sequential MeasuredChild extends production ChildProcess/ProcessGuard; execute_task unchanged. Task CPU uses time.process_time; task wall uses perf_counter; RSS tree samples target 20ms plus Windows OS child peak working set. Imports/startup excluded from task CPU/wall, included in process wall and lifetime CPU. No network.",
              "limitations": "Two local-color layers, five strokes/89 points, not worst-case 8192-point full-frame recipes. Full-resolution synthetic 24MP exports, not camera RAW/real portrait quality or percentile/SLA measurements. No upscale or proxy substitution.",
              "python": sys.version, "platform": platform.platform(), "processor": platform.processor(),
              "cpuLogical": psutil.cpu_count(), "totalRamBytes": psutil.virtual_memory().total,
              "dependencies": {name: importlib.metadata.version(name) for name in ("numpy", "Pillow", "psutil")},
              "runtimeSha256": {p.relative_to(WORKER).as_posix(): file_hash(p) for p in sorted((WORKER/"studio_worker").glob("*.py"))},
              "cases": []}
    sizes = [(640, 480, "small")] if args.small_only else [(640, 480, "small"), (6000, 4000, "24mp")]
    for width, height, name in sizes:
        # Includes preflight before allocating synthetic input; refuse insufficient RAM.
        limits.check_dimensions(width, height)
        source = make_source(root, width, height, name)
        for mode, fmt in [("TRANSPARENT", "PNG"), ("SOLID", "JPEG")]:
            record = run_case(root, source, width, height, mode, fmt, limits)
            report["cases"].append(record)
            (root/"benchmark.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf8")
            print(json.dumps({"name": record["name"], "passed": record["passed"],
                              "measurement": record.get("result", {}).get("benchmark"),
                              "peakTreeRssMiB": record["peakTreeRssBytes"]/1024**2,
                              "failure": record.get("failure")}), flush=True)
            if not record["passed"]:
                raise SystemExit(1)
    report["completedUtc"] = datetime.now(timezone.utc).isoformat()
    report["passed"] = all(r["passed"] for r in report["cases"])
    (root/"benchmark.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf8")
    print(str(root/"benchmark.json"), flush=True)


if __name__ == "__main__":
    main()
