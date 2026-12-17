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
report = {"release": "R17", "checkedAt": datetime.now(timezone.utc).isoformat(), "status": "running", "checks": []}

def check(kind, **details):
    report["checks"].append({"kind": kind, **details, "passed": True})

package = read("verification/r17-package.json")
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
            ("r16-beauty-quality.json", 12), ("r17-lip-makeup-e2e.json", 8)]
suites = []
for name, count in expected:
    file = app / "verification" / name
    suite = json.loads(file.read_text(encoding="utf-8"))
    assert suite["status"] == "passed" and len(suite["checks"]) == count, name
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

documents = [project / "交付使用说明.md", project / "AI摄影后期桌面软件项目方案.md", app / "README.md",
             app / "verification/README.md", app / "verification/R17-DELIVERY.md", app / "verification/R17-QUALITY.md",
             app / "contracts/RELEASE-R17-LIP-MAKEUP.md", project / "outputs/project-plan/README.md",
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

old = app / "releases/digitaltart-r16-local-web.zip"
assert sha(old.read_bytes()) == "c679c40ae6ebc4291c397f90a8e7e820b77b416f0ceccb6b8bbf71e3f1cae16c"
with zipfile.ZipFile(app / "verification/r16-evidence-before-r17.zip") as z:
    assert z.testzip() is None and len(z.namelist()) == 12
check("previousR16PackageAndEvidencePreserved")
report["status"] = "passed"
(app / "verification/r17-final-consistency.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
print(json.dumps({"status": "passed", "groups": len(report["checks"]), "files": len(manifest["files"]), "webChecks": 216, "documentLinks": links}))
