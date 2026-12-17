"""R50 frozen-version and real-photo observations; no independent quality claim."""
from pathlib import Path
import sys,types,json,hashlib,ast,uuid,datetime
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'worker'))
sys.dont_write_bytecode=True
import cv2
import numpy as np
from PIL import Image,ImageDraw
from studio_worker import object_refine as current
from studio_worker.errors import WorkerError
from studio_worker.polygon import PolygonMask
cv2.setNumThreads(1)
RUN=ROOT/'.run'/('r50-real-object-'+str(uuid.uuid4()));RUN.mkdir()
(RUN/'runner.py').write_bytes(Path(__file__).read_bytes())
def sha(p):return hashlib.sha256(Path(p).read_bytes()).hexdigest()
def rel(p):return Path(p).relative_to(ROOT).as_posix()
oldpath=ROOT/'.run/r50-investigation/before/worker/studio_worker/object_refine.py'
old=types.ModuleType('studio_worker.r50_frozen');old.__package__='studio_worker'
exec(compile(oldpath.read_text('utf-8-sig'),str(oldpath),'exec'),old.__dict__)
source=ROOT/'assets/samples/coffee.png'
assert sha(oldpath)=='6199957544c38bfac0a88e8f86a807b5b8ff0a78da05957061a958b48bb6cc33'
assert sha(source)=='cc02f8ca188b167c775a7101b5d767d1e71792cf762c33d6fa15a4599b5a8de7'
module=ast.parse((ROOT/'scripts/verify-r45-real-object-selection.py').read_text('utf-8'))
cases=next(ast.literal_eval(n.value) for n in module.body if isinstance(n,ast.Assign) and any(isinstance(t,ast.Name) and t.id=='CASES' for t in n.targets))
def hints(case,dense):
 fg=[(275,26),(300,26),(260,140),(280,148),(285,227),(285,257),(214,258),(213,282)]
 bg=[(267,302),(282,303),(189,292),(191,302),(330,264),(334,270)]
 if case=='place-setting':fg += [(130,230),(140,250),(345,275),(355,290)];bg=[]
 if case=='handle-detail':fg=[(214,258),(213,282),(237,235),(247,242)];bg=[(187,276),(188,292),(258,293),(258,302)]
 marks=[]
 for kind,coords in [('foreground',fg),('background',bg)]:
  positions=[(a[0]*(1-t)+b[0]*t,a[1]*(1-t)+b[1]*t) for a,b in zip(coords[::2],coords[1::2]) for t in np.linspace(0,1,3)] if dense else coords
  marks.extend(dict(x=x/599,y=y/399,kind=kind,radius=.0075 if dense else .004) for x,y in positions)
 return marks
records=[];legacy=[];panels=[]
with Image.open(source) as original:
 image=original.convert('RGB')
 for case in cases:
  points=[[x/case['divisor'][0],y/case['divisor'][1]] for x,y in case['roughPixels']]
  for version in ['v1','v2','v3-sparse','v3-dense','v4-sparse','v4-dense']:
   opts={} if version=='v1' else {'preserve_holes':True}
   if version.startswith(('v3','v4')):opts['hints']=hints(case['id'],version.endswith('dense'))
   if version.startswith('v4'):opts['preserve_connections']=True
   row={'case':case['id'],'version':version,'points':points,'options':opts}
   for label,solver in ([('frozen',old),('current',current)] if not version.startswith('v4') else [('current',current)]):
    cv2.setRNGSeed(0)
    try:
     result=solver._refine_photo(image,points,**opts)
     row[label]={'status':'accepted','result':result}
    except WorkerError as e:row[label]={'status':e.code}
   if 'frozen' in row:
    equal=row['frozen']==row['current'];assert equal,(case['id'],version)
    legacy.append({'case':case['id'],'version':version,'identical':equal,'status':row['current']['status']})
   result=row['current'];panel=image.copy();draw=ImageDraw.Draw(panel)
   draw.line([(x*599,y*399) for x,y in points]+[(points[0][0]*599,points[0][1]*399)],fill=(255,180,50),width=2)
   if result['status']=='accepted':
    geometry=result['result'];mask=PolygonMask(dict(points=geometry[0],holes=geometry[2] if len(geometry)>2 else [],inverted=False,feather=0),600,400).weights(600,400,0,400)>=.5
    dest=RUN/(case['id']+'-'+version+'-mask.png');Image.fromarray(mask.astype(np.uint8)*255).save(dest)
    pixels=np.asarray(panel).copy();pixels[mask]=(pixels[mask]*.6+np.array([40,200,255])*.4).astype(np.uint8);panel=Image.fromarray(pixels);draw=ImageDraw.Draw(panel)
    row['mask']={'file':rel(dest),'sha256':sha(dest),'selectedPixels':int(mask.sum())}
   for hint in opts.get('hints',[]):
    x,y,r=hint['x']*599,hint['y']*399,hint['radius']*400
    draw.ellipse((x-r,y-r,x+r,y+r),outline=(0,255,80) if hint['kind']=='foreground' else (255,60,80),width=1)
   tile=Image.new('RGB',(600,430),(30,30,30));tile.paste(panel,(0,30));ImageDraw.Draw(tile).text((8,8),case['id']+' / '+version+' / '+result['status'],fill='white')
   out=RUN/(case['id']+'-'+version+'-overlay.png');tile.save(out);row['overlay']={'file':rel(out),'sha256':sha(out)}
   if version.startswith(('v3-dense','v4-dense')):panels.append(tile)
   records.append(row)
 image.close()
contact=Image.new('RGB',(1200,1290),(30,30,30))
for i,panel in enumerate(panels):contact.paste(panel,((i%2)*600,(i//2)*430))
contact.save(RUN/'comparison.png')
report={'status':'observations-recorded','startedAt':datetime.datetime.now(datetime.timezone.utc).isoformat(),'source':{'file':rel(source),'sha256':sha(source)},'frozenSource':{'file':rel(oldpath),'sha256':sha(oldpath)},'currentSource':{'file':'worker/studio_worker/object_refine.py','sha256':sha(ROOT/'worker/studio_worker/object_refine.py')},'legacyComparisons':legacy,'cases':records,'comparison':rel(RUN/'comparison.png'),'limits':['Single existing photograph, two preexisting explicit marker protocols; not an independent quality dataset','Errors preserved; accepted output is not a quality pass','No dense alpha ground truth; manual visual review must be separately recorded']}
(RUN/'report.json').write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n','utf-8')
print(json.dumps({'report':rel(RUN/'report.json'),'legacyExactMatches':len(legacy),'v4':[dict(case=r['case'],version=r['version'],status=r['current']['status']) for r in records if r['version'].startswith('v4')]},ensure_ascii=False))
