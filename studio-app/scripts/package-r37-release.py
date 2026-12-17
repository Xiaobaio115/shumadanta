"""Freeze R37 from the verified R36 ZIP; never run tests/builds or overwrite outputs.

Run only after the main agent has published the real live report and final docs.
All checks use exceptions (also effective under python -O). Standard library only.
"""
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath
import hashlib
import io
import json
import os
import socket
import stat
import sys
import xml.etree.ElementTree as ET
import zipfile

APP = Path(__file__).resolve().parents[1]
PROJECT = APP.parent
BASE = "releases/digitaltart-r36-local-web.zip"
BASE_RECORD = "verification/r36-package.json"
BASE_SHA = "d766d6f7b3bd306f5888184e6c1488cfa923dbff53707986b5f96799215347a6"
DEST = "releases/digitaltart-r37-local-web.zip"
RESULT = "verification/r37-package.json"
UNIT = "verification/r37-tests-runtime.json"
BUILD = "verification/r37-build-binding.json"
LIVE = "verification/r37-geometry-order/results.json"
VERIFIER = "scripts/verify-r37-geometry-order.mjs"
RECORDER = "scripts/record-r37-tests.py"
JAR = "backend/target/studio-backend-0.1.0.jar"
ROOTS = ("frontend/src", "frontend/tests", "backend/src", "worker/studio_worker",
         "worker/tests", "worker/models", "frontend/public", "database/migrations")
DOCS = (
    "交付使用说明.md", "outputs/project-plan/07-阶段与交付进度.md",
    "studio-app/contracts/M2-M3-EXIT-AUDIT.md",
    "studio-app/contracts/NEXT-M2-M3-QUALITY-CLOSURE.md",
    "studio-app/contracts/NEXT-M3-PORTRAIT-DETAILS.md",
    "studio-app/contracts/NEXT-M3-GEOMETRY-ORDER.md",
    "studio-app/verification/R37-DELIVERY.md",
    "studio-app/verification/r37-geometry-order/REVIEW.md",
)
TEXT = {".json", ".log", ".md", ".xml", ".txt", ".py", ".mjs", ".js", ".ts", ".ps1", ".sh", ".cmd"}
PRIVATE = {"data", ".run", "node_modules", "profile", "profiles", "browser-profile",
           "browser-profiles", "screenshots", ".git", ".venv", "__pycache__"}
PHOTOS = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".tif", ".tiff", ".avif",
          ".arw", ".nef", ".dng", ".cr2", ".cr3"}
COUNTS = ("tests", "failures", "errors", "skipped")
READS = {}
TREES = {}


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def relative(name):
    require(isinstance(name, str) and name and "\\" not in name and ":" not in name,
            "Invalid relative path: " + repr(name))
    p = PurePosixPath(name)
    require(not p.is_absolute() and p.as_posix() == name and ".." not in p.parts
            and all(not c.isspace() or c == " " for c in name)
            and all(ord(c) >= 32 for c in name)
            and all(not part.endswith((".", " ")) for part in p.parts), "Unsafe path: " + name)
    return p


def local(name, root=APP):
    current = root
    for part in relative(name).parts:
        current = current / part
        if os.path.lexists(current):
            s = current.lstat()
            require(not stat.S_ISLNK(s.st_mode) and not getattr(s, "st_file_attributes", 0)
                    & getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0x400), "Linked input/output: " + str(current))
    return current


def read(name, root=APP):
    path = local(name, root)
    raw = path.read_bytes()
    digest = sha(raw)
    require(path not in READS or READS[path] == digest, "Input changed during gate: " + str(path))
    READS[path] = digest
    return raw


def decode(raw):
    return raw.decode("utf-16" if raw.startswith((b"\xff\xfe", b"\xfe\xff")) else "utf-8-sig")


def load(name):
    return json.loads(decode(read(name)))


def tree(folder, source=False):
    """Only named source/dist/XML trees; never discover inputs via report paths."""
    parent = local(folder)
    require(parent.is_dir(), "Missing directory: " + folder)
    files = {}
    for directory, dirs, names in os.walk(parent, followlinks=False):
        if source:
            dirs[:] = [d for d in dirs if d != "__pycache__"]
        for d in dirs:
            local((Path(directory) / d).relative_to(APP).as_posix())
        for name in names:
            if source and name.endswith(".pyc"):
                continue
            rel = (Path(directory) / name).relative_to(APP).as_posix()
            files[rel] = sha(read(rel))
    key = (folder, source)
    require(key not in TREES or TREES[key] == files, "Inventory changed during gate: " + folder)
    TREES[key] = files
    return files


def verify_hashes(values):
    require(isinstance(values, dict) and values, "Missing hash inventory")
    for name, digest in values.items():
        require(isinstance(digest, str) and len(digest) == 64
                and all(c in "0123456789abcdef" for c in digest), "Invalid SHA256: " + name)
        require(sha(read(name)) == digest, "Hash differs: " + name)


def index_zip(bundle):
    index, folded = {}, set()
    for item in bundle.infolist():
        relative(item.filename)
        require(not item.is_dir() and not stat.S_ISLNK(item.external_attr >> 16),
                "Non-file ZIP entry: " + item.filename)
        require(item.filename.casefold() not in folded, "Duplicate/colliding ZIP entry: " + item.filename)
        folded.add(item.filename.casefold())
        index[item.filename] = item
    return index


def verify_base():
    record = load(BASE_RECORD)
    raw = read(BASE)
    require(record["status"] == "passed" and record["contentsVerified"] is True
            and record["sha256"] == sha(raw) == BASE_SHA and record["bytes"] == len(raw), "R36 base identity differs")
    prefix = PurePosixPath(BASE).stem + "/"
    contents = {}
    with zipfile.ZipFile(io.BytesIO(raw)) as bundle:
        entries = index_zip(bundle)
        manifest_raw = bundle.read(prefix + "release-manifest.json")
        manifest = json.loads(decode(manifest_raw))
        require(sha(manifest_raw) == record["manifestSha256"] and manifest == record["manifest"]
                and manifest["release"] == "R36-local-web", "R36 embedded manifest differs")
        for item in manifest["files"]:
            name = item["path"]
            relative(name)
            require(name not in contents, "Duplicate R36 manifest path: " + name)
            content = bundle.read(prefix + name)  # ZipFile also verifies this entry's CRC.
            require(len(content) == item["size"] and sha(content) == item["sha256"], "R36 entry differs: " + name)
            contents[name] = content
        require(set(entries) == {prefix + p for p in contents} | {prefix + "release-manifest.json"}
                and record["files"] == len(contents), "R36 ZIP/manifest inventory differs")
    return record, contents


def xml_counts(raw):
    root = ET.fromstring(raw)
    suites = [root] if root.tag == "testsuite" else root.findall("testsuite")
    require(suites and root.tag in {"testsuite", "testsuites"}, "Unexpected test XML")
    return {key: sum(int(s.get(key, "0")) for s in suites) for key in COUNTS}


def in_source_tree(name):
    return any(name.startswith(folder + "/") for folder in ROOTS)


def verify_unit(base):
    unit = load(UNIT)
    old = json.loads(decode(base["studio-app/verification/r36-tests-runtime.json"]))
    require(unit["status"] == old["status"] == "passed", "Runtime record not passed")
    require(unit["frontend"] == {"tests": 1288, "passed": 1288, "failed": 0}, "Frontend totals differ")
    require(unit["java"] == dict(zip(COUNTS, (1170, 0, 0, 0))), "Java totals differ")
    worker = unit["worker"]
    require(all(worker[k] == v for k, v in zip(COUNTS, (2236, 0, 0, 0)))
            and worker["notRerunThisIncrement"] is True and worker["currentInventoryMatchesR36"] is True
            and worker["evidenceMode"] == "inherited-identical-R33-source-models-tests", "Worker inheritance differs")
    expected = {p for p in old["sourceHashes"] if not in_source_tree(p)}
    for folder in ROOTS:
        expected.update(tree(folder, source=True))
    require(set(unit["sourceHashes"]) == expected, "Current source/config inventory differs from runtime record")
    verify_hashes(unit["sourceHashes"])
    verify_hashes(unit["evidenceHashes"])
    for p, digest in unit["evidenceHashes"].items():
        if "studio-app/" + p in base:
            require(sha(base["studio-app/" + p]) == digest, "Frozen historical evidence changed: " + p)
    worker_sources = lambda values: {p: h for p, h in values.items() if p.startswith("worker/")}
    require(worker_sources(unit["sourceHashes"]) == worker_sources(old["sourceHashes"]), "Cannot inherit changed Worker sources/models/tests")
    worker_xml = "verification/r33-worker-tests.xml"
    require(unit["evidenceHashes"][worker_xml] == old["evidenceHashes"][worker_xml]
            and xml_counts(read(worker_xml)) == {k: worker[k] for k in COUNTS}, "Inherited Worker XML differs")
    java = tree("verification/r37-java-tests")
    require(java and all(PurePosixPath(p).name.startswith("TEST-") and p.endswith(".xml") for p in java), "Unexpected Java evidence inventory")
    require(java == {p: h for p, h in unit["evidenceHashes"].items() if p.startswith("verification/r37-java-tests/")}, "Java evidence set/hash differs")
    suites = [xml_counts(read(p)) for p in java]
    require({k: sum(s[k] for s in suites) for k in COUNTS} == unit["java"], "Java XML totals differ")
    required = {BUILD, RECORDER, worker_xml, "verification/r36-tests-runtime.json",
                "verification/r37-frontend-tests.json", "verification/r37-frontend-tests.log",
                "verification/r37-typecheck-final.log", "verification/r37-build.log",
                "verification/r37-store-before.json", "verification/r37-store-after.json"}
    require(required <= set(unit["evidenceHashes"]), "Required unit evidence missing")
    front = load("verification/r37-frontend-tests.json")
    require(front["success"] is True and front["numTotalTests"] == front["numPassedTests"] == 1288
            and all(front[k] == 0 for k in ("numFailedTests", "numPendingTests", "numTodoTests")), "Frontend raw result differs")
    require(sha(read(JAR)) == unit["jarSha256"], "JAR differs from tested artifact")
    return unit, old


def verify_build(unit):
    binding = load(BUILD)
    dist, migrations = tree("frontend/dist"), tree("database/migrations")
    require(binding["status"] == "passed" and binding["jarSha256"] == unit["jarSha256"], "Build/unit JAR binding differs")
    require(dist and "frontend/dist/index.html" in dist and dist == binding["distHashes"]
            and migrations == binding["migrationHashes"], "Build resource inventory/hash differs")
    with zipfile.ZipFile(io.BytesIO(read(JAR))) as jar:
        names = jar.namelist()
        require(len(names) == len(set(names)), "Duplicate JAR entry")
        for prefix, source, hashes in (("BOOT-INF/classes/static/", "frontend/dist/", dist),
                                        ("BOOT-INF/classes/db/migrations/", "database/migrations/", migrations)):
            actual = {n[len(prefix):]: sha(jar.read(n)) for n in names if n.startswith(prefix) and not n.endswith("/")}
            require(actual == {p[len(source):]: h for p, h in hashes.items()}, "JAR embedded resources differ: " + prefix)
    return dist, migrations


def verify_live(unit, dist):
    published = read(LIVE)
    report = json.loads(decode(published))
    require(report["status"] == "passed" and report["checks"]
            and all(c["passed"] is True for c in report["checks"]), "Real R37 acceptance not wholly passed")
    require(all(report[k] == [] for k in ("pageErrors", "httpErrors", "observerErrors"))
            and not report.get("cleanupErrors") and not report.get("error"), "Live errors remain")
    before = report["before"]
    require(isinstance(report.get("after"), dict) and before == report["after"]
            and report.get("isolationUnchanged") is True, "Live identities/isolation not preserved")
    lifecycle = report["lifecycle"]
    stops = [e for e in lifecycle if e["event"] == "stop"]
    require(report["port8080FinallyFree"] is True and stops and lifecycle[-1]["event"] == "stop"
            and all(s["status"] == 0 and s["portFree"] is True for s in stops), "Live cleanup/port-free evidence missing")
    run_dir = Path(report["runDir"])
    require(run_dir.is_absolute() and run_dir.parent == APP / ".run"
            and run_dir.name.startswith("r37-geometry-order-"), "Original report must belong to a direct R37 .run")
    original = ".run/" + run_dir.name + "/report.json"
    require(read(original) == published, "Published result differs byte-for-byte from original .run report")
    oracle = load("verification/r37-png-oracle-tests.json")
    oracle_names = {"identical", "creation-timestamp-only", "rgb-one-unit", "alpha-one-unit", "dimensions", "icc-rendering-intent", "other-metadata", "missing-icc"}
    require(oracle["status"] == "passed" and len(oracle["checks"]) == 8
            and {c["name"] for c in oracle["checks"]} == oracle_names
            and all(c["passed"] is True for c in oracle["checks"]), "PNG oracle controls not passed")
    require(oracle["helperSha256"] == sha(read("scripts/verify-r37-png-replay.py"))
            == before["runtime"]["files"]["scripts/verify-r37-png-replay.py"], "PNG oracle/helper/live binding differs")
    runtime = before["runtime"]
    require({VERIFIER, JAR} <= set(runtime["files"]), "Live runner/JAR identity missing")
    verify_hashes(runtime["files"])
    for p, digest in runtime["files"].items():
        if p in unit["sourceHashes"]:
            require(digest == unit["sourceHashes"][p], "Live/tested runtime differs: " + p)
    require(runtime["files"][JAR] == report["build"]["jarSha256"] == unit["jarSha256"]
            and report["build"]["bundledWebMatchesDist"] is True, "Live/build/unit JAR differs")
    for key, prefix, hashes in (("web", "frontend/dist/", dist),
                                ("frontend", "frontend/src/", unit["sourceHashes"]),
                                ("backend", "backend/src/", unit["sourceHashes"]),
                                ("worker", "worker/studio_worker/", unit["sourceHashes"])):
        expected = {p[len(prefix):]: {"bytes": len(read(p)), "sha256": h} for p, h in hashes.items()
                    if p.startswith(prefix) and (key != "worker" or p.endswith(".py"))}
        require(runtime[key]["exists"] is True and runtime[key]["files"] == expected, "Live source/dist fingerprint differs: " + key)
    return report, original


def r37_texts():
    """Select R37 metadata/scripts only; never collect run data or image outputs."""
    selected = set()
    for entry in local("verification").iterdir():
        if not entry.name.lower().startswith("r37-"):
            continue
        local(entry.relative_to(APP).as_posix())
        candidates = entry.rglob("*") if entry.is_dir() else [entry]
        for p in candidates:
            rel = p.relative_to(APP).as_posix()
            local(rel)
            require(not PRIVATE.intersection(part.lower() for part in PurePosixPath(rel).parts), "Private evidence subtree: " + rel)
            if p.is_file() and p.suffix.lower() in TEXT and rel != RESULT:
                selected.add(rel)
    for p in local("scripts").glob("*r37*"):
        local(p.relative_to(APP).as_posix())
        if p.is_file() and p.suffix.lower() in TEXT:
            selected.add(p.relative_to(APP).as_posix())
    return selected


def assemble(base, unit, old, dist):
    contents = dict(base)
    for name in list(contents):
        rel = name.removeprefix("studio-app/")
        if name.startswith("studio-app/frontend/dist/") or (name.startswith("studio-app/")
                and (in_source_tree(rel) or rel in old["sourceHashes"]) and rel not in unit["sourceHashes"]):
            del contents[name]

    # R36 shipped these public assets in dist/JAR but omitted their source copies.
    # Restore only this exact unchanged set, bound to both source inventories and
    # the frozen R36/current dist (whose JAR identity was checked above).
    static_copies = {
        "frontend/public/samples/astronaut.png": "88431cd9653ccd539741b555fb0a46b61558b301d4110412b5bc28b5e3ea6cb5",
        "frontend/public/samples/chelsea.png": "596aa1e7cb875eb79f437e310381d26b338a81c2da23439704a73c4651e8c4bb",
        "frontend/public/samples/coffee.png": "cc02f8ca188b167c775a7101b5d767d1e71792cf762c33d6fa15a4599b5a8de7",
        "frontend/public/samples/README.md": "e702c54107db9be699e73adcfbc257b968611cd5b97bbb9370cfcda739dae4c3",
    }

    test_fixtures = {
        "frontend/tests/browser/fixtures/portrait.png": "8ab0c36513a8109a56f08623644ba2de5253256d239f743c7821de59c0008527",
        "frontend/tests/browser/fixtures/portrait-preview.png": "318957b58ad1d97824da69dc75d9363ae0fc172be6e5542447c4f24c4e9a49e1",
    }

    def put(name, raw):
        p = relative(name)
        if base.get(name) != raw:
            rel = name.removeprefix("studio-app/")
            frozen_static_copy = False
            if name.startswith("studio-app/") and rel in static_copies:
                dist_rel = rel.replace("frontend/public/", "frontend/dist/", 1)
                digest = sha(raw)
                frozen_static_copy = (
                    digest == static_copies[rel] == old["sourceHashes"].get(rel)
                    == unit["sourceHashes"].get(rel) == dist.get(dist_rel)
                    and base.get("studio-app/" + dist_rel) == raw
                )
            # Public NASA-derived browser fixtures documented in frontend/README.md;
            # omitted by R36 ZIP, unchanged in both tested source inventories.
            frozen_test_fixture = (name.startswith("studio-app/") and rel in test_fixtures
                and sha(raw) == test_fixtures[rel] == old["sourceHashes"].get(rel)
                == unit["sourceHashes"].get(rel))
            require(not PRIVATE.intersection(part.lower() for part in p.parts)
                    and (frozen_static_copy or frozen_test_fixture or (
                        not {"samples", "sample", "screenshots", "screenshot"}.intersection(part.lower() for part in p.parts)
                        and p.suffix.lower() not in PHOTOS | {".pyc", ".db", ".sqlite", ".sqlite3"})),
                    "New/changed private or sample/image file: " + name)
        contents[name] = raw

    for rel in set(unit["sourceHashes"]) | set(dist) | {JAR}:
        put("studio-app/" + rel, read(rel))
    extras = r37_texts()
    mandatory = {UNIT, BUILD, LIVE, VERIFIER, RECORDER, "scripts/package-r37-release.py",
                 "verification/r37-package-gate-review.md", "verification/R37-DELIVERY.md",
                 "verification/r37-geometry-order/REVIEW.md",
                 "verification/r37-geometry-order/initial-preview-failure.json",
                 "verification/r37-geometry-order/initial-script.mjs",
                 "verification/r37-geometry-order/initial.log"}
    # Failed-attempt snapshots are byte-preserved evidence, not success gates.
    # Only LIVE is required to describe a single wholly passing acceptance run.
    require(mandatory <= extras, "Required R37 text/doc/script missing: " + str(sorted(mandatory - extras)))
    for rel in extras | set(unit["evidenceHashes"]) | {BASE_RECORD}:
        require(relative(rel).suffix.lower() in TEXT, "Non-text evidence: " + rel)
        raw = read(rel)
        require("\0" not in decode(raw), "Binary evidence: " + rel)
        put("studio-app/" + rel, raw)
    for name in DOCS:
        put(name, read(name, PROJECT))
    require(len(contents) == len({p.casefold() for p in contents}), "Output paths collide")
    bundled_sources = {rel: sha(raw) for p, raw in contents.items() if p.startswith("studio-app/")
                       for rel in [p.removeprefix("studio-app/")]
                       if in_source_tree(rel) or rel in old["sourceHashes"]}
    require(bundled_sources == unit["sourceHashes"], "Bundled source/config set differs from tested set")
    return contents, extras


def port_free():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        if os.name == "nt":
            probe.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        probe.bind(("127.0.0.1", 8080))  # Bind and release only; no service is started.


def recheck(extras):
    for path, digest in list(READS.items()):
        rel = path.relative_to(PROJECT).as_posix()
        require(sha(read(rel, PROJECT)) == digest, "Input changed: " + rel)
    for (folder, source), expected in list(TREES.items()):
        require(tree(folder, source) == expected, "Inventory changed: " + folder)
    require(r37_texts() == extras, "R37 text/script inventory changed")
    port_free()


def main():
    dest, result_path = local(DEST), local(RESULT)
    require(not os.path.lexists(dest) and not os.path.lexists(result_path), "Both R37 outputs must be absent; no overwrite/retry")
    require(dest.parent.is_dir() and result_path.parent.is_dir(), "Output directories missing")
    _, base = verify_base()
    unit, old = verify_unit(base)
    dist, migrations = verify_build(unit)
    live, original = verify_live(unit, dist)
    contents, extras = assemble(base, unit, old, dist)
    manifest = {
        "release": "R37-local-web", "createdAt": datetime.now(timezone.utc).isoformat(),
        "basis": {"release": "R36-local-web", "archive": BASE, "archiveSha256": BASE_SHA,
                  "recordPath": BASE_RECORD, "recordSha256": READS[local(BASE_RECORD)]},
        "changesFromR36": [{"path": p, "beforeSha256": sha(base[p]), "afterSha256": sha(raw)}
                           for p, raw in sorted(contents.items()) if p in base and raw != base[p]],
        "omittedFromR36": sorted(set(base) - set(contents)),
        "additionsToR36": sorted(set(contents) - set(base)),
        "tests": {"java": 1170, "frontend": 1288, "worker": 2236, "liveChecks": len(live["checks"]),
                  "workerEvidence": "Inherited identical R33/R36 source, models and tests; not rerun"},
        "evidenceBindings": {
            "unit": {"path": UNIT, "sha256": READS[local(UNIT)]},
            "live": {"path": LIVE, "sha256": READS[local(LIVE)],
                     "originalRunReportSha256": READS[local(original)], "checks": [c["name"] for c in live["checks"]]},
            "runner": {"path": VERIFIER, "sha256": READS[local(VERIFIER)]},
            "sourceHashes": unit["sourceHashes"], "evidenceHashes": unit["evidenceHashes"],
            "jarSha256": unit["jarSha256"], "distHashes": dist, "migrationHashes": migrations,
            "liveRuntimeFiles": live["before"]["runtime"]["files"],
            "limitations": ["Hash and embedded-resource binding is not a reproducible-build proof.",
                            "Production/sample isolation is checked as reported metadata, without scanning production data.",
                            "Historical R36 entries are preserved from the frozen ZIP; no historic acceptance is rerun.",
                            "No .run data, new samples/screenshots, profiles or dependencies are collected. Six exact unchanged public/test resource paths omitted by R36 are restored with fixed and historical source hashes."],
        },
        "files": [{"path": p, "size": len(raw), "sha256": sha(raw)} for p, raw in sorted(contents.items())],
    }
    manifest_raw = (json.dumps(manifest, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
    recheck(extras)
    require(not os.path.lexists(dest) and not os.path.lexists(result_path), "R37 output appeared during gate")
    # Reserve BOTH filenames exclusively. On failure retain any owned partial
    # output for review; never delete, replace, append to or retry a frozen name.
    with dest.open("xb") as stream, result_path.open("xb") as record_stream:
        prefix = dest.stem + "/"
        with zipfile.ZipFile(stream, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as bundle:
            for p, raw in sorted(contents.items()):
                bundle.writestr(prefix + p, raw)
            bundle.writestr(prefix + "release-manifest.json", manifest_raw)
        stream.flush()
        os.fsync(stream.fileno())
        with zipfile.ZipFile(dest) as bundle:
            require(set(index_zip(bundle)) == {prefix + p for p in contents} | {prefix + "release-manifest.json"}, "ZIP readback inventory differs")
            require(bundle.read(prefix + "release-manifest.json") == manifest_raw, "Embedded manifest readback differs")
            for item in manifest["files"]:
                raw = bundle.read(prefix + item["path"])
                require(raw == contents[item["path"]] and len(raw) == item["size"] and sha(raw) == item["sha256"], "ZIP entry readback differs: " + item["path"])
        recheck(extras)
        archive_hash = sha(dest.read_bytes())
        result = {"status": "passed", "archive": str(dest), "bytes": dest.stat().st_size,
                  "sha256": archive_hash, "files": len(contents), "contentsVerified": True,
                  "manifestSha256": sha(manifest_raw), "manifest": manifest}
        record_raw = (json.dumps(result, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
        record_stream.write(record_raw)
        record_stream.flush()
        os.fsync(record_stream.fileno())
    require(result_path.read_bytes() == record_raw and sha(dest.read_bytes()) == archive_hash
            and sha(read(BASE)) == BASE_SHA, "Final package/record/base readback differs")
    print(json.dumps({k: v for k, v in result.items() if k != "manifest"}, ensure_ascii=False))


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print("R37 package gate refused: " + str(error), file=sys.stderr)
        raise SystemExit(1) from error
