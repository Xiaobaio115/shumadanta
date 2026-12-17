"""Independent, read-only ZIP acceptance; writes one new external receipt."""
from pathlib import Path
from datetime import datetime, timezone
import hashlib, io, json, socket, zipfile
APP = Path(__file__).resolve().parents[1]
def sha(raw): return hashlib.sha256(raw).hexdigest()
def require(ok, message):
    if not ok: raise RuntimeError(message)
def load(path): return json.loads(path.read_text(encoding="utf-8-sig"))
def main():
    output = APP / "verification/r37-integration.json"
    require(not output.exists(), "Do not overwrite an integration receipt")
    record = load(APP / "verification/r37-package.json")
    archive = APP / "releases/digitaltart-r37-local-web.zip"
    raw = archive.read_bytes()
    require(record["status"] == "passed" and record["contentsVerified"] is True, "Package not passed")
    require(len(raw) == record["bytes"] and sha(raw) == record["sha256"], "Archive identity mismatch")
    prefix = archive.stem + "/"
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        manifest_raw = z.read(prefix + "release-manifest.json")
        manifest = json.loads(manifest_raw)
        require(sha(manifest_raw) == record["manifestSha256"] and manifest == record["manifest"], "Manifest mismatch")
        names = z.namelist()
        require(len(names) == len(set(names)) == len({n.casefold() for n in names}), "Duplicate member")
        entries = {e["path"]: e for e in manifest["files"]}
        require(len(entries) == len(manifest["files"]) == record["files"], "Manifest count mismatch")
        require(set(names) == {prefix + n for n in entries} | {prefix + "release-manifest.json"}, "Member set mismatch")
        for name, entry in entries.items():
            content = z.read(prefix + name)
            require(len(content) == entry["size"] and sha(content) == entry["sha256"], "Member mismatch: " + name)
        unit_raw = z.read(prefix + "studio-app/verification/r37-tests-runtime.json")
        live_raw = z.read(prefix + "studio-app/verification/r37-geometry-order/results.json")
        unit, live = json.loads(unit_raw), json.loads(live_raw)
        binding = manifest["evidenceBindings"]
        require(sha(unit_raw) == binding["unit"]["sha256"] and sha(live_raw) == binding["live"]["sha256"], "Evidence binding mismatch")
        require(unit_raw == (APP / "verification/r37-tests-runtime.json").read_bytes(), "Unit record changed")
        require(live_raw == (APP / "verification/r37-geometry-order/results.json").read_bytes(), "Live record changed")
        require(live["status"] == "passed" and all(c["passed"] is True for c in live["checks"]), "Live not passed")
        require(len(live["checks"]) == manifest["tests"]["liveChecks"], "Live count mismatch")
        require(live["before"] == live["after"] and live["isolationUnchanged"] is True and live["port8080FinallyFree"] is True, "Isolation/cleanup mismatch")
        require(all(live[k] == [] for k in ("pageErrors", "httpErrors", "observerErrors")), "Live browser errors")
        for inventory in (unit["sourceHashes"], unit["evidenceHashes"]):
            for name, digest in inventory.items():
                require(entries["studio-app/" + name]["sha256"] == digest, "Tested inventory mismatch: " + name)
        verifier = "scripts/verify-r37-geometry-order.mjs"
        require(entries["studio-app/" + verifier]["sha256"] == live["before"]["runtime"]["files"][verifier] == binding["runner"]["sha256"], "Runner mismatch")
        jar_raw = z.read(prefix + "studio-app/backend/target/studio-backend-0.1.0.jar")
        require(sha(jar_raw) == unit["jarSha256"] == binding["jarSha256"], "JAR mismatch")
        with zipfile.ZipFile(io.BytesIO(jar_raw)) as jar:
            for directory, jar_directory in (("frontend/dist/", "BOOT-INF/classes/static/"), ("database/migrations/", "BOOT-INF/classes/db/migrations/")):
                targets = {name[len("studio-app/" + directory):]: name for name in entries if name.startswith("studio-app/" + directory)}
                actual = {n[len(jar_directory):] for n in jar.namelist() if n.startswith(jar_directory) and not n.endswith("/")}
                require(set(targets) == actual, "Embedded inventory mismatch: " + directory)
                for suffix, name in targets.items():
                    require(jar.read(jar_directory + suffix) == z.read(prefix + name), "Embedded resource mismatch: " + suffix)
        base_expected = {"R35": "e50e02c5049a1582a330a666d465fd94857fbe2b6da77f143063d05a6cdbad46", "R36": "d766d6f7b3bd306f5888184e6c1488cfa923dbff53707986b5f96799215347a6"}
        for release, digest in base_expected.items():
            require(sha((APP / ("releases/digitaltart-" + release.lower() + "-local-web.zip")).read_bytes()) == digest, "Frozen release changed: " + release)
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
            probe.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
            probe.bind(("127.0.0.1", 8080))
        result = {"status": "passed", "recordedAt": datetime.now(timezone.utc).isoformat(), "archive": str(archive), "bytes": len(raw), "sha256": sha(raw), "files": len(entries), "manifestSha256": sha(manifest_raw), "allMembersReadAndHashed": True, "embeddedWebAndMigrationsIdentical": True, "testedSourcesAndEvidenceIdentical": True, "liveChecks": len(live["checks"]), "liveReportSha256": sha(live_raw), "jarSha256": sha(jar_raw), "priorReleasesUnchanged": base_expected, "port8080Free": True, "limitations": "Integrity/readback only; no new image quality certification or rerun of inherited Worker tests."}
    with output.open("x", encoding="utf-8", newline="\n") as f: json.dump(result, f, ensure_ascii=False, indent=2); f.write("\n")
    print(json.dumps(result, ensure_ascii=False))
if __name__ == "__main__": main()
