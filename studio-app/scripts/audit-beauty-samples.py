"""Audit persisted real acceptance records; this does not run the browser again."""
from pathlib import Path
import hashlib
import json

root = Path(__file__).resolve().parents[1]
source = root / "verification/r16-beauty-quality.json"
report = json.loads(source.read_text(encoding="utf-8"))
assert report["status"] == "passed" and report["runtimeFilesUnchanged"]
assert report["independentSourceCount"] == 4 and report["syntheticVariantCount"] == 8
assert len(report["records"]) == 12
checks = []
for record in report["records"]:
    sample = record["recipe"]["localAdjustments"][0]["params"]["skinRange"]
    mesh = record["face"]["mesh"]
    indices = [i for i in (205, 425) if mesh[i] == [sample["sampleX"], sample["sampleY"]]]
    assert indices, record["fixture"]["id"] + ": sample is not an actual cheek point"
    checks.append({"fixture": record["fixture"]["id"], "matchedCheekIndices": indices, "passed": True})
audit = {"status": "passed", "scope": "Offline assertions on the 12 saved real Web acceptance records; not a second browser run",
         "sourceReport": source.relative_to(root).as_posix(), "sourceReportSha256": hashlib.sha256(source.read_bytes()).hexdigest(),
         "checks": checks}
(root / "verification/r16-beauty-sample-audit.json").write_text(json.dumps(audit, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
print("Actual cheek sample audit: 12/12 passed")
