"""Strict R39 freeze gates. Standard library only; never starts a service or build.

Run only after the final real-web report, run-time validation snapshot and delivery
texts have been published. No gate overrides; failures work under python -O.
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
BASE = "releases/digitaltart-r38-local-web.zip"
BASE_RECORD = "verification/r38-package.json"
BASE_INTEGRATION = "verification/r38-integration.json"
BASE_BYTES = 70605590
BASE_SHA = "1bc2d7dbb5d7d3270cd1aa0c596b337bcc4d37a521c5b169e5b98d3ded230d2c"
BASE_RECEIPT_HASHES = {
    BASE_RECORD: "bbd4e1651dbdc34946a1c5e5e9f703786ef74655f3ff458634167695afb923dc",
    BASE_INTEGRATION: "40f4b931796960cf57f3735ee997760f9cf7f12c30551063bd81938532ee584b",
}
PRIOR_ARCHIVES = {
    "releases/digitaltart-r35-local-web.zip": "e50e02c5049a1582a330a666d465fd94857fbe2b6da77f143063d05a6cdbad46",
    "releases/digitaltart-r36-local-web.zip": "d766d6f7b3bd306f5888184e6c1488cfa923dbff53707986b5f96799215347a6",
    "releases/digitaltart-r37-local-web.zip": "e9d4b256db977423bf9e63224b8c4331e0c257cd2206f0a1238fd6254663966d",
    BASE: BASE_SHA,
}
DEST = "releases/digitaltart-r39-local-web.zip"
RESULT = "verification/r39-package.json"
INTEGRATION = "verification/r39-integration.json"
SELF = "scripts/package-r39-release.py"
INTEGRATOR = "scripts/verify-r39-integration.py"
REVIEW = "verification/r39-package-gate-review.md"
VALIDATION = "verification/r39-validation.json"
VALIDATION_AT_RUN = "verification/r39-beauty-continuity/validation-at-run.json"
OLD_UNIT = "verification/r37-tests-runtime.json"
UNIT = "verification/r39-frontend-tests.json"
UNIT_LOG = "verification/r39-frontend-final.log"
BUILD_LOG = "verification/r39-build-final.log"
REBUILD = "scripts/rebuild-web.mjs"
BUILD_RUNNER = "scripts/build-r39-web.mjs"
TEST_RUNNER = "scripts/test-r39-frontend.mjs"
HISTORICAL_HTTP = "verification/r38-ui-results.json"
LIVE = "verification/r39-beauty-continuity/results.json"
ARCHIVED_RUNNER = "verification/r39-beauty-continuity/runner.mjs"
VERIFIER = "scripts/verify-r39-beauty-continuity.mjs"
JAR = "backend/target/studio-backend-0.1.0.jar"
FRONTEND_TESTS, FRONTEND_FILES = 1376, 57
R39_JAR_SHA = "4de80a1c771d885f4e81277276ed4bbac589e8d6c337897faed27fd5aebad731"
PRODUCT_CHANGES = {
    "frontend/src/stores/face-detection.ts", "frontend/src/components/BeautyPresets.vue",
    "frontend/tests/beauty-store.test.ts",
}
ROOTS = ("frontend/src", "frontend/tests", "frontend/public", "backend/src",
         "worker/studio_worker", "worker/tests", "worker/models", "database/migrations")
VALIDATED_ROOTS = ("frontend/src/", "frontend/tests/", "backend/src/", "worker/studio_worker/")
VALIDATED_CONFIG = {"frontend/package.json", "frontend/package-lock.json", "frontend/tsconfig.json",
                    "frontend/vite.config.ts", "backend/pom.xml", "worker/requirements.txt", TEST_RUNNER, BUILD_RUNNER}
DOCS = ("交付使用说明.md", "outputs/project-plan/07-阶段与交付进度.md",
        "studio-app/contracts/NEXT-M2-M3-QUALITY-CLOSURE.md",
        "studio-app/contracts/M2-M3-EXIT-AUDIT.md", "studio-app/verification/R39-DELIVERY.md",
        "studio-app/verification/r39-beauty-continuity/REVIEW.md")
TEXT = {".json", ".log", ".md", ".xml", ".txt", ".py", ".mjs", ".js", ".ts", ".ps1", ".sh", ".cmd"}
SOURCE_TEXT = TEXT | {".vue", ".css", ".scss", ".html", ".java", ".sql", ".properties", ".yaml", ".yml", ".toml"}
PRIVATE = {"data", ".run", "node_modules", "profile", "profiles", "browser-profile", "browser-profiles",
           "browser-cache", "browser-temp", "cache", "caches", "code cache", "gpucache", "user data",
           "playwright-report", "test-results", ".git", ".venv", "__pycache__", "screenshots", "screenshot"}
SAMPLES = {"samples", "sample", "fixtures"}
PHOTOS = {".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".tif", ".tiff", ".avif",
          ".svg", ".arw", ".nef", ".dng", ".cr2", ".cr3"}
# Exact R38 shipped assets only. No new photos/screenshots; never collect licensed
# original group-four.jpg or any .run artifact. Existing model self-test is retained.
FROZEN_IMAGES = {
    "studio-app/frontend/" + folder + "/samples/" + name
    for folder in ("dist", "public") for name in ("astronaut.png", "chelsea.png", "coffee.png")
} | {"studio-app/frontend/tests/browser/fixtures/portrait-preview.png",
     "studio-app/frontend/tests/browser/fixtures/portrait.png", "studio-app/worker/models/face-landmarker-selftest.png"}

# Exact R38 historical failure text only; no newly collected test-results.
# SHA checks at base read, assembly and archive readback preserve original bytes.
FROZEN_TEST_HISTORY = {
    "studio-app/verification/r38-ui-failures/01-config/test-results/.last-run.json": "e22df5d0991eb28c09093b1e678b3fa8cd1fab48185d38e67cf79fb6e63ad5ea",
    "studio-app/verification/r38-ui-failures/02-sandbox/test-results/.last-run.json": "1a8ad06ca093c2a86d476b9e79c80e1ce6d6f1185604bbfd8acb5542fdfc8d8a",
    "studio-app/verification/r38-ui-failures/02-sandbox/test-results/r38-portrait-handoff-R38-c-20688-ates-a-photo-with-no-detail/error-context.md": "0500cf43e71bdf1e570128a55afc58d22e5df60eca2f27044d2ac8194b26a05b",
    "studio-app/verification/r38-ui-failures/02-sandbox/test-results/r38-portrait-handoff-R38-c-78c74-s-different-retained-layers/error-context.md": "0500cf43e71bdf1e570128a55afc58d22e5df60eca2f27044d2ac8194b26a05b",
    "studio-app/verification/r38-ui-failures/02-sandbox/test-results/r38-portrait-handoff-R38-d-1e1bf-out-an-applied-effect-claim/error-context.md": "0500cf43e71bdf1e570128a55afc58d22e5df60eca2f27044d2ac8194b26a05b",
    "studio-app/verification/r38-ui-failures/02-sandbox/test-results/r38-portrait-handoff-R38-e-14899-ble-across-other-easy-tools/error-context.md": "0500cf43e71bdf1e570128a55afc58d22e5df60eca2f27044d2ac8194b26a05b",
    "studio-app/verification/r38-ui-failures/02-sandbox/test-results/r38-portrait-handoff-R38-e-779ab-out-an-applied-effect-claim/error-context.md": "0500cf43e71bdf1e570128a55afc58d22e5df60eca2f27044d2ac8194b26a05b",
    "studio-app/verification/r38-ui-failures/02-sandbox/test-results/r38-portrait-handoff-R38-h-32266-story-and-focuses-the-layer/error-context.md": "0500cf43e71bdf1e570128a55afc58d22e5df60eca2f27044d2ac8194b26a05b",
    "studio-app/verification/r38-ui-failures/02-sandbox/test-results/r38-portrait-handoff-R38-h-74f23-story-and-focuses-the-layer/error-context.md": "0500cf43e71bdf1e570128a55afc58d22e5df60eca2f27044d2ac8194b26a05b",
    "studio-app/verification/r38-ui-failures/02-sandbox/test-results/r38-portrait-handoff-R38-h-eef70-t-without-entering-painting/error-context.md": "0500cf43e71bdf1e570128a55afc58d22e5df60eca2f27044d2ac8194b26a05b",
    "studio-app/verification/r38-ui-failures/02-sandbox/test-results/r38-portrait-handoff-R38-r-1d7e5--save-and-export-HTTP-only-/error-context.md": "0500cf43e71bdf1e570128a55afc58d22e5df60eca2f27044d2ac8194b26a05b",
    "studio-app/verification/r38-ui-failures/02-sandbox/test-results/r38-portrait-handoff-R38-s-5f223-ers-only-in-every-easy-tool/error-context.md": "0500cf43e71bdf1e570128a55afc58d22e5df60eca2f27044d2ac8194b26a05b",
    "studio-app/verification/r38-ui-failures/02-sandbox/test-results/r38-portrait-handoff-R38-s-7aa4f-o-layers-in-every-easy-tool/error-context.md": "0500cf43e71bdf1e570128a55afc58d22e5df60eca2f27044d2ac8194b26a05b",
    "studio-app/verification/r38-ui-failures/02-sandbox/test-results/r38-portrait-handoff-R38-z-ff546-out-an-applied-effect-claim/error-context.md": "0500cf43e71bdf1e570128a55afc58d22e5df60eca2f27044d2ac8194b26a05b",
    "studio-app/verification/r38-ui-failures/03-ui/test-results/.last-run.json": "18be94da429375118a4a7d7daffa17804f43cccb0e398559ce2bdf29eea87265",
    "studio-app/verification/r38-ui-failures/03-ui/test-results/r38-portrait-handoff-R38-c-20688-ates-a-photo-with-no-detail/error-context.md": "a1c82b7b4b7f3e3535d8ba14eedb0b71ded5c8aa7137b016eb6b1ab74ccd639b",
    "studio-app/verification/r38-ui-failures/03-ui/test-results/r38-portrait-handoff-R38-c-78c74-s-different-retained-layers/error-context.md": "a1c82b7b4b7f3e3535d8ba14eedb0b71ded5c8aa7137b016eb6b1ab74ccd639b",
    "studio-app/verification/r38-ui-failures/03-ui/test-results/r38-portrait-handoff-R38-d-1e1bf-out-an-applied-effect-claim/error-context.md": "10c094fea94bf04de47df88f44de6a933d4511e2ce75727f11bae241efe0fca3",
    "studio-app/verification/r38-ui-failures/03-ui/test-results/r38-portrait-handoff-R38-e-14899-ble-across-other-easy-tools/error-context.md": "96f3c94ba3301f0841831caebcbbd2ae6c95a81890477d11a51bf5e19583204d",
    "studio-app/verification/r38-ui-failures/03-ui/test-results/r38-portrait-handoff-R38-e-779ab-out-an-applied-effect-claim/error-context.md": "a1760adc40968f8ed6289c2b00943cd49fc3dade291187f473bfe569222c3b21",
    "studio-app/verification/r38-ui-failures/03-ui/test-results/r38-portrait-handoff-R38-h-32266-story-and-focuses-the-layer/error-context.md": "5fe70cc0b0e093946e71253eaaee8b92dd23e0dc7cf4a0be6d73df5548564f56",
    "studio-app/verification/r38-ui-failures/03-ui/test-results/r38-portrait-handoff-R38-h-74f23-story-and-focuses-the-layer/error-context.md": "3b2aac3f6e0c4dbc84a505498a2bb97f0c2cd8ddfef0cadafadb1df73f62acd0",
    "studio-app/verification/r38-ui-failures/03-ui/test-results/r38-portrait-handoff-R38-h-eef70-t-without-entering-painting/error-context.md": "741352de3cff87487a738db334910518e19eb7c7f1fd5bb2ab402c9069e79246",
    "studio-app/verification/r38-ui-failures/03-ui/test-results/r38-portrait-handoff-R38-r-1d7e5--save-and-export-HTTP-only-/error-context.md": "10a5aec8751d0eb2ef2b4a620b7b359c74b69d418cc5ec64d4759b6347006911",
    "studio-app/verification/r38-ui-failures/03-ui/test-results/r38-portrait-handoff-R38-z-ff546-out-an-applied-effect-claim/error-context.md": "467123a020cefb2413ceda3fe828f7a086266afae2a528417b06307487846987",
}

# Exact raw Windows command logs may mix UTF-8 and the active console codepage.
# Preserve bytes; surrogateescape is only for ASCII gate inspection of these hashes.
RAW_WINDOWS_LOGS = {
    "verification/r39-beauty-continuity/failed-02/services-1.log": "6a585dcbb0a72b8823b63933ac42efd29ed074e4606d24618f4c09dcf8088054",
    "verification/r39-beauty-continuity/failed-03/services-1.log": "07c06069d5ddeb658e1d3b6545739390da91ee78ad45c1b651fea764c869ac7a",
    "verification/r39-beauty-continuity/failed-03/services-2.log": "5c2a9692a26cdac867ea59a9475d777a5fa634ba635bfb59dc6b759e59a3ba54",
    "verification/r39-beauty-continuity/services-1.log": "3233741bb2af1e40fe5b8159cdfeb7f31d5b3b3fcbbe3565fabcf9f2fe6884ae",
    "verification/r39-beauty-continuity/services-2.log": "0ef70982d922f2e67429baec2df7f4c740f1273eb07f1551eca56225f97cadc6",
    "verification/r39-build-final.log": "916346c900c656c35e194299576ec762893a7a3897d3d77eb3d1ac958f4390fd",
}
COUNTS = ("tests", "failures", "errors", "skipped")
RUNTIME_FILES = {JAR, VERIFIER, "scripts/start.mjs", "scripts/dev.mjs", "scripts/environment.mjs",
                 "scripts/doctor.mjs", "scripts/build.mjs", "scripts/verify-r37-png-replay.py",
                 "package.json", "package-lock.json", "frontend/package.json", "frontend/package-lock.json",
                 "backend/pom.xml", BASE, BASE_RECORD, BASE_INTEGRATION}
LIVE_CHECKS = (
    "preflight: isolated data, licensed group source, exact embedded web build",
    "real group import and natural beauty through creative UI",
    "mode round trip retains original batch; no repeated face layers",
    "delete one face in professional UI then change level in creative without restoring or duplicating",
    "undo/redo restores exact partial pass and deletion; explicit save remains required",
    "partial beauty pass explicit save, lossless export and service restart replay",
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
    require(not re.search(r'[<>"|?*\x7f]', name), "Invalid path character: " + name)
    p = PurePosixPath(name)
    require(not p.is_absolute() and p.as_posix() == name and ".." not in p.parts
            and all(ord(c) >= 32 for c in name)
            and all(not part.endswith((".", " ")) for part in p.parts), "Unsafe path: " + name)
    require(all(part.split(".")[0].casefold() != "contact" for part in p.parts),
            "Excluded contact path; never read: " + name)
    return p


def local(name, root=APP):
    current = root
    for ancestor in (root, *root.parents):
        info = ancestor.lstat()
        require(not stat.S_ISLNK(info.st_mode) and not getattr(info, "st_file_attributes", 0)
                & getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0x400), "Linked root: " + str(ancestor))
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


def decode(raw, name=None):
    if name in RAW_WINDOWS_LOGS:
        require(sha(raw) == RAW_WINDOWS_LOGS[name], "Raw Windows log changed: " + name)
        return raw.decode("utf-8-sig", errors="surrogateescape")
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
    value = decode(raw, name)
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
        require("\0" not in decode(raw, name), "Changed binary source/evidence: " + name)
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



def safe_member(name):
    p = relative(name)
    blocked = PRIVATE.intersection(x.casefold() for x in p.parts)
    require((not blocked or (blocked == {"test-results"} and name in FROZEN_TEST_HISTORY))
            and not any(x.casefold().startswith(("browser-temp-", "playwright_chromiumdev_profile-")) for x in p.parts),
            "Private/cache archive member: " + name)
    require(p.suffix.lower() not in PHOTOS or name in FROZEN_IMAGES, "Unapproved photo member: " + name)
    require(p.suffix.lower() not in {".pyc", ".pyo"}, "Compiled Python cache: " + name)


def verify_base():
    record, integration = load(BASE_RECORD), load(BASE_INTEGRATION)
    for name, digest in BASE_RECEIPT_HASHES.items():
        require(sha(read(name)) == digest, "Frozen R38 receipt changed: " + name)
    for name, digest in PRIOR_ARCHIVES.items():
        require(sha(read(name)) == digest, "Historical archive changed: " + name)
    raw = read(BASE)
    require(len(raw) == BASE_BYTES and sha(raw) == BASE_SHA, "Frozen R38 identity differs")
    for evidence in (record, integration):
        require(evidence["status"] == "passed" and evidence["bytes"] == BASE_BYTES
                and evidence["sha256"] == BASE_SHA, "R38 receipt identity/status differs")
    require(all(record[k] is True for k in ("contentsVerified", "allMembersReadAndHashed", "inputsRechecked"))
            and all(integration[k] is True for k in ("allMembersReadAndHashed", "embeddedWebAndMigrationsIdentical",
                                                    "testedSourcesAndEvidenceIdentical")), "R38 readback flags missing")
    prefix = PurePosixPath(BASE).stem + "/"
    with zipfile.ZipFile(io.BytesIO(raw)) as bundle:
        entries = zip_index(bundle)
        manifest_raw = bundle.read(prefix + "release-manifest.json")
        manifest = parse(manifest_raw)
        require(sha(manifest_raw) == record["manifestSha256"] == integration["manifestSha256"]
                and manifest == record["manifest"] and manifest["release"] == "R38-local-web", "R38 manifest differs")
        for item in manifest["files"]:
            name = relative(item["path"]).as_posix()
            safe_member(name)  # Check before opening any member, including contact paths.
            require(name not in FROZEN and name != "release-manifest.json", "Duplicate/reserved R38 member")
            content = bundle.read(prefix + name)
            require(len(content) == item["size"] and sha(content) == item["sha256"], "R38 member differs: " + name)
            if name in FROZEN_TEST_HISTORY:
                require(sha(content) == FROZEN_TEST_HISTORY[name], "R38 historical text differs: " + name)
            FROZEN[name] = content
        require(set(entries) == {prefix + p for p in FROZEN} | {prefix + "release-manifest.json"}
                and len(FROZEN) == record["files"] == integration["files"], "R38 member set differs")
    binding = manifest["evidenceBindings"]
    for group in ("sourceHashes", "evidenceHashes", "distHashes", "migrationHashes"):
        valid_hashes(binding[group])
        for name, digest in binding[group].items():
            require(sha(FROZEN["studio-app/" + name]) == digest, "Frozen R38 binding differs: " + name)
    old = parse(FROZEN["studio-app/" + OLD_UNIT])
    require(old["status"] == "passed" and sha(FROZEN["studio-app/" + OLD_UNIT]) == binding["inheritedUnit"]["sha256"],
            "R37 inherited unit binding differs")
    require(sha(FROZEN["studio-app/" + JAR]) == binding["jarSha256"] == integration["jarSha256"], "R38 JAR differs")
    require(sha(FROZEN["studio-app/" + binding["live"]["path"]]) == integration["liveReportSha256"], "R38 live binding differs")
    frozen_sources = {p.removeprefix("studio-app/"): sha(raw) for p, raw in FROZEN.items()
                      if p.startswith("studio-app/") and source_member(p.removeprefix("studio-app/"))}
    require(frozen_sources == {p: h for p, h in binding["sourceHashes"].items() if source_member(p)},
            "R38 source inventory incomplete")
    return manifest, old


def xml_counts(raw):
    root = ET.fromstring(raw)
    suites = [root] if root.tag == "testsuite" else root.findall("testsuite")
    require(suites and root.tag in {"testsuite", "testsuites"}, "Unexpected inherited XML")
    result = {k: sum(int(s.get(k, "0")) for s in suites) for k in COUNTS}
    require(all(v >= 0 for v in result.values()), "Negative test count")
    return result


def verify_sources_and_inheritance(base, old):
    sources = {}
    for folder in ROOTS:
        sources.update(tree(folder, source=True))
    prior = base["evidenceBindings"]["sourceHashes"]
    for p in prior:
        if not source_member(p):
            sources[p] = sha(checked_current(p))
    require(set(sources) == set(prior), "R39 source/config inventory changed beyond the three authorized files")
    changed = {p for p in prior if prior[p] != sources[p]}
    require(changed == PRODUCT_CHANGES, "Unexpected product changes against R38: " + str(sorted(changed)))
    for p in (TEST_RUNNER, BUILD_RUNNER):
        sources[p] = sha(checked_current(p))
    # R37 Java and R33 Worker evidence remain historical; verify XML detail and
    # exact unchanged source/config/model/test inventory before inheriting.
    for prefix in ("backend/", "worker/", "database/migrations/", "frontend/public/"):
        require({p: h for p, h in sources.items() if p.startswith(prefix)} ==
                {p: h for p, h in old["sourceHashes"].items() if p.startswith(prefix)},
                "Cannot inherit changed inventory: " + prefix)
    inherited = {}
    for kind, count, release in (("java", 1170, "R37 via R38"), ("worker", 2236, "R33 via R37/R38")):
        evidence = base["testEvidence"][kind]
        hashes = evidence["evidenceHashes"]
        valid_hashes(hashes)
        expected_paths = {p for p in old["evidenceHashes"] if p.startswith("verification/r37-java-tests/")} if kind == "java" else {"verification/r33-worker-tests.xml"}
        require(set(hashes) == expected_paths, "Inherited XML inventory differs: " + kind)
        rows = []
        for p, digest in hashes.items():
            raw = FROZEN["studio-app/" + p]
            require(sha(raw) == digest == old["evidenceHashes"][p], "Inherited XML hash differs: " + p)
            rows.append(xml_counts(raw))
        totals = {k: sum(row[k] for row in rows) for k in COUNTS}
        require(totals == dict(zip(COUNTS, (count, 0, 0, 0))) == {k: evidence[k] for k in COUNTS}
                and evidence["notRerunThisIncrement"] is True, "Inherited totals differ: " + kind)
        inherited[kind] = {**totals, "evidenceRelease": release, "notRerunThisIncrement": True,
                           "evidenceMode": "historical-identical-source-config-model-test-inventory",
                           "evidenceHashes": hashes}
    http = parse(FROZEN["studio-app/" + HISTORICAL_HTTP])
    require(http["stats"]["expected"] == 14 and all(http["stats"][k] == 0 for k in ("unexpected", "skipped", "flaky"))
            and http["errors"] == [], "Historical R38 HTTP summary differs")
    require(base["evidenceBindings"]["http"]["path"] == HISTORICAL_HTTP
            and sha(FROZEN["studio-app/" + HISTORICAL_HTTP]) == base["evidenceBindings"]["http"]["sha256"], "Historical HTTP binding differs")
    inherited["http"] = {"expected": 14, "evidenceRelease": "R38", "notRerunThisIncrement": True,
                         "path": HISTORICAL_HTTP, "sha256": sha(FROZEN["studio-app/" + HISTORICAL_HTTP]),
                         "scope": "Historical HTTP fixtures only; not R39 UI regression or pixel certification"}
    return sources, inherited


def iso_ms(value):
    require(isinstance(value, str), "Missing ISO timestamp")
    stamp = datetime.fromisoformat(value.replace("Z", "+00:00"))
    require(stamp.tzinfo is not None, "Timestamp must have timezone")
    return stamp.timestamp() * 1000


def require_fresh(start_ms, paths, label):
    require(type(start_ms) in (int, float) and start_ms > 0, "Missing run start time: " + label)
    for name in paths:
        require(local(name).stat().st_mtime_ns / 1_000_000 <= start_ms + 1,
                "Input newer than " + label + "; rerun before freeze: " + name)


def verify_frontend(sources):
    unit = load(UNIT)
    require(unit["success"] is True and unit["numTotalTests"] == unit["numPassedTests"] == FRONTEND_TESTS
            and all(unit[k] == 0 for k in ("numFailedTests", "numPendingTests", "numTodoTests", "numFailedTestSuites", "numPendingTestSuites"))
            and unit["numTotalTestSuites"] == unit["numPassedTestSuites"] > 0, "R39 full frontend totals differ")
    require(not unit.get("testExecError") and unit.get("snapshot", {}).get("failure", False) is False, "Frontend runtime/snapshot failure")
    expected = {p for p in sources if p.startswith("frontend/tests/") and p.endswith(".test.ts")}
    require(len(expected) == FRONTEND_FILES, "Expected exactly 57 frontend test files")
    seen, total = set(), 0
    for result in unit["testResults"]:
        name = result["name"].replace("\\", "/")
        prefix = APP.as_posix() + "/"
        require(name.startswith(prefix), "Unit result outside this workspace")
        rel = relative(name[len(prefix):]).as_posix()
        require(rel not in seen and rel in expected and result["status"] == "passed"
                and not result.get("message") and not result.get("testExecError"), "Invalid unit result: " + rel)
        seen.add(rel)
        assertions = result["assertionResults"]
        require(assertions and all(a["status"] == "passed" and a.get("failureMessages", []) == [] for a in assertions),
                "Frontend assertion failed/skipped: " + rel)
        total += len(assertions)
    require(seen == expected and total == FRONTEND_TESTS, "Frontend assertion/file coverage differs")
    require_fresh(unit["startTime"], {p for p in sources if p.startswith("frontend/src/")} | expected
                  | {TEST_RUNNER, "frontend/package.json", "frontend/package-lock.json"}, "R39 frontend unit run")
    log = re.sub(r"\x1b\[[0-9;]*m", "", text(UNIT_LOG))
    require(re.search(r"Test Files\s+57 passed\s+\(57\)", log)
            and re.search(r"Tests\s+1376 passed\s+\(1376\)", log)
            and "JSON report written to " in log and "/results.json" in log.replace("\\", "/"), "Final frontend log differs")
    return unit, {"tests": total, "passed": total, "failed": 0, "skipped": 0, "files": len(seen), "mode": "current-R39-full-suite"}


def verify_build():
    log = re.sub(r"\x1b\[[0-9;]*m", "", text(BUILD_LOG))
    require(all(marker in log for marker in ("typecheck", "vue-tsc --noEmit", "vite build", "built in", "Tests are skipped.", "BUILD SUCCESS"))
            and "BUILD FAILURE" not in log and not re.search(r"\berror TS\d+|\[ERROR\]", log), "Build log missing/failed")
    helper = text(REBUILD)
    require("'-DskipTests'" in helper and "'typecheck'" in helper and "'build'" in helper, "Unexpected rebuild helper")
    dist, migrations = tree("frontend/dist"), tree("database/migrations", source=True)
    require(len(dist) == 8 and "frontend/dist/index.html" in dist and migrations, "Unexpected R39 dist/migration inventory")
    jar_raw = read(JAR)
    require(sha(jar_raw) == R39_JAR_SHA, "Final R39 JAR differs from validated candidate")
    with zipfile.ZipFile(io.BytesIO(jar_raw)) as jar:
        names = zip_index(jar, directories=True)
        for prefix, directory, inventory in (("BOOT-INF/classes/static/", "frontend/dist/", dist),
                                              ("BOOT-INF/classes/db/migrations/", "database/migrations/", migrations)):
            actual = {n[len(prefix):]: jar.read(n) for n in names if n.startswith(prefix) and not n.endswith("/")}
            expected = {p[len(directory):]: read(p) for p in inventory}
            require(actual == expected, "JAR embedded inventory/bytes differ: " + prefix)
    return dist, migrations, sha(jar_raw)


def verify_validation(sources, dist, jar_hash, unit):
    final, at_run = load(VALIDATION), load(VALIDATION_AT_RUN)
    require(final["version"] == at_run["version"] == "r39-workspace", "Wrong validation version")
    require(final["status"] == "code-build-and-live-passed" and final["releaseCreated"] is False, "Final validation must pass before freeze; no release preclaim")
    for key in ("frontend", "build", "sourceInputs", "sourceInputsUnchangedDuringValidation"):
        require(final[key] == at_run[key], "Validated run-time input changed: " + key)
    require(final["sourceInputsUnchangedDuringValidation"] is True, "Build input stability missing")
    expected = {p: h for p, h in sources.items() if p.startswith(VALIDATED_ROOTS) or p in VALIDATED_CONFIG}
    require(len(expected) == 320 and final["sourceInputs"] == expected, "Exact 320 validated inputs differ")
    frontend = final["frontend"]
    require(frontend["passed"] == frontend["total"] == 1376 and frontend["files"] == 57 and frontend["failed"] == 0
            and frontend["fullSuite"] is True and abs(iso_ms(frontend["startedAt"]) - unit["startTime"]) < 1
            and frontend["report"] == UNIT and frontend["reportSha256"] == sha(read(UNIT))
            and frontend["log"] == UNIT_LOG and frontend["logSha256"] == sha(read(UNIT_LOG)), "Validation frontend binding differs")
    build = final["build"]
    require(build["status"] == "passed" and all(build[k] is True for k in
            ("typecheck", "vite", "mavenPackage", "mavenTestsSkipped", "embeddedStaticMatchesDist"))
            and build["jarSha256"] == jar_hash and build["log"] == BUILD_LOG and build["logSha256"] == sha(read(BUILD_LOG))
            and build["webFiles"] == {p.removeprefix("frontend/dist/"): h for p, h in dist.items()}, "Validation build binding differs")
    for key in ("backendFullSuite", "workerFullSuite", "httpUiSuite"):
        require(final[key] == "not-rerun", "Historical suite presented as current: " + key)
    require(final["targeted"]["notAdditive"] is True, "Targeted tests must not inflate full-suite totals")
    require(final["stage"] == {"m2": "open", "m3": "open", "m4": "not-started"}, "R39 cannot close M2/M3 or start M4")
    previous = final["oldRelease"]
    require(previous["archive"] == BASE and previous["bytes"] == BASE_BYTES and previous["sha256"] == BASE_SHA
            and previous["unchangedAgainstKnownDigest"] is True and previous["receiptStatus"] == "passed"
            and previous["receipts"] == BASE_RECEIPT_HASHES, "Validation old-release identity differs")
    require(all(final["portsAtReadback"][str(p)]["free"] is True for p in (8080, 15173)), "Validation port readback incomplete")
    real = final["realWeb"]
    required = {"status", "report", "reportSha256", "runner", "runnerSha256", "preparedScript", "preparedScriptSha256",
                "runnerSnapshot", "validationAtRun", "validationAtRunSha256", "checks", "passed", "total",
                "serviceStarted", "browserStarted", "headless", "desktopStarted", "visibleBrowserStarted",
                "isolationUnchanged", "port8080FinallyFree", "cleanupVerified", "runDir", "startedAt", "finishedAt",
                "cleanupErrors", "pageErrors", "httpErrors", "observerErrors", "pixelReplay"}
    require(required <= set(real), "Final realWeb required fields missing: " + str(sorted(required - set(real))))
    require(real["status"] == "passed" and all(type(real[k]) is int and real[k] == 6 for k in ("checks", "passed", "total"))
            and all(real[k] is True for k in ("serviceStarted", "browserStarted", "headless", "isolationUnchanged",
                                            "port8080FinallyFree", "cleanupVerified"))
            and all(real[k] is False for k in ("desktopStarted", "visibleBrowserStarted"))
            and all(real[k] == [] for k in ("cleanupErrors", "pageErrors", "httpErrors", "observerErrors"))
            and real.get("errors", []) == [] and not real.get("error"), "Final realWeb not wholly passed")
    for name_key, hash_key, name in (("report", "reportSha256", LIVE), ("runner", "runnerSha256", ARCHIVED_RUNNER),
                                    ("preparedScript", "preparedScriptSha256", VERIFIER),
                                    ("validationAtRun", "validationAtRunSha256", VALIDATION_AT_RUN)):
        require(real[name_key] == name and real[hash_key] == sha(read(name)), "Final realWeb binding differs: " + name_key)
    require(real["runnerSnapshot"] == ARCHIVED_RUNNER and real["runnerSha256"] == real["preparedScriptSha256"],
            "Final runner snapshot/current script binding differs")
    note = final["releaseStatusNote"]
    require(isinstance(note, str) and all(x in note for x in ("r39-package.json", "r39-integration.json", "passed")),
            "Validation must explain independent package/integration receipts")
    require(isinstance(final["limitations"], list) and final["limitations"], "Keep explicit validation scope limitations")
    reject_pending("\n".join(final["limitations"]), "final validation limitations")
    return final, at_run


def verify_live(sources, dist, jar_hash, final):
    report = load(LIVE)
    checks = report["checks"]
    require(report["status"] == "passed" and len(checks) == 6
            and tuple(c["name"] for c in checks) == LIVE_CHECKS
            and all(c["passed"] is True and not c.get("error") for c in checks), "Six named R39 live groups not wholly passed")
    require(all(report[k] == [] for k in ("pageErrors", "httpErrors", "observerErrors"))
            and report.get("cleanupErrors", []) == [] and report.get("errors", []) == []
            and all(not report.get(k) for k in ("error", "launchError", "failureStateError")), "Live run/cleanup errors remain")
    start, finish = iso_ms(report["startedAt"]), iso_ms(report["finishedAt"])
    require(start < finish <= iso_ms(final["recordedAt"]), "Final validation must follow completed live run")
    previous = start
    for check in checks:
        begin, end = iso_ms(check["startedAt"]), iso_ms(check["finishedAt"])
        require(previous <= begin <= end <= finish, "Live check timestamps/order differ")
        previous = end
    require(read(ARCHIVED_RUNNER) == read(VERIFIER), "Archived successful runner differs from current script")
    require_fresh(start, set(final["sourceInputs"]) | set(dist) | {JAR, VERIFIER}, "successful R39 live run")
    real = final["realWeb"]
    run_dir = report["runDir"].replace("\\", "/")
    declared_run = real["runDir"].replace("\\", "/")
    if declared_run.startswith(".run/"):
        declared_run = APP.as_posix() + "/" + declared_run
    require(run_dir == declared_run and run_dir.startswith(APP.as_posix() + "/.run/r39-beauty-continuity-")
            and report["dataDir"].replace("\\", "/") == run_dir + "/data"
            and real["startedAt"] == report["startedAt"] and real["finishedAt"] == report["finishedAt"],
            "Final realWeb run identity/timestamps differ")
    # Compare inert path strings only; never open the isolated runtime directory.
    before = report["before"]
    require(isinstance(before, dict) and set(before) == {"production", "samples", "runtime"}
            and before == report["after"] and report["isolationUnchanged"] is True, "Live identities/isolation differ")
    production = before["production"]
    require(isinstance(production, dict) and {"exists", "directories", "files"} <= set(production)
            and type(production["exists"]) is bool and isinstance(production["directories"], list)
            and isinstance(production["files"], dict), "Incomplete production identity metadata")
    # Never follow production/sample paths: compare metadata and frozen license text only.
    sample_manifest = "verification/r25-samples/manifest.json"
    sample_source = "verification/R25-SOURCES.md"
    samples = parse(FROZEN["studio-app/" + sample_manifest])["samples"]
    selected = [s for s in samples if s["filename"] == "group-four.jpg"]
    require(len(selected) == 1, "Missing frozen licensed sample metadata")
    sample = selected[0]
    require(sample["sha256"] == "a1f3eac238b4ec75937e6590f859c9b0c1b9e09f507b41d786594234a68c5c4c"
            and sample["localPath"] == "verification/r25-samples/group-four.jpg"
            and sample["author"] == "Abiba Pauline" and sample["license"] == "CC BY 4.0", "Licensed sample differs")
    expected_samples = {sample["localPath"]: sample["sha256"], sample_manifest: sha(FROZEN["studio-app/" + sample_manifest]),
                        sample_source: sha(FROZEN["studio-app/" + sample_source])}
    require(before["samples"] == expected_samples, "Live sample metadata differs")
    require(all(report["sample"][k] == value for k, value in
            {"file": sample["localPath"], "sha256": sample["sha256"], "author": sample["author"],
             "license": sample["license"], "source": sample["pageUrl"], "dimensions": [3088, 2316]}.items()), "Live sample selection differs")
    runtime = before["runtime"]
    require(set(runtime["files"]) == RUNTIME_FILES, "Live runtime file inventory differs")
    valid_hashes(runtime["files"])
    for name in sorted(RUNTIME_FILES):  # Fixed allowlist; never follow arbitrary report paths.
        require(sha(read(name)) == runtime["files"][name], "Live runtime hash differs: " + name)
        if name not in {JAR, VERIFIER, BASE, BASE_RECORD, BASE_INTEGRATION}:
            require(read(name) == FROZEN["studio-app/" + name], "Historical runtime helper changed: " + name)
    build = report["build"]
    require(runtime["files"][JAR] == build["jarSha256"] == jar_hash
            and build["bundledWebMatchesDist"] is True and build["validatedSourceInputs"] == 320
            and build["validatedBuildReceiptSha256"] == sha(read(VALIDATION_AT_RUN)), "Live validated build/snapshot differs")
    require(checks[0]["details"]["build"] == build and checks[0]["details"]["sample"] == report["sample"], "Preflight detail differs")
    for key, prefix, hashes in (("web", "frontend/dist/", dist), ("frontend", "frontend/src/", sources),
                                ("backend", "backend/src/", sources), ("worker", "worker/studio_worker/", sources)):
        expected = {p[len(prefix):]: {"bytes": len(read(p)), "sha256": h} for p, h in hashes.items()
                    if p.startswith(prefix) and (key != "worker" or p.endswith(".py"))}
        require(runtime[key]["exists"] is True and runtime[key]["files"] == expected, "Live full source/dist inventory differs: " + key)
    # Actual R39 schema; the R38 launch/stop fields do not apply.
    events = report["lifecycle"]
    require(isinstance(events, list) and len(events) == 8 and report["port8080FinallyFree"] is True, "Two full live service generations required")
    run_identity = None
    for i in (0, 1):
        backend, worker, bound, stop = events[i * 4:(i + 1) * 4]
        require([e["event"] for e in (backend, worker, bound, stop)] == ["launch-direct", "launch-direct", "service-bound", "stop-direct"]
                and backend["role"] == "backend" and worker["role"] == "worker"
                and all(e["generation"] == i + 1 for e in (backend, worker, bound, stop))
                and stop["errors"] == [] and stop["portFree"] is True and stop["owned"], "Live lifecycle not complete/clean")
        require(all(e["dataDir"] == report["dataDir"] for e in (backend, worker, bound)), "Isolated service directory differs")
        require(isinstance(bound["runIdentity"], str) and bound["runIdentity"], "Missing service run identity")
        if run_identity is None:
            run_identity = bound["runIdentity"]
        require(bound["runIdentity"] == run_identity and re.fullmatch(r"[0-9a-f]{64}", bound["nonceSha256"]), "Service binding differs")
        for launch in (backend, worker):
            identity = launch["identity"]
            require(type(identity["ProcessId"]) is int and identity["ProcessId"] > 0 and identity["Started"]
                    and any(p["ProcessId"] == identity["ProcessId"] and p["Started"] == identity["Started"] for p in stop["owned"]),
                    "Direct launcher identity missing from cleanup set")
    detail = checks[1]["details"]
    layers = detail["recipe"]["localAdjustments"]
    ids = [layer["id"] for layer in layers]
    require(type(detail["faces"]) is int and detail["faces"] == len(layers) >= 2 and len(ids) == len(set(ids))
            and all(layer["kind"] == "LOCAL_RETOUCH" and layer["params"]["amount"] == .26 for layer in layers), "Initial real group layers differ")
    require(checks[2]["details"]["ids"] == ids and checks[2]["details"]["preservedMasks"] is True, "Mode round trip lost original batch")
    deletion = checks[3]["details"]
    surviving = [x for x in ids if x != deletion["deletedId"]]
    require(deletion["deletedId"] in ids and deletion["survivingIds"] == surviving
            and len(surviving) == len(ids) - 1, "Partial deletion identity differs")
    before_layers, after_layers = deletion["before"]["localAdjustments"], deletion["after"]["localAdjustments"]
    require([x["id"] for x in before_layers] == [x["id"] for x in after_layers] == surviving, "Deleted layer restored/duplicated")
    for old, new in zip(before_layers, after_layers):
        require(old["mask"] == new["mask"] and old["enabled"] == new["enabled"]
                and old["params"]["sharedProtection"] == new["params"]["sharedProtection"]
                and all(old["params"]["skinRange"][k] == new["params"]["skinRange"][k] for k in ("sampleX", "sampleY"))
                and {k: new["params"][k] for k in ("amount", "radius", "detailProtection")} ==
                    {"amount": .58, "radius": .012, "detailProtection": .58}, "Partial pass masks/protection/parameters differ")
    undo = checks[4]["details"]
    require(undo["noAutoSave"] is True and undo["undoRedoExact"] is True and undo["hash"] == deletion["hash"], "Undo/redo or explicit-save evidence differs")
    replay = checks[5]["details"]
    pixels = replay["pixelComparison"]
    require(replay["freshBrowserContext"] is True and pixels["passed"] is True and pixels["changedPixels"] == 0
            and pixels["dimensions"] == [3088, 2316] and pixels["ignoredICCByteRange"] == [24, 35]
            and all(type(offset) is int and 24 <= offset <= 35 for offset in pixels["iccDifferingOffsets"]), "Lossless replay/ICC evidence differs")
    valid_hashes({"rgba": pixels["rgbaSha256"], "icc": pixels["iccExceptCreationTimestampSha256"]})
    require(pixels["fileSha256"] == [replay[k]["sha256"] for k in ("first", "second")]
            and replay["first"]["revisionId"] == replay["second"]["revisionId"] == replay["preview"]["basisId"], "Replay artifact/revision binding differs")
    valid_hashes({k: replay[k]["sha256"] for k in ("first", "second")})
    # The enhanced runner emits one record for every successful dirty display.
    # Old six-group reports without these bindings must not freeze R39.
    rendered = report.get("renderedPreviews")
    require(isinstance(rendered, list) and len(rendered) >= 4, "Missing strengthened dirty-preview evidence (at least four)")
    for preview in rendered:
        require(preview["matchedCurrentTicket"] is True and preview["previewState"] == ""
                and preview["jobRevisionId"] == preview["basisId"] and preview["basisId"]
                and preview["previewQuality"] == preview["jobPreviewQuality"]
                and preview["previewQuality"] in {"FAST", "EXACT"}
                and type(preview["previewGeneration"]) is int and preview["previewGeneration"] > 0
                and isinstance(preview["artifactId"], str) and preview["artifactId"], "Dirty preview not current/settled")
        valid_hashes({"recipe": preview["recipeHash"]})
        matching = [p for p in report["previews"] if p["ticket"]["jobId"] == preview["jobId"]]
        require(len(matching) == 1, "Dirty preview has no unique observed HTTP ticket")
        observed = matching[0]
        request, ticket = observed["request"], observed["ticket"]
        require(observed["generation"] == 1 and request["draftHash"] == ticket["draftHash"] == preview["recipeHash"]
                and request["basisRevisionId"] == ticket["revisionId"] == preview["basisId"]
                and request["previewQuality"] == ticket["previewQuality"] == preview["previewQuality"],
                "Dirty preview HTTP/job/revision/quality binding differs")
    expected_hashes = [checks[i]["details"]["hash"] for i in (1, 2, 3, 4)]
    for digest in set(expected_hashes):
        require(sum(p["recipeHash"] == digest for p in rendered) >= expected_hashes.count(digest),
                "Dirty preview coverage missing natural/standard/polished/undo-redo state")
    require(final["realWeb"]["pixelReplay"] == pixels, "Final PNG replay summary differs from successful report")
    return report


def reject_pending(value, label):
    # Only current assertions; original failed reports and clearly marked history
    # remain untouched and cannot satisfy the successful-run gate.
    patterns = (
        r"待(?:真实)?(?:网页)?(?:验收|运行|执行|验证)", r"(?:网页|产品流程).{0,24}(?:尚未|未曾|未运行|未执行|未通过|被阻止)",
        r"(?:尚未|未曾).{0,16}(?:网页|产品流程)", r"(?:网页|验收).{0,24}(?:审批超时|审批阻塞|预检拒绝|预检处被)",
        r"(?:仍需|下一步先|先)(?:运行|执行).{0,20}(?:R39|网页|验收)", r"不标记网页验收通过|不生成冻结交付包",
        r"(?:最近|最新|当前).{0,12}冻结.{0,16}(?:仍为|为)\s*R38", r"冻结网页交付\s*R38",
        r"(?:R39|本轮).{0,24}(?:没有|尚无|无|不生成)(?:发布|冻结|交付)包",
        r"完成本轮真实网页验收.{0,20}(?:下一项|下一步)|(?:下一项|下一步).{0,20}完成本轮真实网页验收",
        r"\b(?:pending|blocked|not-run|not-executed|TODO|TBD)\b", r"no R39 real webpage.{0,90}(?:has run|run\.)",
    )
    for pattern in patterns:
        require(not re.search(pattern, value, re.I), "Pending/conflicting current status in " + label + ": " + pattern)
    for sentence in re.split(r"[。；;\n]", value):
        if re.search(r"(?:M[234]|阶段\s*[234二三四])", sentence, re.I):
            positive = re.sub(r"(?:不(?:能|代表|因此|可|允许)?|未|尚未|并非|不等于).{0,28}(?:完成|结束|退出|关闭|启动|开始|通过)", "", sentence)
            require(not re.search(r"(?:M[234]|阶段\s*[234二三四]).{0,25}(?:全部完成|整体完成|已完成|已结束|已退出|已关闭|全部通过|已启动|已开始|进入阶段4)", positive, re.I),
                    "False phase closure/start in " + label + ": " + sentence)


def current_document_text(value, whole=False):
    if whole:
        selected, history_level = [], None
        for line in value.splitlines():
            heading = re.match(r"^(#{1,6})\s+(.+)", line)
            if heading:
                level, title = len(heading[1]), heading[2]
                if history_level is not None and level <= history_level:
                    history_level = None
                if re.search(r"历史|原始失败|失败记录|失败归档|失败尝试", title):
                    history_level = level
            if history_level is None:
                selected.append(line)
        return "\n".join(selected)
    # Shared delivery docs have older release histories. Inspect their R39
    # section and title, not historical R38/R37 counts and outcomes.
    selected, active, level = [], False, 0
    for line in value.splitlines():
        heading = re.match(r"^(#{1,6})\s+(.+)", line)
        if heading:
            depth, title = len(heading[1]), heading[2]
            if active and depth <= level:
                active = False
            if re.search(r"(?<![A-Za-z0-9])R39(?![A-Za-z0-9])", title):
                active, level = True, depth
            if depth == 1:
                selected.append(line)
        if active:
            selected.append(line)
    require(any("R39" in x for x in selected), "Missing R39 current document section")
    return "\n".join(selected)


def verify_documents(final):
    hashes = {}
    for name in DOCS:
        value = text(name, PROJECT)
        raw = read(name, PROJECT)
        require(raw != FROZEN.get(name), "Delivery document still identical to R38: " + name)
        current = current_document_text(value, whole=name in DOCS[-2:])
        reject_pending(current, name)
        compact = re.sub(r"[\s*_\x60]", "", current)
        require("R39" in current and re.search(r"(?:6/6|(?:6|六)组.{0,12}(?:通过|passed))", compact, re.I), "Document must state six current real-web groups passed: " + name)
        if name != DOCS[-1]:
            require(re.search(r"1376(?:/1376|项)", compact), "Document frontend count missing: " + name)
        require(re.search(r"(?:M2[/、–—-]?M3|阶段2[–—/至到-]3).{0,12}(?:开放|未关闭|未完成|收尾)", compact)
                and re.search(r"(?:M4|阶段4)(?:仍)?未(?:开始|启动)", compact), "Document must keep M2/M3 open and M4 not started: " + name)
        require(all(token in current for token in ("Java", "Worker", "HTTP"))
                and re.search(r"未重跑|未重新运行", current), "Document inheritance disclosure missing: " + name)
        for sentence in re.split(r"[。；;\n]", current):
            if re.search(r"Java|Worker|HTTP", sentence, re.I) and re.search(r"通过|passed", sentence, re.I):
                require(re.search(r"历史|继承|沿用|未重跑|未重新运行", sentence), "Historical suites presented as current pass: " + name)
        hashes[name] = sha(raw)
    if "delivery" in final:
        require(final["delivery"]["documentHashes"] == hashes
                and final["delivery"].get("status", "ready-for-freeze") == "ready-for-freeze",
                "Final validation delivery document hashes/status differ")
    return hashes


def r39_texts():
    selected = set()
    def excluded(name):
        return name.casefold() in {PurePosixPath(RESULT).name, PurePosixPath(INTEGRATION).name}
    def consider(path):
        rel = path.relative_to(APP).as_posix()
        if path.suffix.lower() in TEXT and not excluded(path.name):
            check_new_path("studio-app/" + rel)
            local(rel)
            selected.add(rel)
    for entry in local("verification").iterdir():
        if not entry.name.casefold().startswith("r39-") or excluded(entry.name):
            continue
        local(entry.relative_to(APP).as_posix())
        if entry.is_file():
            consider(entry)
        elif entry.is_dir():
            for folder, dirs, files in os.walk(entry, followlinks=False):
                dirs[:] = [d for d in dirs if d.casefold() not in PRIVATE | SAMPLES
                           and not d.casefold().startswith(("browser-temp-", "playwright_chromiumdev_profile-"))]
                for d in dirs:
                    local((Path(folder) / d).relative_to(APP).as_posix())
                for name in files:
                    consider(Path(folder) / name)
    for entry in local("scripts").iterdir():
        if "r39" in entry.name.casefold() and entry.is_file():
            consider(entry)
    required = {SELF, INTEGRATOR, REVIEW, VALIDATION, VALIDATION_AT_RUN, UNIT, UNIT_LOG, BUILD_LOG,
                REBUILD, TEST_RUNNER, BUILD_RUNNER, LIVE, VERIFIER, ARCHIVED_RUNNER,
                "verification/R39-DELIVERY.md", "verification/r39-beauty-continuity/REVIEW.md",
                "verification/r39-beauty-continuity/services-1.log", "verification/r39-beauty-continuity/services-2.log",
                "verification/r39-beauty-continuity/failed-02/services-1.log"}
    history = "verification/r39-beauty-continuity/pre-display-strengthening/"
    required.update(history + name for name in ("results.json", "runner.mjs", "validation-at-run.json"))
    selected.add(REBUILD)
    for attempt in ("failed-01", "failed-02"):
        required.update("verification/r39-beauty-continuity/" + attempt + "/" + name for name in ("report.json", "runner.mjs"))
    require(required <= selected, "Missing R39 published evidence/scripts/docs: " + str(sorted(required - selected)))
    for name in sorted(selected):
        # All report paths in JSON/log text are inert. Never open .run/data links.
        text(name)
        if re.fullmatch(r"verification/r39-beauty-continuity/failed-\d+/report.json", name):
            require(load(name)["status"] == "failed", "Failed history was relabeled: " + name)
            require(str(PurePosixPath(name).with_name("runner.mjs")) in selected, "Failed report has no original runner: " + name)
    previous = load(history + "results.json")
    require(previous["status"] == "passed" and len(previous["checks"]) == 6
            and tuple(c["name"] for c in previous["checks"]) == LIVE_CHECKS and all(c["passed"] is True for c in previous["checks"]),
            "Preserve original six-group pre-strengthening pass as history")
    require(previous["build"]["validatedBuildReceiptSha256"] == sha(read(history + "validation-at-run.json"))
            and previous["before"]["runtime"]["files"][VERIFIER] == sha(read(history + "runner.mjs")),
            "Pre-strengthening history snapshot/runner binding differs")
    require(previous["runDir"] != load(LIVE)["runDir"]
            and iso_ms(previous["finishedAt"]) < iso_ms(load(LIVE)["startedAt"]),
            "Current successful evidence must come from a new strengthened full run")
    return selected

def assemble(sources, dist, extras):
    contents = dict(FROZEN)
    for name in list(contents):
        rel = name.removeprefix("studio-app/")
        if name.startswith("studio-app/") and (rel.startswith("frontend/dist/")
                or (rel.startswith(("frontend/src/", "frontend/tests/")) and rel not in sources)):
            del contents[name]
    for rel in sorted(set(sources) | set(dist) | extras | {BASE_RECORD, BASE_INTEGRATION}):
        if rel in extras or rel in {BASE_RECORD, BASE_INTEGRATION}:
            text(rel)
        contents["studio-app/" + rel] = checked_current(rel)
    contents["studio-app/" + JAR] = read(JAR)
    documents = {}
    for name in DOCS:
        text(name, PROJECT)
        raw = read(name, PROJECT)
        contents[name] = raw
        documents[name] = sha(raw)
    for name in contents:
        safe_member(name)
        if name in FROZEN_TEST_HISTORY:
            require(sha(contents[name]) == FROZEN_TEST_HISTORY[name], "Historical text changed during assembly: " + name)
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
    require(r39_texts() == extras, "R39 evidence/script inventory changed")
    ports_free()


def json_bytes(value):
    return (json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode("utf-8")



def prepare():
    """Read-only gates shared with integration; no output creation or execution."""
    base, old = verify_base()
    sources, inherited = verify_sources_and_inheritance(base, old)
    unit, frontend = verify_frontend(sources)
    dist, migrations, jar_hash = verify_build()
    final, at_run = verify_validation(sources, dist, jar_hash, unit)
    live = verify_live(sources, dist, jar_hash, final)
    documents = verify_documents(final)
    extras = r39_texts()
    contents, assembled_documents = assemble(sources, dist, extras)
    require(documents == assembled_documents, "Delivery documents changed during assembly")
    evidence_hashes = {p: sha(read(p)) for p in sorted(extras | {BASE_RECORD, BASE_INTEGRATION})}
    manifest = {
        "release": "R39-local-web", "createdAt": datetime.now(timezone.utc).isoformat(),
        "basis": {"release": "R38-local-web", "archive": BASE, "archiveBytes": BASE_BYTES, "archiveSha256": BASE_SHA,
                  "recordPath": BASE_RECORD, "recordSha256": BASE_RECEIPT_HASHES[BASE_RECORD],
                  "externalIntegrationPath": BASE_INTEGRATION, "externalIntegrationSha256": BASE_RECEIPT_HASHES[BASE_INTEGRATION]},
        "changesFromR38": [{"path": p, "beforeSha256": sha(FROZEN[p]), "afterSha256": sha(raw)}
                           for p, raw in sorted(contents.items()) if p in FROZEN and raw != FROZEN[p]],
        "omittedFromR38": sorted(set(FROZEN) - set(contents)), "additionsToR38": sorted(set(contents) - set(FROZEN)),
        "tests": {"frontend": 1376, "frontendFiles": 57, "liveChecks": 6},
        "historicalTests": {"javaInherited": 1170, "workerInherited": 2236, "httpInherited": 14},
        "testEvidence": {"frontend": frontend, "live": {"checks": 6, "mode": "current-R39-real-web"}, **inherited},
        "stage": final["stage"],
        "evidenceBindings": {
            "validation": {"path": VALIDATION, "sha256": sha(read(VALIDATION))},
            "validationAtRun": {"path": VALIDATION_AT_RUN, "sha256": sha(read(VALIDATION_AT_RUN))},
            "unit": {"path": UNIT, "sha256": sha(read(UNIT)), "finalLog": UNIT_LOG},
            "inheritedUnit": {"path": OLD_UNIT, "sha256": sha(FROZEN["studio-app/" + OLD_UNIT]), "historicalOnly": True},
            "build": {"path": BUILD_LOG, "sha256": sha(read(BUILD_LOG)), "script": REBUILD, "javaTestsSkipped": True},
            "historicalHttp": inherited["http"],
            "live": {"path": LIVE, "sha256": sha(read(LIVE)), "checks": list(LIVE_CHECKS)},
            "runner": {"path": VERIFIER, "sha256": sha(read(VERIFIER)), "archivedPath": ARCHIVED_RUNNER},
            "sourceHashes": sources, "validatedSourceInputs": final["sourceInputs"],
            "evidenceHashes": evidence_hashes, "documentHashes": documents,
            "jarSha256": jar_hash, "distHashes": dist, "migrationHashes": migrations,
            "liveRuntimeFiles": live["before"]["runtime"]["files"],
            "historicalArchives": PRIOR_ARCHIVES,
            "limitations": [
                "Only frontend 1376/57 and six real-web groups are current R39 test evidence.",
                "Java 1170 (R37 via R38), Worker 2236 (R33 via R37/R38), HTTP 14 (R38) are historical; none was rerun for R39.",
                "Source inputs, report details, run-time validation snapshot, final runner, JAR and embedded web are bound; not reproducible-build proof.",
                "Failed attempts and earlier pending snapshots are history; only results.json and final validation supply successful current status.",
                "Production and licensed-sample isolation is report metadata only; packaging never opens production data, .run or original photos.",
                "Only exact pre-existing R38 demo/fixture/model self-test assets remain; no newly collected photos, screenshots or browser caches.",
                "Exact PNG replay is not aesthetic quality, detection completeness, RAW, desktop or all M2/M3 acceptance certification.",
                "Validation releaseCreated remains false; effective freeze requires both external package and integration receipts passed.",
            ]},
        "inputs": {p.relative_to(PROJECT).as_posix(): value for p, value in sorted(READS.items())},
        "files": [{"path": p, "size": len(raw), "sha256": sha(raw)} for p, raw in sorted(contents.items())],
    }
    return contents, manifest, extras


def readback_archive(raw, contents, manifest_raw):
    prefix = PurePosixPath(DEST).stem + "/"
    with zipfile.ZipFile(io.BytesIO(raw)) as bundle:
        require(set(zip_index(bundle)) == {prefix + p for p in contents} | {prefix + "release-manifest.json"}, "R39 ZIP member set differs")
        require(bundle.read(prefix + "release-manifest.json") == manifest_raw, "R39 embedded manifest differs")
        for name, expected in contents.items():
            safe_member(name)
            actual = bundle.read(prefix + name)
            if name in FROZEN_TEST_HISTORY:
                require(sha(actual) == FROZEN_TEST_HISTORY[name], "Archived historical text differs: " + name)
            require(actual == expected and sha(actual) == sha(expected), "R39 member readback differs: " + name)


def main():
    require(len(sys.argv) == 1, "No arguments/gate overrides supported")
    dest, receipt = local(DEST), local(RESULT)
    require(all(not os.path.lexists(local(p)) for p in (DEST, RESULT, INTEGRATION)), "R39 ZIP and both receipt names must be absent; never overwrite")
    require(dest.parent.is_dir() and receipt.parent.is_dir(), "Output parent directory missing")
    contents, manifest, extras = prepare()
    manifest_raw = json_bytes(manifest)
    recheck(extras)
    require(all(not os.path.lexists(local(p)) for p in (DEST, RESULT, INTEGRATION)), "R39 output appeared during gate")
    # Exclusive reservations: failures retain partial files and never unlink,
    # overwrite, rename or "repair" any previous release or receipt.
    with dest.open("xb") as stream, receipt.open("xb") as record_stream:
        try:
            prefix = dest.stem + "/"
            with zipfile.ZipFile(stream, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as bundle:
                for name, raw in sorted(contents.items()):
                    bundle.writestr(prefix + name, raw)
                bundle.writestr(prefix + "release-manifest.json", manifest_raw)
            stream.flush()
            os.fsync(stream.fileno())
            archive_raw = local(DEST).read_bytes()
            readback_archive(archive_raw, contents, manifest_raw)
            recheck(extras)
            result = {"status": "passed", "archive": str(dest), "bytes": len(archive_raw), "sha256": sha(archive_raw),
                      "files": len(contents), "contentsVerified": True, "allMembersReadAndHashed": True,
                      "inputsRechecked": True, "portsFree": [8080, 15173], "integrationRequired": True,
                      "manifestSha256": sha(manifest_raw), "manifest": manifest}
            record_raw = json_bytes(result)
            record_stream.write(record_raw)
            record_stream.flush()
            os.fsync(record_stream.fileno())
            require(local(RESULT).read_bytes() == record_raw and sha(local(DEST).read_bytes()) == result["sha256"], "Final output readback differs")
            recheck(extras)
        except BaseException as error:
            record_stream.seek(0)
            record_stream.truncate()
            record_stream.write(json_bytes({"status": "failed", "archive": str(dest), "error": str(error), "partialOutputsRetained": True}))
            record_stream.flush()
            os.fsync(record_stream.fileno())
            raise
    print(json.dumps({k: v for k, v in result.items() if k != "manifest"}, ensure_ascii=False))


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print("R39 package gate refused: " + str(error), file=sys.stderr)
        raise SystemExit(1) from error
