"""Offline R11 feasibility probe. Writes only verification/r11-model by default."""
import argparse
import hashlib
import importlib.metadata as metadata
import json
import math
import os
from pathlib import Path
import platform
import socket
import sys
import threading
import time

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / 'verification/r11-model'
os.environ.setdefault('MPLCONFIGDIR', str(OUT / 'matplotlib-cache'))
MODEL_SHA = '64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff'
YUNET_SHA = '8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4'

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--mode', choices=['direct', 'crop'], default='crop')
    parser.add_argument('--crop-edge', type=int, default=512)
    parser.add_argument('--repeats', type=int, default=3)
    args = parser.parse_args()
    import numpy as np
    import psutil
    import cv2
    from PIL import Image, ImageOps, ImageDraw
    process = psutil.Process()
    baseline = process.memory_info().rss
    started = time.perf_counter()
    import mediapipe as mp
    import_ms = (time.perf_counter() - started) * 1000
    def blocked(*a, **k):
        raise RuntimeError('Network disabled in offline inference probe')
    socket.create_connection = blocked
    socket.socket.connect = blocked
    socket.socket.connect_ex = blocked
    cv2.setNumThreads(1)
    cv2.ocl.setUseOpenCL(False)
    model = (OUT / 'face_landmarker.task').read_bytes()
    yunet = (ROOT / 'worker/models/face_detection_yunet_2023mar.onnx').read_bytes()
    assert hashlib.sha256(model).hexdigest() == MODEL_SHA
    assert hashlib.sha256(yunet).hexdigest() == YUNET_SHA
    started = time.perf_counter()
    opts = mp.tasks.vision.FaceLandmarkerOptions(
        base_options=mp.tasks.BaseOptions(model_asset_buffer=model, delegate=mp.tasks.BaseOptions.Delegate.CPU),
        running_mode=mp.tasks.vision.RunningMode.IMAGE, num_faces=1 if args.mode == 'crop' else 20,
        min_face_detection_confidence=.5, min_face_presence_confidence=.5,
        output_face_blendshapes=False, output_facial_transformation_matrixes=False)
    landmarker = mp.tasks.vision.FaceLandmarker.create_from_options(opts)
    detector = cv2.FaceDetectorYN.create('onnx', np.frombuffer(yunet, np.uint8), np.empty(0,np.uint8),
        (320,320), .85, .3, 5000, cv2.dnn.DNN_BACKEND_OPENCV, cv2.dnn.DNN_TARGET_CPU)
    load_ms = (time.perf_counter() - started) * 1000
    connections = json.loads((OUT/'connections.json').read_text())['connections']
    paths = list((ROOT/'verification/r10-samples').glob('*.jpg'))
    paths += [ROOT/'verification/r8-model/two-faces.png',ROOT/'verification/r8-model/no-face.png']
    records = []
    for path in paths:
        started = time.perf_counter(); before = process.memory_info().rss
        peak = [before]; stop = threading.Event()
        def monitor():
            while not stop.wait(.002): peak[0] = max(peak[0], process.memory_info().rss)
        thread = threading.Thread(target=monitor,daemon=True); thread.start()
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
        with Image.open(path) as src:
            raw_size = src.size
            image = ImageOps.exif_transpose(src).convert('RGB')
        original_size = image.size
        image.thumbnail((1280,1280),Image.Resampling.LANCZOS)
        w,h = image.size
        decode_ms = (time.perf_counter()-started)*1000
        detected = []
        detect_start = time.perf_counter()
        if args.mode == 'crop':
            rows_all=[]
            for edge in (1280,640,320):
                size=(max(1,round(w*min(1,edge/max(w,h)))),max(1,round(h*min(1,edge/max(w,h)))))
                with image.resize(size,Image.Resampling.LANCZOS) as sample:
                    arr=np.ascontiguousarray(np.asarray(sample)[...,::-1])
                    detector.setInputSize(size); status,rows=detector.detect(arr)
                if rows is None: continue
                for row in rows:
                    rows_all.append([float(row[0])*w/size[0],float(row[1])*h/size[1],float(row[2])*w/size[0],float(row[3])*h/size[1],float(row[14])])
            for row in sorted(rows_all,key=lambda r:-r[4]):
                def iou(other):
                    ix=max(0,min(row[0]+row[2],other[0]+other[2])-max(row[0],other[0]))
                    iy=max(0,min(row[1]+row[3],other[1]+other[3])-max(row[1],other[1]))
                    return ix*iy/(row[2]*row[3]+other[2]*other[3]-ix*iy)
                if not any(iou(x)>.3 for x in detected): detected.append(row)
            crops=[]
            for x,y,bw,bh,score in detected[:20]:
                side=max(bw,bh)*1.6; cx=x+bw/2; cy=y+bh/2
                box=(max(0,math.floor(cx-side/2)),max(0,math.floor(cy-side/2)),min(w,math.ceil(cx+side/2)),min(h,math.ceil(cy+side/2)))
                crops.append(box)
        else: crops=[(0,0,w,h)]
        detector_ms=(time.perf_counter()-detect_start)*1000
        faces=[]; run_times=[]; crop_sizes=[]
        for box in crops:
            with image.crop(box) as crop:
                if args.mode=='crop': crop.thumbnail((args.crop_edge,args.crop_edge),Image.Resampling.LANCZOS)
                crop_sizes.append(crop.size)
                mp_image=mp.Image(image_format=mp.ImageFormat.SRGB,data=np.ascontiguousarray(crop))
                timings=[]
                for _ in range(args.repeats):
                    t=time.perf_counter(); result=landmarker.detect(mp_image); timings.append((time.perf_counter()-t)*1000)
                run_times.append(timings)
                for points in result.face_landmarks:
                    mesh=[[(box[0]+p.x*(box[2]-box[0]))/w,(box[1]+p.y*(box[3]-box[1]))/h] for p in points]
                    valid=len(mesh)==478 and all(math.isfinite(v) and 0<=v<=1 for p in mesh for v in p)
                    faces.append({'mesh':mesh,'points':len(points),'valid':valid})
        elapsed_ms=(time.perf_counter()-started)*1000
        stop.set(); thread.join(); peak[0]=max(peak[0],process.memory_info().rss)
        preview=image.copy(); draw=ImageDraw.Draw(preview)
        for face in faces:
            xy=[(x*w,y*h) for x,y in face['mesh']]
            for x,y in xy: draw.ellipse((x-1,y-1,x+1,y+1), fill='#38ffb3')
            for edges in connections.values():
                for a,b in edges: draw.line([xy[a],xy[b]],fill='#ffcc33',width=1)
        dest=OUT/f'{path.stem}-{args.mode}.png'; preview.save(dest); preview.close(); image.close()
        assert hashlib.sha256(path.read_bytes()).hexdigest()==digest
        record={'file':str(path.relative_to(ROOT)),'sourceSha256':digest,'storedSize':raw_size,'exifSize':original_size,'processingSize':[w,h],
            'candidateCount':len(detected),'faceCount':len(faces),'pointCounts':[f['points'] for f in faces], 'faces':faces,
            'cropSizes':crop_sizes,'decodeMs':decode_ms,'yunetMs':detector_ms,'landmarkerRunMs':run_times,
            'totalMsIncludingRepeatedInference':elapsed_ms,'rssBeforeBytes':before,'sampledPeakRssBytes':peak[0],
            'sampledRssIncreaseBytes':max(0,peak[0]-before),'processLifetimePeakWorkingSetBytes':getattr(process.memory_info(),'peak_wset',None),
            'preview':str(dest.relative_to(ROOT))}
        records.append(record)
        print(json.dumps({k:v for k,v in record.items() if k not in ('faces',)},ensure_ascii=True),flush=True)
    landmarker.close()
    report={'environment':{'python':sys.version,'platform':platform.platform(),'versions':{x:metadata.version(x) for x in ['mediapipe','numpy','opencv-python-headless','Pillow','matplotlib']},'pythonExecutable':sys.executable},
        'modelSha256':MODEL_SHA,'modelBytes':len(model),'mode':args.mode,'cropEdge':args.crop_edge,'repeats':args.repeats,
        'importMs':import_ms,'modelLoadMs':load_ms,'baselineRssBytes':baseline,'offlinePythonSocketGuard':True,
        'offlineLimit':'Python socket guard; not an OS firewall assertion for native libraries', 'samples':records}
    (OUT/f'probe-{args.mode}.json').write_text(json.dumps(report,indent=2),encoding='utf-8')

if __name__=='__main__': main()
