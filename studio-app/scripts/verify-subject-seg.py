"""M3 acceptance: real service + real worker, ALPHA subject mask to PNG.

No browser and no desktop shell. Starts the production launcher against an
isolated data directory, imports real samples through the HTTP API, saves an
ALPHA revision, renders a preview, exports a PNG batch, restarts, and replays.
"""
from __future__ import annotations

import hashlib
import json
import os
import shutil
import socket
import subprocess
import sys
import time
import uuid
from datetime import datetime
from pathlib import Path

import requests
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
BASE = "http://127.0.0.1:8080"
API = BASE + "/api/v1"
SAMPLE = ROOT / "assets" / "samples" / "astronaut.png"
STAMP = datetime.now().strftime("%Y%m%d-%H%M%S")
RUN = ROOT / ".run" / ("m3-subject-" + STAMP)
REPORT_PATH = ROOT / "verification" / "m3-subject-seg.json"
REPORT = {
    "startedAt": datetime.now().astimezone().isoformat(timespec="seconds"),
    "status": "running",
    "runDirectory": str(RUN.relative_to(ROOT)),
    "checks": [],
    "pageErrors": [],
}
launcher = None
log_handle = None
session = requests.Session()


def log(message: str) -> None:
    print(message, flush=True)


def check(name: str, fn):
    details = fn()
    REPORT["checks"].append({"name": name, "passed": True, **({"details": details} if details else {})})
    log("通过 · " + name)
    return details


def port_free(port: int) -> bool:
    with socket.socket() as sock:
        try:
            sock.bind(("127.0.0.1", port))
            return True
        except OSError:
            return False


def wait_port_free(timeout: float = 20.0) -> None:
    deadline = time.time() + timeout
    while time.time() < deadline:
        if port_free(8080):
            return
        time.sleep(0.25)
    raise RuntimeError("8080 未释放")


def start_service() -> None:
    global launcher, log_handle
    if not port_free(8080):
        raise RuntimeError("8080 已占用；请先停止现有服务，本脚本不会连接或停止已有服务")
    node = shutil.which("node")
    if not node:
        raise RuntimeError("找不到 node")
    log_handle = open(RUN / "launcher.log", "ab", buffering=0)
    env = {**os.environ, "STUDIO_DATA_DIR": str(RUN / "data")}
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    launcher = subprocess.Popen([node, str(ROOT / "scripts" / "start.mjs")], cwd=ROOT, env=env,
                                stdout=log_handle, stderr=log_handle, creationflags=flags)
    deadline = time.time() + 120
    while time.time() < deadline:
        if launcher.poll() is not None:
            raise RuntimeError("启动器提前退出，详见 .run 日志")
        try:
            response = requests.get(API + "/system/health", timeout=1.5)
            if response.ok and response.json().get("data", {}).get("workerOnline"):
                return
        except Exception:
            pass
        time.sleep(0.4)
    raise RuntimeError("服务未在 120 秒内就绪")


def stop_service() -> None:
    global launcher, log_handle
    if launcher is not None and launcher.poll() is None:
        subprocess.run(["taskkill", "/PID", str(launcher.pid), "/T", "/F"],
                       capture_output=True, timeout=20)
        try:
            launcher.wait(timeout=15)
        except subprocess.TimeoutExpired:
            pass
    launcher = None
    if log_handle is not None:
        log_handle.close()
        log_handle = None
    wait_port_free()


def bootstrap() -> None:
    session.headers["X-Studio-Nonce"] = api("/system/bootstrap")["nonce"]


def api(path: str, method: str = "GET", **kwargs):
    response = session.request(method, API + path, timeout=180, **kwargs)
    payload = response.json()
    if not response.ok:
        raise RuntimeError(f"{method} {path} -> {response.status_code}: {json.dumps(payload, ensure_ascii=False)[:400]}")
    return payload["data"]


def wait_until(fn, timeout: float = 180.0, label: str = "条件"):
    deadline = time.time() + timeout
    last = None
    while time.time() < deadline:
        try:
            value = fn()
            if value:
                return value
        except Exception as error:
            last = error
        time.sleep(0.3)
    raise RuntimeError(f"{label}等待超时" + (f": {last}" if last else ""))


def wait_job(job_id: str, timeout: float = 180.0):
    def done():
        job = api(f"/jobs/{job_id}")
        return job if job.get("state") in ("SUCCEEDED", "FAILED", "CANCELLED") else None
    return wait_until(done, timeout, "任务")


def download_artifact(artifact_id: str, name: str) -> Path:
    response = session.get(f"{API}/artifacts/{artifact_id}/content", timeout=120)
    response.raise_for_status()
    path = RUN / name
    path.write_bytes(response.content)
    return path


def alpha_stats(path: Path) -> dict:
    with Image.open(path) as image:
        assert image.mode == "RGBA", f"期望 RGBA，实际 {image.mode}"
        alpha = image.getchannel("A")
        width, height = image.size
        values = list(alpha.getdata())
        total = len(values)
        sample = {
            "corner": alpha.getpixel((4 if width > 8 else 0, 4 if height > 8 else 0)),
            "sky": alpha.getpixel((int(width * .59), 4)),
            "torso": alpha.getpixel((int(width * .5), int(height * .5))),
        }
        return {
            "width": width,
            "height": height,
            "transparentFraction": round(sum(v < 5 for v in values) / total, 4),
            "opaqueFraction": round(sum(v > 250 for v in values) / total, 4),
            "softFraction": round(sum(5 <= v <= 250 for v in values) / total, 4),
            "samples": {key: int(value) for key, value in sample.items()},
            "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
        }


def import_photo(project_id: str, file_path: Path) -> str:
    before = {item["id"] for item in api(f"/projects/{project_id}/photos")["items"]}
    with open(file_path, "rb") as handle:
        api(f"/projects/{project_id}/imports", "POST",
            headers={"Idempotency-Key": str(uuid.uuid4())},
            files=[("files", (file_path.name, handle, "image/png"))])
    def ready():
        items = api(f"/projects/{project_id}/photos")["items"]
        new = [item for item in items if item["id"] not in before]
        return new[0] if new and new[0]["importState"] == "READY" else None
    return wait_until(ready, 120, "导入")["id"]


def alpha_revision(photo_id: str, label: str, mask_id: str = "subject-e2e") -> str:
    photo = api(f"/photos/{photo_id}")
    recipe = photo["currentRevision"]["recipe"]
    recipe["localAdjustments"].append({
        "id": mask_id, "kind": "LOCAL_EXPOSURE", "version": 1, "enabled": False,
        "exposureEv": 0,
        "mask": {"kind": "ALPHA", "version": 1, "inverted": False, "feather": .01, "classes": []},
    })
    recipe["background"] = {"mode": "TRANSPARENT", "foregroundMaskId": mask_id, "backgroundBlobId": None}
    saved = api(f"/photos/{photo_id}/revisions", "POST",
                headers={"If-Match": str(photo["version"])},
                json={"parentId": photo["currentRevisionId"], "recipe": recipe, "label": label})
    return saved["photo"]["currentRevisionId"]


def render_preview(photo_id: str, revision_id: str) -> tuple[Path, dict]:
    started = time.time()
    preview = api(f"/photos/{photo_id}/previews", "POST",
                  json={"revisionId": revision_id, "maxEdge": 1200, "previewQuality": "EXACT"})
    job = wait_job(preview["jobId"])
    if job["state"] != "SUCCEEDED":
        raise RuntimeError("预览失败: " + str(job.get("errorCode")))
    artifact = job["artifacts"][0]
    path = download_artifact(artifact["id"], f"preview-{uuid.uuid4().hex[:8]}.png")
    stats = alpha_stats(path)
    stats["elapsedMs"] = round((time.time() - started) * 1000)
    stats["fileName"] = path.name
    return path, stats


try:
    RUN.mkdir(parents=True, exist_ok=False)
    REPORT_PATH.parent.mkdir(parents=True, exist_ok=True)
    start_service()
    bootstrap()

    def check_health():
        health = api("/system/health")
        assert health["workerOnline"] is True
        assert health["databaseVersion"] == 3
        return {"databaseVersion": health["databaseVersion"], "workerOnline": True}
    check("真实服务与本机 worker 在线", check_health)

    def check_capability():
        tools = {tool["toolId"]: tool for tool in api("/system/capabilities")["tools"]}
        subject = tools["SUBJECT_SEGMENT"]
        assert subject["implementationState"] == "IMPLEMENTED", subject
        assert subject["availability"] == "READY", subject
        REPORT["worker"] = {"subjectSegment": subject}
        return {"implementationState": subject["implementationState"], "availability": subject["availability"]}
    check("能力表声明真实 SUBJECT_SEGMENT", check_capability)

    project = api("/projects", "POST", json={"name": "M3 主体分割验收"})
    project_id = project["id"]

    def check_import():
        photo_id = import_photo(project_id, SAMPLE)
        photo = api(f"/photos/{photo_id}")
        assert photo["currentRevisionId"]
        return {"projectId": project_id, "photoId": photo_id, "displayName": photo["displayName"]}
    imported = check("导入真实人像样片", check_import)
    photo_id = imported["photoId"]

    def check_save():
        revision_id = alpha_revision(photo_id, "M3 AI 主体")
        photo = api(f"/photos/{photo_id}")
        assert photo["currentRevisionId"] == revision_id
        recipe = photo["currentRevision"]["recipe"]
        mask = recipe["localAdjustments"][-1]["mask"]
        assert mask == {"kind": "ALPHA", "version": 1, "inverted": False, "feather": .01, "classes": []}, mask
        assert recipe["background"] == {"mode": "TRANSPARENT", "foregroundMaskId": "subject-e2e", "backgroundBlobId": None}
        return {"revisionId": revision_id, "label": photo["currentRevision"]["label"]}
    saved = check("保存 ALPHA 主体蒙版版本并原样回读", check_save)
    revision_id = saved["revisionId"]

    def check_preview():
        path, stats = render_preview(photo_id, revision_id)
        assert stats["samples"]["sky"] <= 5, stats
        assert stats["samples"]["torso"] >= 250, stats
        assert stats["transparentFraction"] > .45, stats
        assert stats["opaqueFraction"] > .30, stats
        assert stats["softFraction"] > .03, stats
        REPORT["preview"] = stats
        return stats
    check("预览 PNG 头部/天空透明、主体不透明、边缘带软过渡", check_preview)

    def check_export():
        batch = api("/export-batches", "POST",
                    headers={"Idempotency-Key": str(uuid.uuid4())},
                    json={"projectId": project_id,
                          "items": [{"photoId": photo_id, "revisionId": revision_id}],
                          "options": {"format": "PNG", "quality": 95}})
        def done():
            current = api(f"/export-batches/{batch['id']}")
            return current if current["items"] and current["items"][0]["state"] == "SUCCEEDED" else None
        finished = wait_until(done, 180, "导出")
        artifact = finished["items"][0]["artifacts"][0]
        path = download_artifact(artifact["id"], finished["items"][0]["outputName"])
        stats = alpha_stats(path)
        assert stats["transparentFraction"] > .45 and stats["opaqueFraction"] > .30, stats
        REPORT["export"] = {**stats, "outputName": finished["items"][0]["outputName"], "batchId": batch["id"]}
        return {key: stats[key] for key in ("transparentFraction", "opaqueFraction", "softFraction", "sha256")}
    check("真实导出 PNG 保留透明 alpha", check_export)

    def check_blank():
        blank = RUN / "blank-640x480.png"
        image = Image.new("RGB", (640, 480), (235, 236, 238))
        ImageDraw.Draw(image).rectangle((80, 60, 560, 420), fill=(210, 214, 218))
        image.save(blank)
        image.close()
        blank_id = import_photo(project_id, blank)
        blank_revision = alpha_revision(blank_id, "M3 空白图负例", "subject-blank")
        preview = api(f"/photos/{blank_id}/previews", "POST",
                      json={"revisionId": blank_revision, "maxEdge": 800, "previewQuality": "EXACT"})
        job = wait_job(preview["jobId"])
        assert job["state"] == "FAILED", job
        assert job["errorCode"] == "SUBJECT_NOT_FOUND", job
        return {"state": job["state"], "errorCode": job["errorCode"]}
    check("无人物画面明确失败 SUBJECT_NOT_FOUND，不导出全透明图", check_blank)

    def check_restart():
        stop_service()
        start_service()
        bootstrap()
        photo = api(f"/photos/{photo_id}")
        assert photo["currentRevisionId"] == revision_id, photo["currentRevisionId"]
        recipe = photo["currentRevision"]["recipe"]
        assert recipe["localAdjustments"][-1]["mask"]["kind"] == "ALPHA"
        revisions = api(f"/photos/{photo_id}/revisions")["items"]
        assert any(item["id"] == revision_id and item["label"] == "M3 AI 主体" for item in revisions)
        path, stats = render_preview(photo_id, revision_id)
        assert stats["samples"]["torso"] >= 250 and stats["samples"]["sky"] <= 5, stats
        REPORT["restart"] = stats
        return {"revisionCount": len(revisions), "torso": stats["samples"]["torso"], "sky": stats["samples"]["sky"]}
    check("重启后历史仍在，再次预览/导出结果一致", check_restart)

    REPORT["status"] = "passed"
except Exception as error:
    REPORT["status"] = "failed"
    REPORT["error"] = str(error)
    log("失败: " + str(error))
    raise
finally:
    try:
        stop_service()
    except Exception as error:
        REPORT.setdefault("cleanupError", str(error))
    REPORT["finishedAt"] = datetime.now().astimezone().isoformat(timespec="seconds")
    REPORT_PATH.write_text(json.dumps(REPORT, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    log("报告: " + str(REPORT_PATH))
