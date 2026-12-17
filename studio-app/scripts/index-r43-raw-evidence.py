"""Append the RAW round without rewriting any original report or artifact."""
from pathlib import Path
from datetime import datetime, timezone
import hashlib, json, sys, uuid
ROOT = Path(__file__).resolve().parents[1]
rel = lambda p: p.relative_to(ROOT).as_posix()
def sha(p):
    assert p.is_file() and not p.is_symlink(), p
    return hashlib.sha256(p.read_bytes()).hexdigest()
def load(p): return json.loads(p.read_text(encoding="utf8"))
def record(p): return {"path": rel(p), "sha256": sha(p)}
live_path = (ROOT / sys.argv[1]).resolve()
assert live_path.is_relative_to(ROOT / ".run")
worker_path = ROOT / ".run/r43-worker-raw-5f7df3dc-46ab-4123-8e95-235abacf8bd0/report.json"
quality_path = ROOT / ".run/r43-raw-detail-e862ad83-5b50-4bee-9180-0de63a5e0486/report.json"
source_path = ROOT / ".run/r43-raw-quality-sources-7d4d45c7-5755-4d7b-8e94-82c500e673e4/manifest.json"
before_path = ROOT / ".run/r43-raw-margin-before-f74eb2b1-f8dd-4bcd-90f3-b46f08085879/report.json"
live, worker, quality, sources = map(load, [live_path, worker_path, quality_path, source_path])
review_path = quality_path.with_name("visual-review.json")
review = load(review_path)
assert live["status"] == worker["status"] == "passed"
assert len(live["checks"]) == 6 and all(c["passed"] for c in live["checks"])
assert not live["pageErrors"] and live["workerSourcesUnchanged"]
assert all(live["protectedUnchanged"].values()) and all(worker["protectedUnchanged"].values())
assert worker["totals"] == {"tests": 2327, "failures": 0, "errors": 0, "skipped": 0}
assert review["status"] == "review-complete-quality-not-accepted" and not review["accepted"]["stageClosure"]
assert len(review["reviewedArtifacts"]) == 12
assert sources["status"] == "downloaded" and len(sources["samples"]) == 2
assert load(before_path)["status"] == "reproduced"
for evidence in [live["workerSources"], worker["sourceHashes"], quality["workerSources"]]:
    for name, expected in evidence.items(): assert sha(ROOT/name) == expected, name
for source in sources["samples"]: assert sha(ROOT/source["localPath"]) == source["sha256"]
index_path = ROOT / "verification/R43-EVIDENCE.json"
previous_bytes = index_path.read_bytes()
index = json.loads(previous_bytes)
assert "rawRound" not in index, "RAW round already indexed; preserve the existing receipt"
assert index["stage2"] == index["stage3"] == "open" and index["stage4"] == "not-started"
# Existing immutable families must match before making any index change.
for family in ["reports", "artifacts", "protected"]:
    for item in index[family]: assert sha(ROOT/item["path"]) == item["sha256"], item["path"]
run = ROOT / ".run" / ("r43-raw-index-" + str(uuid.uuid4()))
run.mkdir(); (run/"before-index.json").write_bytes(previous_bytes)
old_roles = []
for item in index["reports"]:
    if item.get("role") != "final": continue
    old = load(ROOT/item["path"])
    has_worker = "workerSources" in old or any(name.startswith("worker/") for name in old.get("sourceHashes", {}))
    if has_worker:
        item.update(role="retained-previous-worker", rerun=False)
        old_roles.append(record(ROOT/item["path"]))
# Frontend and Java are the existing selected build with unchanged inputs.
build_item = next(x for x in index["reports"] if x.get("role") == "final")
build = load(ROOT/build_item["path"])
assert live["build"]["jarSha256"] == index["currentBuild"]["sha256"] == build["webJar"]["sha256"]
for name, expected in build["frontendInputs"].items(): assert sha(ROOT/name) == expected, name
for name, expected in build["inputs"].items():
    assert sha(ROOT/name) == expected
    actual = name.split("/source/", 1)[1]
    if actual == "backend/pom.original.xml": actual = "backend/pom.xml"
    elif actual == "backend/pom.xml" or actual.startswith("backend/src/main/resources/static/"): continue
    assert sha(ROOT/actual) == expected, actual

def add_report(p, role):
    item = record(p); data = load(p)
    item.update(status=data.get("status", "recorded"), role=role)
    if "checks" in data: item["checks"] = len(data["checks"])
    found = next((x for x in index["reports"] if x["path"] == item["path"]), None)
    if found: assert found["sha256"] == item["sha256"]
    else: index["reports"].append(item)
def add_artifact(p):
    item = record(p)
    old = next((x for x in index["artifacts"] if x["path"] == item["path"]), None)
    if old: assert old["sha256"] == item["sha256"]
    else: index["artifacts"].append(item)
for p, role in [(worker_path,"final"),(live_path,"final"),(quality_path,"computation"),
                (review_path,"quality-not-accepted"),(live_path.with_name("visual-review.json"),"visual-review"),
                (source_path,"licensed-source"),(before_path,"reproduced-baseline")]: add_report(p,role)
for folder in ["r43-worker-raw-f208e3e8-ddf4-42bb-b7e6-e7b44e4b72cb",
               "r43-raw-live-9c21d37b-4bc6-4bec-b2f4-74b547680674",
               "r43-raw-live-3ba405b6-c3bc-4157-b565-e019c440d59e"]:
    d=ROOT/".run"/folder; assert load(d/"report.json")["status"] == "failed"
    add_report(d/"report.json","failed-attempt")
    for p in d.iterdir():
        if p.is_file(): add_artifact(p)
for folder in ["r43-raw-quality-sources-19da1929-23f2-4298-8485-895818369cf2",
               "r43-raw-quality-sources-f5863994-6ea5-468d-9bb6-40b94b8a4387"]:
    d=ROOT/".run"/folder
    add_report(d/"manifest.json","incomplete-source-attempt")
    for p in d.iterdir():
        if p.is_file(): add_artifact(p)
for directory in [quality_path.parent, source_path.parent, before_path.parent]:
    for p in directory.rglob("*"):
        if p.is_file(): add_artifact(p)
for directory in [worker_path.parent, live_path.parent,
                  ROOT/".run/r43-raw-margin-tests-bc6516c6-6a39-4c3e-98fd-597eddb44a9b",
                  ROOT/".run/r43-raw-orientation-tests-884808f3-0919-48ff-951f-a05d797be79d"]:
    for p in directory.iterdir():
        if p.is_file(): add_artifact(p)
add_artifact(live_path.parent/"data/app.db")
add_artifact(run/"before-index.json")
files = ["worker/studio_worker/config.py", "worker/studio_worker/imaging.py", "worker/tests/test_images.py",
         "worker/tests/test_r7_preview.py", "worker/tests/test_r10_pipeline.py", "worker/tests/test_r43_raw_margins.py",
         "scripts/fetch-r43-raw-quality.py", "scripts/verify-r43-raw-detail.py", "scripts/verify-r43-worker-raw.py",
         "scripts/verify-r43-raw-live.mjs", "scripts/index-r43-raw-evidence.py", "contracts/R43-RAW-COMPATIBILITY-QUALITY.md",
         "verification/r43-raw-quality/README.md", "README.md", "verification/README.md", "verification/R43-DELIVERY.md",
         "verification/R43-UI-ACCEPTANCE.md", "contracts/M2-M3-EXIT-AUDIT.md", "contracts/NEXT-M2-M3-QUALITY-CLOSURE.md",
         "../outputs/project-plan/05-验收与实施计划.md", "../outputs/project-plan/07-阶段与交付进度.md"]
existing = {x["path"]:x for x in index["files"]}
# Only current mutable files are refreshed; prior snapshots retain original hashes.
for name in files: existing[name] = {"path":name,"sha256":sha(ROOT/name)}
for name,item in existing.items(): assert sha(ROOT/name) == item["sha256"], name
index["files"] = sorted(existing.values(),key=lambda x:x["path"])
index["retainedWorkerEvidence"] = index["counts"]["worker"]
for value in index["counts"].values():
    if isinstance(value,dict) and "rerun" in value: value["rerun"] = False
index["counts"]["worker"] = {**worker["totals"],"scope":"full-suite","fullSuiteRerun":True,"rerun":True,"report":rel(worker_path)}
index["counts"]["rawLive"] = {"checks":6,"rerun":True,"report":rel(live_path),"buildSha256":live["build"]["jarSha256"],"workerSources":live["workerSources"]}
index["counts"]["rawQuality"] = {"sourceRaws":2,"cameraModels":2,"nativeCrops":5,"reviewedImages":12,
    "report":rel(quality_path),"review":record(review_path),"accepted":review["accepted"],"stageClosure":False}
index["sourceCorrespondence"].update(verifiedAt=datetime.now(timezone.utc).isoformat(),
    workerMatchesFinalBrowserReceipts=True,workerFullSuiteRerun=True,
    previousBrowserReceiptsRetainedWithOriginalWorker=old_roles,
    currentWorkerReport=record(worker_path),currentRawBrowserReport=record(live_path),
    workerTestSourceHashesRecordedAfterRun=False)
index["sourceCorrespondence"]["workerTestHashTiming"]["currentFullSuite"]="recorded-before-run-and-rechecked-after-run"
index["limitations"]=[x for x in index["limitations"] if not x.startswith("No full Worker rerun;")]
index["limitations"] += [
    "Full Worker suite 2327 passed; frontend 1624 and Java 1249 are inherited unchanged-input evidence, not reruns this RAW round",
    "Existing culling/shared-UI/launcher receipts retain prior Worker hashes; current Worker verified by full suite and six real RAW browser groups only",
    "Two CC0 camera RAWs and controlled recompression do not close high-ISO/portrait/compression quality; review explicitly not accepted",
    "Actual RAW effective EXACT is checked in isolated read-only job metrics; public preview label follows requested FAST",
    "RAW output evidence is sRGB 8-bit with ICC; no 16-bit export, wide-gamut or monitor calibration claim"]
index["date"]="2026-12-01"
index["rawRound"]={"previousIndex":record(run/"before-index.json"),"preservedOldReportsAndArtifacts":True,
    "frontendRerun":False,"javaRerun":False,"desktopStarted":False,"concurrency":1}
for family in ["reports","artifacts"]: index[family].sort(key=lambda x:x["path"])
index_path.write_text(json.dumps(index,ensure_ascii=False,indent=2)+"\n",encoding="utf8")
receipt={"status":"indexed-awaiting-independent-audit","indexSha256":sha(index_path),
         "previousIndex":record(run/"before-index.json"),"counts":{k:len(index[k]) for k in ["reports","artifacts","files","protected"]}}
(run/"report.json").write_text(json.dumps(receipt,ensure_ascii=False,indent=2)+"\n",encoding="utf8")
print(json.dumps({"receipt":rel(run/"report.json"),**receipt},ensure_ascii=False))
