"""Real source decode preflight. Full camera RAW; no embedded preview substitution."""
from pathlib import Path
import os,sys,json,time,hashlib,traceback
os.environ['OMP_NUM_THREADS']='4';os.environ['OPENBLAS_NUM_THREADS']='1'
ROOT=Path(__file__).resolve().parent.parent
sys.path.insert(0,str(ROOT/'worker'))
import numpy as np
from PIL import Image,ImageOps,ImageDraw
import rawpy
from studio_worker.imaging import decode_image,render
from studio_worker.config import Limits
from studio_worker.recipe import DEFAULTS
from studio_worker.errors import WorkerError
import argparse
parser=argparse.ArgumentParser();parser.add_argument("--only",nargs="*");args=parser.parse_args()
out=ROOT/'verification/r23-preflight';out.mkdir(exist_ok=True)
results=[]
if args.only and (out/'report.json').exists():
 results=[s for s in json.loads((out/'report.json').read_text(encoding='utf-8'))['samples'] if Path(s['file']).name not in args.only]
for entry in json.loads((ROOT/'verification/r23-samples/manifest.json').read_text(encoding='utf-8'))['samples']:
 if entry['status']!='downloaded' or (args.only and entry['filename'] not in args.only):continue
 source=ROOT/entry['localPath'];r={'id':entry['id'],'file':entry['localPath'],'sourceSha256':hashlib.sha256(source.read_bytes()).hexdigest()}
 try:
  try:
   with Image.open(source) as image:
    exif=image.getexif();r['exif']={str(tag):str(exif.get(tag,'')) for tag in [271,272,274,305]};r['storedSize']=list(image.size)
  except (OSError,ValueError):pass
  if source.suffix.lower()!='.jpg':
   with rawpy.RawPy() as raw:
    raw.open_file(str(source));r['sensor']={'width':raw.sizes.raw_width,'height':raw.sizes.raw_height,'widthActive':raw.sizes.width,'heightActive':raw.sizes.height,'flip':raw.sizes.flip,'cameraWb':list(raw.camera_whitebalance)}
  if 'sensor' in r:
   try:
    Limits(max_pixels=24_000_000).check_dimensions(r['sensor']['width'],r['sensor']['height'],raw=True)
    r['legacy24MHeaderBudget']='accepted'
   except WorkerError as error:r['legacy24MHeaderBudget']=error.code
  started=time.monotonic()
  try:
   decoded=decode_image(source,Limits());r['defaultBudget']='accepted'
  except WorkerError as error:
   r['defaultBudget']=error.code
   if error.code != 'IMAGE_TOO_LARGE': raise
   r['diagnosticPixelOverride']=50_000_000
   decoded=decode_image(source,Limits(max_pixels=50_000_000))
  r.update(metadata=decoded.metadata,rawLinear=decoded.raw_linear,decodeSeconds=round(time.monotonic()-started,3),dtype=str(decoded.image.dtype) if decoded.raw_linear else decoded.image.mode)
  image=render(decoded,DEFAULTS)
  image.thumbnail((1200,1200),Image.Resampling.LANCZOS)
  dest=out/(source.stem+'.jpg');image.save(dest,quality=94)
  r.update(status='decoded',preview=dest.relative_to(ROOT).as_posix())
  del decoded,image
 except Exception as error:r.update(status='failed',error=str(error),trace=traceback.format_exc())
 assert r['sourceSha256']==hashlib.sha256(source.read_bytes()).hexdigest()
 results.append(r);(out/'report.json').write_text(json.dumps({'rawpy':rawpy.__version__,'libraw':rawpy.libraw_version,'samples':results},ensure_ascii=False,indent=2),encoding='utf-8');print(json.dumps(r,ensure_ascii=False),flush=True)
sheet=Image.new('RGB',(400*len(results),470),'#222222');draw=ImageDraw.Draw(sheet)
for i,r in enumerate(results):
 draw.text((i*400+8,8),Path(r['file']).name,fill='white')
 draw.text((i*400+8,26),str(r.get('metadata',{}).get('width','?'))+' x '+str(r.get('metadata',{}).get('height','?')),fill='white')
 if 'preview' in r:
  with Image.open(ROOT/r['preview']) as im:
   im.thumbnail((390,410));sheet.paste(im,(i*400+(400-im.width)//2,55))
sheet.save(out/'contact.jpg')
