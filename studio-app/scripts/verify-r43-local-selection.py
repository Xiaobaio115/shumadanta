"""Reproduce bounded local selection against frozen source bytes and native crops."""
import hashlib, importlib.util, importlib.machinery, json, sys, time, uuid
from pathlib import Path
import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageOps
ROOT=Path(__file__).resolve().parents[1]
sys.path[:0]=[str(ROOT/"worker"),str(ROOT/"worker/tests")]
from studio_worker import object_refine
from test_r43_object_local import fixture, agreement
BASE=ROOT/".run/r43-local-selection-closure-01/before/0"
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
expected=json.loads((BASE.parent.parent/"before.json").read_text("utf8"))["files"]["worker/studio_worker/object_refine.py"]["sha256"]
assert sha(BASE)==expected
loader=importlib.machinery.SourceFileLoader("studio_worker.object_refine_baseline",str(BASE))
spec=importlib.util.spec_from_loader(loader.name,loader);old=importlib.util.module_from_spec(spec);spec.loader.exec_module(old)
RUN=ROOT/".run"/("r43-local-selection-quality-"+str(uuid.uuid4()));RUN.mkdir()
(RUN/"runner.py").write_bytes(Path(__file__).read_bytes())
report={"status":"running","scope":"Original-pixel synthetic disks and one existing frozen licensed group portrait; no new independent human acceptance", "baselineSourceSha256":sha(BASE),"workerSourceSha256":sha(ROOT/"worker/studio_worker/object_refine.py"),"cases":[],"limits":["RGB contour only, no holes/transmittance/semantic or hair matting claim", "Existing manual lens reference is approximate", "Native visual review is agent review, not ordinary user testing"]}
def save(): (RUN/"report.json").write_text(json.dumps(report,ensure_ascii=False,indent=2)+"\n",encoding="utf8")
save();print(RUN,flush=True)
def solve(image,points,baseline):
    cv2.setRNGSeed(0)
    if not baseline:return object_refine._refine_photo(image,points)
    size=old._resize_edge(*image.size)
    work=image.resize(size,Image.Resampling.LANCZOS,reducing_gap=3.0) if size!=image.size else image
    try:return old.refine_polygon(np.asarray(work),points)
    finally:
        if work is not image:work.close()
def pixels(points,size):return np.rint(np.array(points)*(np.array(size)-1)).astype(np.int32)
def outline(image,points,contour,trace,box,filename):
    visual=image.copy();d=ImageDraw.Draw(visual)
    for pts,color in [(points,"orange"),(trace,"#7aff49"),(contour,"#f14ace")]:
        if not pts:continue
        xy=[tuple(p) for p in pixels(pts,image.size)];d.line(xy+[xy[0]],fill=color,width=1)
    visual.crop(box).save(RUN/filename);visual.close()
try:
    for name,center in [("center",(2471,1543)),("top-left",(39,45)),("bottom-right",(4160,2958))]:
        array,points=fixture(center=center);image=Image.fromarray(array);case={"id":name,"size":list(image.size),"rough":points,"analysisBox":object_refine._analysis_box(image.size,points)}
        for label in ["old","new"]:
            start=time.monotonic();contour,ratio=solve(image,points,label=="old")
            case[label]={"iou":agreement(array,{"points":contour}),"areaRatio":ratio,"seconds":time.monotonic()-start,"points":contour}
            x,y=center;box=(max(0,x-65),max(0,y-65),min(image.width,x+65),min(image.height,y+65))
            outline(image,points,contour,[],box,name+"-"+label+".png")
        case["passed"]=case["new"]["iou"]>=.96;report["cases"].append(case);save();assert case["passed"],case
        image.close()
    protocolPath=ROOT/"verification/r43-group-lens.json"
    assert sha(protocolPath)=="0712fbbdd9244f5e6f27d352b184bc0ed4862d22824faf55a6a03bd117880e3d"
    protocol=json.loads(protocolPath.read_text());view=protocol["referenceView"];source=ROOT/protocol["source"]
    assert sha(source)=="a1f3eac238b4ec75937e6590f859c9b0c1b9e09f507b41d786594234a68c5c4c"
    manifest=json.loads((ROOT/"verification/r25-samples/manifest.json").read_text("utf8"))
    asset=next(s for s in manifest["samples"] if s["localPath"]==protocol["source"])
    (RUN/"CREDIT.txt").write_text("\n".join(str(asset.get(k,"")) for k in ["title","author","pageUrl","license","licenseUrl"])+"\nAnnotated and cropped for selection comparison.\n",encoding="utf8")
    image=ImageOps.exif_transpose(Image.open(source)).convert("RGB");w,h=image.size
    norm=lambda pts:[[(view["cropX"]+x/view["magnification"])/view["width"],(view["cropY"]+y/view["magnification"])/view["height"]] for x,y in pts]
    points,trace=norm(protocol["rough"]),norm(protocol["reference"])
    def mask(pts):
        a=np.zeros((h,w),np.uint8);cv2.fillPoly(a,[pixels(pts,image.size)],1);return a>0
    truth=mask(trace);rough=mask(points)
    case={"id":"licensed-group-lens","source":protocol["source"],"sourceSha256":sha(source),"protocolSha256":sha(protocolPath),"roughIoU":float((truth&rough).sum()/(truth|rough).sum()),"analysisBox":object_refine._analysis_box(image.size,points)}
    for label in ["old","new"]:
        start=time.monotonic();contour,ratio=solve(image,points,label=="old");area=mask(contour)
        result={"iou":float((truth&area).sum()/(truth|area).sum()),"seconds":time.monotonic()-start,"areaRatio":ratio,"points":contour,"protected":{}}
        for name,(x0,y0,x1,y1) in protocol["protectedRegions"].items():
            (l,t),(r,b)=pixels(norm([(x0,y0),(x1,y1)]),image.size);result["protected"][name]=int(area[t:b+1,l:r+1].sum())
        case[label]=result;outline(image,points,contour,trace,(2020,870,2520,1320),"lens-"+label+".png")
    case["passed"]=case["new"]["iou"]>=protocol["criteria"]["minimumIoU"] and case["new"]["iou"]>case["roughIoU"] and all(v==0 for v in case["new"]["protected"].values())
    report["cases"].append(case);save();assert case["passed"],case
    report["status"]="passed";report["visualReview"]="pending"
except BaseException as exc:report["status"]="failed";report["error"]=repr(exc);raise
finally:
    report["files"]={p.name:sha(p) for p in RUN.iterdir() if p.is_file() and p.name!="report.json"};save();print(json.dumps({"status":report["status"],"report":str(RUN/"report.json")}))
