"""Offline release audit: does not start servers, desktop apps, or browsers."""
from pathlib import Path
from datetime import datetime, timezone
import hashlib
import json
import re
import zipfile

app = Path(__file__).resolve().parents[1]
project = app.parent
sha = lambda content: hashlib.sha256(content).hexdigest()
read = lambda relative: json.loads((app / relative).read_text(encoding="utf-8"))
report = {"release": "R20", "checkedAt": datetime.now(timezone.utc).isoformat(), "status": "running", "checks": []}

def check(kind, **details):
    report["checks"].append({"kind": kind, **details, "passed": True})

package = read("verification/r20-package.json")
archive = Path(package["archive"])
assert archive.stat().st_size == package["bytes"] and sha(archive.read_bytes()) == package["sha256"]
with zipfile.ZipFile(archive) as z:
    assert z.testzip() is None
    prefix = archive.stem + "/"
    manifest = json.loads(z.read(prefix + "release-manifest.json"))
    assert manifest == package["manifest"] and len(z.namelist()) == len(manifest["files"]) + 1
    for entry in manifest["files"]:
        stored = z.read(prefix + entry["path"])
        assert stored == (project / entry["path"]).read_bytes(), entry["path"]
        assert sha(stored) == entry["sha256"], entry["path"]
check("bundleMatchesSource", files=len(manifest["files"]), sha256=package["sha256"])

with zipfile.ZipFile(app / "backend/target/studio-backend-0.1.0.jar") as z:
    assets = []
    for file in sorted((app / "frontend/dist").rglob("*")):
        if file.is_file():
            relative = file.relative_to(app / "frontend/dist").as_posix()
            assert z.read("BOOT-INF/classes/static/" + relative) == file.read_bytes(), relative
            assets.append(relative)
check("builtFrontendMatchesJar", files=assets)

expected = [("r11-release-e2e.json", 162), ("r12-lasso-e2e.json", 6), ("r13-beauty-e2e.json", 7),
            ("r15-object-selection-e2e.json", 10), ("m3-easy-background.json", 6), ("m3-subject-classes.json", 5),
            ("r16-beauty-quality.json", 12), ("r17-lip-makeup-e2e.json", 8), ("r18-hair-makeup-e2e.json", 8), ("r19-alpha-refine-e2e.json", 11), ("r20-brow-makeup-e2e.json", 10)]
suites = []
previous_finish = None
for name, count in expected:
    file = app / "verification" / name
    suite = json.loads(file.read_text(encoding="utf-8"))
    assert suite["status"] == "passed" and len(suite["checks"]) == count, name
    assert suite["startedAt"] <= suite["finishedAt"], name
    assert previous_finish is None or previous_finish <= suite["startedAt"], (name, "not a sequential fresh run")
    previous_finish = suite["finishedAt"]
    assert all(item["passed"] for item in suite["checks"]), name
    for field in ("pageErrors", "failedResponses", "unexpectedHttpErrors"):
        assert not suite.get(field), (name, field)
    hashes = suite.get("runtimeFileHashes", {})
    for relative, digest in hashes.items():
        assert sha((app / relative).read_bytes()) == digest, (name, relative)
    if hashes:
        assert suite["runtimeFilesUnchanged"], name
    suites.append({"report": name, "checks": count, "sha256": sha(file.read_bytes()),
                   "runtimeHashCount": len(hashes), "expectedCacheMisses": len(suite.get("expectedCacheMisses", [])),
                   "passed": True})
check("webAcceptance", total=sum(suite["checks"] for suite in suites), suites=suites)

source = app / "verification/r16-beauty-quality.json"
audit = read("verification/r16-beauty-sample-audit.json")
assert audit["sourceReportSha256"] == sha(source.read_bytes()) and audit["status"] == "passed"
assert len(audit["checks"]) == 12 and all(item["passed"] for item in audit["checks"])
check("savedCheekSampleAudit", count=12)

frontend = read("verification/r20-frontend-tests.json")
assert frontend["success"] and frontend["numTotalTests"] == frontend["numPassedTests"] == 710
assert frontend["numFailedTests"] == frontend["numPendingTests"] == 0
check("frontendFullRegression", tests=710, files=len(frontend["testResults"]))

import xml.etree.ElementTree as ET
worker_suites = ET.parse(app / "verification/worker-suite-r19-final.xml").getroot().findall("testsuite")
assert worker_suites and all(all(int(suite.get(field, 0)) == 0 for field in ("errors", "failures", "skipped")) for suite in worker_suites)
worker_count = sum(int(suite.get("tests", 0)) for suite in worker_suites)
assert worker_count == 1939
with zipfile.ZipFile(app / "verification/r19-evidence-before-r20.zip") as z:
    old_worker=read("verification/r20-brow-makeup-e2e.json")["runtimeFileHashes"]
    previous=json.loads(z.read("verification/r19-alpha-refine-e2e.json"))["runtimeFileHashes"]
    old_worker={k:v for k,v in old_worker.items() if k.startswith("worker/")}
    previous={k:v for k,v in previous.items() if k.startswith("worker/")}
    assert old_worker and old_worker==previous, "Worker runtime changed: R19 evidence cannot be reused"
check("workerUnitEvidenceCarriedForward", tests=worker_count, source="worker-suite-r19-final.xml", byteIdenticalRuntimeFiles=len(old_worker), rerunThisRelease=False)
recovery = read("verification/r18-hair-makeup-e2e.json")["checks"][7]["details"]
assert {sample["sample"] for sample in recovery["samples"]} == {"no-hair", "small-hair", "blank"}
assert all(sample["recoveryOnDisable"] and sample["zeroAmountPixelsIdentical"] for sample in recovery["samples"])
check("hairFailureRecovery", samples=3)


refine = read("verification/r19-alpha-refine-e2e.json")
pixels = refine["checks"][5]["details"]
assert pixels["changedAlphaPixels"] > 0 and all(pixels[k] for k in ("outsideUnchanged","rgbUnchanged","previewExportEqual"))
check("alphaRefinePixelsAndLifecycle", **pixels)
brows=read("verification/r20-brow-makeup-e2e.json")
assert refine["finishedAt"] <= brows["startedAt"]
for name,index in [("pixel-metrics.json",6),("smile-metrics.json",8)]:
    metrics=read("verification/r20-brow-makeup/"+name)
    assert metrics==brows["checks"][index]["details"]
    assert metrics["status"]=="passed" and metrics["changedBrowPixels"]>0
    assert metrics["outsideMaxDelta"]==metrics["eyesCoreMaxDelta"]==metrics["lipsCoreMaxDelta"]==0
    assert metrics["alphaUnchanged"] and metrics["eyesCorePixels"]>0 and metrics["lipsCorePixels"]>0
pixels=brows["checks"][6]["details"]
assert pixels["previewMatchesJpegEncodedExport"] and pixels["previewEncoding"]=="JPEG quality=95 subsampling=0" and pixels["zeroRestoresOriginal"]
check("browPixelsAndLifecycle", samples=2, previewEncoding=pixels["previewEncoding"], zeroRestoresOriginal=True)
java_suites = [ET.parse(file).getroot() for file in (app / "backend/target/surefire-reports").glob("TEST-*.xml")]
assert java_suites and all(all(int(suite.get(field, 0)) == 0 for field in ("errors", "failures", "skipped")) for suite in java_suites)
assert sum(int(suite.get("tests", 0)) for suite in java_suites) == 1096
check("javaFullRegression", tests=1096)

documents = [project / "交付使用说明.md", project / "AI摄影后期桌面软件项目方案.md", app / "README.md",
             app / "verification/README.md", app / "verification/R20-DELIVERY.md", app / "verification/R20-QUALITY.md",
             app / "contracts/RELEASE-R20-BROW-MAKEUP.md", project / "outputs/project-plan/README.md",
             project / "outputs/project-plan/06-UI重新设计方案.md", project / "outputs/project-plan/07-阶段与交付进度.md"]
links = 0
for document in documents:
    for raw in re.findall(r"\]\(([^)]+)\)", document.read_text(encoding="utf-8")):
        if "://" in raw or raw.startswith("#"):
            continue
        target = raw.split("#")[0].strip("<>")
        if target:
            assert (document.parent / target).exists(), f"{document}: {target}"
            links += 1
check("sourceDocumentLinks", documents=len(documents), links=links)

old = app / "releases/digitaltart-r19-local-web.zip"
assert sha(old.read_bytes()) == "b2b6581eb4ec1e3ad0fbb1c662c68b11cebc2d125cd2951c30ff0b26fb6b37d4"
with zipfile.ZipFile(app / "verification/r19-evidence-before-r20.zip") as z:
    assert z.testzip() is None and len(z.namelist()) == 153
check("previousR19PackageAndEvidencePreserved")
report["status"] = "passed"
(app / "verification/r20-final-consistency.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
print(json.dumps({"status": "passed", "groups": len(report["checks"]), "files": len(manifest["files"]), "webChecks": sum(s["checks"] for s in suites), "documentLinks": links}))
