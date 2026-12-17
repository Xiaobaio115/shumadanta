"""Freeze R38 from R37 after final evidence/docs are published.

Standard library only; no tests, builds, services or .run collection.
No switches weaken gates; exceptions remain effective under python -O.
"""
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath
import hashlib
import io
import json
import os
import re
import socket
import stat
import sys
import xml.etree.ElementTree as ET
import zipfile

APP = Path(__file__).resolve().parents[1]
PROJECT = APP.parent
BASE = "releases/digitaltart-r37-local-web.zip"
BASE_RECORD = "verification/r37-package.json"
BASE_INTEGRATION = "verification/r37-integration.json"
BASE_BYTES = 70041275
BASE_SHA = "e9d4b256db977423bf9e63224b8c4331e0c257cd2206f0a1238fd6254663966d"
DEST = "releases/digitaltart-r38-local-web.zip"
RESULT = "verification/r38-package.json"
SELF = "scripts/package-r38-release.py"
REVIEW = "verification/r38-package-gate-review.md"
OLD_UNIT = "verification/r37-tests-runtime.json"
UNIT = "verification/r38-frontend-tests.json"
UNIT_LOG = "verification/r38-frontend-tests-final.log"
BUILD_LOG = "verification/r38-build.log"
REBUILD = "scripts/rebuild-web.mjs"
UI = "verification/r38-ui-results.json"
UI_CONFIG = "frontend/playwright.r38.config.ts"
UI_SPEC = "frontend/tests/browser/r38-portrait-handoff.spec.ts"
LIVE = "verification/r38-portrait-handoff/results.json"
VERIFIER = "scripts/verify-r38-portrait-handoff.mjs"
JAR = "backend/target/studio-backend-0.1.0.jar"
FRONTEND_TESTS = 1348
R38_JAR_SHA = "f41fb2d123173ea1acef9a226a71db33ac252c0a34a177002ea3ff69d5a7930b"
ROOTS = ("frontend/src", "frontend/tests", "frontend/public", "backend/src",
         "worker/studio_worker", "worker/tests", "worker/models", "database/migrations")
DOCS = ("交付使用说明.md", "outputs/project-plan/07-阶段与交付进度.md",
        "studio-app/contracts/NEXT-M2-M3-QUALITY-CLOSURE.md",
        "studio-app/contracts/M2-M3-EXIT-AUDIT.md",
        "studio-app/verification/R38-DELIVERY.md",
        "studio-app/verification/r38-portrait-handoff/REVIEW.md")
TEXT = {".json", ".log", ".md", ".xml", ".txt", ".py", ".mjs", ".js", ".ts", ".ps1", ".sh", ".cmd"}
SOURCE_TEXT = TEXT | {".vue", ".css", ".scss", ".html", ".java", ".sql", ".properties", ".yaml", ".yml", ".toml"}
PRIVATE = {"data", ".run", "node_modules", "profile", "profiles", "browser-profile",
           "browser-profiles", ".git", ".venv", "__pycache__", "screenshots", "screenshot"}
SAMPLES = {"samples", "sample", "fixtures"}
PHOTOS = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".tif", ".tiff", ".avif",
          ".svg", ".arw", ".nef", ".dng", ".cr2", ".cr3"}
COUNTS = ("tests", "failures", "errors", "skipped")
RUNTIME_FILES = {JAR, VERIFIER, "scripts/start.mjs", "scripts/dev.mjs", "scripts/environment.mjs",
                 "scripts/doctor.mjs", "scripts/build.mjs", "scripts/verify-r37-png-replay.py",
                 "package.json", "package-lock.json", "frontend/package.json",
                 "frontend/package-lock.json", "backend/pom.xml"}
LIVE_CHECKS = (
    "preflight: isolated data, authorized source, exact embedded web build",
    "UI import, hand-painted blush and empty teeth retained independently",
    "creative return opens collapsed inspector and selects exact layer without writes",
    "adjust professional amount, return to creative, select second layer, preserve history",
    "creative filter intensity writes live draft and retains professional details",
    "creative small repair with actual canvas range and sample point",
    "creative text continues the same draft with exact undo/redo",
    "explicit save, PNG export and fresh-browser service restart retain recipe and pixels",
)
READS, TREES, FROZEN = {}, {}, {}


def require(ok, message):
    if not ok:
        raise RuntimeError(message)


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def relative(name):
    require(isinstance(name, str) and name and "\\" not in name and ":" not in name,
            "Invalid relative path: " + repr(name))
    p = PurePosixPath(name)
    require(not p.is_absolute() and p.as_posix() == name and ".." not in p.parts
            and all(ord(c) >= 32 for c in name)
            and all(not part.endswith((".", " ")) for part in p.parts), "Unsafe path: " + name)
    require(all(part.split(".")[0].casefold() != "contact" for part in p.parts),
            "Excluded contact path; never read: " + name)
    return p


def local(name, root=APP):
    current = root
    for part in relative(name).parts:
        current = current / part
        if os.path.lexists(current):
            info = current.lstat()
            require(not stat.S_ISLNK(info.st_mode) and not getattr(info, "st_file_attributes", 0)
                    & getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0x400), "Linked path: " + str(current))
    return current


def read(name, root=APP):
    require(not PRIVATE.intersection(p.casefold() for p in relative(name).parts),
            "Private input forbidden: " + name)
    path = local(name, root)
    require(path.is_file() and stat.S_ISREG(path.stat().st_mode), "Missing/non-file input: " + str(path))
    raw = path.read_bytes()
    value = {"bytes": len(raw), "sha256": sha(raw)}
    require(path not in READS or READS[path] == value, "Input changed: " + str(path))
    READS[path] = value
    return raw


def decode(raw):
    return raw.decode("utf-16" if raw.startswith((b"\xff\xfe", b"\xfe\xff")) else "utf-8-sig")


def parse(raw):
    def unique(pairs):
        out = {}
        for key, value in pairs:
            require(key not in out, "Duplicate JSON key: " + key)
            out[key] = value
        return out
    return json.loads(decode(raw), object_pairs_hook=unique)


def load(name):
    return parse(read(name))


def text(name, root=APP):
    raw = read(name, root)
    value = decode(raw)
    require(value.strip() and "\0" not in value, "Empty/binary text: " + name)
    return value


def valid_hashes(values):
    require(isinstance(values, dict) and values, "Missing hash inventory")
    for name, digest in values.items():
        relative(name)
        require(isinstance(digest, str) and re.fullmatch(r"[0-9a-f]{64}", digest), "Invalid SHA256: " + name)


def source_member(name):
    return any(name.startswith(root + "/") for root in ROOTS)


def check_new_path(name):
    p = relative(name)
    require(not PRIVATE.intersection(part.casefold() for part in p.parts), "Private collection: " + name)
    if name not in FROZEN:
        require(not SAMPLES.intersection(part.casefold() for part in p.parts)
                and p.suffix.lower() not in PHOTOS and p.suffix.lower() in SOURCE_TEXT,
                "New sample/image/binary path forbidden before reading: " + name)


def checked_current(name):
    member = "studio-app/" + name
    check_new_path(member)
    raw = read(name)
    if raw != FROZEN.get(member):
        p = relative(member)
        require(p.suffix.lower() in SOURCE_TEXT and p.suffix.lower() not in PHOTOS
                and not SAMPLES.intersection(part.casefold() for part in p.parts),
                "Changed sample/image/binary member: " + name)
        require("\0" not in decode(raw), "Changed binary source/evidence: " + name)
    return raw


def tree(folder, source=False):
    """Only fixed code/resource roots; never paths discovered in reports."""
    parent = local(folder)
    require(parent.is_dir(), "Missing tree: " + folder)
    files = {}
    for directory, dirs, names in os.walk(parent, followlinks=False):
        if source:
            dirs[:] = [d for d in dirs if d != "__pycache__"]
        for d in dirs:
            rel = (Path(directory) / d).relative_to(APP).as_posix()
            local(rel)
            require(not PRIVATE.intersection(p.casefold() for p in relative(rel).parts), "Private tree: " + rel)
        for name in names:
            if source and name.endswith(".pyc"):
                continue
            rel = (Path(directory) / name).relative_to(APP).as_posix()
            files[rel] = sha(checked_current(rel))
    require(len(files) == len({p.casefold() for p in files}), "Case-colliding tree: " + folder)
    key = (folder, source)
    require(key not in TREES or TREES[key] == files, "Tree changed: " + folder)
    TREES[key] = files
    return files


def zip_index(bundle, directories=False):
    out, folded = {}, set()
    for item in bundle.infolist():
        relative(item.filename.rstrip("/") if item.is_dir() else item.filename)
        require((directories or not item.is_dir()) and not stat.S_ISLNK(item.external_attr >> 16),
                "Non-file/linked ZIP member: " + item.filename)
        require(item.filename.casefold() not in folded, "Duplicate/colliding ZIP member: " + item.filename)
        folded.add(item.filename.casefold())
        out[item.filename] = item
    return out


def verify_base():
    record, integration = load(BASE_RECORD), load(BASE_INTEGRATION)
    raw = read(BASE)
    require(len(raw) == BASE_BYTES and sha(raw) == BASE_SHA, "Frozen R37 identity differs")
    for evidence in (record, integration):
        require(evidence["status"] == "passed" and evidence["bytes"] == BASE_BYTES
                and evidence["sha256"] == BASE_SHA, "R37 receipt identity/status differs")
    require(record["contentsVerified"] is True and all(integration[k] is True for k in
            ("allMembersReadAndHashed", "embeddedWebAndMigrationsIdentical", "testedSourcesAndEvidenceIdentical")),
            "R37 readback/integration flags missing")
    prefix = PurePosixPath(BASE).stem + "/"
    with zipfile.ZipFile(io.BytesIO(raw)) as bundle:
        entries = zip_index(bundle)
        manifest_raw = bundle.read(prefix + "release-manifest.json")
        manifest = parse(manifest_raw)
        require(sha(manifest_raw) == record["manifestSha256"] == integration["manifestSha256"]
                and manifest == record["manifest"] and manifest["release"] == "R37-local-web", "R37 manifest differs")
        for item in manifest["files"]:
            name = relative(item["path"]).as_posix()
            require(name not in FROZEN and name != "release-manifest.json", "Duplicate/reserved R37 member")
            content = bundle.read(prefix + name)  # Full decompression also checks CRC.
            require(len(content) == item["size"] and sha(content) == item["sha256"], "R37 member differs: " + name)
            FROZEN[name] = content
        require(set(entries) == {prefix + p for p in FROZEN} | {prefix + "release-manifest.json"}
                and len(FROZEN) == record["files"] == integration["files"], "R37 member set differs")
    old_raw = FROZEN["studio-app/" + OLD_UNIT]
    old = parse(old_raw)
    require(read(OLD_UNIT) == old_raw and old["status"] == "passed"
            and manifest["evidenceBindings"]["unit"]["sha256"] == sha(old_raw), "Frozen R37 unit binding differs")
    require(old["jarSha256"] == integration["jarSha256"] == sha(FROZEN["studio-app/" + JAR]), "R37 JAR binding differs")
    historical_live = FROZEN["studio-app/verification/r37-geometry-order/results.json"]
    require(sha(historical_live) == integration["liveReportSha256"], "R37 integration live binding differs")
    for group in ("sourceHashes", "evidenceHashes"):
        valid_hashes(old[group])
        for name, digest in old[group].items():
            require(sha(FROZEN["studio-app/" + name]) == digest, "Frozen R37 inventory differs: " + name)
    frozen_sources = {p.removeprefix("studio-app/"): sha(raw) for p, raw in FROZEN.items()
                      if p.startswith("studio-app/") and source_member(p.removeprefix("studio-app/"))}
    require(frozen_sources == {p: h for p, h in old["sourceHashes"].items() if source_member(p)},
            "R37 source inventory not complete")
    return old


def xml_counts(raw):
    root = ET.fromstring(raw)
    suites = [root] if root.tag == "testsuite" else root.findall("testsuite")
    require(suites and root.tag in {"testsuite", "testsuites"}, "Unexpected inherited test XML")
    result = {key: sum(int(s.get(key, "0")) for s in suites) for key in COUNTS}
    require(all(v >= 0 for v in result.values()), "Negative XML count")
    return result


def verify_sources_and_inheritance(old):
    sources = {}
    for folder in ROOTS:
        sources.update(tree(folder, source=True))
    for p, digest in old["sourceHashes"].items():
        if not source_member(p):
            sources[p] = sha(checked_current(p))
            require(sources[p] == digest, "Frozen runtime/config changed: " + p)
    for prefix in ("backend/", "worker/", "frontend/public/", "database/migrations/"):
        require({p: h for p, h in sources.items() if p.startswith(prefix)}
                == {p: h for p, h in old["sourceHashes"].items() if p.startswith(prefix)},
                "Cannot inherit changed source/model/test inventory: " + prefix)
    sources[UI_CONFIG] = sha(checked_current(UI_CONFIG))
    sources[REBUILD] = sha(checked_current(REBUILD))
    if "studio-app/" + REBUILD in FROZEN:
        require(sources[REBUILD] == sha(FROZEN["studio-app/" + REBUILD]), "Rebuild helper changed")
    java = {p: h for p, h in old["evidenceHashes"].items() if p.startswith("verification/r37-java-tests/")}
    actual = {p.removeprefix("studio-app/"): sha(raw) for p, raw in FROZEN.items()
              if p.startswith("studio-app/verification/r37-java-tests/")}
    require(java and java == actual and all(PurePosixPath(p).name.startswith("TEST-") and p.endswith(".xml") for p in java),
            "Incomplete inherited Java evidence")
    java_counts = [xml_counts(FROZEN["studio-app/" + p]) for p in java]
    expected_java, expected_worker = dict(zip(COUNTS, (1170, 0, 0, 0))), dict(zip(COUNTS, (2236, 0, 0, 0)))
    require({k: sum(row[k] for row in java_counts) for k in COUNTS} == old["java"] == expected_java,
            "R37 Java totals differ")
    worker_path = "verification/r33-worker-tests.xml"
    require(worker_path in old["evidenceHashes"] and xml_counts(FROZEN["studio-app/" + worker_path]) == expected_worker
            and {k: old["worker"][k] for k in COUNTS} == expected_worker
            and old["worker"]["notRerunThisIncrement"] is True
            and old["worker"]["evidenceMode"] == "inherited-identical-R33-source-models-tests", "R33 Worker evidence differs")
    return sources, {"java": {**expected_java, "evidenceRelease": "R37", "notRerunThisIncrement": True,
                             "currentInventoryMatchesR37": True, "evidenceHashes": java},
                     "worker": {**expected_worker, "evidenceRelease": "R33 via R37", "notRerunThisIncrement": True,
                                "currentInventoryMatchesR37": True, "evidenceHashes": {worker_path: old["evidenceHashes"][worker_path]}}}


def require_fresh(start_ms, paths, label):
    require(type(start_ms) in (int, float) and start_ms > 0, "Missing run start time: " + label)
    for name in paths:
        require(local(name).stat().st_mtime_ns / 1_000_000 <= start_ms + 1,
                "Input newer than " + label + "; rerun before freeze: " + name)


def verify_frontend(sources):
    unit = load(UNIT)
    require(unit["success"] is True and unit["numTotalTests"] == unit["numPassedTests"] == FRONTEND_TESTS
            and all(unit[k] == 0 for k in ("numFailedTests", "numPendingTests", "numTodoTests", "numFailedTestSuites", "numPendingTestSuites"))
            and unit["numTotalTestSuites"] == unit["numPassedTestSuites"] > 0, "R38 full frontend totals differ")
    require(not unit.get("testExecError") and unit.get("snapshot", {}).get("failure", False) is False,
            "Frontend runtime/snapshot failure")
    expected = {p for p in sources if p.startswith("frontend/tests/") and p.endswith(".test.ts")}
    seen, total = set(), 0
    for result in unit["testResults"]:
        name = result["name"].replace("\\", "/")
        prefix = APP.as_posix() + "/"
        require(name.startswith(prefix), "Unit result outside this workspace")
        rel = relative(name[len(prefix):]).as_posix()
        require(rel not in seen and rel in expected and result["status"] == "passed"
                and not result.get("message") and not result.get("testExecError"), "Unit file failed/duplicated/unexpected: " + rel)
        seen.add(rel)
        assertions = result["assertionResults"]
        require(assertions and all(a["status"] == "passed" and a.get("failureMessages", []) == [] for a in assertions),
                "Frontend assertion failed/skipped: " + rel)
        total += len(assertions)
    require(seen == expected and total == FRONTEND_TESTS, "Full frontend file/assertion coverage differs")
    require_fresh(unit["startTime"], {p for p in sources if p.startswith("frontend/src/")} | expected
                  | {"frontend/vitest.config.ts", "frontend/package.json", "frontend/package-lock.json"}, "frontend unit run")
    log = re.sub(r"\x1b\[[0-9;]*m", "", text(UNIT_LOG))
    require(re.search(rf"Test Files\s+{len(seen)} passed\s+\({len(seen)}\)", log)
            and re.search(rf"Tests\s+{FRONTEND_TESTS} passed\s+\({FRONTEND_TESTS}\)", log)
            and "r38-frontend-tests.json" in log, "Final frontend log/report totals differ")
    return {"tests": total, "passed": total, "failed": 0, "skipped": 0, "files": len(seen), "mode": "current-R38-full-suite"}


def verify_ui(sources):
    report = load(UI)
    stats = report["stats"]
    require(type(stats["expected"]) is int and stats["expected"] > 0
            and all(stats[k] == 0 for k in ("unexpected", "skipped", "flaky"))
            and stats.get("failed", 0) == 0 and report["errors"] == [], "HTTP UI failed/skipped/flaky/empty")
    tests, ids = [], set()
    def visit(suites):
        require(isinstance(suites, list), "Invalid HTTP suite list")
        for suite in suites:
            for spec in suite.get("specs", []):
                require(spec["ok"] is True and spec["id"] not in ids
                        and PurePosixPath(spec["file"].replace("\\", "/")).name == PurePosixPath(UI_SPEC).name,
                        "Unexpected/failed/duplicate HTTP spec")
                ids.add(spec["id"])
                require(spec["tests"], "Empty HTTP spec")
                for test in spec["tests"]:
                    results = test["results"]
                    require(test["expectedStatus"] == "passed" and test["status"] == "expected" and len(results) == 1,
                            "Skipped/expected-failure/retried HTTP test")
                    item = results[0]
                    require(item["status"] == "passed" and item.get("retry", 0) == 0
                            and item.get("errors", []) == [] and not item.get("error"), "HTTP result not clean")
                    tests.append(test)
            visit(suite.get("suites", []))
    visit(report["suites"])
    require(len(tests) == stats["expected"], "HTTP summary/detail count differs")
    start_ms = datetime.fromisoformat(stats["startTime"].replace("Z", "+00:00")).timestamp() * 1000
    require_fresh(start_ms, {p for p in sources if p.startswith(("frontend/src/", "frontend/tests/browser/"))}
                  | {UI_CONFIG, "frontend/package.json", "frontend/package-lock.json"}, "HTTP UI run")
    return {"expected": len(tests), "failed": 0, "skipped": 0, "flaky": 0,
            "scope": "HTTP fixtures and UI state; not backend pixel/export certification"}


def verify_build():
    log = text(BUILD_LOG)
    require(all(marker in log for marker in ("typecheck", "vue-tsc --noEmit", "vite build", "built in", "Tests are skipped.", "BUILD SUCCESS"))
            and "BUILD FAILURE" not in log and not re.search(r"\berror TS\d+|\[ERROR\]", log),
            "Typecheck/Vite/skipTests build evidence missing or failed")
    helper = text(REBUILD)
    require("'-DskipTests'" in helper and "'typecheck'" in helper and "'build'" in helper,
            "Unexpected rebuild helper")
    dist, migrations = tree("frontend/dist"), tree("database/migrations", source=True)
    require("frontend/dist/index.html" in dist and migrations, "Empty dist/migrations")
    jar_raw = read(JAR)
    require(sha(jar_raw) == R38_JAR_SHA, "Final R38 JAR differs from the published candidate")
    with zipfile.ZipFile(io.BytesIO(jar_raw)) as jar:
        names = zip_index(jar, directories=True)
        for prefix, directory, inventory in (("BOOT-INF/classes/static/", "frontend/dist/", dist),
                                              ("BOOT-INF/classes/db/migrations/", "database/migrations/", migrations)):
            actual = {n[len(prefix):]: jar.read(n) for n in names if n.startswith(prefix) and not n.endswith("/")}
            expected = {p[len(directory):]: read(p) for p in inventory}
            require(actual == expected, "JAR resource bytes/set differ: " + prefix)
    return dist, migrations, sha(jar_raw)


def verify_live(sources, dist, jar_hash):
    report = load(LIVE)
    checks = report["checks"]
    require(report["status"] == "passed" and len(checks) == 8
            and tuple(c["name"] for c in checks) == LIVE_CHECKS
            and all(c["passed"] is True and not c.get("error") for c in checks), "Eight R38 live groups not wholly passed")
    require(all(report[k] == [] for k in ("pageErrors", "httpErrors", "observerErrors"))
            and report.get("cleanupErrors", []) == [] and report.get("errors", []) == []
            and all(not report.get(k) for k in ("error", "launchError", "failureStateError")), "Live errors remain")
    before = report["before"]
    require(isinstance(before, dict) and {"production", "samples", "runtime"} <= set(before)
            and before == report["after"] and report["isolationUnchanged"] is True, "Live identities/isolation differ")
    production = before["production"]
    require(isinstance(production, dict) and {"exists", "directories", "files"} <= set(production)
            and type(production["exists"]) is bool and isinstance(production["directories"], list)
            and isinstance(production["files"], dict), "Incomplete production identity metadata")
    old_live = parse(FROZEN["studio-app/verification/r37-geometry-order/results.json"])
    require(before["samples"] == old_live["before"]["samples"], "Authorized sample identities differ from R37")
    runtime = before["runtime"]
    require(set(runtime["files"]) == RUNTIME_FILES, "Live runtime file inventory differs")
    valid_hashes(runtime["files"])
    for name in sorted(RUNTIME_FILES):  # Fixed allowlist, never follow report-controlled paths.
        require(sha(read(name)) == runtime["files"][name], "Live runtime hash differs: " + name)
        if name in sources:
            require(runtime["files"][name] == sources[name], "Live/source binding differs: " + name)
        elif name not in {JAR, VERIFIER}:
            require(read(name) == FROZEN["studio-app/" + name], "Historical runtime helper changed: " + name)
    require(runtime["files"][JAR] == report["build"]["jarSha256"] == jar_hash
            and report["build"]["bundledWebMatchesDist"] is True, "Live/current JAR binding differs")
    for key, prefix, hashes in (("web", "frontend/dist/", dist), ("frontend", "frontend/src/", sources),
                                ("backend", "backend/src/", sources), ("worker", "worker/studio_worker/", sources)):
        expected = {p[len(prefix):]: {"bytes": len(read(p)), "sha256": h} for p, h in hashes.items()
                    if p.startswith(prefix) and (key != "worker" or p.endswith(".py"))}
        require(runtime[key]["exists"] is True and runtime[key]["files"] == expected, "Live full source/dist inventory differs: " + key)
    events = report["lifecycle"]
    require(isinstance(events, list) and len(events) >= 4 and len(events) % 2 == 0
            and report["port8080FinallyFree"] is True, "Missing live restart/port lifecycle")
    for i in range(0, len(events), 2):
        launch, stop = events[i:i + 2]
        require(launch["event"] == "launch" and stop["event"] == "stop"
                and launch["generation"] == stop["generation"] == i // 2 + 1
                and stop["status"] == 0 and stop["portFree"] is True and not stop.get("stderr", "").strip()
                and stop["owned"] and isinstance(stop["stopped"], list), "Unclean/unpaired service lifecycle")
        identity = launch["launcher"]
        require(type(identity["ProcessId"]) is int and identity["ProcessId"] > 0 and identity["Started"]
                and any(p["ProcessId"] == identity["ProcessId"] and p["Started"] == identity["Started"] for p in stop["owned"]),
                "Launcher identity not in owned cleanup set")
    return report


def r38_texts():
    selected = set()
    def excluded(name):
        n = name.casefold()
        return (n.startswith("r38-package") and n != PurePosixPath(REVIEW).name) or "integration" in n
    def consider(path):
        rel = path.relative_to(APP).as_posix()
        if path.suffix.lower() in TEXT and not excluded(path.name):
            local(rel)
            selected.add(rel)
    for entry in local("verification").iterdir():
        if not entry.name.casefold().startswith("r38-") or excluded(entry.name):
            continue
        local(entry.relative_to(APP).as_posix())
        if entry.is_file():
            consider(entry)
        elif entry.is_dir():
            for folder, dirs, files in os.walk(entry, followlinks=False):
                dirs[:] = [d for d in dirs if d.casefold() not in PRIVATE | SAMPLES and not excluded(d)]
                for d in dirs:
                    local((Path(folder) / d).relative_to(APP).as_posix())
                for name in files:
                    consider(Path(folder) / name)
    for entry in local("scripts").iterdir():
        if "r38" in entry.name.casefold() and entry.is_file():
            consider(entry)
    selected.add(SELF)
    required = {SELF, REVIEW, UNIT, UNIT_LOG, BUILD_LOG, UI, LIVE, VERIFIER, "scripts/test-r38-frontend.mjs",
                "verification/R38-DELIVERY.md", "verification/r38-portrait-handoff/REVIEW.md",
                "verification/r38-portrait-handoff/failed-01/results.json",
                "verification/r38-portrait-handoff/failed-01/runner.mjs",
                "verification/r38-portrait-handoff/failed-01/build.log",
                "verification/r38-portrait-handoff/failed-01/run.log"}
    require(required <= selected, "Missing final R38 text/script/docs: " + str(sorted(required - selected)))
    return selected


def assemble(sources, dist, extras):
    contents = dict(FROZEN)
    for name in list(contents):
        rel = name.removeprefix("studio-app/")
        if name.startswith("studio-app/") and (rel.startswith("frontend/dist/")
                or (rel.startswith(("frontend/src/", "frontend/tests/")) and rel not in sources)):
            del contents[name]
    for rel in sorted(set(sources) | set(dist) | extras | {BASE_RECORD}):
        if rel in extras or rel == BASE_RECORD:
            text(rel)
        contents["studio-app/" + rel] = checked_current(rel)
    contents["studio-app/" + JAR] = read(JAR)
    documents = {}
    for name in DOCS:
        text(name, PROJECT)
        raw = read(name, PROJECT)
        contents[name] = raw
        documents[name] = sha(raw)
    require(len(contents) == len({p.casefold() for p in contents}), "Output member paths collide")
    bundled = {p.removeprefix("studio-app/"): sha(raw) for p, raw in contents.items()
               if p.startswith("studio-app/") and source_member(p.removeprefix("studio-app/"))}
    require(bundled == {p: h for p, h in sources.items() if source_member(p)}, "Bundled source inventory differs")
    for name, digest in sources.items():
        require(sha(contents["studio-app/" + name]) == digest, "Bundled source/config hash differs")
    return contents, documents


def ports_free():
    for port in (8080, 15173):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
            if os.name == "nt":
                probe.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
            probe.bind(("127.0.0.1", port))  # Bind/release only; no service or process control.


def recheck(extras):
    for path, expected in list(READS.items()):
        raw = read(path.relative_to(PROJECT).as_posix(), PROJECT)
        require({"bytes": len(raw), "sha256": sha(raw)} == expected, "Input changed during freeze: " + str(path))
    for (folder, source), expected in list(TREES.items()):
        require(tree(folder, source) == expected, "Tree changed during freeze: " + folder)
    require(r38_texts() == extras, "R38 evidence/script inventory changed")
    ports_free()


def json_bytes(value):
    return (json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode("utf-8")


def main():
    require(len(sys.argv) == 1, "No arguments/gate overrides supported")
    dest, receipt = local(DEST), local(RESULT)
    require(not os.path.lexists(dest) and not os.path.lexists(receipt), "Both R38 outputs must be absent; never overwrite")
    require(dest.parent.is_dir() and receipt.parent.is_dir(), "Output parent directory missing")
    old = verify_base()
    sources, inherited = verify_sources_and_inheritance(old)
    frontend, ui = verify_frontend(sources), verify_ui(sources)
    dist, migrations, jar_hash = verify_build()
    live = verify_live(sources, dist, jar_hash)
    extras = r38_texts()
    contents, documents = assemble(sources, dist, extras)
    evidence_hashes = {p: sha(read(p)) for p in sorted(extras | {UI_CONFIG, REBUILD, BASE_RECORD})}
    manifest = {
        "release": "R38-local-web", "createdAt": datetime.now(timezone.utc).isoformat(),
        "basis": {"release": "R37-local-web", "archive": BASE, "archiveBytes": BASE_BYTES, "archiveSha256": BASE_SHA,
                  "recordPath": BASE_RECORD, "recordSha256": sha(read(BASE_RECORD)),
                  "externalIntegrationPath": BASE_INTEGRATION, "externalIntegrationSha256": sha(read(BASE_INTEGRATION))},
        "changesFromR37": [{"path": p, "beforeSha256": sha(FROZEN[p]), "afterSha256": sha(raw)}
                           for p, raw in sorted(contents.items()) if p in FROZEN and raw != FROZEN[p]],
        "omittedFromR37": sorted(set(FROZEN) - set(contents)), "additionsToR37": sorted(set(contents) - set(FROZEN)),
        "tests": {"frontend": frontend["tests"], "java": 1170, "worker": 2236, "httpExpected": ui["expected"], "liveChecks": 8},
        "testEvidence": {"frontend": frontend, "http": ui, **inherited},
        "evidenceBindings": {
            "unit": {"path": UNIT, "sha256": sha(read(UNIT)), "finalLog": UNIT_LOG},
            "inheritedUnit": {"path": OLD_UNIT, "sha256": sha(read(OLD_UNIT))},
            "build": {"path": BUILD_LOG, "sha256": sha(read(BUILD_LOG)), "script": REBUILD, "javaTestsSkipped": True},
            "http": {"path": UI, "sha256": sha(read(UI)), "config": UI_CONFIG},
            "live": {"path": LIVE, "sha256": sha(read(LIVE)), "checks": [c["name"] for c in live["checks"]]},
            "runner": {"path": VERIFIER, "sha256": sha(read(VERIFIER))},
            "sourceHashes": sources, "evidenceHashes": evidence_hashes, "documentHashes": documents,
            "jarSha256": jar_hash, "distHashes": dist, "migrationHashes": migrations,
            "liveRuntimeFiles": live["before"]["runtime"]["files"],
            "limitations": [
                "Java 1170 is inherited from R37; Worker 2236 from R33 via R37. Neither suite was rerun by R38 packaging.",
                "Frontend/HTTP details, file coverage and freshness are checked; reporters contain no execution-time source hashes.",
                "Live binds current source/runtime/dist/JAR hashes. Embedded resources match byte-for-byte; this is not reproducible-build proof.",
                "Only published live/HTTP reports are read; .run originals, data, samples and screenshots are not collected or followed.",
                "Production/sample isolation is reported before/after identity evidence; packaging does not scan production or excluded images.",
                "HTTP fixtures certify UI state only. Historical R37 members/evidence are preserved, not rerun.",
            ]},
        "inputs": {p.relative_to(PROJECT).as_posix(): value for p, value in sorted(READS.items())},
        "files": [{"path": p, "size": len(raw), "sha256": sha(raw)} for p, raw in sorted(contents.items())],
    }
    manifest_raw = json_bytes(manifest)
    recheck(extras)
    require(not os.path.lexists(dest) and not os.path.lexists(receipt), "R38 output appeared during gate")
    # Reserve both names before writing. Never unlink/replace old or partial outputs.
    with dest.open("xb") as stream, receipt.open("xb") as record_stream:
        try:
            prefix = dest.stem + "/"
            with zipfile.ZipFile(stream, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as bundle:
                for name, raw in sorted(contents.items()):
                    bundle.writestr(prefix + name, raw)
                bundle.writestr(prefix + "release-manifest.json", manifest_raw)
            stream.flush()
            os.fsync(stream.fileno())
            with zipfile.ZipFile(dest) as bundle:
                require(set(zip_index(bundle)) == {prefix + p for p in contents} | {prefix + "release-manifest.json"},
                        "R38 ZIP readback member set differs")
                require(bundle.read(prefix + "release-manifest.json") == manifest_raw, "R38 embedded manifest differs")
                for item in manifest["files"]:
                    raw = bundle.read(prefix + item["path"])
                    require(raw == contents[item["path"]] and len(raw) == item["size"] and sha(raw) == item["sha256"],
                            "R38 full member readback differs: " + item["path"])
            recheck(extras)
            archive_raw = dest.read_bytes()
            result = {"status": "passed", "archive": str(dest), "bytes": len(archive_raw), "sha256": sha(archive_raw),
                      "files": len(contents), "contentsVerified": True, "allMembersReadAndHashed": True,
                      "inputsRechecked": True, "portsFree": [8080, 15173],
                      "manifestSha256": sha(manifest_raw), "manifest": manifest}
            record_raw = json_bytes(result)
            record_stream.write(record_raw)
            record_stream.flush()
            os.fsync(record_stream.fileno())
            require(receipt.read_bytes() == record_raw and sha(dest.read_bytes()) == result["sha256"], "Final output readback differs")
            recheck(extras)
        except BaseException as error:
            # Invalidate only our exclusively created receipt, never leave a known false passed status.
            record_stream.seek(0)
            record_stream.truncate()
            record_stream.write(json_bytes({"status": "failed", "archive": str(dest), "error": str(error),
                                            "partialOutputsRetained": True}))
            record_stream.flush()
            os.fsync(record_stream.fileno())
            raise
    print(json.dumps({k: v for k, v in result.items() if k != "manifest"}, ensure_ascii=False))


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print("R38 package gate refused: " + str(error), file=sys.stderr)
        raise SystemExit(1) from error
