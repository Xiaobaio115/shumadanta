"""Snapshot the default local service health and capabilities (read-only)."""
import json, urllib.request
from pathlib import Path
from datetime import datetime, timezone

app = Path(__file__).resolve().parents[1]


def get(route):
    with urllib.request.urlopen("http://127.0.0.1:8080/api/v1" + route, timeout=15) as response:
        return json.load(response)["data"]


health = get("/system/health")
caps = get("/system/capabilities")
tools = {tool["toolId"]: tool for tool in caps["tools"]}
record = {
    "capturedAt": datetime.now(timezone.utc).isoformat(),
    "health": health,
    "capabilities": {kind: tools[kind] for kind in sorted(tools)},
}
(app / "verification/r13-default-service.json").write_text(
    json.dumps(record, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
)
print(json.dumps({
    "status": health.get("status"),
    "workerOnline": health.get("workerOnline"),
    "databaseVersion": health.get("databaseVersion"),
    "ready": [k for k, v in tools.items() if v.get("availability") == "READY"],
    "planned": [k for k, v in tools.items() if v.get("availability") != "READY"],
}, ensure_ascii=True))
