"""R1 synthetic benchmark using production ChildProcess; no server or network.

Run with ../.venv/Scripts/python.exe scripts/benchmark_r1.py --regression.
A new isolated data/report directory is created per invocation; nothing is deleted.
"""
from __future__ import annotations

import argparse
from copy import deepcopy
from datetime import datetime, timezone
import importlib.metadata
import json
import math
import os
from pathlib import Path
import platform
import re
import statistics
import subprocess
import sys
import time
import uuid

import numpy as np
from PIL import Image
import psutil

WORKER = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER))
from studio_worker.config import Limits, Settings
from studio_worker.process import ChildProcess
from studio_worker.recipe import DEFAULTS, PARAMS, validate_recipe
from studio_worker.storage import file_hash

MIB = 1024**2
SAMPLE_SECONDS = .02
SCOPE = ("SYNTHETIC RGB8 JPEG/PNG CPU resource and integrity acceptance only. "
         "No real camera RAW, portrait/retouch quality, Java HTTP, UI latency, AI or GPU acceptance.")


def utc():
    return datetime.now(timezone.utc).isoformat()


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def environment():
    memory = psutil.virtual_memory()
    return {"pythonExecutable": sys.executable, "pythonVersion": sys.version,
            "platform": platform.platform(), "machine": platform.machine(),
            "processor": platform.processor(), "cpuPhysical": psutil.cpu_count(logical=False),
            "cpuLogical": psutil.cpu_count(), "totalRamBytes": memory.total,
            "availableRamAtStartBytes": memory.available,
            "productionDefaultMemoryAtStartMiB": min(2048, int(memory.available * .35 / MIB)),
            "packages": {n: importlib.metadata.version(n) for n in
                         ("Pillow", "numpy", "rawpy", "psutil", "requests", "pytest")},
            "childThreads": {"OMP_NUM_THREADS": "4", "OPENBLAS_NUM_THREADS": "1"},
            "implementationSha256": {p.relative_to(WORKER).as_posix(): file_hash(p)
                                     for p in sorted((WORKER / "studio_worker").glob("*.py"))},
            "benchmarkSha256": file_hash(Path(__file__))}


def recipe_for(photo_id, digest):
    recipe = deepcopy(DEFAULTS)
    recipe["source"] = {"photoId": photo_id, "originalSha256": digest, "orientation": 1}
    recipe["colorNodes"] = [{"id": "r1-color", "kind": "BASIC_COLOR", "version": 1,
                            "enabled": True, "params": {**PARAMS, "exposureEv": .25,
                            "temperatureOffset": .1, "contrast": .1, "saturation": .15}}]
    for index in range(8):
        recipe["localAdjustments"].append({
            "id": f"r1-mask-{index + 1}", "kind": "LOCAL_EXPOSURE", "version": 1,
            "enabled": True, "exposureEv": [.5, -.35, .75, -.5, .25, -.25, 1., -.75][index],
            "mask": {"kind": "RADIAL" if index % 2 == 0 else "LINEAR",
                     "x1": .05 + .025 * index, "y1": .08 + .02 * index,
                     "x2": .85 - .015 * index, "y2": .92 - .02 * index,
                     "feather": .2 + .08 * index, "inverted": index >= 4}})
    recipe["framing"] = {"crop": {"x": .125, "y": .125, "width": .75, "height": .75},
                         "rotateQuarterTurns": 1, "flipX": False, "flipY": False}
    return validate_recipe(recipe, photo_id, digest)


def generate_source(root, name, width, height, fmt, seed):
    """Fixed-seed noise + gradients + checkerboard; explicitly not a photograph."""
    started = time.perf_counter()
    path = root / "originals" / (name + (".jpg" if fmt == "JPEG" else ".png"))
    rng = np.random.Generator(np.random.PCG64(seed))
    image = Image.new("RGB", (width, height))
    x = np.arange(width, dtype=np.uint32)[None, :]
    for top in range(0, height, 128):
        bottom = min(top + 128, height)
        y = np.arange(top, bottom, dtype=np.uint32)[:, None]
        pixels = np.empty((bottom - top, width, 3), dtype=np.uint8)
        for channel in range(3):
            noise = rng.integers(0, 32, (bottom - top, width), dtype=np.uint8)
            pixels[..., channel] = ((x * (channel + 2) + y * (5 - channel)
                                     + ((x // 96 + y // 96) % 2) * 48 + noise) % 224 + 16).astype(np.uint8)
        image.paste(Image.fromarray(pixels), (0, top))
    options = {"quality": 95, "subsampling": 0} if fmt == "JPEG" else {"compress_level": 6}
    image.save(path, format=fmt, **options)
    image.close()
    stat, digest, photo = path.stat(), file_hash(path), str(uuid.uuid4())
    return {"name": path.name, "synthetic": True, "seed": seed, "generator": "rgb-pattern-v1-PCG64",
            "width": width, "height": height, "pixels": width * height, "format": fmt,
            "mode": "RGB", "orientation": 1, "inputColorPolicy": "no ICC; worker assumes sRGB",
            "sha256Before": digest, "sizeBefore": stat.st_size, "mtimeNsBefore": stat.st_mtime_ns,
            "generationWallSeconds": time.perf_counter() - started,
            "photoId": photo, "recipe": recipe_for(photo, digest), "storageKey": path.relative_to(root).as_posix()}


def source_check(root, source):
    path = root / source["storageKey"]
    stat, digest = path.stat(), file_hash(path)
    with Image.open(path) as image:
        dimensions = list(image.size)
        image.verify()
    check = {"sha256": digest, "size": stat.st_size, "mtimeNs": stat.st_mtime_ns, "dimensions": dimensions,
             "unchanged": digest == source["sha256Before"] and stat.st_size == source["sizeBefore"]
             and stat.st_mtime_ns == source["mtimeNsBefore"]
             and dimensions == [source["width"], source["height"]]}
    require(check["unchanged"], "Original source changed: " + source["name"])
    return check


def expected_size(source, role):
    width, height = source["width"], source["height"]
    if role in ("EXPORT", "PREVIEW"):
        width, height = height * 3 // 4, width * 3 // 4
    edge = {"THUMBNAIL": 320, "PROXY": 1600, "PREVIEW": 1600}.get(role)
    if edge and max(width, height) > edge:
        ratio = width / height
        if width >= height:
            width, height = edge, max(1, min((math.floor(edge / ratio), math.ceil(edge / ratio)),
                                           key=lambda h: abs(ratio - edge / max(1, h))))
        else:
            width, height = max(1, min((math.floor(edge * ratio), math.ceil(edge * ratio)),
                                      key=lambda w: abs(ratio - w / edge))), edge
    return [width, height]


def verify_outputs(root, source, record):
    result = record["result"]
    roles = ["THUMBNAIL", "PROXY"] if record["kind"] == "INGEST" else [record["kind"]]
    require([out["role"] for out in result["outputs"]] == roles, "Unexpected output roles")
    verified = []
    for output in result["outputs"]:
        require(output["tempKey"].startswith(record["task"]["outputPrefix"]), "Output escaped attempt")
        path = root / output["tempKey"]
        digest, size = file_hash(path), path.stat().st_size
        with Image.open(path) as image:
            image.load()
            dimensions, fmt, icc = list(image.size), image.format, bool(image.info.get("icc_profile"))
        expected_fmt = record["exportFormat"] if record["kind"] == "EXPORT" else "JPEG"
        require(digest == output["sha256"] and size == output["size"], "Output hash/size mismatch")
        require(dimensions == [output["width"], output["height"]] == expected_size(source, output["role"]),
                "Output dimensions mismatch")
        require(fmt == expected_fmt and icc, "Output format/ICC mismatch")
        verified.append({**output, "actualFormat": fmt, "decodedFully": True, "iccPresent": icc,
                         "hashSizeDimensionsVerified": True})
    if record["kind"] == "INGEST":
        meta = result["metrics"]["metadata"]
        require((meta["width"], meta["height"], meta["isRaw"]) ==
                (source["width"], source["height"], False), "INGEST metadata mismatch")
    return verified


def run_task(root, source, kind, fmt, limits):
    job, attempt = str(uuid.uuid4()), str(uuid.uuid4())
    request = {"pipelineVersion": "dual-v2"} if kind == "INGEST" else {"recipe": source["recipe"]}
    if kind == "PREVIEW":
        request["maxEdge"] = 1600
    if kind == "EXPORT":
        request["options"] = {"format": fmt, "quality": 95}
    task = {"job": {"id": job, "photoId": source["photoId"], "type": kind, "request": request},
            "input": {"storageKey": source["storageKey"], "sha256": source["sha256Before"],
                      "size": source["sizeBefore"], "mime": "image/jpeg" if source["format"] == "JPEG" else "image/png",
                      "displayName": source["name"]}, "outputPrefix": f"tmp/{job}/{attempt}/"}
    # These Settings fields are unused by ChildProcess: no Client/Supervisor/HTTP.
    settings = Settings(root, "http://127.0.0.1:1", "", "r1-local-benchmark", limits)
    parent = psutil.Process()
    record = {"source": source["name"], "kind": kind, "exportFormat": fmt, "task": task,
              "startedAtUtc": utc(), "availableRamBeforeBytes": psutil.virtual_memory().available,
              "parentRssBeforeBytes": parent.memory_info().rss, "parentThreadsBefore": parent.num_threads(),
              "peakTreeRssBytes": 0, "rssSamples": 0, "sampleIntervalTargetSeconds": SAMPLE_SECONDS,
              "maxObservedSampleGapSeconds": 0., "maxConcurrentTreeProcesses": 0,
              "progress": [], "rssSeries": [], "passed": False}
    record["sourceBeforeTask"] = source_check(root, source)
    child, known, errors, sampler_errors = None, {}, [], []
    started = time.perf_counter()
    last_sample = started

    def drain_events():
        for event in child.drain():
            if event.get("event") == "result":
                record["result"] = {"outputs": event["outputs"], "metrics": event["metrics"]}
            elif event.get("event") == "error":
                errors.append(event)
            else:
                record["progress"].append({"elapsedSeconds": time.perf_counter() - started, **event})

    try:
        child = ChildProcess(task, settings, time.monotonic() + limits.max_seconds + 10)
        record["rootPid"] = child.process.pid
        probe = psutil.Process(child.process.pid)
        while True:
            now = time.perf_counter()
            record["maxObservedSampleGapSeconds"] = max(record["maxObservedSampleGapSeconds"], now - last_sample)
            last_sample = now
            rss, count = 0, 0
            try:
                processes = [probe, *probe.children(recursive=True)]
            except psutil.NoSuchProcess:
                processes = []
            for process in processes:
                try:
                    known[(process.pid, process.create_time())] = process
                    rss += process.memory_info().rss
                    count += 1
                except psutil.NoSuchProcess:
                    pass
                except psutil.AccessDenied:
                    sampler_errors.append(f"ACCESS_DENIED:{process.pid}")
            record["peakTreeRssBytes"] = max(record["peakTreeRssBytes"], rss)
            record["maxConcurrentTreeProcesses"] = max(record["maxConcurrentTreeProcesses"], count)
            record["rssSamples"] += 1
            record["rssSeries"].append([round(now - started, 6), rss, count])
            drain_events()
            if child.process.poll() is not None:
                record["wallSeconds"] = time.perf_counter() - started
                child.reader.join(timeout=2)
                drain_events()
                break
            require(time.perf_counter() - started <= limits.max_seconds + 5, "Benchmark outer timeout")
            time.sleep(SAMPLE_SECONDS)
        record.update(returnCode=child.process.returncode, watchdogFailure=child.failure,
                      childErrors=errors, workerReportedPeakRssBytes=child.peak_rss)
        require(child.process.returncode == 0 and not child.failure and not errors and "result" in record,
                "Child task failed")
        require(not sampler_errors and record["peakTreeRssBytes"] > 0, "Incomplete tree RSS sampling")
        record["verifiedOutputs"] = verify_outputs(root, source, record)
        record["sourceAfterTask"] = source_check(root, source)
        record["passed"] = True
    except Exception as error:
        record["error"] = f"{type(error).__name__}: {error}"
    finally:
        if child:
            child.close()
        record.setdefault("wallSeconds", time.perf_counter() - started)
        record["observedProcesses"] = [{"pid": pid, "createTime": created} for pid, created in known]
        record["rssSamplingErrors"] = sorted(set(sampler_errors))
        record["liveProcessesAfterClose"] = [p.pid for p in known.values() if p.is_running()]
        record["parentRssAfterBytes"] = parent.memory_info().rss
        record["parentThreadsAfter"] = parent.num_threads()
        record["availableRamAfterBytes"] = psutil.virtual_memory().available
        if record["liveProcessesAfterClose"]:
            record.update(passed=False, error="Worker processes survived close")
    return record


def summary(report):
    tasks, groups = report["tasks"], {}
    sizes = {s["name"]: f'{s["width"]}x{s["height"]}' for s in report["sources"]}
    for task in tasks:
        label = f'{task["phase"]}/{sizes[task["source"]]}/{task["sourceFormat"]}/{task["kind"]}/{task["exportFormat"] or "-"}'
        groups.setdefault(label, []).append(task)
    return {"sources": len(report["sources"]), "tasks": len(tasks),
            "successfulTasks": sum(t["passed"] for t in tasks),
            "verifiedOutputs": sum(len(t.get("verifiedOutputs", [])) for t in tasks),
            "sumTaskWallSeconds": sum(t["wallSeconds"] for t in tasks),
            "peakTreeRssBytes": max((t["peakTreeRssBytes"] for t in tasks), default=0),
            "allChildrenExited": all(not t["liveProcessesAfterClose"] for t in tasks),
            "groups": {label: {"count": len(items), "medianWallSeconds": statistics.median(t["wallSeconds"] for t in items),
                               "minWallSeconds": min(t["wallSeconds"] for t in items),
                               "maxWallSeconds": max(t["wallSeconds"] for t in items),
                               "peakTreeRssBytes": max(t["peakTreeRssBytes"] for t in items)}
                       for label, items in groups.items()}}


def markdown(report):
    stats = report["summary"]
    lines = ["# R1 worker synthetic resource benchmark", "", f'Status: **{report["status"]}**. {SCOPE}', "",
             f'Run: `{report["runId"]}`; started {report["startedAtUtc"]}.',
             f'Data: `{report["dataDirectory"]}`. Full task requests, progress, source/output hashes, dimensions, RSS time series and environment: `report.json` (rssSeries columns: elapsed seconds, summed RSS bytes, live process count).', "",
             "Wall time includes child startup/imports, source verification, decode/render/encode/fsync and process exit; excludes fixture generation and independent output verification.",
             "RSS is the maximum simultaneously sampled sum for the production child and recursive descendants (20 ms target); shared pages can be counted twice and sub-sample spikes can be missed. The benchmark parent and sampling-memory overhead are excluded; parent before/after RSS is recorded. Child startup/runtime/IPC memory is included. Wall time is measured with sampling active and includes its contention; no observer-overhead correction is applied. Actual gaps are recorded and may exceed 20 ms.",
             "Each task uses a fresh production ChildProcess and Windows ProcessGuard. A fixed 2048 MiB Windows per-process commit cap and 2048 MiB task-tree sampled RSS cap are used (the old baseline had a root-only RSS watchdog). Production startup may derive a lower budget from available RAM. The production watchdog target interval is 50 ms.",
             "INGEST uses the protocol's unedited dual-v2 request. PREVIEW and both EXPORT formats use all eight active local exposure masks, basic color, 75% x 75% crop and clockwise 90-degree rotation. PREVIEW renders full resolution before resizing.", "",
             "| Phase / input / task / export | N | Wall min / median / max (s) | Peak tree RSS (MiB) |",
             "|---|---:|---:|---:|"]
    for label, group in stats["groups"].items():
        lines.append(f'| {label} | {group["count"]} | {group["minWallSeconds"]:.3f} / {group["medianWallSeconds"]:.3f} / {group["maxWallSeconds"]:.3f} | {group["peakTreeRssBytes"] / MIB:.2f} |')
    lines += ["", f'Tasks passed: {stats["successfulTasks"]}/{stats["tasks"]}; verified outputs: {stats["verifiedOutputs"]}; sources: {stats["sources"]}.',
              f'Sum of task wall times: {stats["sumTaskWallSeconds"]:.3f}s. All observed children exited: {stats["allChildrenExited"]}.',
              "", "## 24MP sources and output hashes", "", "| Source / output | Dimensions | SHA256 |", "|---|---|---|"]
    for source in report["sources"]:
        if source["phase"] != "single24mp":
            continue
        lines.append(f'| {source["name"]} | {source["width"]}x{source["height"]} | `{source["sha256Before"]}` |')
        for task in (t for t in report["tasks"] if t["source"] == source["name"]):
            for output in task.get("verifiedOutputs", []):
                lines.append(f'| {task["kind"]} {output["actualFormat"]} {output["role"]} | {output["width"]}x{output["height"]} | `{output["sha256"]}` |')
    lines += ["", "## Resource gates and limitations", "", "```json", json.dumps(report["resourceGates"], indent=2), "```", "",
              "Only this machine and these deterministic RGB8 patterns were measured, one task at a time. This is not a cache-cold throughput distribution or a general 24MP promise. Available RAM and other local workloads can change results. No real RAW or portrait effect-quality conclusion is supported.",
              "Timeout: production job timeout 300 s, benchmark local lease 310 s, outer watchdog 305 s; an early child failure stops the run. Regression subprocess timeout 600 s. Before the first 24MP input, before the second, and before serial20, require all previous tasks passed/exited, measured peak below 80% of the 2 GiB budget, and available RAM >= max((24MP * 32 + 128 MiB)/0.8, 1.5 * measured peak), i.e. at least 1127772160 bytes. The worker also checks memory at each decode. No out-of-memory threshold was deliberately reached by image tasks.",
              "Fixed-seed inputs are same-version reproducible; UUID paths vary. Output byte hashes provide integrity evidence per run, not cross-run determinism (ICC profile timestamps can vary).", ""]
    if "regression" in report:
        lines += ["## Full regression (one invocation)", "", "```json", json.dumps(report["regression"], indent=2), "```", ""]
    if "regressionFailure" in report:
        lines += [f'Regression failure: {report["regressionFailure"]}', ""]
    if "failure" in report:
        lines += [f'Failure: {report["failure"]}', ""]
    return "\n".join(lines)


def persist(report, folder):
    report["summary"] = summary(report)
    (folder / "report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2, allow_nan=False) + "\n", encoding="utf-8")
    (folder / "REPORT.md").write_text(markdown(report), encoding="utf-8")


def gate(report, label, limits):
    peak = max((t["peakTreeRssBytes"] for t in report["tasks"]), default=0)
    available = psutil.virtual_memory().available
    minimum = max(int((24_000_000 * 32 + 128 * MIB) / .8), int(peak * 1.5))
    value = {"label": label, "atUtc": utc(), "availableRamBytes": available,
             "minimumAvailableRamBytes": minimum, "previousPeakTreeRssBytes": peak,
             "maxPeakFractionOfBudget": .8,
             "passed": available >= minimum and peak < limits.memory_bytes * .8
             and all(t["passed"] and not t["liveProcessesAfterClose"] for t in report["tasks"])}
    report["resourceGates"].append(value)
    require(value["passed"], "Resource gate failed: " + label)


def regression(root, folder):
    import xml.etree.ElementTree as ET
    command = [sys.executable, "-m", "pytest", "-q", "--tb=short",
               "--basetemp=" + str(root / "pytest-temp"), "--junitxml=" + str(folder / "pytest.xml")]
    started = time.perf_counter()
    env = {**os.environ, "PYTHONUTF8": "1", "PYTHONDONTWRITEBYTECODE": "1"}
    with (folder / "pytest.log").open("w", encoding="utf-8") as log:
        process = subprocess.run(command, cwd=WORKER, env=env, stdout=log, stderr=subprocess.STDOUT,
                                 timeout=600, creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0)
    totals = {field: 0 for field in ("tests", "failures", "errors", "skipped")}
    for suite in ET.parse(folder / "pytest.xml").getroot().iter("testsuite"):
        for field in totals:
            totals[field] += int(suite.get(field, "0"))
    return {"command": command, "returnCode": process.returncode, "wallSeconds": time.perf_counter() - started,
            **totals, "log": "pytest.log", "junit": "pytest.xml", "invocations": 1}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run-id", default=datetime.now().strftime("%Y%m%d-%H%M%S") + "-" + uuid.uuid4().hex[:8])
    parser.add_argument("--single-only", action="store_true", help="Only the two 24MP fixtures, for focused rechecks")
    parser.add_argument("--regression", action="store_true", help="Run the entire existing pytest suite once")
    args = parser.parse_args()
    require(re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}", args.run_id), "Invalid run ID")
    require(Path(sys.executable).resolve() == (WORKER.parent / ".venv/Scripts/python.exe").resolve(),
            "Use studio-app/.venv/Scripts/python.exe")
    root = WORKER / ".test-data" / ("r1-" + args.run_id)
    folder = WORKER / "verification" / ("r1-" + args.run_id)
    require(not root.exists() and not folder.exists(), "Run ID exists; choose a fresh ID")
    (root / "originals").mkdir(parents=True)
    folder.mkdir(parents=True)
    (root / "SYNTHETIC-INPUTS.md").write_text(SCOPE + "\nGenerated locally; no camera or photographic provenance.\n", encoding="utf-8")
    limits = Limits()
    report = {"schemaVersion": 1, "runId": args.run_id, "startedAtUtc": utc(), "status": "RUNNING",
              "scope": SCOPE, "environment": environment(), "limits": limits.to_dict(),
              "dataDirectory": str(root), "sources": [], "tasks": [], "resourceGates": [],
              "method": {"taskProcess": "studio_worker.process.ChildProcess -> -m studio_worker.child",
                         "serialImageCount": 0 if args.single_only else 20, "smallSize": [640, 480], "mediumSize": [2400, 1600],
                         "sampleIntervalTargetSeconds": SAMPLE_SECONDS, "http": False}}
    started = time.perf_counter()
    print(f"REPORT {folder / 'report.json'}", flush=True)
    try:
        gate(report, "before-first-24mp", limits)
        sources = [("single24mp", "synthetic-24mp-jpeg", 6000, 4000, "JPEG", 20261125),
                   ("single24mp", "synthetic-24mp-png", 6000, 4000, "PNG", 20261125)]
        for index in range(0 if args.single_only else 20):
            width, height = (640, 480) if index % 4 < 2 else (2400, 1600)
            sources.append(("serial20", f"synthetic-serial-{index + 1:02d}", width, height,
                            "JPEG" if index % 2 == 0 else "PNG", 20261200 + index))
        for index, (phase, name, width, height, fmt, seed) in enumerate(sources):
            if index == 1:
                gate(report, "after-first-24mp-before-png", limits)
            if index == 2:
                gate(report, "both-24mp-passed-before-serial20", limits)
            source = generate_source(root, name, width, height, fmt, seed)
            source["phase"] = phase
            report["sources"].append(source)
            for kind, export_fmt in (("INGEST", None), ("PREVIEW", None), ("EXPORT", "PNG"), ("EXPORT", "JPEG")):
                record = run_task(root, source, kind, export_fmt, limits)
                record.update(phase=phase, sourceFormat=fmt)
                report["tasks"].append(record)
                persist(report, folder)
                print(f'{name} {kind} {export_fmt or "-"}: passed={record["passed"]} wall={record["wallSeconds"]:.3f}s treeRSS={record["peakTreeRssBytes"]/MIB:.2f}MiB', flush=True)
                require(record["passed"], record.get("error", "Task failed"))
            source["afterAllSourceTasks"] = source_check(root, source)
        for source in report["sources"]:
            source["afterEntireBenchmark"] = source_check(root, source)
        report["partialFilesRemaining"] = [p.relative_to(root).as_posix() for p in root.rglob("*.part")]
        require(not report["partialFilesRemaining"], "Partial outputs remain")
        report["status"] = "PASSED"
    except Exception as error:
        report.update(status="FAILED", failure=f"{type(error).__name__}: {error}")
    if args.regression:
        print("Running the full existing worker regression once...", flush=True)
        try:
            report["regression"] = regression(root, folder)
            require(report["regression"]["returnCode"] == 0, "Regression failed")
        except Exception as error:
            report.update(status="FAILED", regressionFailure=f"{type(error).__name__}: {error}")
    report.update(finishedAtUtc=utc(), totalWallSeconds=time.perf_counter() - started,
                  availableRamAtEndBytes=psutil.virtual_memory().available)
    persist(report, folder)
    print(json.dumps({"status": report["status"], "report": str(folder / "report.json"),
                      "tasks": len(report["tasks"]), "failure": report.get("failure")}, ensure_ascii=False), flush=True)
    return 0 if report["status"] == "PASSED" else 1


if __name__ == "__main__":
    raise SystemExit(main())
