"""Fetch a declared, licensed evaluation batch. Every invocation writes a unique receipt."""
from pathlib import Path
from datetime import datetime, timezone
import hashlib, html, json, re, sys, time, uuid, urllib.request, urllib.parse
ROOT = Path(__file__).resolve().parents[1]
def sha(path):
    with path.open("rb") as f: return hashlib.file_digest(f, "sha256").hexdigest()
def rel(path): return path.relative_to(ROOT).as_posix()
def save(path, value): path.write_text(json.dumps(value, ensure_ascii=False, indent=2)+"\n", encoding="utf8")
def fetch(url, path, cap):
    parsed=urllib.parse.urlsplit(url)
    assert parsed.scheme=="https" and parsed.hostname in {"discuss.pixls.us", "d2x313g9lpht1q.cloudfront.net"}, url
    start=time.monotonic(); size=0
    req=urllib.request.Request(url, headers={"User-Agent":"DigitalTart-Quality-Evaluation/1.0"})
    with urllib.request.urlopen(req, timeout=40) as response, path.open("xb") as out:
        assert urllib.parse.urlsplit(response.url).hostname in {"discuss.pixls.us", "pixls-discuss.s3.dualstack.us-east-1.amazonaws.com", "d2x313g9lpht1q.cloudfront.net"}, response.url
        while chunk:=response.read(262144):
            size+=len(chunk)
            if size>cap or time.monotonic()-start>240: raise RuntimeError("Download budget exceeded")
            out.write(chunk)
            if size%(2*1024**2)==0:print(path.name,size,flush=True)
        return {"path":rel(path),"sha256":sha(path),"bytes":size,"resolvedUrl":response.url,"seconds":round(time.monotonic()-start,3)}
assert len(sys.argv)==3 and sys.argv[1] in {"--discover","--download"}
run=ROOT/".run"/("r43-detail-sources-"+str(uuid.uuid4()));run.mkdir()
report={"status":"running","startedAt":datetime.now(timezone.utc).isoformat(),"mode":sys.argv[1],"samples":[]}
(run/"runner.py").write_bytes(Path(__file__).read_bytes()); print(rel(run),flush=True)
try:
    if sys.argv[1]=="--discover":
        protocol=Path(sys.argv[2]).resolve(); spec=json.loads(protocol.read_text("utf8"))
        (run/"protocol.frozen.json").write_bytes(protocol.read_bytes());report["protocolSha256"]=sha(protocol)
        for source in spec["sources"]:
            row={**source};report["samples"].append(row)
            page=run/(source["id"]+".html");row["page"]=fetch(source["sourceUrl"],page,4*1024**2)
            body=page.read_text("utf8");text=html.unescape(re.sub("<[^>]+>"," ",body))
            row["title"]=html.unescape(re.search(r"<title>(.*?)</title>",body,re.S).group(1))
            row["licenseSnippets"]=[text[max(0,m.start()-140):m.end()+140] for m in re.finditer("CC0",text)]
            links=re.findall(r'href=[\"\']([^\"\']+)[\"\']',body)
            row["rawLinks"]=sorted({urllib.parse.urljoin(source["sourceUrl"],html.unescape(link)) for link in links if urllib.parse.urlsplit(link).path.lower().endswith(source["expectedExtension"])})
            print(json.dumps(row,ensure_ascii=False),flush=True)
    else:
        manifest=Path(sys.argv[2]).resolve();spec=json.loads(manifest.read_text("utf8"))
        assert spec["status"]=="reviewed-for-download"
        report["reviewedManifest"]={"path":rel(manifest),"sha256":sha(manifest)}
        (run/"selection.frozen.json").write_bytes(manifest.read_bytes())
        for source in spec["samples"]:
            assert source["license"]=="CC0 1.0" and source["safeSceneConfirmedFromSource"]
            row={**source};report["samples"].append(row)
            with urllib.request.urlopen(urllib.request.Request(source["downloadUrl"],method="HEAD"),timeout=40) as response:
                canonical={"resolvedUrl":response.url,"bytes":int(response.headers["Content-Length"]),"etag":response.headers["ETag"]}
            assert urllib.parse.urlsplit(canonical["resolvedUrl"]).hostname=="pixls-discuss.s3.dualstack.us-east-1.amazonaws.com"
            cdn="https://d2x313g9lpht1q.cloudfront.net"+urllib.parse.urlsplit(canonical["resolvedUrl"]).path
            with urllib.request.urlopen(urllib.request.Request(cdn,method="HEAD"),timeout=40) as response:
                assert int(response.headers["Content-Length"])==canonical["bytes"] and response.headers["ETag"]==canonical["etag"],"CDN object identity differs"
            row["canonicalObject"]=canonical
            row["raw"]=fetch(cdn,run/(source["id"]+source["extension"]),100*1024**2)
            assert row["raw"]["bytes"]==canonical["bytes"]
            assert row["raw"]["bytes"]>1024*1024
            print(json.dumps(row["raw"]),flush=True)
    report["status"]="discovered" if sys.argv[1]=="--discover" else "downloaded"
except Exception as exc:
    report["status"]="failed";report["error"]=repr(exc);raise
finally:
    report["finishedAt"]=datetime.now(timezone.utc).isoformat();save(run/"report.json",report)
