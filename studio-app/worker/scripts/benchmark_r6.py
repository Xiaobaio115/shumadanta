"""Offline bounded R6 benchmark; synthetic inputs/output remain under worker/verification/r6.

Uses production ChildProcess/ProcessGuard/watchdog with an instrumented child
entry calling the unchanged execute_task, to measure process CPU time inside the
task. No server, database, model, network, user original, or main-agent oracle.
"""
from __future__ import annotations

import argparse
from copy import deepcopy
from datetime import datetime, timezone
import gc
import importlib.metadata
import json
from pathlib import Path
import platform
import sys
import time
import uuid

import numpy as np
from PIL import Image
import psutil

WORKER = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(WORKER))
from studio_worker.config import Limits, Settings
from studio_worker.errors import WorkerError
from studio_worker.process import ChildProcess
from studio_worker.recipe import DEFAULTS, validate_recipe
from studio_worker.rendering import execute_task
from studio_worker.storage import file_hash


def emit(event):
    print(json.dumps(event, allow_nan=False), flush=True)


def child_main():
    payload = json.loads(sys.stdin.buffer.readline(1024*1024+1))
    last = 0.
    def progress(stage, value):
        nonlocal last
        now = time.monotonic()
        if now-last >= .25:
            emit({"event": "progress", "stage": stage, "progress": value})
            last = now
    wall, cpu = time.perf_counter(), time.process_time()
    try:
        result = execute_task(payload["task"], Path(payload["dataDir"]), Limits(**payload["limits"]), progress)
        memory = psutil.Process().memory_info()
        emit({"event": "result", **result, "benchmark": {
            "taskWallSeconds": time.perf_counter()-wall,
            "taskCpuSeconds": time.process_time()-cpu,
            "childLifetimeCpuSeconds": time.process_time(),
            "childOsPeakRssBytes": getattr(memory, "peak_wset", None),
            "childRssAtResultBytes": memory.rss}})
    except WorkerError as error:
        emit({"event": "error", "errorCode": error.code})
    except MemoryError:
        emit({"event": "error", "errorCode": "MEMORY_BUDGET_EXCEEDED"})


class MeasuredChild(ChildProcess):
    def command(self):
        return [sys.executable, str(Path(__file__).resolve()), "--child"]


def sample_recipe(photo_id, digest, mode):
    recipe = deepcopy(DEFAULTS)
    recipe['source'] = dict(photoId=photo_id,originalSha256=digest,orientation=1)
    mask = dict(kind='RADIAL',x1=.15,y1=.15,x2=.85,y2=.85,feather=.25,inverted=False)
    def local(kind, identity, **params):
        return dict(id=identity,kind=kind,version=1,enabled=True,mask=deepcopy(mask),params=params)
    if mode == 'local-blur':
        recipe['localAdjustments'] = [local('LOCAL_BLUR','blur',amount=.8,radius=.03)]
    elif mode == 'global-detail':
        recipe['detail'].update(denoise=.5,clarity=.6)
    elif mode == 'mixed':
        recipe['colorNodes'] = [dict(id='color',kind='BASIC_COLOR',version=1,enabled=True,params=dict(exposureEv=.15))]
        recipe['localAdjustments'] = [
            local('LOCAL_TINT','tint',amount=.25,color='#d46655',preserveLuminance=True),
            local('LOCAL_BLUR','blur',amount=.35,radius=.01),
            local('LOCAL_HEAL','heal',amount=.4,sourceOffsetX=.06,sourceOffsetY=-.02)]
        recipe['geometry']['manualControlPoints'] = [dict(id='warp',kind='TRANSLATE',version=1,enabled=True,x=.5,y=.5,dx=.02,dy=-.01,radius=.12,strength=.4)]
        recipe['background'] = dict(mode='SOLID',foregroundMaskId='tint',backgroundBlobId=None,color='#8fabc0')
        recipe['detail'].update(denoise=.25,clarity=.35)
        recipe['framing']['flipX'] = True
        base=dict(version=1,enabled=True,size=.15,rotation=19,opacity=.8,color='#ffeecc')
        recipe['overlays'] = [dict(base,id='text',kind='TEXT',text='R6 本机编辑',font='SYSTEM_SANS',x=.3,y=.2),dict(base,id='star',kind='STICKER',shape='STAR',x=.8,y=.8)]
    else:
        raise ValueError(mode)
    return validate_recipe(recipe,photo_id,digest)


def make_source(root, width, height, name, fmt):
    (root/"originals").mkdir(exist_ok=True)
    channels = 4 if fmt == "PNG" else 3
    image = np.empty((height, width, channels), np.uint8)
    x = np.arange(width, dtype=np.uint32)[None, :]
    y = np.arange(height, dtype=np.uint32)[:, None]
    image[..., 0] = (x*255//max(1, width-1))
    image[..., 1] = (y*255//max(1, height-1))
    image[..., 2] = ((x//19+y//17)%128+64)
    if channels == 4:
        image[..., 3] = ((x//23+y//29)%256)
    suffix = ".png" if fmt == "PNG" else ".jpg"
    path = root/"originals"/(name+suffix)
    options = {} if fmt == "PNG" else {"quality": 95, "subsampling": 0}
    Image.fromarray(image).save(path, **options)
    del image, x, y
    gc.collect()
    return {"storageKey": "originals/"+path.name, "sha256": file_hash(path),
            "size": path.stat().st_size, "mime": "image/png" if fmt == "PNG" else "image/jpeg", "displayName": name}


def run_case(root, source, width, height, mode, fmt, limits):
    task_id, photo_id, attempt = str(uuid.uuid4()), str(uuid.uuid4()), str(uuid.uuid4())
    recipe = sample_recipe(photo_id, source["sha256"], mode)
    task = {"job": {"id": task_id, "photoId": photo_id, "type": "EXPORT",
            "request": {"recipe": recipe, "options": {"format": fmt, "quality": 95}}},
            "input": source, "outputPrefix": f"tmp/{task_id}/{attempt}/"}
    record = {"startedUtc": datetime.now(timezone.utc).isoformat(), "samples": 1, "name": f"{width}x{height}-{mode}-{fmt}", "width": width, "height": height,
              "pixels": width*height, "recipe": recipe, "task": task,
              "localBlurPixelRadii": [min(64,max(1,int(layer["params"]["radius"]*min(width,height)+.5))) for layer in recipe["localAdjustments"] if layer["kind"]=="LOCAL_BLUR"],
              "availableRamBeforeBytes": psutil.virtual_memory().available,
              "peakTreeRssBytes": 0, "rssSeries": [], "sampleIntervalSeconds": .02,
              "maxSampleGapSeconds": 0, "errors": [], "passed": False}
    settings = Settings(root, "http://127.0.0.1:1", "", "r6-offline-benchmark", limits)
    child = None
    started = time.perf_counter()
    last_sample = started
    def collect():
        for event in child.drain():
            if event.get("event") == "result":
                record["result"] = event
            elif event.get("event") == "error":
                record["errors"].append(event)
    try:
        child = MeasuredChild(task, settings, time.monotonic()+limits.max_seconds+5)
        probe = psutil.Process(child.process.pid)
        while True:
            now = time.perf_counter()
            record["maxSampleGapSeconds"] = max(record["maxSampleGapSeconds"], now-last_sample)
            last_sample = now
            rss = 0
            try:
                processes = [probe, *probe.children(recursive=True)]
            except psutil.NoSuchProcess:
                processes = []
            for process in processes:
                try:
                    rss += process.memory_info().rss
                except psutil.NoSuchProcess:
                    pass
            record["rssSeries"].append([round(now-started, 6), rss])
            record["peakTreeRssBytes"] = max(record["peakTreeRssBytes"], rss)
            collect()
            if child.process.poll() is not None:
                child.reader.join(timeout=2)
                collect()
                break
            if now-started > limits.max_seconds+5:
                raise RuntimeError("Outer benchmark deadline")
            time.sleep(.02)
        record.update(returnCode=child.process.returncode, watchdogFailure=child.failure,
                      workerReportedPeakTreeRssBytes=child.peak_rss,
                      processWallSeconds=time.perf_counter()-started)
        assert child.process.returncode == 0 and not child.failure and not record["errors"] and "result" in record
        artifact = record["result"]["outputs"][0]
        path = root/artifact["tempKey"]
        assert path.stat().st_size == artifact["size"] and file_hash(path) == artifact["sha256"]
        with Image.open(path) as image:
            image.load()
            assert image.size == (width, height) and image.format == fmt
            assert image.mode == ("RGBA" if fmt == "PNG" else "RGB")
            record["artifact"] = {**artifact, "mode": image.mode, "extrema": image.getextrema(),
                                  "iccPresent": bool(image.info.get("icc_profile")),
                                  "exifOrientationAbsent": 274 not in image.getexif()}
        record["sourceUnchanged"] = file_hash(root/source["storageKey"]) == source["sha256"]
        assert record["sourceUnchanged"]
        record["passed"] = True
    except Exception as error:
        record["failure"] = f"{type(error).__name__}: {error}"
    finally:
        if child:
            child.close()
        record["totalBenchmarkCaseWallSeconds"] = time.perf_counter()-started
    return record


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('--child',action='store_true')
    parser.add_argument('--small-only',action='store_true')
    args=parser.parse_args()
    if args.child:
        return child_main()
    root=WORKER/'verification/r6'/('benchmark-'+datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')+'-'+uuid.uuid4().hex[:6])
    root.mkdir(parents=True)
    limits=Limits(memory_bytes=1024**3,max_seconds=300)
    report={
        'startedUtc':datetime.now(timezone.utc).isoformat(),'root':str(root),
        'limits':limits.to_dict(),'synthetic':True,'samplesPerCase':1,
        'method':'Sequential MeasuredChild extends production ChildProcess/ProcessGuard/watchdog and calls unchanged execute_task. Task CPU uses process_time; wall uses perf_counter. Target 20ms process-tree RSS samples and Windows OS peak working set. Task timings exclude imports/startup, include decode/render/encode/hash. Process wall includes startup. No server or network.',
        'limitations':'One synthetic sample per condition and size; no p95/SLA, worst-case guarantee, RAW, AI/automatic beauty or portrait-quality evidence. Local blur uses radial .15-.85 selection, radius .03 (64px at 24MP). Global detail uses denoise .5 + clarity .6. Mixed uses global exposure, tint/blur/heal, solid background, one geometry point, detail, flip, text and vector overlay. PNG RGBA and JPEG RGB; not all operators/formats exhaustively combined.',
        'concurrency':'Worker pytest completed before this benchmark; sequential child tasks; main agent notified to avoid concurrent image jobs. No machine-wide CPU isolation.',
        'benchmarkScriptSha256':file_hash(Path(__file__)),
        'python':sys.version,'platform':platform.platform(),'processor':platform.processor(),
        'cpuLogical':psutil.cpu_count(),'totalRamBytes':psutil.virtual_memory().total,
        'dependencies':{name:importlib.metadata.version(name) for name in ('numpy','Pillow','psutil')},
        'runtimeSha256':{p.relative_to(WORKER).as_posix():file_hash(p) for p in sorted((WORKER/'studio_worker').glob('*.py'))},
        'cases':[]}
    def save():
        (root/'benchmark.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf8')
    (root/'benchmark-script.py.txt').write_bytes(Path(__file__).read_bytes())
    save()
    sizes=[(640,480,'small')] if args.small_only else [(640,480,'small'),(6000,4000,'24mp')]
    for width,height,name in sizes:
        limits.check_dimensions(width,height)
        sources={}
        for mode,fmt in (('local-blur','PNG'),('global-detail','PNG'),('mixed','JPEG')):
            if fmt not in sources:
                sources[fmt]=make_source(root,width,height,name,fmt)
            record=run_case(root,sources[fmt],width,height,mode,fmt,limits)
            report['cases'].append(record)
            save()
            print(json.dumps({'name':record['name'],'passed':record['passed'],'measurement':record.get('result',{}).get('benchmark'),'peakTreeRssMiB':record['peakTreeRssBytes']/1024**2,'failure':record.get('failure')}),flush=True)
            if not record['passed']:
                raise SystemExit(1)
    report['completedUtc']=datetime.now(timezone.utc).isoformat()
    report['passed']=all(r['passed'] for r in report['cases'])
    save()
    print(str(root/'benchmark.json'),flush=True)


if __name__=='__main__':
    main()
