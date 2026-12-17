"""Frozen, full-frame quality baseline. No tuning and no automatic human/stage acceptance."""
from pathlib import Path
from datetime import datetime,timezone
import copy,gc,hashlib,importlib.metadata,json,os,shutil,socket,subprocess,sys,threading,time,uuid
ROOT=Path(__file__).resolve().parents[1]
for k,v in {"OMP_NUM_THREADS":"4","OPENBLAS_NUM_THREADS":"1","MKL_NUM_THREADS":"1","NUMEXPR_NUM_THREADS":"1","PYTHONDONTWRITEBYTECODE":"1"}.items():os.environ[k]=v

def sha(p):
    with Path(p).open("rb") as f:return hashlib.file_digest(f,"sha256").hexdigest()
def rel(p):return Path(p).relative_to(ROOT).as_posix()
def rec(p):return {"path":rel(p),"sha256":sha(p)}
def load(p):return json.loads(Path(p).read_text("utf8"))
def save(p,v):Path(p).write_text(json.dumps(v,ensure_ascii=False,indent=2)+"\n",encoding="utf8")
def now():return datetime.now(timezone.utc).isoformat()
def tree(p):return {rel(q):sha(q) for q in sorted(p.rglob("*")) if q.is_file() and q.suffix!=".pyc"}
def protected():return {n:tree(ROOT/n) for n in ["data","backend/target","frontend/dist"]}
def source_hashes():return {rel(p):sha(p) for base in ["worker/studio_worker","frontend/src","backend/src"] for p in sorted((ROOT/base).rglob("*")) if p.is_file() and "__pycache__" not in p.parts}
def offline(*a,**kw):raise RuntimeError("Network disabled during image computation")

if len(sys.argv)>1 and sys.argv[1]=="--task":
    spec=load(sys.argv[2]);sys.path.insert(0,spec["source"]);socket.create_connection=socket.socket.connect=socket.socket.connect_ex=offline
    import psutil
    from PIL import Image
    from studio_worker.config import Limits
    peak=[0];done=threading.Event();start=time.monotonic()
    def watch():
        while not done.wait(.05):
            peak[0]=max(peak[0],psutil.Process().memory_info().rss)
            if peak[0]>2*1024**3 or time.monotonic()-start>300:os._exit(3)
    threading.Thread(target=watch,daemon=True).start()
    if spec["op"]=="production":
        from studio_worker.rendering import execute_task
        result=execute_task(spec["task"],Path(spec["data"]),Limits())
    else:
        sys.path.insert(0,str(Path(spec["helpers"]).parent))
        from detail_quality_metrics import degrade
        from studio_worker.creative import apply_detail
        with Image.open(spec["input"]) as opened:
            opened.load();image=opened.copy();icc=opened.info.get("icc_profile")
        Limits().check_dimensions(*image.size);before=hashlib.sha256(image.tobytes()).hexdigest()
        out=degrade(image,spec["degradation"]) if spec["op"]=="degrade" else apply_detail(image,spec["detail"])
        assert before==hashlib.sha256(image.tobytes()).hexdigest(),"Input pixels mutated"
        assert out.size==image.size and out.mode==image.mode
        out.save(spec["output"],"PNG",icc_profile=icc)
        result={"inputPixelsUnchanged":True,"size":list(out.size),"mode":out.mode}
    result["measurement"]={"seconds":round(time.monotonic()-start,4),"sampledPeakRssBytes":peak[0],"scope":"actual compute child process RSS; excludes orchestrator","sampleSeconds":.05}
    done.set();save(spec["result"],result);raise SystemExit(0)

from PIL import Image,ImageDraw,ExifTags
from detail_quality_metrics import metrics,regions,signal_gate

def child(run,label,spec):
    spec={**spec,"result":str(run/(label+"-result.json"))};task_file=run/(label+"-task.json");save(task_file,spec)
    result=subprocess.run([sys.executable,"-B","-X","utf8",str(run/"runner.py"),"--task",str(task_file)],capture_output=True,text=True,encoding="utf8",timeout=330,env={**os.environ,"TEMP":str(run),"TMP":str(run),"TMPDIR":str(run)},creationflags=subprocess.CREATE_NO_WINDOW if os.name=="nt" else 0)
    (run/(label+".log")).write_text(result.stdout+"\n"+result.stderr,encoding="utf8")
    if result.returncode:raise RuntimeError(label+" failed: "+result.stderr[-2000:])
    return load(spec["result"])

def inspect(path):
    with Image.open(path) as im:
        im.load();return {**rec(path),"size":list(im.size),"mode":im.mode,"pixelsSha256":hashlib.sha256(im.tobytes()).hexdigest(),"iccPresent":bool(im.info.get("icc_profile")),"iccSha256":hashlib.sha256(im.info.get("icc_profile",b"")).hexdigest()}

def production(run,source,row,label,kind="EXPORT",detail=None):
    sys.path.insert(0,str(source));from studio_worker.recipe import DEFAULTS
    recipe=copy.deepcopy(DEFAULTS);recipe["source"]={"photoId":row["photoId"],"originalSha256":row["raw"]["sha256"],"orientation":row["orientation"]}
    if detail:recipe["detail"].update(detail)
    job,attempt=str(uuid.uuid4()),str(uuid.uuid4())
    request={"pipelineVersion":"dual-v2"} if kind=="INGEST" else {"recipe":recipe,"options":{"format":"PNG","quality":95}}
    task={"job":{"id":job,"type":kind,"photoId":row["photoId"],"revisionId":str(uuid.uuid4()),"request":request},"input":{"storageKey":row["storageKey"],"sha256":row["raw"]["sha256"],"size":row["raw"]["bytes"]},"outputPrefix":f"tmp/{job}/{attempt}/","attemptId":attempt,"leaseToken":str(uuid.uuid4())}
    result=child(run,label,{"op":"production","source":str(source),"data":str(run/"data"),"task":task})
    outputs=[]
    for item in result["outputs"]:
        path=run/"data"/item["tempKey"];assert sha(path)==item["sha256"];outputs.append(inspect(path))
    return {"outputs":outputs,"metrics":result["metrics"],"measurement":result["measurement"]}

def setup(prefix):
    run=ROOT/".run"/(prefix+str(uuid.uuid4()));run.mkdir();(run/"data/originals").mkdir(parents=True)
    shutil.copyfile(__file__,run/"runner.py");shutil.copyfile(ROOT/"scripts/detail_quality_metrics.py",run/"detail_quality_metrics.py")
    report={"status":"running","startedAt":now(),"runDir":rel(run),"sourceHashes":source_hashes(),"protectedBefore":protected(),"versions":{k:importlib.metadata.version(k) for k in ["rawpy","numpy","Pillow","psutil"]},"samples":[],"stageClosure":False,"humanReview":"pending","concurrency":1,"desktopStarted":False,"networkDuringCompute":False}
    save(run/"report.json",report);print(rel(run),flush=True);return run,report

def finish(run,report):
    report["protectedUnchanged"]={n:tree(ROOT/n)==v for n,v in report["protectedBefore"].items()};report["sourcesUnchanged"]=source_hashes()==report["sourceHashes"]
    assert all(report["protectedUnchanged"].values()) and report["sourcesUnchanged"]
    report["finishedAt"]=now();save(run/"report.json",report)

assert len(sys.argv)==3 and sys.argv[1] in {"--prepare","--evaluate"}
if sys.argv[1]=="--prepare":
    manifest=Path(sys.argv[2]).resolve();sources=load(manifest);assert sources["status"]=="downloaded"
    selection=load(ROOT/sources["reviewedManifest"]["path"]);assert sha(ROOT/sources["reviewedManifest"]["path"])==sources["reviewedManifest"]["sha256"];protocol_path=ROOT/selection["protocolPath"]
    assert sha(protocol_path)==selection["protocolSha256"]
    run,report=setup("r43-detail-prepare-");source=run/"source";shutil.copytree(ROOT/"worker/studio_worker",source/"studio_worker",ignore=shutil.ignore_patterns("__pycache__","*.pyc"))
    shutil.copyfile(protocol_path,run/"protocol.frozen.json");protocol=load(protocol_path);report.update(protocol=rec(run/"protocol.frozen.json"),sourceManifest=rec(manifest))
    report["previousEvidenceIndex"]=rec(ROOT/"verification/R43-EVIDENCE.json")
    prior=load(ROOT/"verification/R43-EVIDENCE.json");old_hashes={r["sha256"] for family in ["artifacts","reports"] for r in prior[family]}
    try:
        sys.path.insert(0,str(source));import rawpy
        from studio_worker.config import Limits
        from studio_worker.imaging import RAW_ORIENTATION
        assert {x["id"] for x in sources["samples"]}=={x["id"] for x in protocol["sources"]}
        for entry in sources["samples"]:
            row=copy.deepcopy(entry);original=ROOT/row["raw"]["path"];assert sha(original)==row["raw"]["sha256"]
            assert row["raw"]["sha256"] not in old_hashes,"Input was already indexed"
            report["samples"].append(row)
            row["notInPreviousIndexedCorpus"]=True;row["photoId"]=str(uuid.uuid4());row["storageKey"]="originals/"+original.name
            shutil.copyfile(original,run/"data"/row["storageKey"])
            with rawpy.RawPy() as raw:
                raw.open_file(str(original));row["sensor"]=raw.sizes._asdict();Limits().check_raw_dimensions(raw.sizes.raw_width,raw.sizes.raw_height,raw.sizes.width,raw.sizes.height);row["orientation"]=RAW_ORIENTATION[raw.sizes.flip]
            row["exif"]={}
            try:
                with original.open("rb") as file:
                    exif=Image.Exif();exif.load_from_fp(file);tags={**dict(exif),**exif.get_ifd(34665)}
                    row["exif"]={ExifTags.TAGS.get(k,str(k)):str(v) for k,v in tags.items() if k in [271,272,34855,33434,33437,305,274]}
                row["optionalExifStatus"]="read"
            except (SyntaxError,ValueError,OSError) as exc:
                row["optionalExifStatus"]="unavailable"
                row["optionalExifError"]={"type":type(exc).__name__,"message":str(exc),"scope":"Optional Pillow EXIF parser only; no camera/ISO assertion. Production dimensions/orientation still required."}
            row["ingest"]=production(run,source,row,row["id"]+"-ingest","INGEST")
            row["neutral"]=production(run,source,row,row["id"]+"-neutral")
            row["repeat"]=production(run,source,row,row["id"]+"-repeat")
            first,second=row["neutral"]["outputs"][0],row["repeat"]["outputs"][0]
            assert first["pixelsSha256"]==second["pixelsSha256"] and first["iccPresent"] and second["iccPresent"]
            assert first["size"]==[row["ingest"]["metrics"]["metadata"]["width"],row["ingest"]["metrics"]["metadata"]["height"]]
            row["repeatedPixelsEqual"]=True;row["regions"]=regions(*first["size"])
            with Image.open(ROOT/first["path"]) as im:
                im.thumbnail((1050,780),Image.Resampling.LANCZOS);overview=run/(row["id"]+"-overview.png");im.save(overview);row["overview"]=rec(overview)
            save(run/"report.json",report);print(row["id"],row["exif"],first["size"],flush=True)
        report["status"]="prepared-awaiting-safety-review"
    except Exception as exc:report["status"]="failed";report["error"]=repr(exc);raise
    finally:finish(run,report)
    raise SystemExit(0)

prepared_path=Path(sys.argv[2]).resolve();prepared=load(prepared_path);assert prepared["status"]=="prepared-awaiting-safety-review"
safety=prepared_path.parent/"safety-review.json";review=load(safety);assert review["allEligible"] and review["preparationReportSha256"]==sha(prepared_path)
assert all(sha(ROOT/p)==h for p,h in prepared["sourceHashes"].items())
assert sha(ROOT/prepared["protocol"]["path"])==prepared["protocol"]["sha256"]
assert sha(prepared_path.parent/"runner.py")==sha(Path(__file__))
assert sha(prepared_path.parent/"detail_quality_metrics.py")==sha(ROOT/"scripts/detail_quality_metrics.py")
run,report=setup("r43-detail-holdout-");source=prepared_path.parent/"source";protocol=load(ROOT/prepared["protocol"]["path"])
report.update(preparation=rec(prepared_path),safetyReview=rec(safety),protocol=prepared["protocol"],scope="Production RAW export baseline plus isolated full-frame detail diagnostics on controlled degradation; not a fresh browser run")
try:
    for original in prepared["samples"]:
        row={"id":original["id"],"exif":original["exif"],"regions":original["regions"],"cases":[]};report["samples"].append(row)
        assert sha(ROOT/original["raw"]["path"])==original["raw"]["sha256"]
        shutil.copyfile(ROOT/original["raw"]["path"],run/"data"/original["storageKey"])
        neutral=original["neutral"]["outputs"][0]
        for domain in ["native"]+[d["id"] for d in protocol["degradations"]]:
            case={"id":domain,"reference":neutral,"variants":[],"comparisonSheets":[]};row["cases"].append(case)
            if domain=="native":input_rec=neutral
            else:
                d=next(x for x in protocol["degradations"] if x["id"]==domain);output=run/(row["id"]+"-"+domain+"-input.png")
                case["degradation"]=child(run,row["id"]+"-"+domain+"-input",{"op":"degrade","source":str(source),"helpers":str(run/"detail_quality_metrics.py"),"input":str(ROOT/neutral["path"]),"output":str(output),"degradation":d});input_rec=inspect(output)
            case["input"]=input_rec
            with Image.open(ROOT/neutral["path"]) as ref,Image.open(ROOT/input_rec["path"]) as inp:
                case["degradedMetrics"]=metrics(ref,inp)
            for variant in protocol["variants"][1:]:
                label=row["id"]+"-"+domain+"-"+variant["id"]
                if domain=="native":
                    result=production(run,source,original,label,detail=variant["detail"]);out_rec=result["outputs"][0]
                else:
                    output=run/(label+".png");result=child(run,label,{"op":"detail","source":str(source),"helpers":str(run/"detail_quality_metrics.py"),"input":str(ROOT/input_rec["path"]),"output":str(output),"detail":variant["detail"]});out_rec=inspect(output)
                    assert out_rec["iccSha256"]==input_rec["iccSha256"]
                assert out_rec["iccPresent"] and out_rec["size"]==neutral["size"] and out_rec["mode"]==neutral["mode"]
                with Image.open(ROOT/neutral["path"]) as ref,Image.open(ROOT/out_rec["path"]) as out,Image.open(ROOT/input_rec["path"]) as inp:
                    relative=metrics(ref,out);vs_input=metrics(inp,out)
                if variant["id"]=="chroma75":assert vs_input["lumaMaxAbs"]<=1.01
                assert relative["alphaChangedPixels"]==0
                case["variants"].append({"id":variant["id"],"detail":variant["detail"],"output":out_rec,"measurement":result["measurement"],"metricsToReference":relative,"metricsToInput":vs_input,"controlledSignalPass":None if domain=="native" else signal_gate(case["degradedMetrics"],relative)})
                save(run/"report.json",report);print(label,result["measurement"],flush=True)
            inputs=[case["input"]]+[v["output"] for v in case["variants"]]
            labels=["native input" if domain=="native" else "degraded input", "denoise .35", "chroma .75"]
            if domain!="native":inputs=[neutral]+inputs;labels=["RAW-derived reference"]+labels
            for region in row["regions"]:
                images=[]
                for record in inputs:
                    with Image.open(ROOT/record["path"]) as im:images.append(im.crop(region["box"]).convert("RGB"))
                sheet=Image.new("RGB",(256*len(images)+12*(len(images)-1),286),"#202225");draw=ImageDraw.Draw(sheet)
                for i,(im,label) in enumerate(zip(images,labels)):
                    sheet.paste(im,(i*268,30));draw.text((i*268+5,9),label,fill="white");im.close()
                dest=run/(row["id"]+"-"+domain+"-"+region["id"]+".png");sheet.save(dest);sheet.close();case["comparisonSheets"].append({**rec(dest),"region":region})
            save(run/"report.json",report);gc.collect()
    report["technicalChecksPassed"]=True;report["controlledSignalCells"]=[{"sample":s["id"],"case":c["id"],"variant":v["id"],"passed":v["controlledSignalPass"]} for s in report["samples"] for c in s["cases"] if c["id"]!="native" for v in c["variants"]]
    report["status"]="baseline-computed-awaiting-review"
except Exception as exc:report["status"]="failed";report["error"]=repr(exc);raise
finally:finish(run,report)
print(rel(run/"report.json"),flush=True)
