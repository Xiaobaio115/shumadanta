"""Known-HR photo crops and native-size CPU 2x quality evidence; does not assert aesthetic quality."""
from pathlib import Path
import sys,json,hashlib,time,threading
import numpy as np
import psutil
from PIL import Image,ImageDraw
APP=Path(__file__).resolve().parents[1];sys.path.insert(0,str(APP/'worker'))
from studio_worker.super_resolution import apply,MODEL_ID
from studio_worker.imaging import decode_image,SRGB_PROFILE
from studio_worker.config import Limits
OUT=APP/'verification/r28-quality';OUT.mkdir(exist_ok=True)
RUN=APP/'.run/r28-quality';RUN.mkdir(exist_ok=True)
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
config=dict(enabled=True,scale=2,modelId=MODEL_ID)
names=['closed-eyes-color.jpg','closed-eyes-event.jpg','group-four.jpg','profile-man.jpg','closed-eyes-hat.jpg']
manifest=json.loads((APP/'verification/r25-samples/manifest.json').read_text('utf-8'))
report={'status':'running','scope':'5 real photos: controlled downsample from a known high-resolution crop. Metrics are not aesthetic certification. No source image redistributed in runtime package.','modelId':MODEL_ID,'records':[],'runtimeFileHashes':{p.relative_to(APP).as_posix():sha(p) for p in sorted((APP/'worker/studio_worker').glob('*.py'))},'scriptSha256':sha(Path(__file__))}
def score(a,b):
 a,b=np.asarray(a,dtype=np.float64),np.asarray(b,dtype=np.float64)
 mse=np.mean((a-b)**2); y=np.array([.299,.587,.114]);ymse=np.mean(((a-b)@y)**2)
 return {'psnrRGB':float(10*np.log10(255**2/max(mse,1e-12))),'psnrY':float(10*np.log10(255**2/max(ymse,1e-12)))}
for name in names:
 s=next(s for s in manifest['samples'] if s['filename']==name);p=APP/s['localPath'];assert sha(p)==s['sha256']
 image=decode_image(p,Limits()).image.convert('RGB');w,h=image.size
 # Deterministic central HR crop, bounded to 640px to preserve inspectable pixels.
 edge=min(w,h,640)//2*2;x=(w-edge)//2;y=(h-edge)//2;hr=image.crop((x,y,x+edge,y+edge))
 low=hr.resize((edge//2,edge//2),Image.Resampling.BICUBIC);bic=low.resize(hr.size,Image.Resampling.BICUBIC);bil=low.resize(hr.size,Image.Resampling.BILINEAR)
 peak=[psutil.Process().memory_info().rss];stop=threading.Event()
 def monitor():
  while not stop.wait(.01):peak[0]=max(peak[0],psutil.Process().memory_info().rss)
 t=threading.Thread(target=monitor,daemon=True);t.start();start=time.monotonic()
 model=apply(low,config);elapsed=time.monotonic()-start;stop.set();t.join()
 file=RUN/(Path(name).stem+'-model.png');model.save(file,icc_profile=SRGB_PROFILE)
 # Native 160px patches side by side; labels lie outside image pixels.
 px=(edge-160)//2;py=(edge-160)//2;contact=Image.new('RGB',(640,190),'#222222');d=ImageDraw.Draw(contact)
 for i,(label,img) in enumerate([('HR reference',hr),('Bilinear',bil),('Bicubic',bic),('FSRCNN 2x',model)]):
  d.text((i*160+5,8),label,fill='white');contact.paste(img.crop((px,py,px+160,py+160)),(i*160,30))
 native=OUT/(Path(name).stem+'-native.png');contact.save(native)
 report['records'].append({'source':s,'crop':[x,y,edge,edge],'lowSize':list(low.size),'outputSize':list(model.size),'metrics':{'bilinear':score(bil,hr),'bicubic':score(bic,hr),'fsrcnn':score(model,hr)},'elapsedSeconds':elapsed,'processPeakRssBytes':peak[0],'output':str(file),'outputSha256':sha(file),'native':native.relative_to(APP).as_posix(),'nativeSha256':sha(native)})
 print(name,json.dumps(report['records'][-1]['metrics']))
report['status']='measured';report['visualReview']='pending';(OUT/'quality.json').write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n','utf-8')
