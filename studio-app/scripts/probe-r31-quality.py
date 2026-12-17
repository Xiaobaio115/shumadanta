"""Serial real-image CPU landmark validation. No application, network, or user data."""
from pathlib import Path
import os,sys,json,hashlib,shutil,uuid,time,socket
ROOT=Path(__file__).resolve().parents[1]
OUT=ROOT/'verification/r31-quality';OUT.mkdir(exist_ok=True)
os.environ.update(OMP_NUM_THREADS='1',OPENBLAS_NUM_THREADS='1',MPLCONFIGDIR=str(OUT/'matplotlib-cache'))
sys.path.insert(0,str(ROOT/'worker'))
from PIL import Image,ImageDraw,ImageOps
from studio_worker.rendering import execute_task
from studio_worker.config import Limits

def hash_file(path):return hashlib.sha256(path.read_bytes()).hexdigest()
def blocked(*a,**k):raise RuntimeError('Network disabled during quality inference')
socket.create_connection=blocked;socket.socket.connect=blocked;socket.socket.connect_ex=blocked
run=ROOT/'.run'/('r31-quality-'+str(time.time_ns()));(run/'originals').mkdir(parents=True)
manifest=json.loads((ROOT/'verification/r25-samples/manifest.json').read_text(encoding='utf-8'))
report={'scope':'Eight independent public JPEG photos; source metadata and pixel dimensions verified. Offline CPU inference through production execute_task. Not population accuracy or RAW evidence.','samples':[],'inputs':{}}
for folder in ('worker/studio_worker','worker/models'):
 for p in (ROOT/folder).rglob('*'):
  if p.is_file() and (p.suffix=='.py' or folder.endswith('models')) and '__pycache__' not in p.parts:report['inputs'][p.relative_to(ROOT).as_posix()]=hash_file(p)
contact=Image.new('RGB',(1350,500*((len(manifest['samples'])+2)//3)),'#252525');draw=ImageDraw.Draw(contact)
for n,entry in enumerate(manifest['samples']):
 source=ROOT/entry['localPath'];assert hash_file(source)==entry['sha256'];dest=run/'originals'/source.name;shutil.copyfile(source,dest)
 job,attempt,photo=[str(uuid.uuid4()) for _ in range(3)]
 task={'job':{'id':job,'type':'ANALYZE','photoId':photo,'revisionId':None,'request':{'analysisVersion':'mediapipe-landmarks-v1'}},'input':{'storageKey':'originals/'+dest.name,'size':dest.stat().st_size,'sha256':entry['sha256'],'mime':'image/jpeg','displayName':dest.name},'outputPrefix':f'tmp/{job}/{attempt}/','attemptId':attempt,'leaseToken':str(uuid.uuid4())}
 start=time.monotonic();result=execute_task(task,run,Limits());detection=result['metrics']['faceDetection']
 with Image.open(source) as raw:
  image=ImageOps.exif_transpose(raw).convert('RGB');assert image.size==(detection['width'],detection['height'])
  image.thumbnail((440,450));d=ImageDraw.Draw(image)
  for face in detection['faces']:
   x,y,w,h=[face[k] for k in ('x','y','width','height')];d.rectangle((x*image.width,y*image.height,(x+w)*image.width,(y+h)*image.height),outline='#38ff75',width=2);d.text((x*image.width,y*image.height),face['id'],fill='#38ff75')
  image.save(OUT/(source.stem+'-faces.jpg'),quality=95);col,row=n%3,n//3;contact.paste(image,(col*450+(450-image.width)//2,row*500+40));draw.text((col*450+6,row*500+8),source.name+' | faces='+str(len(detection['faces']))+' skipped='+str(detection['skippedFaces']),fill='white')
 assert hash_file(source)==hash_file(dest)==entry['sha256']
 record={'file':entry['filename'],'sourceSha256':entry['sha256'],'seconds':round(time.monotonic()-start,3),'metrics':result['metrics'],'sourceUnchanged':True}
 report['samples'].append(record);(OUT/'landmarks.json').write_text(json.dumps(report,indent=2,ensure_ascii=False)+'\n',encoding='utf-8');print(json.dumps({k:v for k,v in record.items() if k!='metrics'}|{'faces':len(detection['faces']),'skipped':detection['skippedFaces']},ensure_ascii=False),flush=True)
contact.save(OUT/'contact.jpg')
