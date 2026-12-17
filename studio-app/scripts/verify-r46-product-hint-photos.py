"""Production hint solver on existing licensed and synthetic R46 fixtures.
Writes a new .run only. Real-photo sparse probes are descriptive, never quality truth.
"""
from pathlib import Path
from datetime import datetime, timezone
import hashlib,json,os,sys,time,uuid
sys.dont_write_bytecode=True
ROOT=Path(__file__).resolve().parents[1]
BASE=ROOT/'.run/r46-object-hints-20261205T150536Z-8f9f72ac'
RUN=ROOT/'.run'/('r46-product-hint-photos-'+str(uuid.uuid4()))
RUN.mkdir(); (RUN/'tmp').mkdir()
for key in ('TEMP','TMP','TMPDIR','MPLCONFIGDIR','XDG_CACHE_HOME'):os.environ[key]=str(RUN/'tmp')
import tempfile
tempfile.tempdir=str(RUN/'tmp')
sys.path.insert(0,str(ROOT/'worker'))
import cv2,numpy as np
from PIL import Image,ImageDraw
from studio_worker.object_refine import _refine_photo
from studio_worker.polygon import PolygonMask
from studio_worker.errors import WorkerError
cv2.setNumThreads(1);cv2.ocl.setUseOpenCL(False)
def sha(p):return hashlib.sha256(Path(p).read_bytes()).hexdigest()
def rel(p):return Path(p).relative_to(ROOT).as_posix()
def manifest():return {rel(p):sha(p) for p in sorted((ROOT/'worker/studio_worker').glob('*.py'))}
def write(): (RUN/'report.json').write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
protocol=json.loads((BASE/'protocol.json').read_text(encoding='utf-8'))
report={'status':'running','startedAt':datetime.now(timezone.utc).isoformat(),'sourceProtocol':rel(BASE/'protocol.json'),'sourceProtocolSha256':sha(BASE/'protocol.json'),
        'workerSources':manifest(),'realPhotoQualityPassed':None,'limits':['Real photos have no pixel/alpha ground truth. Sparse regions are descriptive only.','Existing licensed fixtures; no new photography or independent human rating.','Dots sample prior experimental strokes; this evaluates the actual product API solver, not the experimental implementation.'],'cases':[]}
(RUN/'runner.py').write_bytes(Path(__file__).read_bytes());write();print(str(RUN/'report.json'),flush=True)
for scene in protocol['scenes']:
    src=BASE/scene['id']/'source.png'
    image=Image.open(src);w,h=image.size
    hints=[]
    for kind in ('foreground','background'):
        for segment in scene[kind]:
            # Evenly spaced explicit clicks; retain the user-labelled stroke's intent.
            for j in range(3):
                a,b=segment[0],segment[-1];t=j/2
                hints.append({'kind':kind,'x':a[0]*(1-t)+b[0]*t,'y':a[1]*(1-t)+b[1]*t,'radius':.0075})
    # Repeated coordinates remain a single logical dot.
    hints=list({json.dumps(h,sort_keys=True):h for h in hints}.values())
    assert 0<len(hints)<=32
    record={'id':scene['id'],'kind':scene['kind'],'source':rel(src),'sourceSha256':sha(src),'hints':hints,'variants':[]}
    panels=[];folder=RUN/scene['id'];folder.mkdir()
    for name,options in [('v2',{}),('v3',{'hints':hints})]:
        cv2.setRNGSeed(0);tick=time.perf_counter();v={'name':name}
        try:
            outer,area,holes=_refine_photo(image,scene['points'],preserve_holes=True,**options)
            poly=PolygonMask({'points':outer,'holes':holes,'inverted':False,'feather':0},w,h)
            mask=np.concatenate([poly.weights(w,h,y,min(y+128,h)) for y in range(0,h,128)])>=.5
            v.update(status='returned',areaRatio=area,outerPoints=len(outer),holeCount=len(holes),points=outer,holes=holes)
            v['sparseRegions']={key:float(mask[t:b,l:r].mean()) for key,(l,t,r,b) in scene['regions'].items()}
            truthfile=BASE/scene['id']/'truth.png'
            if truthfile.exists():
                truth=np.asarray(Image.open(truthfile))>127
                v['syntheticIoU']=float(np.count_nonzero(mask&truth)/max(1,np.count_nonzero(mask|truth)))
            Image.fromarray(mask.astype(np.uint8)*255).save(folder/(name+'-mask.png'))
            rgb=np.asarray(image.convert('RGB')).copy();rgb[mask]=np.round(rgb[mask]*.6+np.array([245,150,65])*.4).astype(np.uint8)
            panel=Image.fromarray(rgb)
        except WorkerError as e:
            v.update(status='rejected',error=str(e));panel=image.convert('RGB')
        v['elapsedMsIncludingRasterAndEvidence']=round((time.perf_counter()-tick)*1000,2)
        draw=ImageDraw.Draw(panel)
        if name=='v3':
            for hint in hints:
                x,y=hint['x']*w,hint['y']*h;r=hint['radius']*min(w,h)
                color='#55f5cb' if hint['kind']=='foreground' else '#ff7070'
                draw.ellipse((x-r,y-r,x+r,y+r),outline=color,width=1)
        title=Image.new('RGB',(w,28),'#202020');ImageDraw.Draw(title).text((7,7),name+' '+v['status']+' '+v.get('error',''),fill='white')
        combined=Image.new('RGB',(w,h+28));combined.paste(title,(0,0));combined.paste(panel,(0,28));panels.append(combined)
        record['variants'].append(v)
    comparison=Image.new('RGB',(w*2,h+28));comparison.paste(panels[0],(0,0));comparison.paste(panels[1],(w,0));comparison.save(folder/'comparison.png')
    record['comparison']={'file':rel(folder/'comparison.png'),'sha256':sha(folder/'comparison.png')}
    report['cases'].append(record);write();print(scene['id']+': '+','.join(v['name']+'='+v['status'] for v in record['variants']),flush=True)
report['workerSourcesUnchanged']=manifest()==report['workerSources'];report['status']='completed' if report['workerSourcesUnchanged'] else 'failed';report['finishedAt']=datetime.now(timezone.utc).isoformat();write()
raise SystemExit(0 if report['status']=='completed' else 1)
