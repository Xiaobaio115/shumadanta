"""Small R2 CPU measurement; no HTTP, database, rendering, models or heavy stress."""
from datetime import datetime, timezone
import itertools
import json
from pathlib import Path
import platform
import shutil
import sys
import time
import uuid

import numpy as np
from PIL import Image, ImageEnhance, ImageFilter, __version__ as pillow_version

WORKER = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER))
from studio_worker.config import Limits, Settings
from studio_worker.process import ChildProcess
from studio_worker.rendering import execute_task
from studio_worker.storage import file_hash


def run():
    samples = WORKER.parent / "assets" / "samples"
    run_id = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ") + "-" + uuid.uuid4().hex[:6]
    report_dir = WORKER / "verification" / ("r2-analysis-" + run_id)
    root = WORKER / ".test-data" / ("r2-samples-" + run_id)
    originals = root / "originals"
    originals.mkdir(parents=True)
    report_dir.mkdir(parents=True)
    shared_before = {name: (file_hash(samples/name), (samples/name).stat().st_mtime_ns)
                     for name in ("astronaut.png", "coffee.png")}
    with Image.open(samples / "astronaut.png") as source:
        portrait = source.convert("RGB")
        portrait.save(originals / "portrait.png", compress_level=1)
        portrait.save(originals / "portrait-copy.png", compress_level=9)
        portrait.filter(ImageFilter.GaussianBlur(3)).save(originals / "portrait-soft.png")
        ImageEnhance.Brightness(portrait).enhance(.18).save(originals / "portrait-dark.png")
    with Image.open(samples / "coffee.png") as source:
        source.convert("RGB").save(originals / "coffee.png")
    with Image.new("RGB", (512, 512), (128, 128, 128)) as flat:
        flat.save(originals / "blank.png")
    shutil.copyfile(samples / "README.md", report_dir / "SOURCE-ATTRIBUTION.md")
    report = {"executedAtUtc": datetime.now(timezone.utc).isoformat(), "algorithmVersion": "cpu-cull-v1",
              "scope": "6 small public samples/synthetic variants; CPU analysis only; no Java/grouping/studio/AI acceptance",
              "environment": {"python": platform.python_version(), "platform": platform.platform(),
                              "pillow": pillow_version, "numpy": np.__version__},
              "timing": {"directWallMs": "in-process monotonic wall, includes two input hashes/decode/full pixel hash/statistics",
                         "directCpuMs": "process_time delta, warm imported process; excludes fixture generation; OS clock resolution applies",
                         "childWallMs": "production ChildProcess start to exit, includes Python imports, process guard and IPC",
                         "analysisMs": "production metric, excludes child startup/imports; includes input verification/decode/descriptors",
                         "childPeakRssBytes": "production watchdog, sampled entire process tree every 50ms; not an exact allocation peak"},
              "samples": [], "pairs": []}
    config = Settings(root, "http://127.0.0.1:1", "unused-no-http", "offline-analysis", Limits())
    files_before = sorted(root.rglob("*"))
    names = ("portrait.png", "portrait-copy.png", "portrait-soft.png", "portrait-dark.png", "coffee.png", "blank.png")
    for name in names:
        path = originals / name
        before = (file_hash(path), path.stat().st_size, path.stat().st_mtime_ns)
        job_id, attempt_id, photo_id = (str(uuid.uuid4()) for _ in range(3))
        task = {"job": {"id": job_id, "type": "ANALYZE", "photoId": photo_id, "revisionId": None,
                        "request": {"analysisVersion": "cpu-cull-v1"}},
                "input": {"storageKey": "originals/"+name, "sha256": before[0], "size": before[1],
                          "mime": "image/png", "displayName": name},
                "outputPrefix": f"tmp/{job_id}/{attempt_id}/"}
        wall, cpu = time.perf_counter_ns(), time.process_time_ns()
        direct = execute_task(task, root, config.limits)
        direct_cpu = (time.process_time_ns()-cpu)/1e6
        direct_wall = (time.perf_counter_ns()-wall)/1e6
        wall = time.perf_counter_ns()
        child = ChildProcess(task, config, time.monotonic()+20)
        try:
            child.process.wait(timeout=15)
            child.reader.join(timeout=1)
            child_wall = (time.perf_counter_ns()-wall)/1e6
            events = child.drain()
            assert child.process.returncode == 0 and child.failure is None
            assert not any(e["event"] == "error" for e in events)
            results = [e for e in events if e["event"] == "result"]
            assert len(results) == 1
            result = results[0]
            assert result["outputs"] == direct["outputs"] == []
            assert result["metrics"]["analysis"] == direct["metrics"]["analysis"]
            record = {"name": name, "directWallMs": round(direct_wall, 3), "directCpuMs": round(direct_cpu, 3),
                      "childWallMs": round(child_wall, 3), "analysisMs": result["metrics"]["analysisMs"],
                      "childPeakRssBytes": child.peak_rss, "childExited": True,
                      "analysis": result["metrics"]["analysis"]}
        finally:
            child.close()
        assert before == (file_hash(path), path.stat().st_size, path.stat().st_mtime_ns)
        record["sourceUnchanged"] = True
        report["samples"].append(record)
    records = {s["name"]: s["analysis"] for s in report["samples"]}
    assert records["portrait.png"]["sourceSha256"] != records["portrait-copy.png"]["sourceSha256"]
    assert records["portrait.png"]["sourcePixelHash"] == records["portrait-copy.png"]["sourcePixelHash"]
    assert records["portrait.png"]["sharpness"] > records["portrait-soft.png"]["sharpness"]
    assert records["portrait.png"]["score"] > records["portrait-soft.png"]["score"]
    assert "LOW_SHARPNESS" in records["portrait-soft.png"]["flags"]
    assert "DARK" in records["portrait-dark.png"]["flags"]
    assert "LOW_DETAIL" in records["blank.png"]["flags"]
    for (name_a, a), (name_b, b) in itertools.combinations(records.items(), 2):
        ra, rb = a["width"]/a["height"], b["width"]/b["height"]
        ratio_difference = abs(ra-rb)/max(ra, rb)
        hamming = (int(a["dHash"], 16)^int(b["dHash"], 16)).bit_count()
        hist_l1 = sum(abs(x-y) for x, y in zip(a["histogram"], b["histogram"]))
        enough_detail = min(a["lumaStd"], b["lumaStd"]) >= .02
        report["pairs"].append({"a": name_a, "b": name_b, "ratioRelativeDifference": ratio_difference,
                                "dHashHamming": hamming, "histogramL1": hist_l1,
                                "bothHaveDetail": enough_detail,
                                "pairPassesSimilarThresholds": ratio_difference <= .05 and hamming <= 8 and hist_l1 <= .25 and enough_detail,
                                "exact": (a["sourcePixelHash"], a["width"], a["height"]) == (b["sourcePixelHash"], b["width"], b["height"])})
    assert files_before == sorted(root.rglob("*"))
    assert shared_before == {name: (file_hash(samples/name), (samples/name).stat().st_mtime_ns) for name in shared_before}
    report.update(allPassed=True, totalTasks=12, sourceFilesUnchanged=True, noOutputFilesCreated=True,
                  sharedSamplesUnchanged=True, allChildProcessesExited=True)
    target = report_dir / "report.json"
    target.write_text(json.dumps(report, ensure_ascii=False, allow_nan=False, indent=2)+"\n", encoding="utf-8")
    print(json.dumps({"report": str(target), "samples": len(report["samples"]), "totalTasks": 12, "passed": True}, ensure_ascii=False))
    for sample in report["samples"]:
        a = sample["analysis"]
        print(json.dumps({"sample": sample["name"], "size": [a["width"], a["height"]],
                          "sampleSize": [a["sampleWidth"], a["sampleHeight"]],
                          "wallMs": sample["directWallMs"], "cpuMs": sample["directCpuMs"],
                          "analysisMs": sample["analysisMs"], "childWallMs": sample["childWallMs"],
                          "peakMiB": round(sample["childPeakRssBytes"]/1024**2, 2),
                          "sharpness": round(a["sharpness"], 6), "score": round(a["score"], 6), "flags": a["flags"]}))


if __name__ == "__main__":
    run()
