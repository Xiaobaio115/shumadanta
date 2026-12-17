"""Run a real packaged Java + Python-worker smoke test in an isolated data directory.
Requires the project .venv dependencies and a built target/studio-backend-0.1.0.jar.
Never attaches to or stops an existing server. Reports no authentication credentials.
"""
from __future__ import annotations
import copy
import hashlib
import http.client
import io
import json
import os
from pathlib import Path
import secrets
import shutil
import socket
import subprocess
import sys
import time
import uuid

import numpy as np
import requests
from PIL import Image

BACKEND = Path(__file__).resolve().parents[1]
APP = BACKEND.parent
ROOT = BACKEND / "target" / ("http-smoke-" + uuid.uuid4().hex[:8])
API = "http://127.0.0.1:8080"
SESSION = requests.Session()
SESSION.trust_env = False
nonce = ""
report = {"checks": [], "jobs": [], "artifacts": [], "rawCameraAcceptance": "UNVERIFIED"}
processes = []
logs = []


def check(condition, label):
    if not condition:
        raise AssertionError(label)
    report["checks"].append(label)


def request(method, route, *, expected=200, **kwargs):
    headers = kwargs.pop("headers", {})
    if method != "GET":
        headers["X-Studio-Nonce"] = nonce
    response = SESSION.request(method, API + "/api/v1" + route, headers=headers, timeout=15, **kwargs)
    if response.status_code != expected:
        raise AssertionError(f"{method} {route}: {response.status_code} {response.text[:500]}")
    return response.json()["data"]


def start(command, cwd, name, env):
    log = (ROOT / (name + ".log")).open("wb")
    logs.append(log)
    process = subprocess.Popen(command, cwd=cwd, env=env, stdin=subprocess.DEVNULL,
                               stdout=log, stderr=subprocess.STDOUT,
                               creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0)
    processes.append(process)
    return process


def stop(process):
    if process.poll() is None:
        process.terminate()
        try:
            process.wait(timeout=10)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait(timeout=5)


def wait_backend(process):
    deadline = time.monotonic() + 45
    while time.monotonic() < deadline:
        if process.poll() is not None:
            raise AssertionError("Java failed to start; inspect isolated backend log")
        try:
            return request("GET", "/system/bootstrap")["nonce"]
        except requests.ConnectionError:
            time.sleep(.3)
    raise AssertionError("Java startup timeout")


def wait_job(job_id, state="SUCCEEDED"):
    deadline = time.monotonic() + 90
    while time.monotonic() < deadline:
        job = request("GET", "/jobs/" + job_id)
        if job["state"] in {"SUCCEEDED", "FAILED", "CANCELLED"}:
            check(job["state"] == state, f"job {job_id} {job['type']} -> {state}: {job.get('errorCode')}")
            report["jobs"].append({"id": job_id, "type": job["type"], "state": job["state"]})
            return job
        time.sleep(.25)
    raise AssertionError("Job timeout: " + job_id)


def artifact_image(artifact):
    response = SESSION.get(API + artifact["url"], timeout=15)
    check(response.status_code == 200, "artifact HTTP content " + artifact["id"])
    check(hashlib.sha256(response.content).hexdigest() == artifact["sha256"], "artifact SHA256 " + artifact["id"])
    check(len(response.content) == artifact["size"], "artifact byte size " + artifact["id"])
    image = Image.open(io.BytesIO(response.content))
    image.load()
    check(list(image.size) == [artifact["width"], artifact["height"]], "artifact actual dimensions " + artifact["id"])
    check(bool(image.info.get("icc_profile")), "artifact embedded ICC " + artifact["id"])
    (ROOT / "downloads").mkdir(exist_ok=True)
    suffix = ".png" if artifact["mime"] == "image/png" else ".jpg"
    (ROOT / "downloads" / (artifact["id"] + suffix)).write_bytes(response.content)
    report["artifacts"].append({**artifact, "verified": True})
    return image


def exposure_one_expected(source):
    pixels = np.asarray(source.convert("RGBA"))
    rgb = pixels[:, :, :3].astype(np.float64) / 255
    linear = np.where(rgb <= .04045, rgb / 12.92, ((rgb + .055) / 1.055) ** 2.4)
    linear = np.clip(linear * 2, 0, 1)
    srgb = np.where(linear <= .0031308, linear * 12.92, 1.055 * linear ** (1 / 2.4) - .055)
    pixels = np.concatenate((np.rint(srgb * 255).astype(np.uint8), pixels[:, :, 3:]), axis=2)
    return Image.fromarray(pixels).crop((24, 16, 72, 48)).transpose(Image.Transpose.ROTATE_270).transpose(Image.Transpose.FLIP_LEFT_RIGHT)


def main():
    global nonce
    jar = BACKEND / "target" / "studio-backend-0.1.0.jar"
    if not jar.is_file():
        raise SystemExit("Build the backend JAR first")
    with socket.socket() as probe:
        try:
            probe.bind(("127.0.0.1", 8080))
        except OSError:
            raise SystemExit("Port 8080 is occupied; existing service left untouched")
    ROOT.mkdir(parents=True)
    data = ROOT / "data"
    data.mkdir()
    env = os.environ.copy()
    env.update(STUDIO_DATA_DIR=str(data), STUDIO_WORKER_TOKEN=secrets.token_urlsafe(32), STUDIO_API_URL=API,
               PYTHONUTF8="1", PYTHONDONTWRITEBYTECODE="1")
    java = shutil.which("java")
    if not java:
        raise SystemExit("Java 17 is required")
    java_process = start([java, "-jar", str(jar)], BACKEND, "backend", env)
    nonce = wait_backend(java_process)
    health = request("GET", "/system/health")
    check(health["workerConfigured"] and not health["workerOnline"], "startup has configured but offline worker")
    denied = SESSION.post(API + "/internal/v1/jobs/claim", json={"workerId": "no-token"}, timeout=10)
    check(denied.status_code == 401, "real HTTP internal route rejects missing token")
    ambiguous = SESSION.post(API + "/internal;foo/v1/jobs/claim", json={"workerId": "no-token"}, timeout=10)
    check(ambiguous.status_code == 400 and ambiguous.json()["error"]["code"] == "INVALID_PATH", "real HTTP rejects path-parameter authentication bypass")
    raw_http = http.client.HTTPConnection("127.0.0.1", 8080, timeout=10)
    try:
        raw_http.request("POST", "/%69nternal/v1/jobs/claim", body='{}', headers={"Content-Type": "application/json"})
        raw_response = raw_http.getresponse()
        check(raw_response.status == 400 and json.loads(raw_response.read())["error"]["code"] == "INVALID_PATH", "real HTTP rejects encoded route authentication bypass")
    finally:
        raw_http.close()
    duplicate = SESSION.post(API + "/api/v1/projects", data='{"name":"a","name":"b"}',
                             headers={"Content-Type": "application/json", "X-Studio-Nonce": nonce}, timeout=10)
    check(duplicate.status_code == 400, "real HTTP rejects duplicate JSON object keys")
    project = request("POST", "/projects", json={"name": "真实 Java-Python 验收"}, expected=201)
    pid = project["id"]
    grid = np.zeros((64, 96, 4), dtype=np.uint8)
    grid[:, :, 0] = np.arange(96)[None, :] * 2
    grid[:, :, 1] = np.arange(64)[:, None] * 3
    grid[:, :, 2] = 70
    grid[:, :, 3] = np.where(np.arange(96)[None, :] < 48, 128, 255)
    synthetic = Image.fromarray(grid)
    buf = io.BytesIO(); synthetic.save(buf, "PNG")
    jpeg = io.BytesIO()
    with Image.open(APP / "assets" / "samples" / "coffee.png") as im:
        im.convert("RGB").save(jpeg, "JPEG", quality=96)
    samples = [("alpha.png", buf.getvalue(), "image/png"),
               ("astronaut.png", (APP / "assets" / "samples" / "astronaut.png").read_bytes(), "image/png"),
               ("coffee.jpg", jpeg.getvalue(), "image/jpeg")]
    files = [("files", (name, content, mime)) for name, content, mime in samples]
    imported = request("POST", f"/projects/{pid}/imports", files=files,
                       headers={"Idempotency-Key": "samples"}, expected=202)
    replay = request("POST", f"/projects/{pid}/imports", files=files,
                     headers={"Idempotency-Key": "samples"}, expected=202)
    check(replay == imported, "multipart idempotency returns original import")
    cancelled = request("POST", "/jobs/" + imported["ingestJobIds"][0] + "/cancel")
    check(cancelled["state"] == "CANCELLED", "queued cancel is terminal before worker claim")
    retry = request("POST", "/jobs/" + cancelled["id"] + "/retry", expected=202)
    imported["ingestJobIds"][0] = retry["id"]
    worker = start([sys.executable, "-m", "studio_worker"], APP / "worker", "worker", env)
    for job_id in imported["ingestJobIds"]:
        job = wait_job(job_id)
        for artifact in job["artifacts"]:
            artifact_image(artifact)
    photos = [request("GET", "/photos/" + p) for p in imported["photoIds"]]
    check(all(p["importState"] == "READY" for p in photos), "three real images are READY")
    photo = photos[0]
    original_revision = photo["currentRevisionId"]
    recipe = copy.deepcopy(photo["currentRevision"]["recipe"])
    recipe["colorNodes"][0]["params"]["exposureEv"] = 1
    recipe["framing"] = {"crop": {"x": .25, "y": .25, "width": .5, "height": .5},
                         "rotateQuarterTurns": 1, "flipX": True, "flipY": False}
    draft = request("POST", "/photos/" + photo["id"] + "/draft-previews", expected=202,
                    headers={"If-Match": str(photo["version"])},
                    json={"basisRevisionId": original_revision, "recipe": recipe, "draftHash": "smoke-draft", "maxEdge": 1600})
    preview = artifact_image(wait_job(draft["jobId"])["artifacts"][0])
    expected = exposure_one_expected(synthetic)
    check(preview.size == (32, 48), "draft crop/clockwise rotation output is 32x48")
    check(np.max(np.abs(np.asarray(preview.convert("RGBA"), dtype=int) - np.asarray(expected, dtype=int))) <= 1,
          "draft pixels match independent linear +1EV, crop, rotate and flip calculation")
    check(len(request("GET", "/photos/" + photo["id"] + "/revisions")["items"]) == 1, "draft creates no formal revision")
    saved = request("POST", "/photos/" + photo["id"] + "/revisions", expected=201,
                    headers={"If-Match": str(photo["version"])},
                    json={"parentId": original_revision, "recipe": recipe, "label": "+1EV 构图"})
    photo = saved["photo"]
    saved_revision = saved["revision"]["id"]
    items = [{"photoId": p["id"], "revisionId": saved_revision if i == 0 else p["currentRevisionId"]} for i, p in enumerate(photos)]
    batches = []
    for fmt in ("PNG", "JPEG"):
        batches.append(request("POST", "/export-batches", expected=202, headers={"Idempotency-Key": fmt},
                               json={"projectId": pid, "items": items, "options": {"format": fmt, "quality": 95}}))
    photo = request("PUT", "/photos/" + photo["id"] + "/current-revision", headers={"If-Match": str(photo["version"])},
                    json={"revisionId": original_revision})["photo"]
    branch_recipe = copy.deepcopy(recipe); branch_recipe["colorNodes"][0]["params"]["exposureEv"] = -1
    branched = request("POST", "/photos/" + photo["id"] + "/revisions", expected=201,
                       headers={"If-Match": str(photo["version"])},
                       json={"parentId": original_revision, "recipe": branch_recipe, "label": "分支 -1EV"})
    history = request("GET", "/photos/" + photo["id"] + "/revisions")["items"]
    check(len(history) == 3 and history[1]["parentId"] == history[2]["parentId"] == original_revision, "undo and new edit preserve both immutable branches")
    downloaded = []
    for batch in batches:
        for item in batch["items"]:
            job = wait_job(item["jobId"])
            output = artifact_image(job["artifacts"][0])
            downloaded.append(job["artifacts"][0])
            if item["photoId"] == photo["id"]:
                check(job["revisionId"] == saved_revision and output.size == expected.size, "export remains fixed to original requested revision")
                if batch["options"]["format"] == "PNG":
                    check(np.max(np.abs(np.asarray(output.convert("RGBA"), dtype=int) - np.asarray(expected, dtype=int))) <= 1,
                          "PNG export matches expected pixels and alpha despite later history change")
                else:
                    check(output.mode == "RGB", "JPEG export is RGB")
                    white = Image.new("RGB", expected.size, "white"); white.paste(expected, mask=expected.getchannel("A"))
                    error = np.mean(np.abs(np.asarray(output, dtype=float) - np.asarray(white, dtype=float)))
                    check(error < 4, "JPEG uses explicit white alpha background with bounded compression error")
            else:
                original = photos[imported["photoIds"].index(item["photoId"])]["metadata"]
                check(output.size == (original["width"], original["height"]), "uncropped export retains full source resolution")
    organization = request("PATCH", "/photos/" + photo["id"] + "/organization", headers={"If-Match": "0"}, json={"favorite": True, "rating": 5})
    check(organization["version"] == 1 and request("GET", "/photos/" + photo["id"])["version"] == branched["photo"]["version"], "organization has independent optimistic version")
    bad = request("POST", f"/projects/{pid}/imports", files={"files": ("broken.png", b"not a real image", "image/png")},
                  headers={"Idempotency-Key": "bad-image"}, expected=202)
    wait_job(bad["ingestJobIds"][0], "FAILED")
    check(request("GET", "/photos/" + bad["photoIds"][0])["importState"] == "FAILED", "invalid image cannot become READY")
    stop(worker); stop(java_process)
    java_process = start([java, "-jar", str(jar)], BACKEND, "backend-restart", env)
    old_nonce = nonce; nonce = wait_backend(java_process)
    check(old_nonce != nonce, "session nonce rotates after restart")
    check(len(request("GET", "/photos/" + photo["id"] + "/revisions")["items"]) == 3, "history survives actual Java restart")
    artifact_image(downloaded[0])
    for index, (name, content, mime) in enumerate(samples):
        row = request("GET", "/photos/" + imported["photoIds"][index])
        check(row["currentRevision"]["recipe"]["source"]["originalSha256"] == hashlib.sha256(content).hexdigest(), "source hash unchanged " + name)
    report["status"] = "PASS"
    report["dataDirectory"] = str(data)
    report["backendJar"] = str(jar)
    (ROOT / "report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({"status": "PASS", "checks": len(report["checks"]), "jobs": len(report["jobs"]),
                      "artifactChecks": len(report["artifacts"]), "report": str(ROOT / "report.json")}, ensure_ascii=False))


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        if ROOT.exists():
            report.update(status="FAIL", error=str(error))
            (ROOT / "report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
        raise
    finally:
        for process in reversed(processes):
            stop(process)
        for log in logs:
            log.close()
