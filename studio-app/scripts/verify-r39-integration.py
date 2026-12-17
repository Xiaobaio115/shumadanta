"""R39 integration readback. No build, test, service, browser or image processing.
Shares semantic gates with package-r39-release.py and independently reads every
ZIP member plus its embedded JAR. Writes only a new integration receipt.
"""
from datetime import datetime, timezone
from pathlib import Path
import io
import os
import sys
import types
import zipfile

sys.dont_write_bytecode = True
APP = Path(__file__).resolve().parents[1]


def main():
    if len(sys.argv) != 1:
        raise RuntimeError("No arguments/gate overrides supported")
    # Text compilation does not import the packager or create a pycache, and the
    # non-main module name prevents its packaging entry point from running.
    helper_path = APP / "scripts/package-r39-release.py"
    helper_raw = helper_path.read_bytes()
    gate = types.ModuleType("r39_freeze_gates")
    gate.__file__ = str(helper_path)
    exec(compile(helper_raw, str(helper_path), "exec"), gate.__dict__)
    require = gate.require
    output = gate.local(gate.INTEGRATION)
    require(not os.path.lexists(output), "Never overwrite an integration receipt")
    require(output.parent.is_dir(), "Integration output parent missing")
    archive, record_path = gate.local(gate.DEST), gate.local(gate.RESULT)
    # Output artifacts must not join the input manifest (avoids self-reference).
    raw, record_raw = archive.read_bytes(), record_path.read_bytes()
    record = gate.parse(record_raw)
    require(record["status"] == "passed" and all(record[k] is True for k in
            ("contentsVerified", "allMembersReadAndHashed", "inputsRechecked", "integrationRequired")),
            "Package gate did not pass")
    require(record["archive"] == str(archive) and len(raw) == record["bytes"]
            and gate.sha(raw) == record["sha256"] and record["portsFree"] == [8080, 15173], "Package identity differs")
    prefix = archive.stem + "/"
    with zipfile.ZipFile(io.BytesIO(raw)) as bundle:
        names = gate.zip_index(bundle)
        manifest_raw = bundle.read(prefix + "release-manifest.json")
        manifest = gate.parse(manifest_raw)
        require(manifest == record["manifest"] and gate.sha(manifest_raw) == record["manifestSha256"]
                and manifest["release"] == "R39-local-web", "Manifest binding differs")
        entries = {}
        for item in manifest["files"]:
            name = gate.relative(item["path"]).as_posix()
            gate.safe_member(name)
            require(name not in entries and name != "release-manifest.json", "Duplicate/reserved manifest member")
            entries[name] = item
        require(len(entries) == record["files"] and len(entries) == len({p.casefold() for p in entries})
                and set(names) == {prefix + p for p in entries} | {prefix + "release-manifest.json"}, "Member inventory differs")
        for name, item in entries.items():
            content = bundle.read(prefix + name)  # ZIP CRC check plus SHA256, for every member.
            require(len(content) == item["size"] and gate.sha(content) == item["sha256"], "ZIP content differs: " + name)
        binding = manifest["evidenceBindings"]
        jar_raw = bundle.read(prefix + "studio-app/" + gate.JAR)
        require(gate.sha(jar_raw) == binding["jarSha256"] == gate.R39_JAR_SHA, "Packaged JAR differs")
        with zipfile.ZipFile(io.BytesIO(jar_raw)) as jar:
            jar_names = gate.zip_index(jar, directories=True)
            for directory, embedded in (("frontend/dist/", "BOOT-INF/classes/static/"),
                                         ("database/migrations/", "BOOT-INF/classes/db/migrations/")):
                targets = {n[len("studio-app/" + directory):]: n for n in entries if n.startswith("studio-app/" + directory)}
                actual = {n[len(embedded):] for n in jar_names if n.startswith(embedded) and not n.endswith("/")}
                require(set(targets) == actual, "Embedded JAR inventory differs: " + directory)
                for suffix, name in targets.items():
                    require(jar.read(embedded + suffix) == bundle.read(prefix + name), "Embedded JAR bytes differ: " + suffix)
    # Reconstruct the expected freeze from current files and the immutable R38
    # base. This rechecks exact tests, live groups, strengthened previews, runtime,
    # final/snapshot validation, failed history, docs, privacy and inherited suites.
    contents, expected_manifest, extras = gate.prepare()
    require(gate.read(gate.SELF) == helper_raw, "Gate helper changed after it was loaded")
    gate.iso_ms(manifest["createdAt"])
    require(gate.iso_ms(manifest["createdAt"]) >= gate.iso_ms(gate.load(gate.VALIDATION)["recordedAt"]),
            "Archive predates final validation")
    expected_manifest["createdAt"] = manifest["createdAt"]
    require(manifest == expected_manifest, "Freeze manifest no longer matches current inputs/evidence/docs")
    gate.readback_archive(raw, contents, manifest_raw)

    def recheck():
        gate.recheck(extras)
        require(gate.local(gate.DEST).read_bytes() == raw and gate.local(gate.RESULT).read_bytes() == record_raw,
                "Archive/package receipt changed during integration")

    recheck()
    result = {"status": "passed", "recordedAt": datetime.now(timezone.utc).isoformat(),
              "archive": str(archive), "bytes": len(raw), "sha256": gate.sha(raw), "files": len(entries),
              "packageReceiptSha256": gate.sha(record_raw), "manifestSha256": gate.sha(manifest_raw),
              "allMembersReadAndHashed": True, "embeddedWebAndMigrationsIdentical": True,
              "testedSourcesAndEvidenceIdentical": True, "inputsRechecked": True,
              "frontend": 1376, "frontendFiles": 57, "liveChecks": 6,
              "strengthenedRenderedPreviews": len(gate.load(gate.LIVE)["renderedPreviews"]),
              "javaInherited": 1170, "workerInherited": 2236, "httpInherited": 14,
              "liveReportSha256": binding["live"]["sha256"], "jarSha256": gate.sha(jar_raw),
              "validationSha256": binding["validation"]["sha256"],
              "validationAtRunSha256": binding["validationAtRun"]["sha256"],
              "runnerSha256": binding["runner"]["sha256"], "documentHashes": binding["documentHashes"],
              "priorReleasesUnchanged": gate.PRIOR_ARCHIVES, "portsFree": [8080, 15173],
              "limitations": "Independent ZIP/JAR readback with shared semantic gates; no new product tests, live run, image processing or phase-closure certification."}
    receipt_raw = gate.json_bytes(result)
    # Exclusive creation; only this run's open receipt may be marked failed.
    # Retain partials for review, never delete or overwrite a prior output.
    with gate.local(gate.INTEGRATION).open("xb") as stream:
        try:
            stream.write(receipt_raw)
            stream.flush()
            os.fsync(stream.fileno())
            require(gate.local(gate.INTEGRATION).read_bytes() == receipt_raw, "Integration receipt readback differs")
            recheck()
        except BaseException as error:
            stream.seek(0)
            stream.truncate()
            stream.write(gate.json_bytes({"status": "failed", "archive": str(archive), "error": str(error), "partialOutputsRetained": True}))
            stream.flush()
            os.fsync(stream.fileno())
            raise
    print(receipt_raw.decode("utf-8"), end="")


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print("R39 integration gate refused: " + str(error), file=sys.stderr)
        raise SystemExit(1) from error
