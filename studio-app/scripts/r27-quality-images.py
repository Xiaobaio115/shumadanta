"""Independent multi-face pixel oracle; exact full-resolution PNG comparison."""
from pathlib import Path
import sys,json,math,hashlib
import numpy as np
from PIL import Image,ImageDraw
ROOT=Path(__file__).resolve().parents[1]
def digest(p):return hashlib.sha256(Path(p).read_bytes()).hexdigest()
def inspect(record,out_dir):
 r=json.loads(Path(record).read_text('utf-8'));out_dir=Path(out_dir);assert digest(ROOT/r['sample']['localPath'])==r['sample']['sha256']
 layers=r['recipe']['localAdjustments'];assert layers
 for l in layers:assert l['kind']=='LOCAL_RETOUCH' and l['params']['amount'] in (.26,.42,.58) and l['params'].get('sharedProtection')=={'version':1,'enabled':True} and l['params']['skinRange']['enabled'] and l['mask']['kind']=='PROTECTED_RADIAL' and l['mask']['protection']==1 and not l['mask']['inverted']
 with Image.open(r['reference']) as a,Image.open(r['output']) as b:
  assert a.format==b.format=='PNG' and a.size==b.size
  ca,cb=a.info.get('icc_profile'),b.info.get('icc_profile');assert ca and cb and ca[:24]+ca[36:]==cb[:24]+cb[36:]
  w,h=a.size;x=(np.arange(w,dtype=np.float64)[None,:]+.5)/w
  stats={'size':[w,h],'outsidePixels':0,'outsideMaxChange':0,'insideChangedPixels':0,'insideMaxChange':0,'layers':[],'nativeCrops':[]}
  for l in layers:stats['layers'].append({'id':l['id'],'changedPixels':0,'protectedCores':{f['id']:{'pixels':0,'maxChange':0} for f in l['mask']['features'] if f['enabled']}})
  for top in range(0,h,64):
   bottom=min(top+64,h);y=(np.arange(top,bottom,dtype=np.float64)[:,None]+.5)/h
   diff=np.abs(np.asarray(b.crop((0,top,w,bottom)).convert('RGB'),dtype=np.int16)-np.asarray(a.crop((0,top,w,bottom)).convert('RGB'),dtype=np.int16)).max(axis=2);union=np.zeros(diff.shape,dtype=bool)
   for index,l in enumerate(layers):
    m=l['mask'];dx,dy=m['x2']-m['x1'],m['y2']-m['y1'];u,v=(x-m['x1'])/dx,(y-m['y1'])/dy
    inside=np.hypot((u-.5)*2,(v-.5)*2)<=1.00001;union|=inside;stats['layers'][index]['changedPixels']+=int(np.count_nonzero(diff[inside]))
    for f in m['features']:
     if not f['enabled']:continue
     angle=math.radians(f['angle']);c,s=math.cos(angle),math.sin(angle);rx,ry=u-f['x'],v-f['y'];core=np.hypot((c*rx+s*ry)/f['rx'],(-s*rx+c*ry)/f['ry'])<.64;st=stats['layers'][index]['protectedCores'][f['id']];st['pixels']+=int(core.sum())
     if core.any():st['maxChange']=max(st['maxChange'],int(diff[core].max()))
   outside=~union;stats['outsidePixels']+=int(outside.sum())
   if outside.any():stats['outsideMaxChange']=max(stats['outsideMaxChange'],int(diff[outside].max()))
   stats['insideChangedPixels']+=int(np.count_nonzero(diff[union]))
   if union.any():stats['insideMaxChange']=max(stats['insideMaxChange'],int(diff[union].max()))
  assert stats['outsidePixels']>0 and stats['outsideMaxChange']==0,stats
  assert stats['insideChangedPixels']>0,stats
  assert all(s['pixels']>0 and s['maxChange']==0 for l in stats['layers'] for s in l['protectedCores'].values()),stats
  for index,l in enumerate(layers):
   sample=l['params']['skinRange'];cx,cy=round(sample['sampleX']*w),round(sample['sampleY']*h);left=max(0,min(w-384,cx-192));top=max(0,min(h-384,cy-192));box=(left,top,min(w,left+384),min(h,top+384));nw,nh=box[2]-left,box[3]-top
   sheet=Image.new('RGB',(nw*2,nh+30),'#202020');d=ImageDraw.Draw(sheet)
   for j,image in enumerate((a,b)):sheet.paste(image.crop(box).convert('RGB'),(j*nw,30));d.text((j*nw+8,8),'100% '+('original' if j==0 else 'beauty'),fill='white')
   file=out_dir/(r['id']+'-face-'+str(index+1)+'-native.png');sheet.save(file);stats['nativeCrops'].append({'path':file.relative_to(ROOT).as_posix(),'box':list(box),'sha256':digest(file)})
  overview=Image.new('RGB',(1200,850),'#202020')
  for j,image in enumerate((a,b)):
   t=image.convert('RGB');t.thumbnail((590,810));overview.paste(t,(j*600+(600-t.width)//2,35))
  overview.save(out_dir/(r['id']+'-overview.jpg'),quality=95)
 stats.update(status='passed',sourceUnchanged=True,outputSha256=digest(r['output']),referenceSha256=digest(r['reference']))
 (out_dir/(r['id']+'-metrics.json')).write_text(json.dumps(stats,indent=2)+'\n',encoding='utf-8');print(json.dumps(stats))
if __name__=='__main__':inspect(*sys.argv[1:])
