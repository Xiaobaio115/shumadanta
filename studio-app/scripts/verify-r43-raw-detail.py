"""Offline, isolated high-ISO RAW and controlled JPEG evidence. Never a quality pass by metric alone."""
from pathlib import Path
import copy, gc, hashlib, importlib.metadata, io, json, os, shutil, socket, subprocess, sys, threading, time, uuid
from datetime import datetime, timezone
ROOT=Path(__file__).resolve().parents[1]
for key,value in {'OMP_NUM_THREADS':'2','OPENBLAS_NUM_THREADS':'1','MKL_NUM_THREADS':'1','NUMEXPR_NUM_THREADS':'1','PYTHONDONTWRITEBYTECODE':'1'}.items():os.environ[key]=value

def sha(p):
    with Path(p).open('rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()
def rel(p):return Path(p).relative_to(ROOT).as_posix()
def write(p,v):Path(p).write_text(json.dumps(v,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
def now():return datetime.now(timezone.utc).isoformat()
def tree(p):return {rel(q):sha(q) for q in sorted(p.rglob('*')) if q.is_file() and q.suffix!='.pyc'}
def no_network(*a,**kw):raise RuntimeError('Network disabled during quality computation')

if sys.argv[1]=='--task':
    spec=json.loads(Path(sys.argv[2]).read_text('utf8'));sys.path.insert(0,spec['source'])
    socket.create_connection=socket.socket.connect=socket.socket.connect_ex=no_network
    from studio_worker.rendering import execute_task
    from studio_worker.config import Limits
    import psutil
    peak=[0];done=threading.Event();start=time.monotonic()
    def monitor():
        while not done.wait(.05):
            peak[0]=max(peak[0],psutil.Process().memory_info().rss)
            if peak[0]>2*1024**3 or time.monotonic()-start>300:os._exit(3)
    threading.Thread(target=monitor,daemon=True).start()
    result=execute_task(spec['task'],Path(spec['data']),Limits())
    result['measurement']={'seconds':time.monotonic()-start,'peakRssBytes':peak[0],'rssSamplingSeconds':.05}
    write(spec['result'],result);done.set();raise SystemExit(0)

from PIL import Image, ImageDraw, ImageOps, ExifTags
import numpy as np


def task(run,sample,source,label):
    from studio_worker.recipe import DEFAULTS
    job,attempt=str(uuid.uuid4()),str(uuid.uuid4());recipe=copy.deepcopy(DEFAULTS)
    recipe['source']={'photoId':sample['photoId'],'originalSha256':sample['sha256'],'orientation':sample['orientation']}
    request={'job':{'id':job,'type':'EXPORT','photoId':sample['photoId'],'revisionId':str(uuid.uuid4()),'request':{'recipe':recipe,'options':{'format':'PNG','quality':95}}},
             'input':{'storageKey':sample['storageKey'],'size':sample['bytes'],'sha256':sample['sha256']},'outputPrefix':f'tmp/{job}/{attempt}/','attemptId':attempt,'leaseToken':str(uuid.uuid4())}
    request_file=run/(label+'-task.json');result_file=run/(label+'-result.json')
    write(request_file,{'task':request,'source':str(source),'data':str(run/'data'),'result':str(result_file)})
    completed=subprocess.run([sys.executable,'-B','-X','utf8',str(Path(__file__).resolve()),'--task',str(request_file)],env={**os.environ,'TEMP':str(run),'TMP':str(run),'TMPDIR':str(run)},capture_output=True,text=True,encoding='utf8',timeout=320,creationflags=subprocess.CREATE_NO_WINDOW if os.name=='nt' else 0)
    (run/(label+'.log')).write_text(completed.stdout+'\n'+completed.stderr,encoding='utf8')
    if completed.returncode:raise RuntimeError(label+': '+completed.stderr[-1500:])
    result=json.loads(result_file.read_text('utf8'));output=run/'data'/result['outputs'][0]['tempKey'];assert sha(output)==result['outputs'][0]['sha256']
    return output,result

def inspect(p):
    with Image.open(p) as image:
        image.load();return {'path':rel(p),'sha256':sha(p),'pixelsSha256':hashlib.sha256(image.tobytes()).hexdigest(),'size':list(image.size),'mode':image.mode,'iccPresent':bool(image.info.get('icc_profile')),'exifOrientation':image.getexif().get(274,1)}

def sheet(path,images,labels):
    w,h=images[0].size;out=Image.new('RGB',(len(images)*w+12*(len(images)-1),h+32),'#202225');draw=ImageDraw.Draw(out)
    for i,(image,label) in enumerate(zip(images,labels)):
        out.paste(image,(i*(w+12),32));draw.text((i*(w+12)+5,9),label,fill='white')
    out.save(path);out.close()

if sys.argv[1]=='--prepare':
    source_manifest=Path(sys.argv[2]).resolve();m=json.loads(source_manifest.read_text('utf8'));assert m['status']=='downloaded'
    run=ROOT/'.run'/('r43-raw-detail-'+str(uuid.uuid4()));run.mkdir();(run/'data/originals').mkdir(parents=True)
    shutil.copyfile(__file__,run/'runner.py');shutil.copyfile(source_manifest,run/'sources.frozen.json')
    source=run/'source';(source/'studio_worker').mkdir(parents=True)
    for p in (ROOT/'worker/studio_worker').glob('*.py'):shutil.copyfile(p,source/'studio_worker'/p.name)
    sys.path.insert(0,str(source))
    import rawpy
    report={'status':'preparing','startedAt':now(),'scope':'Two genuine high-ISO RAWs and controlled double JPEG compression; no clean noise/semantic ground truth or stage closure','runDir':rel(run),'workerSources':{rel(p):sha(p) for p in (ROOT/'worker/studio_worker').glob('*.py')},'protectedBefore':{name:tree(ROOT/name) for name in ['data','backend/target','frontend/dist']},'sourceManifest':{'path':rel(source_manifest),'sha256':sha(source_manifest)},'versions':{k:importlib.metadata.version(k) for k in ['rawpy','numpy','Pillow']},'samples':[],'params':{'denoise':.35,'clarity':.30,'recompression':{'firstQuality':12,'secondQuality':30,'subsampling':2,'secondGridOffset':3}},'limits':{'memoryBytes':2*1024**3,'workerTaskSeconds':300,'networkDuringCompute':False}}
    write(run/'report.json',report);print(run,flush=True)
    try:
        for entry in m['samples']:
            assert entry['status']=='downloaded' and entry['license'].startswith('CC0')
            original=ROOT/entry['localPath'];assert sha(original)==entry['sha256'];assert original.suffix.lower() in ('.nef','.cr2')
            row=copy.deepcopy(entry);row['photoId']=str(uuid.uuid4());row['storageKey']='originals/'+original.name;shutil.copyfile(original,run/'data'/row['storageKey'])
            with original.open('rb') as f:
                exif=Image.Exif();exif.load_from_fp(f);tags={**dict(exif),**exif.get_ifd(34665)}
                row['exif']={ExifTags.TAGS.get(k,str(k)):str(v) for k,v in tags.items() if k in [271,272,34855,33434,33437,305,274]};row['orientation']=int(tags.get(274,1))
            with rawpy.RawPy() as raw:
                raw.open_file(str(original));row['sensor']=raw.sizes._asdict()
            assert int(row['exif']['ISOSpeedRatings'])>=1600
            output,result=task(run,row,source,entry['id']+'-neutral');row['neutral']=inspect(output);row['neutral']['measurement']=result['measurement'];assert row['neutral']['iccPresent']
            with Image.open(output) as image:
                image.thumbnail((1100,760),Image.Resampling.LANCZOS);image.save(run/(entry['id']+'-overview.png'))
            if entry['id']=='nikon-lights':
                old=run/'before-source';shutil.copytree(source,old)
                for name in ['config.py','imaging.py']:shutil.copyfile(ROOT/'.run/r43-raw-margin-before-f74eb2b1-f8dd-4bcd-90f3-b46f08085879'/name,old/'studio_worker'/name)
                previous,previous_result=task(run,row,old,entry['id']+'-before');row['before']=inspect(previous)
                assert row['before']['pixelsSha256']==row['neutral']['pixelsSha256'];row['supportedCameraPixelsUnchanged']=True
            report['samples'].append(row);write(run/'report.json',report);print(entry['id'],row['neutral']['size'],result['measurement'],flush=True)
        report['status']='prepared-awaiting-crop-selection'
    except Exception as e:report['status']='failed';report['error']=repr(e);raise
    finally:write(run/'report.json',report)
    raise SystemExit(0)

assert sys.argv[1]=='--evaluate'
run=Path(sys.argv[2]).resolve();assert run.parent==ROOT/'.run' and run.name.startswith('r43-raw-detail-')
report=json.loads((run/'report.json').read_text('utf8'));assert report['status']=='prepared-awaiting-crop-selection'
crops_file=run/'crops.frozen.json';crops=json.loads(crops_file.read_text('utf8'));report['frozenCrops']={'path':rel(crops_file),'sha256':sha(crops_file)}
assert all(sha(ROOT/p)==h for p,h in report['workerSources'].items())
sys.path.insert(0,str(run/'source'))
from studio_worker.creative import apply_detail
socket.create_connection=socket.socket.connect=socket.socket.connect_ex=no_network
report['status']='computing';write(run/'report.json',report)
try:
    for row in report['samples']:
        image=Image.open(ROOT/row['neutral']['path']).convert('RGB');assert sha(ROOT/row['neutral']['path'])==row['neutral']['sha256']
        crop_defs=crops[row['id']];originals={name:image.crop(box) for name,box in crop_defs.items()}
        variants={};row['detail']=[]
        for name,params in [('denoise',{'denoise':.35}),('clarity',{'clarity':.30})]:
            start=time.monotonic();result=apply_detail(image,params);variants[name]={k:result.crop(box) for k,box in crop_defs.items()};result.close()
            row['detail'].append({'name':name,'params':params,'fullFrame':True,'seconds':time.monotonic()-start});print(row['id'],name,flush=True)
        for name in crop_defs:
            sheet(run/(row['id']+'-'+name+'-detail.png'),[originals[name],variants['denoise'][name],variants['clarity'][name]],['neutral / native','denoise .35 / native','clarity .30 / native'])
        first=io.BytesIO();image.save(first,'JPEG',quality=12,subsampling=2);first.seek(0)
        with Image.open(first) as first_image:
            expanded=ImageOps.expand(first_image,border=3,fill='black');second=io.BytesIO();expanded.save(second,'JPEG',quality=30,subsampling=2);expanded.close()
        second.seek(0)
        with Image.open(second) as recompressed:compressed=recompressed.crop((3,3,3+image.width,3+image.height)).convert('RGB')
        compressed.save(run/(row['id']+'-recompressed.png'));start=time.monotonic();denoised=apply_detail(compressed,{'denoise':.35})
        row['compression']={'controlledDegradation':True,'wholeFrameProcessing':True,'cleanNoiseReference':False,'meaning':'Pixel error to decoded RAW reference, which itself contains sensor noise. Not a perceptual quality or real-world JPEG recovery score.','denoiseSeconds':time.monotonic()-start,'crops':[]}
        for name,box in crop_defs.items():
            degraded=compressed.crop(box);output=denoised.crop(box)
            sheet(run/(row['id']+'-'+name+'-compression.png'),[originals[name],degraded,output],['RAW reference / native','JPEG q12 + shifted q30','compressed + denoise .35'])
            a=np.asarray(originals[name],dtype=np.float32);b=np.asarray(degraded,dtype=np.float32);c=np.asarray(output,dtype=np.float32)
            row['compression']['crops'].append({'name':name,'box':box,'compressedMAE':float(np.abs(a-b).mean()),'denoisedMAE':float(np.abs(a-c).mean())});degraded.close();output.close()
        for group in [originals,*variants.values()]:
            for item in group.values():item.close()
        image.close();compressed.close();denoised.close();gc.collect();write(run/'report.json',report)
    report['protectedUnchanged']={name:tree(ROOT/name)==before for name,before in report['protectedBefore'].items()};assert all(report['protectedUnchanged'].values())
    report['workerSourcesUnchanged']=all(sha(ROOT/p)==h for p,h in report['workerSources'].items());assert report['workerSourcesUnchanged']
    report['artifacts']=[{'path':rel(p),'sha256':sha(p)} for p in sorted(run.glob('*.png'))]
    report['status']='computed-awaiting-visual-review'
except Exception as e:report['status']='failed';report['error']=repr(e);raise
finally:report['finishedAt']=now();write(run/'report.json',report)
print(json.dumps({'status':report['status'],'report':rel(run/'report.json')},ensure_ascii=False))
