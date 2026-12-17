"""Finite R7 EXACT/FAST preview comparison using production process protection.

Reuses R6 synthetic source/recipe and instrumented execute_task entry. All data
remain in worker/verification/r7; no server, default data, GPU, model or network.
"""
from __future__ import annotations
import argparse
from copy import deepcopy
from datetime import datetime, timezone
import importlib.metadata
import json
from pathlib import Path
import platform
import sys
import time
import uuid

from PIL import Image
import psutil

WORKER = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER))
from studio_worker.config import Limits, Settings
from studio_worker.process import ChildProcess
from studio_worker.storage import file_hash
from benchmark_r6 import child_main, make_source, sample_recipe


class MeasuredChild(ChildProcess):
    def command(self):
        return [sys.executable, str(Path(__file__).resolve()), "--child"]


def run_case(root, source, recipe, width, height, fmt, quality, limits, edge):
    task_id, attempt = str(uuid.uuid4()), str(uuid.uuid4())
    photo_id = recipe["source"]["photoId"]
    task = {"job": {"id": task_id, "photoId": photo_id, "type": "PREVIEW",
            "request": {"recipe": deepcopy(recipe), "maxEdge": edge, "previewQuality": quality}},
            "input": source, "outputPrefix": f"tmp/{task_id}/{attempt}/"}
    record = {"startedUtc": datetime.now(timezone.utc).isoformat(), "samples": 1, "name": f"{width}x{height}-global-detail-{fmt}-{quality}", "width": width, "height": height,
              "pixels": width*height, "recipe": recipe, "task": task,
              "requestedQuality": quality, "maxEdge": edge,
              "availableRamBeforeBytes": psutil.virtual_memory().available,
              "peakTreeRssBytes": 0, "rssSeries": [], "sampleIntervalSeconds": .02,
              "maxSampleGapSeconds": 0, "errors": [], "passed": False}
    settings = Settings(root, "http://127.0.0.1:1", "", "r7-offline-benchmark", limits)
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
        record["guard"] = {"class": type(child.guard).__name__,
                           "windowsJobAttached": bool(child.guard.handle),
                           "memoryBytes": child.memory_bytes, "timeoutSeconds": limits.max_seconds}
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
            expected = Image.new("L", (width, height))
            expected.thumbnail((edge, edge), Image.Resampling.LANCZOS)
            assert image.size == expected.size and image.format == fmt
            metrics = record["result"]["metrics"]
            assert metrics["requestedPreviewQuality"] == metrics["effectivePreviewQuality"] == quality
            assert (metrics["sourceWidth"], metrics["sourceHeight"]) == (width, height)
            assert (metrics["workingWidth"], metrics["workingHeight"]) == ((width, height) if quality == "EXACT" else expected.size)
            assert image.mode == ("RGBA" if fmt == "PNG" else "RGB")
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
    root = WORKER/"verification/r7"/("benchmark-"+datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")+"-"+uuid.uuid4().hex[:6])
    root.mkdir(parents=True)
    limits = Limits(memory_bytes=1024**3, max_seconds=300)
    report = {
        "startedUtc": datetime.now(timezone.utc).isoformat(), "root": str(root),
        "limits": limits.to_dict(), "synthetic": True, "samplesPerCase": 1,
        "method": "Sequential MeasuredChild extends production ChildProcess, ProcessGuard and watchdog; unchanged execute_task. Same source hash, photoId, recipe and maxEdge per EXACT/FAST pair. Denoise .5 + clarity .6. Task wall/CPU exclude imports/startup and include decode/render/encode/hash. Process wall includes startup. Target 20ms process-tree RSS sampling; separate Windows OS peak working set reported by child.",
        "limitations": "Finite single run per format/quality; synthetic JPEG RGB and PNG RGBA inputs with real decoding/rendering/encoding. No repeated trials, p95/SLA, worst-case, camera RAW, natural portrait quality or AI upscaling claim. Full source decode and its safety checks still run in FAST. Sampled RSS may miss brief peaks; shared pages may be counted twice; parent benchmark memory excluded. Order EXACT then FAST can benefit from OS file cache. Machine background load not isolated.",
        "concurrency": "Full worker pytest finished before benchmark. Child cases run serially. Human reports main production build and 444 Java tests completed and no other high-load checks planned during comparison; no machine-wide isolation verified.",
        "benchmarkScriptSha256": file_hash(Path(__file__)),
        "r6HelperScriptSha256": file_hash(Path(__file__).with_name("benchmark_r6.py")),
        "python": sys.version, "platform": platform.platform(), "processor": platform.processor(),
        "cpuLogical": psutil.cpu_count(), "totalRamBytes": psutil.virtual_memory().total,
        "dependencies": {name: importlib.metadata.version(name) for name in ("numpy", "Pillow", "psutil", "rawpy")},
        "runtimeSha256": {p.relative_to(WORKER).as_posix(): file_hash(p) for p in sorted((WORKER/"studio_worker").glob("*.py"))},
        "cases": []}
    def save():
        (root/"benchmark.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf8")
    (root/"benchmark-script.py.txt").write_bytes(Path(__file__).read_bytes())
    (root/"r6-helper-script.py.txt").write_bytes(Path(__file__).with_name("benchmark_r6.py").read_bytes())
    save()
    width, height, name, edge = (640, 480, "small", 160) if args.small_only else (6000, 4000, "24mp", 1600)
    limits.check_dimensions(width, height)
    for fmt in ("JPEG", "PNG"):
        source = make_source(root, width, height, name, fmt)
        recipe = sample_recipe(str(uuid.uuid4()), source["sha256"], "global-detail")
        for quality in ("EXACT", "FAST"):
            record = run_case(root, source, recipe, width, height, fmt, quality, limits, edge)
            report["cases"].append(record)
            save()
            print(json.dumps({"name": record["name"], "passed": record["passed"],
                "measurement": record.get("result", {}).get("benchmark"),
                "metrics": record.get("result", {}).get("metrics"),
                "peakTreeRssMiB": record["peakTreeRssBytes"]/1024**2, "failure": record.get("failure")}), flush=True)
            if not record["passed"]:
                report.update(passed=False, completedUtc=datetime.now(timezone.utc).isoformat())
                save()
                raise SystemExit(1)
    report.update(passed=True, completedUtc=datetime.now(timezone.utc).isoformat())
    save()
    print(str(root/"benchmark.json"), flush=True)


if __name__ == "__main__":
    main()
