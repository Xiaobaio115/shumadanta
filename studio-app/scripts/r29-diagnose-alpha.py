"""Independent affine/raster oracle. Reuses only decode and model inference,
never production transform, mask weights, brush rasterizer or renderer.
The oracle inverts a homogeneous pixel transform and independently samples
model alpha and measures distance to transformed repair paths.
"""
from pathlib import Path
import sys,json,hashlib,math
import numpy as np
from PIL import Image,ImageDraw
APP=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(APP/'worker'))
from studio_worker.imaging import decode_image
from studio_worker.config import Limits
from studio_worker import segment
source,recipe_path,result_path,baseline,prefix=sys.argv[1:]
recipe=json.loads(Path(recipe_path).read_text(encoding='utf-8'))
mask=next(l['mask'] for l in recipe['localAdjustments'] if l['id']==recipe['background']['foregroundMaskId'])
assert mask['version']==4 and recipe['background']['mode']=='TRANSPARENT'
decoded=decode_image(Path(source),Limits())
try:
 table=segment.alpha_table(hashlib.sha256(Path(source).read_bytes()).hexdigest(),decoded.image,mask['classes'],mask['feather'])
 with Image.open(result_path) as image:
  assert image.mode=='RGBA' and image.info.get('icc_profile'); out=np.array(image); size=image.size
 assert decoded.image.size==size
 width,height=size; rows,cols=table.shape
 angle=math.radians(mask['rotation']);c,s=math.cos(angle),math.sin(angle);z=mask['scale']
 origin=np.array([[1,0,-width/2],[0,1,-height/2],[0,0,1]],dtype=float)
 rotate=np.array([[z*c,-z*s,0],[z*s,z*c,0],[0,0,1]],dtype=float)
 destination=np.array([[1,0,width*(.5+mask['offsetX'])],[0,1,height*(.5+mask['offsetY'])],[0,0,1]],dtype=float)
 transform=destination@rotate@origin; inverse=np.linalg.inv(transform)
 expected=np.zeros((height,width),np.uint8)
 paths=[]
 for stroke in mask['strokes']:
  points=np.array([[x*width,y*height,1] for x,y in stroke['points']],dtype=float)@transform.T
  paths.append((stroke,points[:,:2],stroke['radius']*z*min(size)))
 for top in range(0,height,128):
  bottom=min(height,top+128); xx,yy=np.meshgrid(np.arange(width)+.5,np.arange(top,bottom)+.5)
  positions=np.stack((xx,yy,np.ones_like(xx)),axis=-1)@inverse.T
  u=positions[:,:,0]/width*cols-.5;v=positions[:,:,1]/height*rows-.5
  valid=(u>=-.5)&(u<cols-.5)&(v>=-.5)&(v<rows-.5)
  ix=np.clip(np.floor(u),0,cols-1).astype(int);iy=np.clip(np.floor(v),0,rows-1).astype(int)
  fx=np.clip(u-ix,0,1);fy=np.clip(v-iy,0,1)
  weights=np.zeros_like(u)
  for dx,dy,factor in [(0,0,(1-fx)*(1-fy)),(1,0,fx*(1-fy)),(0,1,(1-fx)*fy),(1,1,fx*fy)]:
   weights+=table[np.minimum(iy+dy,rows-1),np.minimum(ix+dx,cols-1)]*factor/255
  weights=(weights*valid).astype(np.float32)
  for stroke,points,radius in paths:
   distance=np.full(xx.shape,np.inf)
   segments=list(zip(points[:-1],points[1:])) if len(points)>1 else [(points[0],points[0])]
   for a,b in segments:
    delta=b-a; length=float(delta@delta)
    t=np.clip(((xx-a[0])*delta[0]+(yy-a[1])*delta[1])/length,0,1) if length else np.zeros_like(xx)
    d=(xx-a[0]-t*delta[0])**2+(yy-a[1]-t*delta[1])**2
    distance=np.minimum(distance,d)
   coverage=(distance<=radius**2).astype(np.float32) if stroke['hardness']==1 else np.clip((1-np.sqrt(distance)/radius)/(1-stroke['hardness']),0,1).astype(np.float32)
   coverage*=stroke['opacity']
   if stroke['mode']=='ADD': weights+=(1-weights)*coverage
   else: weights*=1-coverage
  if mask['inverted']: weights=1-weights
  expected[top:bottom]=np.rint(weights*255).astype(np.uint8)
 diff=np.abs(expected.astype(int)-out[:,:,3].astype(int)); print(json.dumps({'mismatchCount':int(np.count_nonzero(diff>1)), 'bounds':[[int(x) for x in np.min(np.argwhere(diff>1),axis=0)],[int(x) for x in np.max(np.argwhere(diff>1),axis=0)]], 'first':np.argwhere(diff>1)[:20].tolist()})); Image.fromarray(np.uint8(np.clip(diff,0,255))).save(prefix+'-difference.png')
 if baseline:
  with Image.open(baseline) as image: np.testing.assert_array_equal(np.asarray(image)[:,:,:3],out[:,:,:3])
  rgb_unchanged=True
 else: rgb_unchanged=None
 assert 0<int(np.count_nonzero(out[:,:,3]))<width*height
 np.save(prefix+'-model-table.npy',table);Image.fromarray(expected).save(prefix+'-expected-alpha.png')
 # Native-size output remains in the isolated run; small review image is only a visual aid.
 def composite(image):
  rgba=image.convert('RGBA');w,h=rgba.size;y,x=np.indices((h,w));v=np.where((x//20+y//20)%2,205,235).astype(np.uint8);bg=Image.fromarray(np.dstack([v,v,v,np.full_like(v,255)]),'RGBA');bg.alpha_composite(rgba);return bg.convert('RGB')
 with Image.open(result_path) as image: result=composite(image);result.thumbnail((650,650))
 before=decoded.image.convert('RGB');before.thumbnail((650,650)); sheet=Image.new('RGB',(1300,710),(25,25,25));sheet.paste(before,((650-before.width)//2,45));sheet.paste(result,(650+(650-result.width)//2,45));draw=ImageDraw.Draw(sheet);draw.text((15,15),'Original source',fill='white');draw.text((665,15),'Affine mask / photo RGB remains fixed',fill='white');sheet.save(prefix+'-review.jpg',quality=94)
 print(json.dumps({'dimensions':list(size),'maxAlphaError':int(diff.max()),'meanAlphaError':float(diff.mean()),'nonzeroAlphaPixels':int(np.count_nonzero(out[:,:,3])),'rgbUnchangedAgainstBaseline':rgb_unchanged,'modelTableSha256':hashlib.sha256(table.tobytes()).hexdigest(),'repairs':len(paths),'rotation':mask['rotation'],'scale':mask['scale']}))
finally: decoded.image.close()
