"""Repeatable CPU smoke run using the project's attributed public PNG samples."""
from copy import deepcopy
from datetime import datetime, timezone
import json
from pathlib import Path
import shutil
import sys
import uuid

import numpy as np
from PIL import Image

WORKER = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER))
from studio_worker.config import Limits
from studio_worker.recipe import DEFAULTS, PARAMS
from studio_worker.rendering import execute_task
from studio_worker.storage import file_hash


def run():
    samples = WORKER.parent / "assets" / "samples"
    root = WORKER / ".test-data" / ("sample-smoke-" + uuid.uuid4().hex[:8])
    (root / "originals").mkdir(parents=True)
    shutil.copyfile(samples / "README.md", root / "SOURCE-ATTRIBUTION.md")
    report = {"executedAtUtc": datetime.now(timezone.utc).isoformat(),
              "scope": "CPU pipeline only; no Java API, real camera RAW or AI acceptance", "samples": []}
    for name in ("astronaut.png", "coffee.png", "chelsea.png"):
        original = samples / name
        digest = file_hash(original)
        local = root / "originals" / name
        shutil.copyfile(original, local)
        photo_id = str(uuid.uuid4())
        spec = {"storageKey": "originals/"+name, "sha256": digest, "size": local.stat().st_size,
                "mime": "image/png", "displayName": name}
        recipe = deepcopy(DEFAULTS)
        recipe["source"] = {"photoId": photo_id, "originalSha256": digest, "orientation": 1}
        recipe["colorNodes"] = [{"id": "color-1", "kind": "BASIC_COLOR", "version": 1, "enabled": True,
                                 "params": {**PARAMS, "exposureEv": 1}}]
        sample = {"name": name, "sourceSha256": digest, "tasks": []}
        with Image.open(local) as source:
            source_pixels = np.asarray(source.convert("RGB")).copy()
        for kind, fmt in (("INGEST", None), ("PREVIEW", None), ("EXPORT", "PNG"), ("EXPORT", "JPEG")):
            job_id, attempt_id = str(uuid.uuid4()), str(uuid.uuid4())
            if kind == "INGEST": request = {"pipelineVersion": "dual-v2"}
            elif kind == "PREVIEW": request = {"recipe": recipe, "maxEdge": 1600}
            else: request = {"recipe": recipe, "options": {"format": fmt, "quality": 95}}
            task = {"job": {"id": job_id, "photoId": photo_id, "type": kind, "request": request},
                    "input": spec, "outputPrefix": f"tmp/{job_id}/{attempt_id}/"}
            result = execute_task(task, root, Limits())
            for artifact in result["outputs"]:
                path = root / artifact["tempKey"]
                assert path.stat().st_size == artifact["size"] and file_hash(path) == artifact["sha256"]
                with Image.open(path) as rendered:
                    assert rendered.size == (artifact["width"], artifact["height"])
                    assert rendered.info.get("icc_profile")
                    if artifact["role"] == "THUMBNAIL": assert max(rendered.size) <= 320
                    else: assert rendered.size == (source_pixels.shape[1], source_pixels.shape[0])
                    if fmt == "PNG":
                        pixels = np.asarray(rendered)
                        assert not np.array_equal(pixels, source_pixels)
                        assert pixels.mean() > source_pixels.mean()
            sample["tasks"].append({"kind": kind, "format": fmt, **result})
        assert file_hash(original) == digest and file_hash(local) == digest
        report["samples"].append(sample)
    report_path = root / "report.json"
    report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2)+"\n", encoding="utf-8")
    print(json.dumps({"report": str(report_path), "samples": len(report["samples"]),
                      "tasks": sum(len(s["tasks"]) for s in report["samples"]), "passed": True}, ensure_ascii=False))


if __name__ == "__main__":
    run()
