"""Independent readback of the frozen R38 archive; no build, service or image processing."""
from pathlib import Path, PurePosixPath
from datetime import datetime, timezone
import hashlib
import io
import json
import socket
import zipfile

APP = Path(__file__).resolve().parents[1]
PROJECT = APP.parent


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def require(ok, message):
    if not ok:
        raise RuntimeError(message)


def load(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def main():
    output = APP / "verification/r38-integration.json"
    require(not output.exists(), "Never overwrite an integration receipt")
    record = load(APP / "verification/r38-package.json")
    archive = APP / "releases/digitaltart-r38-local-web.zip"
    raw = archive.read_bytes()
    require(record["status"] == "passed" and record["contentsVerified"] is True
            and record["allMembersReadAndHashed"] is True and record["inputsRechecked"] is True,
            "Package gate did not pass")
    require(len(raw) == record["bytes"] and sha(raw) == record["sha256"], "Archive identity differs")
    prefix = archive.stem + "/"
    with zipfile.ZipFile(io.BytesIO(raw)) as bundle:
        manifest_raw = bundle.read(prefix + "release-manifest.json")
        manifest = json.loads(manifest_raw)
        require(sha(manifest_raw) == record["manifestSha256"] and manifest == record["manifest"], "Manifest differs")
        require(manifest["release"] == "R38-local-web", "Wrong release")
        names = bundle.namelist()
        require(len(names) == len(set(names)) == len({n.casefold() for n in names}), "Duplicate archive member")
        entries = {e["path"]: e for e in manifest["files"]}
        require(len(entries) == len(manifest["files"]) == record["files"], "Member count differs")
        require(set(names) == {prefix + p for p in entries} | {prefix + "release-manifest.json"}, "Member set differs")
        for name, entry in entries.items():
            p = PurePosixPath(name)
            require(not p.is_absolute() and ".." not in p.parts and "\\" not in name and ":" not in name, "Unsafe path")
            require(not any(part.casefold() in {"data", ".run", "node_modules", ".git", ".venv", "__pycache__"} for part in p.parts), "Private member")
            content = bundle.read(prefix + name)
            require(len(content) == entry["size"] and sha(content) == entry["sha256"], "Content differs: " + name)
        binding = manifest["evidenceBindings"]
        for group in ("sourceHashes", "evidenceHashes", "distHashes", "migrationHashes"):
            for name, digest in binding[group].items():
                require(entries["studio-app/" + name]["sha256"] == digest, "Manifest binding differs: " + name)
                require(sha((APP / name).read_bytes()) == digest, "Current input differs: " + name)
        for name, digest in binding["documentHashes"].items():
            require(entries[name]["sha256"] == digest and sha((PROJECT / name).read_bytes()) == digest, "Document differs: " + name)
        reports = {}
        for kind in ("unit", "http", "live", "inheritedUnit"):
            bound = binding[kind]
            content = bundle.read(prefix + "studio-app/" + bound["path"])
            require(sha(content) == bound["sha256"] and content == (APP / bound["path"]).read_bytes(), "Report differs: " + kind)
            reports[kind] = json.loads(content.decode("utf-8-sig"))
        unit, ui, live = reports["unit"], reports["http"], reports["live"]
        require(unit["success"] is True and unit["numTotalTests"] == unit["numPassedTests"] == 1348
                and unit["numFailedTests"] == unit["numPendingTests"] == 0, "Frontend totals differ")
        require(ui["stats"]["expected"] == 14 and all(ui["stats"][k] == 0 for k in ("unexpected", "skipped", "flaky"))
                and ui["errors"] == [], "HTTP UI totals differ")
        require(live["status"] == "passed" and len(live["checks"]) == 8
                and all(c["passed"] is True for c in live["checks"]), "Live not passed")
        require([c["name"] for c in live["checks"]] == binding["live"]["checks"], "Live check inventory differs")
        require(live["before"] == live["after"] and live["isolationUnchanged"] is True
                and live["port8080FinallyFree"] is True, "Isolation/cleanup differs")
        require(all(live[k] == [] for k in ("pageErrors", "httpErrors", "observerErrors"))
                and not live.get("cleanupErrors") and not live.get("error"), "Live errors remain")
        require(live["checks"][-1]["details"]["pixelComparison"]["passed"] is True
                and live["checks"][-1]["details"]["pixelComparison"]["changedPixels"] == 0, "PNG replay differs")
        require(live["before"]["runtime"]["files"] == binding["liveRuntimeFiles"], "Runtime inventory differs")
        for name, digest in binding["liveRuntimeFiles"].items():
            require(entries["studio-app/" + name]["sha256"] == digest, "Live runtime differs: " + name)
        require(entries["studio-app/" + binding["runner"]["path"]]["sha256"] == binding["runner"]["sha256"], "Runner differs")
        jar_raw = bundle.read(prefix + "studio-app/backend/target/studio-backend-0.1.0.jar")
        require(sha(jar_raw) == binding["jarSha256"] == live["build"]["jarSha256"], "JAR binding differs")
        with zipfile.ZipFile(io.BytesIO(jar_raw)) as jar:
            for directory, jar_directory in (("frontend/dist/", "BOOT-INF/classes/static/"),
                                               ("database/migrations/", "BOOT-INF/classes/db/migrations/")):
                targets = {name[len("studio-app/" + directory):]: name for name in entries if name.startswith("studio-app/" + directory)}
                actual = {n[len(jar_directory):] for n in jar.namelist() if n.startswith(jar_directory) and not n.endswith("/")}
                require(set(targets) == actual, "Embedded inventory differs: " + directory)
                for suffix, name in targets.items():
                    require(jar.read(jar_directory + suffix) == bundle.read(prefix + name), "Embedded bytes differ: " + suffix)
        old_sources = reports["inheritedUnit"]["sourceHashes"]
        for source_prefix in ("backend/", "worker/", "database/migrations/", "frontend/public/"):
            require({p: h for p, h in binding["sourceHashes"].items() if p.startswith(source_prefix)}
                    == {p: h for p, h in old_sources.items() if p.startswith(source_prefix)}, "Inherited source inventory differs")
        for kind, count in (("java", 1170), ("worker", 2236)):
            require(manifest["testEvidence"][kind]["notRerunThisIncrement"] is True
                    and manifest["testEvidence"][kind]["tests"] == count, "Inherited evidence mislabeled")
        frozen = {
            "R35": "e50e02c5049a1582a330a666d465fd94857fbe2b6da77f143063d05a6cdbad46",
            "R36": "d766d6f7b3bd306f5888184e6c1488cfa923dbff53707986b5f96799215347a6",
            "R37": "e9d4b256db977423bf9e63224b8c4331e0c257cd2206f0a1238fd6254663966d",
        }
        for release, digest in frozen.items():
            require(sha((APP / ("releases/digitaltart-" + release.lower() + "-local-web.zip")).read_bytes()) == digest, "Frozen archive differs: " + release)
        require(manifest["basis"]["archiveSha256"] == frozen["R37"], "Wrong frozen basis")
        for port in (8080, 15173):
            with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
                probe.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
                probe.bind(("127.0.0.1", port))
        result = {"status": "passed", "recordedAt": datetime.now(timezone.utc).isoformat(),
                  "archive": str(archive), "bytes": len(raw), "sha256": sha(raw), "files": len(entries),
                  "manifestSha256": sha(manifest_raw), "allMembersReadAndHashed": True,
                  "embeddedWebAndMigrationsIdentical": True, "testedSourcesAndEvidenceIdentical": True,
                  "frontend": 1348, "httpChecks": 14, "liveChecks": 8,
                  "javaInherited": 1170, "workerInherited": 2236,
                  "liveReportSha256": binding["live"]["sha256"], "jarSha256": sha(jar_raw),
                  "priorReleasesUnchanged": frozen, "portsFree": [8080, 15173],
                  "limitations": "ZIP integrity and report readback only; no new test run or image-quality certification."}
    with output.open("x", encoding="utf-8", newline="\n") as stream:
        json.dump(result, stream, ensure_ascii=False, indent=2)
        stream.write("\n")
    require(load(output) == result, "Receipt readback differs")
    print(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    main()
