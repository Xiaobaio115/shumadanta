"""Review real R33 exports at overview and native edge scales, no product imports."""
from pathlib import Path
import json,hashlib
from PIL import Image,ImageDraw
ROOT=Path(__file__).resolve().parents[1]
r=json.loads((ROOT/'verification/r33-background-e2e.json').read_text('utf-8'));assert r['status']=='passed'
a=Image.open(ROOT/r['records'][0]['output']).convert('RGBA');b=Image.open(ROOT/r['records'][1]['output']).convert('RGBA');assert a.size==b.size
out=ROOT/'verification/r33-quality';out.mkdir(exist_ok=True)
def flatten(image):
 bg=Image.new('RGBA',image.size,'#dedede');bg.alpha_composite(image);return bg.convert('RGB')
def pair(name,first,second,native=False):
 first=flatten(first);second=flatten(second)
 if not native:first.thumbnail((620,720));second.thumbnail((620,720))
 w,h=first.size;c=Image.new('RGB',(w*2+24,h+36),'#222325');c.paste(first,(0,36));c.paste(second,(w+24,36));d=ImageDraw.Draw(c);d.text((8,10),'JPEG BACKGROUND',fill='white');d.text((w+32,10),'TRANSPARENT PNG / GRAY',fill='white');c.save(out/name)
pair('portrait-overview.jpg',a,b)
w,h=a.size;cx,cy=int(w*.47),int(h*.44);box=(cx-260,cy-260,cx+260,cy+260)
pair('hair-native.png',a.crop(box),b.crop(box),True)
cx,cy=int(w*.55),int(h*.76);leg=(cx-260,cy-260,cx+260,cy+260)
pair('body-native.png',a.crop(leg),b.crop(leg),True)
record={'status':'awaiting-visual-review','outputs':[v['output'] for v in r['records']],'dimensions':list(a.size),'nativeCropBoxes':{'hair':list(box),'body':list(leg)},'images':[{'path':p.relative_to(ROOT).as_posix(),'sha256':hashlib.sha256(p.read_bytes()).hexdigest()}for p in sorted(out.glob('*')) if p.suffix in ('.jpg','.png')]}
(out/'metrics.json').write_text(json.dumps(record,indent=2)+'\n','utf-8');print(json.dumps(record))
