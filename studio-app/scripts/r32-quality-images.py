"""Create comparison artifacts from the actual isolated R32 web exports."""
from pathlib import Path
import json,hashlib
import numpy as np
from PIL import Image,ImageDraw
ROOT=Path(__file__).resolve().parents[1]
report=json.loads((ROOT/'verification/r32-color-e2e.json').read_text('utf-8'))
assert report['status']=='passed'
r=report['records'][0]
a=Image.open(ROOT/r['baseline']).convert('RGB');b=Image.open(ROOT/r['output']).convert('RGB')
assert a.size==b.size
out=ROOT/'verification/r32-quality';out.mkdir(exist_ok=True)
def pair(name,first,second,native=False):
 if not native:
  first=first.copy();second=second.copy();first.thumbnail((620,720));second.thumbnail((620,720))
 w,h=first.size;canvas=Image.new('RGB',(w*2+24,h+36),'#222325');canvas.paste(first,(0,36));canvas.paste(second,(w+24,36));d=ImageDraw.Draw(canvas);d.text((8,10),'ORIGINAL',fill='white');d.text((w+32,10),'R32 COLOR',fill='white');canvas.save(out/name)
pair('portrait-overview.jpg',a,b)
# Center crop is written at native resolution; coordinates recorded, not a scaled view.
w,h=a.size;cx,cy=int(w*.5),int(h*.4);box=(max(0,cx-310),max(0,cy-260),min(w,cx+310),min(h,cy+260))
pair('portrait-native.png',a.crop(box),b.crop(box),True)
x=np.asarray(a).astype(np.int16);y=np.asarray(b).astype(np.int16);delta=np.abs(x-y)
assert np.any(delta)
record={'status':'awaiting-visual-review','baseline':r['baseline'],'output':r['output'],'nativeCropBox':list(box),'dimensions':list(a.size),'changedPixels':int(np.any(delta,axis=2).sum()),'meanAbsoluteChannelDelta':float(delta.mean()),'images':[{'path':p.relative_to(ROOT).as_posix(),'sha256':hashlib.sha256(p.read_bytes()).hexdigest()}for p in sorted(out.glob('*')) if p.suffix in ('.jpg','.png')]}
(out/'metrics.json').write_text(json.dumps(record,indent=2)+'\n','utf-8');print(json.dumps(record))
