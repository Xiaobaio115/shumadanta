"""Freeze an independently gated R36 web release. Never run historical verifiers.

Only main() publishes files. Missing/live-pending evidence fails closed. Validation
reads metadata and build inputs; it neither starts services nor opens user data.
"""
from __future__ import annotations

from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import stat
import sys
import xml.etree.ElementTree as ET
import zipfile

APP = Path(__file__).resolve().parents[1]
PROJECT = APP.parent
BASE_RECORD = "verification/r35-package.json"
BASE_ARCHIVE = "releases/digitaltart-r35-local-web.zip"
BASE_SHA256 = "e50e02c5049a1582a330a666d465fd94857fbe2b6da77f143063d05a6cdbad46"
DEST = "releases/digitaltart-r36-local-web.zip"
RESULT = "verification/r36-package.json"
UNIT = "verification/r36-tests-runtime.json"
LIVE = "verification/r36-session-recovery/results.json"
LIVE_SHA256 = "cf76e541d8c1d1c6d4799911f5314779fbb88ad97edc602968233f07151f16bb"
VERIFIER = "scripts/verify-r36-session-recovery.mjs"
JAR = "backend/target/studio-backend-0.1.0.jar"
CLIENT = "frontend/src/api/client.ts"
BUILD = "verification/r36-build-binding.json"
INITIAL_SCRIPT = "verification/r36-session-recovery/initial-script.mjs"
EXPORT_LABEL_FIXED_SCRIPT = "verification/r36-session-recovery/export-label-fixed-script.mjs"
OLD_SCRIPTS = frozenset((INITIAL_SCRIPT, EXPORT_LABEL_FIXED_SCRIPT))
FAILURE_REPORTS = ("verification/r36-session-recovery/sandbox-failure.json",
                   "verification/r36-session-recovery/export-label-failure.json",
                   "verification/r36-session-recovery/task-center-failure.json")
TASK_CENTER_LOG = "verification/r36-session-recovery/task-center-failure.log"
ACCEPTED_LOG = "verification/r36-session-recovery-accepted.log"
FINAL_EVIDENCE = frozenset((LIVE, VERIFIER, *FAILURE_REPORTS, *OLD_SCRIPTS, ACCEPTED_LOG))
R36_DOCUMENTS = frozenset((
    "verification/r36-package-gate-review.md", "verification/r36-client-review.md",
    "verification/R36-SESSION-RECOVERY.md", "verification/R36-DELIVERY.md",
    "verification/r36-session-recovery/REVIEW.md",
))
CURRENT_DOCUMENTS = frozenset((
    "交付使用说明.md", "studio-app/contracts/M2-M3-EXIT-AUDIT.md",
    "studio-app/contracts/NEXT-M2-M3-QUALITY-CLOSURE.md",
))
PROJECT_ADDITIONS = frozenset(("outputs/project-plan/07-阶段与交付进度.md",))
WORKER_FOLDERS = ("worker/studio_worker", "worker/tests", "worker/models")
SOURCE_FOLDERS = ("frontend/src", "frontend/tests", "backend/src", *WORKER_FOLDERS,
                  "frontend/public", "database/migrations")
SOURCE_FILES = (
    "backend/pom.xml", "frontend/index.html", "frontend/package-lock.json",
    "frontend/package.json", "frontend/playwright.config.ts",
    "frontend/playwright.r3.config.ts", "frontend/playwright.r4.config.ts",
    "frontend/playwright.r5.config.ts", "frontend/tsconfig.json",
    "frontend/vite.config.ts", "frontend/vitest.config.ts", "package-lock.json",
    "package.json", "scripts/build.mjs", "scripts/dev.mjs", "scripts/doctor.mjs",
    "scripts/environment.mjs", "scripts/start.mjs", "worker/requirements.txt",
)
UNIT_EVIDENCE = frozenset((
    "verification/r36-build.log", "verification/r36-build-approved.log",
    "verification/r36-typecheck.log", "verification/r36-frontend-tests.json",
    "verification/r36-frontend-tests.log", BUILD, "verification/r33-worker-tests.xml",
))
ADDITIONS = frozenset((
    CLIENT, "frontend/tests/session-recovery-api.test.ts",
    "backend/src/test/java/cn/digitaltart/studio/LocalSessionRecoveryTest.java",
    "scripts/package-r36-release.py", UNIT, BASE_RECORD, TASK_CENTER_LOG,
    "verification/r36-session-recovery-initial.log",
    "verification/r36-session-recovery-run.log",
    "verification/r36-session-recovery-final.log",
    *FINAL_EVIDENCE, *R36_DOCUMENTS, *UNIT_EVIDENCE,
))
# Explicit omissions implement the no-screenshot requirement without touching R35.
BASE_SCREENSHOTS = frozenset((
    "studio-app/verification/r15-professional-refined.png",
    "studio-app/verification/r15-easy-mode.png",
))
COUNTS = ("tests", "failures", "errors", "skipped")
RUNTIME_FILES = frozenset((JAR, CLIENT, VERIFIER, "scripts/start.mjs",
                           "scripts/dev.mjs", "scripts/environment.mjs", "scripts/doctor.mjs"))
PHOTO_SUFFIXES = frozenset((".png", ".jpg", ".jpeg", ".webp", ".gif", ".tif",
                            ".tiff", ".heic", ".avif", ".arw", ".nef", ".dng", ".cr2", ".cr3"))
PUBLIC_PHOTOS = frozenset(("samples/astronaut.png", "samples/chelsea.png", "samples/coffee.png"))
READ_HASHES: dict[str, str] = {}


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def relative_name(name):
    require(isinstance(name, str) and bool(name), "Empty/non-string path")
    require(not any(ord(c) < 32 or ord(c) == 127 for c in name), "Control character in path")
    require(not any(c in name for c in '\\:<>"|?*'), "Unsafe path: " + name)
    pure = PurePosixPath(name)
    require(bool(pure.parts) and not pure.is_absolute() and pure.as_posix() == name, "Noncanonical path: " + name)
    for part in pure.parts:
        require(part not in (".", "..") and not part.endswith((".", " ")),
                "Unsafe component: " + name)
        require(not re.fullmatch(r"(?i)(CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])(?:\..*)?", part),
                "Reserved component: " + name)
    return pure


def no_link(path):
    if not os.path.lexists(path):
        return
    info = path.lstat()
    require(not stat.S_ISLNK(info.st_mode) and
            not (getattr(info, "st_file_attributes", 0) & 0x400),
            "Linked/reparse path: " + str(path))


def local(name, root=APP):
    pure = relative_name(name)
    current = root
    # Check ancestors as well as the final component, including nonexistent outputs.
    for ancestor in reversed((root, *root.parents)):
        no_link(ancestor)
    for part in pure.parts:
        current /= part
        no_link(current)
    require(current.resolve().is_relative_to(root.resolve()), "Escaping path: " + name)
    return current


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def remember(name, value):
    relative_name(name)
    require(isinstance(value, str) and re.fullmatch(r"[0-9a-f]{64}", value),
            "Invalid SHA256: " + name)
    require(name not in READ_HASHES or READ_HASHES[name] == value,
            "Input changed during gate: " + name)
    READ_HASHES[name] = value
    return value


def bind(name, expected=None):
    value = digest(local(name))
    require(expected is None or value == expected, "SHA256 mismatch: " + name)
    return remember(name, value)


def raw_file(name):
    raw = local(name).read_bytes()
    remember(name, sha(raw))
    return raw


def read_text(name):
    raw = raw_file(name)
    text = raw.decode("utf-16") if raw.startswith((b"\xff\xfe", b"\xfe\xff")) else raw.decode("utf-8-sig")
    require(bool(text.strip()) and "\x00" not in text, "Empty/non-text metadata: " + name)
    return text


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, "Duplicate JSON key: " + key)
        result[key] = value
    return result


def decode_json(raw):
    return json.loads(raw.decode("utf-8-sig"), object_pairs_hook=unique_object,
                      parse_constant=lambda value: require(False, "Nonfinite JSON: " + value))


def read_json(name):
    result = decode_json(raw_file(name))
    require(isinstance(result, dict), "Expected JSON object: " + name)
    return result


def verify_hashes(values):
    require(isinstance(values, dict) and bool(values), "Empty/missing hash map")
    folded = set()
    for name, expected in values.items():
        relative_name(name)
        require(name.casefold() not in folded, "Case-colliding paths: " + name)
        folded.add(name.casefold())
        require(isinstance(expected, str) and re.fullmatch(r"[0-9a-f]{64}", expected),
                "Invalid SHA256: " + name)
        bind(name, expected)


def tree(folder, python_only=False, source=False):
    root = local(folder)
    require(root.is_dir(), "Missing directory: " + folder)
    directories, files, folded = [], {}, set()

    def walk(directory):
        for item in sorted(directory.iterdir(), key=lambda p: p.name):
            no_link(item)
            name = item.relative_to(root).as_posix()
            relative_name(name)
            require(name.casefold() not in folded, "Case-colliding tree: " + folder + "/" + name)
            folded.add(name.casefold())
            if source and (item.name == "__pycache__" or item.suffix == ".pyc"):
                continue
            if item.is_dir():
                directories.append(name)
                walk(item)
            else:
                require(item.is_file(), "Nonregular input: " + str(item))
                if not python_only or item.suffix == ".py":
                    files[name] = {"bytes": item.stat().st_size, "sha256": digest(item)}
    walk(root)
    return {"exists": True, "directories": sorted(directories), "files": files}


def hashes(snapshot):
    return {name: record["sha256"] for name, record in snapshot["files"].items()}


def source_inventory():
    result = set(SOURCE_FILES)
    for folder in SOURCE_FOLDERS:
        result.update(folder + "/" + name for name in tree(folder, source=True)["files"])
    return result


def worker_subset(values):
    return {p: h for p, h in values.items() if p.startswith(tuple(f + "/" for f in WORKER_FOLDERS))}


def java_inventory():
    paths = set()
    for name in tree("verification/r36-java-tests")["files"]:
        require("/" not in name and name.startswith("TEST-") and name.endswith(".xml"),
                "Unexpected Java evidence: " + name)
        paths.add("verification/r36-java-tests/" + name)
    require(len(paths) == 44, "Expected exactly 44 R36 Java test XML files")
    return paths


def verify_unit():
    unit = read_json(UNIT)
    require(unit["status"] == "passed", "Final R36 unit/live record is not passed")
    require(unit["frontend"] == {"tests": 1117, "passed": 1117, "failed": 0}, "Frontend totals differ")
    require(unit["java"] == dict(zip(COUNTS, (1170, 0, 0, 0))), "Java totals differ")
    worker = unit["worker"]
    require(all(worker[k] == v for k, v in zip(COUNTS, (2236, 0, 0, 0))), "Worker totals differ")
    require(worker["notRerunThisIncrement"] is True and worker["currentInventoryMatchesR35"] is True
            and worker["evidenceMode"] == "inherited-identical-R33-source-models-tests", "Worker inheritance missing")
    require(len(unit["sourceHashes"]) == 399 and set(unit["sourceHashes"]) == source_inventory(),
            "R36 399-file source inventory differs")
    java_paths = java_inventory()
    required = UNIT_EVIDENCE | java_paths | FINAL_EVIDENCE
    require(len(required) == 59 and set(unit["evidenceHashes"]) == required,
            "Expected exactly the 59 final R36 evidence paths")
    verify_hashes(unit["sourceHashes"])
    verify_hashes(unit["evidenceHashes"])
    for release in (33, 35):
        previous = read_json(f"verification/r{release}-tests-runtime.json")
        require(previous["status"] == "passed", "Inherited worker record not passed")
        require(worker_subset(unit["sourceHashes"]) == worker_subset(previous["sourceHashes"]),
                f"R{release} worker source/model/test inventory or hash differs")
        require(all(worker[k] == previous["worker"][k] for k in COUNTS), "Inherited worker counts differ")
        require(unit["evidenceHashes"]["verification/r33-worker-tests.xml"] ==
                previous["evidenceHashes"]["verification/r33-worker-tests.xml"], "Inherited worker XML differs")
    inherited_xml = ET.fromstring(raw_file("verification/r33-worker-tests.xml"))
    require(inherited_xml.tag == "testsuites" and len(inherited_xml) > 0
            and all(suite.tag == "testsuite" for suite in inherited_xml), "Unexpected inherited Worker XML")
    require({key: sum(int(suite.attrib[key]) for suite in inherited_xml) for key in COUNTS}
            == {key: worker[key] for key in COUNTS}, "Inherited Worker XML counts differ")
    front = read_json("verification/r36-frontend-tests.json")
    require(front["success"] is True and front["numTotalTests"] == front["numPassedTests"] == 1117,
            "Frontend raw result not passed")
    require(all(front[k] == 0 for k in ("numFailedTests", "numPendingTests", "numTodoTests")),
            "Frontend failed/pending/todo tests")
    totals = dict.fromkeys(COUNTS, 0)
    for path in sorted(java_paths):
        suite = ET.fromstring(raw_file(path))
        require(suite.tag == "testsuite", "Unexpected Java XML root: " + path)
        for key in totals:
            totals[key] += int(suite.attrib[key])
    require(totals == unit["java"], "Java XML inventory/counts differ from record")
    text = read_text("verification/r36-build-approved.log")
    require(all(s in text for s in ("BUILD SUCCESS", "vue-tsc --noEmit", "vite build", "built in")),
            "Approved production build did not finish")
    bind(JAR, unit["jarSha256"])
    return unit, java_paths


def verify_build(unit):
    build = read_json(BUILD)
    require(build["status"] == "passed" and build["jarSha256"] == unit["jarSha256"], "Build/JAR binding differs")
    require(build["clientSha256"] == unit["sourceHashes"][CLIENT], "Build/client binding differs")
    web = hashes(tree("frontend/dist"))
    migrations = hashes(tree("database/migrations"))
    public = hashes(tree("frontend/public"))
    require(web and web == build["web"] and migrations == build["migrations"], "Build resource inventory/hash differs")
    require(all(web.get(p) == h for p, h in public.items()), "Public files differ from dist")
    require({p for p in web if PurePosixPath(p).suffix.lower() in PHOTO_SUFFIXES} == PUBLIC_PHOTOS,
            "Unexpected photo/image in production dist")
    with zipfile.ZipFile(local(JAR)) as jar:
        names = jar.namelist()
        require(len(names) == len(set(names)), "Duplicate JAR entry")
        for prefix, expected in (("BOOT-INF/classes/static/", web),
                                 ("BOOT-INF/classes/db/migrations/", migrations)):
            actual = {}
            for name in names:
                if name.startswith(prefix) and not name.endswith("/"):
                    rel = name.removeprefix(prefix)
                    relative_name(rel)
                    actual[rel] = sha(jar.read(name))
            require(actual == expected, "JAR embedded resource inventory/bytes differ: " + prefix)
    for folder, values in (("frontend/dist", web), ("database/migrations", migrations), ("frontend/public", public)):
        verify_hashes({folder + "/" + name: value for name, value in values.items()})
    return {"web": web, "migrations": migrations, "public": public}


def archive_index(bundle):
    result, folded = {}, set()
    for info in bundle.infolist():
        require(not info.is_dir(), "Unexpected directory ZIP entry: " + info.filename)
        relative_name(info.filename)
        mode = info.external_attr >> 16
        require(not stat.S_ISLNK(mode), "Linked ZIP entry: " + info.filename)
        require(info.filename.casefold() not in folded, "Duplicate/colliding ZIP entry: " + info.filename)
        folded.add(info.filename.casefold())
        result[info.filename] = info
    return result


def controlled_name(name, inherited=False):
    relative_name(name)
    parts = PurePosixPath(name).parts
    bad = {".run", "data", "node_modules", ".git", ".venv", "__pycache__",
           "browser-profile", "browser-profiles", "profile", "profiles", "screenshots"}
    require(not any(p.casefold() in bad for p in parts), "Private/runtime path in bundle: " + name)
    require(PurePosixPath(name).suffix.lower() not in {".db", ".sqlite", ".sqlite3", ".pyc", ".arw", ".nef", ".dng"},
            "Data file in bundle: " + name)
    if name.startswith("studio-app/verification/"):
        require(name in {"studio-app/" + p for p in OLD_SCRIPTS} or
                PurePosixPath(name).suffix.lower() in {".json", ".xml", ".log", ".md", ".txt"},
                "Only metadata evidence may be bundled: " + name)
    if not inherited:
        require(not any("profile" in p.lower() or "screenshot" in p.lower() for p in parts),
                "Profile/screenshot addition: " + name)


def mutable_base(name, unit):
    if name in CURRENT_DOCUMENTS:
        return True
    return name == "studio-app/" + JAR or (name.startswith("studio-app/") and
            name.removeprefix("studio-app/") in unit["sourceHashes"])


def verify_base(unit, build):
    base = read_json(BASE_RECORD)
    require(base["status"] == "passed" and base["contentsVerified"] is True and base["sha256"] == BASE_SHA256,
            "R35 package record is not the frozen original")
    original = local(BASE_ARCHIVE)
    require(Path(base["archive"]).resolve() == original.resolve(), "R35 archive path differs")
    require(original.stat().st_size == base["bytes"], "R35 archive size differs")
    bind(BASE_ARCHIVE, BASE_SHA256)
    contents, changes, old_paths = {}, [], set()
    with zipfile.ZipFile(original) as bundle:
        entries = archive_index(bundle)
        prefix = original.stem + "/"
        embedded = decode_json(bundle.read(prefix + "release-manifest.json"))
        require(embedded == base["manifest"] and embedded["release"] == "R35-local-web", "R35 embedded manifest differs")
        for item in embedded["files"]:
            name = item["path"]
            relative_name(name)
            require(name.casefold() not in {p.casefold() for p in old_paths}, "Duplicate R35 manifest path")
            old_paths.add(name)
            raw = bundle.read(prefix + name)
            require(len(raw) == item["size"] and sha(raw) == item["sha256"], "R35 member hash/size differs: " + name)
            if name.startswith("studio-app/frontend/dist/"):
                continue  # Complete replacement, never open removed old dist paths.
            current = local(name, PROJECT).read_bytes()
            if name in BASE_SCREENSHOTS:
                require(sha(current) == item["sha256"], "Historical screenshot changed: " + name)
                remember(name.removeprefix("studio-app/"), sha(current))
                continue
            controlled_name(name, inherited=True)
            if raw != current:
                require(mutable_base(name, unit), "Frozen historical input changed: " + name)
                changes.append({"path": name, "beforeSha256": sha(raw), "afterSha256": sha(current)})
            if name.startswith("studio-app/"):
                remember(name.removeprefix("studio-app/"), sha(current))
            contents[name] = current
        require(BASE_SCREENSHOTS <= old_paths, "R35 screenshot exclusion inventory differs")
        require(set(entries) == {prefix + p for p in old_paths} | {prefix + "release-manifest.json"}
                and base["files"] == len(old_paths), "R35 ZIP/manifest inventory differs")
        frozen_public = embedded["evidenceBindings"]["sourceProvenance"]["publicAssetHashes"]
        require(all(build["public"].get(p) == frozen_public[p] for p in PUBLIC_PHOTOS),
                "Bundled sample photos differ from frozen R35 assets")
    return base, contents, changes


# Names and fields below follow the completed R36 runner, not R35 acceptance.
LIVE_CHECKS = (
    "preflight: free port, inspectable identities, isolated data and input fingerprints",
    "two safe samples imported through the UI; one page and realm locked",
    "restart one: original save button retries stale nonce once and creates one revision",
    "restart two: original export button retries once; one batch and one job per selected photo",
    "surviving undo/redo works; no delayed duplicate save or export",
)


def timestamp(value):
    require(isinstance(value, str), "Missing timestamp")
    parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    require(parsed.tzinfo is not None, "Unzoned timestamp")
    return parsed


def snapshot(value):
    """Validate a recorded fingerprint without opening its data/photograph paths."""
    require(isinstance(value, dict) and set(value) == {"exists", "directories", "files"},
            "Unexpected fingerprint schema")
    require(type(value["exists"]) is bool and isinstance(value["directories"], list)
            and isinstance(value["files"], dict), "Invalid fingerprint types")
    names = value["directories"] + list(value["files"])
    require(len({name.casefold() for name in names}) == len(names), "Duplicate fingerprint paths")
    for name in names:
        relative_name(name)
    for item in value["files"].values():
        require(set(item) == {"bytes", "sha256"} and type(item["bytes"]) is int and item["bytes"] >= 0
                and isinstance(item["sha256"], str) and re.fullmatch(r"[0-9a-f]{64}", item["sha256"]),
                "Invalid fingerprint file record")
    if not value["exists"]:
        require(not names, "Nonexistent fingerprint contains files")
    return {**value, "directories": sorted(value["directories"])}


def verify_wire(report, wire, generation, path):
    network = report["network"]
    by_id = {entry["id"]: entry for entry in network}
    require(len(by_id) == len(network), "Duplicate live network IDs")
    first, bootstrap, second = (by_id[wire[key]] for key in ("rejected", "bootstrap", "retried"))
    require(first["method"] == second["method"] == "POST" and first["path"] == second["path"] == path,
            "Replay path/method differs")
    require(first["generation"] == second["generation"] == bootstrap["generation"] == generation,
            "Replay belongs to another generation")
    require(first["status"] == 403 and first["response"]["error"]["code"] == "NONCE_REQUIRED"
            and 200 <= second["status"] < 300 and "data" in second["response"], "Replay did not recover")
    require(bootstrap["method"] == "GET" and bootstrap["status"] == 200
            and bootstrap["path"] == "/api/v1/system/bootstrap", "Missing successful bootstrap")
    for entry in (first, bootstrap, second):
        require(entry["complete"] is True and not any(entry.get(k) for k in ("failure", "responseReadError")),
                "Incomplete replay network record")
    require(first["requestOrder"] < first["responseOrder"] < bootstrap["requestOrder"]
            < bootstrap["responseOrder"] < second["requestOrder"] < second["responseOrder"], "Replay order differs")
    old_nonce, new_nonce = first["headers"]["x-studio-nonce"], second["headers"]["x-studio-nonce"]
    require(old_nonce and new_nonce and old_nonce != new_nonce
            and "x-studio-nonce" not in bootstrap["headers"]
            and bootstrap["response"]["data"]["nonce"] == new_nonce, "Nonce transition differs")
    require(wire["oldNonceSha256"] == sha(old_nonce.encode()) and wire["newNonceSha256"] == sha(new_nonce.encode()),
            "Nonce fingerprints differ")
    without_nonce = lambda headers: {k: v for k, v in headers.items() if k != "x-studio-nonce"}
    require(without_nonce(first["headers"]) == without_nonce(second["headers"])
            and wire["sameHeadersExceptNonce"] is True, "Replay changed request headers")
    require(isinstance(first["body"], str) and first["body"] and first["body"] == second["body"],
            "Replay changed request body")
    body = first["body"].encode("utf-8")
    require(first["bodyBytes"] == second["bodyBytes"] == len(body)
            and first["bodySha256"] == second["bodySha256"] == wire["bodySha256"] == sha(body),
            "Replay body fingerprint differs")
    attempts = [e["id"] for e in network if e["generation"] == generation and e["method"] == "POST" and e["path"] == path]
    require(attempts == [first["id"], second["id"]], "More than one replay for intended operation")
    boots = [e["id"] for e in network if e["generation"] == generation and e["path"] == "/api/v1/system/bootstrap"
             and e["requestOrder"] < second["requestOrder"]]
    require(boots == [bootstrap["id"]], "Unexpected bootstrap before replay")
    if generation == 2:
        require(first["headers"].get("if-match") and wire["ifMatch"] == first["headers"]["if-match"],
                "Save If-Match missing")
    else:
        require(first["headers"].get("idempotency-key") and wire["idempotencyKey"] == first["headers"]["idempotency-key"],
                "Export idempotency key missing")


def original_report_path(report):
    run_dir = Path(report["runDir"])
    require(run_dir.is_absolute() and run_dir.parent == APP / ".run"
            and re.fullmatch(r"r36-session-recovery-[0-9]+-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}", run_dir.name),
            "Untrusted live runDir")
    rel = ".run/" + run_dir.name
    require(local(rel) == run_dir and Path(report["dataDir"]) == run_dir / "data", "Untrusted isolated dataDir")
    return rel + "/report.json"


def verify_failures(live):
    # Failed attempts remain failure evidence, independent of the successful gate.
    for name in OLD_SCRIPTS:
        read_text(name)
    results = {}
    for name in FAILURE_REPORTS:
        report = read_json(name)
        require(report["status"] == "failed" and report.get("error"), "Historical failure was relabeled: " + name)
        require(timestamp(report["startedAt"]) < timestamp(report["finishedAt"]) <= timestamp(live["startedAt"]),
                "Historical failure chronology differs")
        require(read_json(original_report_path(report)) == report, "Historical failure differs from original run: " + name)
        require(report["port8080FinallyFree"] is True and not report.get("cleanupErrors"), "Historical cleanup failed")
        entry = {"sha256": READ_HASHES[name], "status": "failed", "runDir": report["runDir"],
                 "checks": [{"name": c["name"], "passed": c["passed"]} for c in report["checks"]]}
        results[name] = entry
        if name.endswith("/sandbox-failure.json"):
            require(report["lifecycle"] == [] and len(report["checks"]) == 1
                    and report["checks"][0]["name"] == LIVE_CHECKS[0]
                    and report["checks"][0]["passed"] is False
                    and "Cannot inspect process identities" in report["error"], "Sandbox failure schema differs")
            # This preflight failure never reached production/runtime snapshots.
            continue
        isolation = report["isolation"]
        require(all(isolation[k] is True for k in ("productionUnchanged", "samplesUnchanged", "runtimeUnchanged",
                                                   "port8080InitiallyFree")), "Failed attempt changed isolated inputs")
        require(snapshot(isolation["productionBefore"]) == snapshot(isolation["productionAfter"]),
                "Failed attempt production metadata differs")
        if name.endswith("/export-label-failure.json"):
            require(tuple(c["name"] for c in report["checks"]) == LIVE_CHECKS[:4]
                    and all(c["passed"] is True for c in report["checks"][:3])
                    and report["checks"][3]["passed"] is False
                    and "getByLabel" in report["error"] and "exported" not in report, "Export-label failure schema differs")
            script = INITIAL_SCRIPT
        else:
            require(tuple(c["name"] for c in report["checks"]) == LIVE_CHECKS
                    and all(c["passed"] is True for c in report["checks"][:4])
                    and report["checks"][4]["passed"] is False
                    and "重做草稿操作" in report["error"] and "intercepts pointer events" in report["error"],
                    "Task-center failure must retain its failed undo/redo step")
            require(report["checks"][2]["details"]["wire"] == report["saved"]["wire"]
                    and report["checks"][3]["details"]["wire"] == report["exported"]["wire"],
                    "Task-center failure lost its observed save/export evidence")
            verify_wire(report, report["saved"]["wire"], 2,
                        "/api/v1/photos/" + report["imported"]["targetId"] + "/revisions")
            verify_wire(report, report["exported"]["wire"], 3, "/api/v1/export-batches")
            script = EXPORT_LABEL_FIXED_SCRIPT
            log = read_text(TASK_CENTER_LOG)
            require("R36 failed: " + str(local(original_report_path(report))) in log.splitlines()
                    and "R36 passed:" not in log and "intercepts pointer events" in log
                    and "重做草稿操作" in log, "Task-center failure log does not describe this failed attempt")
            entry["log"] = {"path": TASK_CENTER_LOG, "sha256": READ_HASHES[TASK_CENTER_LOG]}
        require(isolation["runtimeBefore"]["files"][VERIFIER] == READ_HASHES[script], "Historical runner snapshot differs")
        entry["runnerSnapshot"] = {"path": script, "sha256": READ_HASHES[script]}
    return results


def verify_live(unit, build):
    bind(LIVE, LIVE_SHA256)
    report = read_json(LIVE)
    require(report["status"] == "passed", "Final live results are not passed")
    started, finished = timestamp(report["startedAt"]), timestamp(report["finishedAt"])
    require(started < finished <= datetime.now(timezone.utc), "Live result unfinished or future dated")
    require(not any(report.get(k) for k in ("error", "cleanupErrors", "launchError", "failureStateError",
                                            "screenshotError", "failureState")), "Unresolved live/cleanup failure")
    checks = report["checks"]
    require(tuple(c["name"] for c in checks) == LIVE_CHECKS and all(c["passed"] is True for c in checks),
            "Missing, renamed or failed live checks")
    require(all(started <= timestamp(c["startedAt"]) <= timestamp(c["finishedAt"]) <= finished
                and not c.get("error") for c in checks), "Unfinished/error live check")
    for field in ("pageErrors", "networkReadErrors", "readNonceViolations"):
        require(report[field] == [], "Live errors: " + field)
    # consoleErrors/requestFailures can contain expected browser messages around a
    # deliberate restart/403. Preserve them; do not invent an empty-array promise.
    require(isinstance(report["consoleErrors"], list) and isinstance(report["requestFailures"], list),
            "Missing live browser diagnostics")
    require(report["port8080FinallyFree"] is True, "Live cleanup did not free port 8080")
    run_dir = Path(report["runDir"])
    # Read only the metadata report; never scan .run, its data, profiles or screenshots.
    original = original_report_path(report)
    bind(original, LIVE_SHA256)
    require(read_json(original) == report, "Published results differ from final original run report")
    accepted = read_text(ACCEPTED_LOG)
    require("R36 passed: " + str(local(original)) in accepted.splitlines() and "R36 failed:" not in accepted
            and all("检查 · " + name in accepted.splitlines() for name in LIVE_CHECKS),
            "Accepted console log is not the final five-check run")
    isolation = report["isolation"]
    require(all(isolation[k] is True for k in ("productionUnchanged", "samplesUnchanged", "runtimeUnchanged",
                                               "port8080InitiallyFree")), "Live isolation not passed")
    require(snapshot(isolation["productionBefore"]) == snapshot(isolation["productionAfter"]),
            "Production data before/after metadata differs")
    runtime = isolation["runtimeBefore"]
    require(set(runtime) == {"files", "web", "worker"} and set(runtime["files"]) == RUNTIME_FILES,
            "Incomplete live runtime inventory")
    verify_hashes(runtime["files"])
    require(runtime["files"][JAR] == unit["jarSha256"] and runtime["files"][CLIENT] == unit["sourceHashes"][CLIENT],
            "Live ran a different client/build")
    require(snapshot(runtime["web"]) == tree("frontend/dist") and hashes(runtime["web"]) == build["web"],
            "Live full web fingerprint differs")
    require(snapshot(runtime["worker"]) == tree("worker/studio_worker", python_only=True),
            "Live worker directory/file fingerprint differs")
    require({"worker/studio_worker/" + p: h for p, h in hashes(runtime["worker"]).items()} ==
            {p: h for p, h in unit["sourceHashes"].items() if p.startswith("worker/studio_worker/") and p.endswith(".py")},
            "Live worker differs from inherited tests")
    samples = isolation["samplesBefore"]
    require(set(samples) == {"coffee.png", "astronaut.png"}, "Unexpected live sample inventory")
    # Known samples only; no report-controlled file reads, and no photos added.
    for name, expected in samples.items():
        bind("assets/samples/" + name, expected)
        require(expected == build["public"]["samples/" + name], "Live sample differs from reviewed public sample")
    lifecycle = report["lifecycle"]
    require([(item["event"], item["generation"]) for item in lifecycle] ==
            [(event, gen) for gen in (1, 2, 3) for event in ("launching", "started", "stopped")],
            "Live must launch/stop three generations (two real restarts)")
    process_roots = []
    for item in lifecycle:
        if item["event"] == "launching":
            require(Path(item["dataDir"]) == run_dir / "data", "Lifecycle dataDir differs")
            root = item["root"]
            require(type(root["ProcessId"]) is int and root["ProcessId"] > 0 and root["Started"], "Missing process identity")
            process_roots.append((root["ProcessId"], root["Started"]))
        elif item["event"] == "started":
            health = item["health"]
            require(health["status"] == "UP" and health["databaseVersion"] == 3 and health["workerConfigured"] is True and health["workerOnline"] is True
                    and item["processes"], "Live generation not ready")
        else:
            require(item["remaining"] == [] and item["port8080Free"] is True and item["processes"]
                    and all(r["status"] in (0, 128) and not r.get("error") for r in item["results"]),
                    "Owned-process cleanup incomplete")
            require(timestamp(item["finishedAt"]) <= finished, "Cleanup is not final")
    require(len(set(process_roots)) == 3, "Restart process identities were reused")
    require(report["realm"]["token"] and not any(n["lockedRealm"] for n in report["navigations"]),
            "Original browser realm navigated after lock")
    require(report["getRequests"] > 0 and checks[4]["details"]["getRequestsWithoutNonce"] == report["getRequests"],
            "Missing GET-without-nonce observation")
    require(checks[2]["details"]["revisionDelta"] == 1
            and checks[2]["details"]["draftAndHistoryClearedBySuccessfulSave"] is True, "Save result incomplete")
    require(all(checks[3]["details"][k] == v for k, v in (("batchesAdded", 1), ("jobsAdded", 2), ("attempts", 2)))
            and checks[3]["details"]["draftAndHistoryPreserved"] is True, "Export result incomplete")
    require(checks[4]["details"]["realRestarts"] == 2 and checks[4]["details"]["undoRedoFunctional"] is True,
            "Undo/redo or real restart result incomplete")
    saved, exported = report["saved"], report["exported"]
    require(exported["beforeState"] == exported["afterState"], "Export lost draft/history/selection")
    for step in (saved, exported):
        for state in (step["beforeState"], step["afterState"]):
            require(state["url"] == report["realm"]["url"] and state["timeOrigin"] == report["realm"]["timeOrigin"],
                    "Page/JS realm changed")
    require(len(saved["after"]["revisions"]) == len(saved["before"]["revisions"]) + 1, "Duplicate/missing saved revision")
    for key, delta in (("batches", 1), ("items", 2), ("exportJobs", 2), ("exportAttempts", 2)):
        require(len(exported["after"][key]) == len(exported["before"][key]) + delta, "Export cardinality differs: " + key)
    for key in ("photos", "revisions"):
        require(exported["before"][key] == exported["after"][key], "Export changed " + key)
    require(report["finalInventory"]["activeJobs"] == [], "Live left active jobs")
    for key in ("photos", "revisions", "batches", "items", "exportJobs", "exportAttempts"):
        require(report["finalInventory"][key] == exported["after"][key], "Late duplicate effects: " + key)
    require(checks[2]["details"]["wire"] == saved["wire"] and checks[3]["details"]["wire"] == exported["wire"]
            and checks[4]["details"]["replays"] == [saved["wire"], exported["wire"]], "Replay sidecars differ")
    verify_wire(report, saved["wire"], 2, "/api/v1/photos/" + report["imported"]["targetId"] + "/revisions")
    verify_wire(report, exported["wire"], 3, "/api/v1/export-batches")
    forbidden = [entry for entry in report["network"] if entry.get("status") == 403]
    require(len(forbidden) == 2 and all(e["response"]["error"]["code"] == "NONCE_REQUIRED" for e in forbidden),
            "Unexpected live 403")
    return report


def add_inputs(contents, unit, java_paths, build):
    for name in sorted(PROJECT_ADDITIONS):
        controlled_name(name)
        require(name not in contents, "Explicit project addition unexpectedly exists in R35: " + name)
        contents[name] = local(name, PROJECT).read_bytes()
    for rel in sorted(ADDITIONS | java_paths):
        name = "studio-app/" + rel
        controlled_name(name)
        raw = raw_file(rel)
        if rel in unit["sourceHashes"]:
            require(sha(raw) == unit["sourceHashes"][rel], "Added source differs from tested source: " + rel)
        contents[name] = raw
    for name in list(contents):
        if name.startswith("studio-app/frontend/dist/"):
            del contents[name]
    for rel, expected in sorted(build["web"].items()):
        name = "studio-app/frontend/dist/" + rel
        controlled_name(name)
        raw = raw_file("frontend/dist/" + rel)
        require(sha(raw) == expected, "Dist changed: " + rel)
        contents[name] = raw
    require(len({name.casefold() for name in contents}) == len(contents), "Case-colliding package paths")
    for name, raw in contents.items():
        controlled_name(name, inherited=True)
        if name.startswith("studio-app/"):
            rel = name.removeprefix("studio-app/")
            if rel in unit["sourceHashes"]:
                require(sha(raw) == unit["sourceHashes"][rel], "Bundled source differs from record: " + rel)
            if rel in READ_HASHES:
                require(sha(raw) == READ_HASHES[rel], "Bundled evidence differs from verified bytes: " + rel)
    require(not (BASE_SCREENSHOTS & set(contents)), "Historical screenshots must be excluded")


def recheck(contents, unit, java_paths, build, live):
    require(len(unit["sourceHashes"]) == 399 and set(unit["sourceHashes"]) == source_inventory(),
            "Source inventory changed during packaging")
    require(java_inventory() == java_paths, "Java evidence inventory changed during packaging")
    for folder, expected in (("frontend/dist", build["web"]), ("frontend/public", build["public"]),
                             ("database/migrations", build["migrations"])):
        require(hashes(tree(folder)) == expected, "Resource inventory changed: " + folder)
    require(tree("worker/studio_worker", python_only=True) == snapshot(live["isolation"]["runtimeBefore"]["worker"]),
            "Worker runtime changed during packaging")
    verify_hashes(dict(READ_HASHES))
    for name, raw in contents.items():
        require(digest(local(name, PROJECT)) == sha(raw), "Bundled input changed during packaging: " + name)
    bind(BASE_ARCHIVE, BASE_SHA256)


def main():
    # Explicit exceptions (not assertions) keep every gate active under python -O.
    READ_HASHES.clear()
    dest, result_path = local(DEST), local(RESULT)
    require(not os.path.lexists(dest) and not os.path.lexists(result_path),
            "R36 archive and package record must BOTH be absent; nothing is overwritten")
    require(dest.parent.is_dir() and result_path.parent.is_dir(), "Release output directories are missing")
    unit, java_paths = verify_unit()
    build = verify_build(unit)
    live = verify_live(unit, build)
    failures = verify_failures(live)
    base, contents, changes = verify_base(unit, build)
    add_inputs(contents, unit, java_paths, build)
    manifest = {
        "release": "R36-local-web", "createdAt": datetime.now(timezone.utc).isoformat(),
        "basis": {"release": "R35-local-web", "archive": BASE_ARCHIVE, "archiveSha256": BASE_SHA256,
                  "recordPath": BASE_RECORD, "recordSha256": READ_HASHES[BASE_RECORD]},
        "changesFromR35": changes,
        "omittedFromR35": [{"path": p, "reason": "Historical screenshot excluded from metadata-only R36 evidence"}
                           for p in sorted(BASE_SCREENSHOTS)],
        "additionsToR35": sorted(p for p in contents if p not in {f["path"] for f in base["manifest"]["files"]}),
        "tests": {"frontend": 1117, "java": 1170, "worker": 2236, "liveChecks": len(LIVE_CHECKS),
                  "workerEvidence": "Inherited identical R33/R35 worker source/model/test directories; not rerun"},
        "scope": "Current R36 web increment: original-page nonce recovery across two real service restarts, "
                 "one save and one two-photo export, preserved request headers/body and surviving draft undo/redo. "
                 "No desktop delivery or new stage-exit certification.",
        "files": [{"path": name, "size": len(raw), "sha256": sha(raw)} for name, raw in sorted(contents.items())],
        "evidenceBindings": {
            "unitRecord": {"path": UNIT, "sha256": READ_HASHES[UNIT]},
            "liveRecord": {"path": LIVE, "sha256": READ_HASHES[LIVE], "checks": list(LIVE_CHECKS),
                           "originalRunReportSha256": READ_HASHES[".run/" + Path(live["runDir"]).name + "/report.json"]},
            "runner": {"path": VERIFIER, "sha256": READ_HASHES[VERIFIER]},
            "preservedFailures": failures,
            "historicalRunners": [{"path": p, "sha256": READ_HASHES[p]} for p in sorted(OLD_SCRIPTS)],
            "acceptedLog": {"path": ACCEPTED_LOG, "sha256": READ_HASHES[ACCEPTED_LOG]},
            "sourceFileCount": len(unit["sourceHashes"]), "sourceHashes": unit["sourceHashes"],
            "evidenceHashes": unit["evidenceHashes"], "jarSha256": unit["jarSha256"],
            "webHashes": build["web"], "migrationHashes": build["migrations"],
            "recordHashes": dict(READ_HASHES),
            "isolation": {key: live["isolation"][key] for key in
                          ("productionUnchanged", "samplesUnchanged", "runtimeUnchanged")},
            "port8080FinallyFree": live["port8080FinallyFree"],
            "limitations": ["Snapshot hashes and embedded-resource equality are not reproducible-build proof.",
                            "Production before/after fingerprints are compared as reported metadata; packaging never scans production data.",
                            "Historical R35 evidence is frozen and is not rerun against R36.",
                            "Only existing public sample images in the full dist and inherited model assets ship; no new photos, screenshots, browser profiles or .run data."],
            "liveExclusions": live["exclusions"],
        },
    }
    manifest_bytes = (json.dumps(manifest, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
    recheck(contents, unit, java_paths, build, live)
    require(not os.path.lexists(dest) and not os.path.lexists(result_path), "R36 output appeared during validation")
    # Reserve both names exclusively before writing either result. On a failure,
    # keep any owned partial files for inspection; never delete/replace/retry them.
    with dest.open("xb") as archive_stream:
        with result_path.open("xb") as record_stream:
            with zipfile.ZipFile(archive_stream, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as bundle:
                for name, raw in sorted(contents.items()):
                    bundle.writestr(dest.stem + "/" + name, raw)
                bundle.writestr(dest.stem + "/release-manifest.json", manifest_bytes)
            archive_stream.flush()
            os.fsync(archive_stream.fileno())
            expected = {dest.stem + "/" + name for name in contents} | {dest.stem + "/release-manifest.json"}
            with zipfile.ZipFile(dest) as bundle:
                require(set(archive_index(bundle)) == expected, "Published ZIP inventory differs")
                require(bundle.testzip() is None, "Published ZIP CRC error")
                require(bundle.read(dest.stem + "/release-manifest.json") == manifest_bytes, "Manifest readback differs")
                for item in manifest["files"]:
                    raw = bundle.read(dest.stem + "/" + item["path"])
                    require(len(raw) == item["size"] and sha(raw) == item["sha256"]
                            and raw == contents[item["path"]], "ZIP member readback differs: " + item["path"])
            recheck(contents, unit, java_paths, build, live)
            result = {"status": "passed", "archive": str(dest), "bytes": dest.stat().st_size,
                      "sha256": digest(dest), "files": len(contents), "contentsVerified": True,
                      "manifestSha256": sha(manifest_bytes), "manifest": manifest}
            record_bytes = (json.dumps(result, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
            record_stream.write(record_bytes)
            record_stream.flush()
            os.fsync(record_stream.fileno())
    require(result_path.read_bytes() == record_bytes, "Package record readback differs")
    require(digest(dest) == result["sha256"] and digest(local(BASE_ARCHIVE)) == BASE_SHA256,
            "Archive hash changed after publication")
    print(json.dumps({k: v for k, v in result.items() if k != "manifest"}, ensure_ascii=False))


if __name__ == "__main__":
    try:
        main()
    except (RuntimeError, OSError, ValueError, KeyError, TypeError, zipfile.BadZipFile) as error:
        print("R36 package gate refused: " + str(error), file=sys.stderr)
        raise SystemExit(1) from error
