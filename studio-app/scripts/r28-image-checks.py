"""Independent pixel checks for actual production exports; no rendering code imported."""
import sys,json,hashlib
import numpy as np
from PIL import Image
mode,*args=sys.argv[1:]
with Image.open(args[0]) as a:
 assert a.format=='PNG';assert a.info.get('icc_profile');a.load()
 out={'dimensions':list(a.size),'iccBytes':len(a.info['icc_profile']),'sha256':hashlib.sha256(open(args[0],'rb').read()).hexdigest()}
 if mode in ('dimensions','overlay'):
  assert a.size==(int(args[1]),int(args[2])),(a.size,args)
  if mode=='overlay':
   # A filled magenta circle centered in final image, size 10% of short side.
   cx,cy=a.width//2,a.height//2;assert a.convert('RGB').getpixel((cx,cy))==(255,0,255)
   radius=min(a.size)*.05;patch=np.asarray(a.convert('RGB'));mask=np.all(patch==[255,0,255],axis=2);yy,xx=np.nonzero(mask)
   assert abs(float(xx.mean())-cx)<2 and abs(float(yy.mean())-cy)<2
   assert abs((xx.max()-xx.min()+1)-round(radius*2)*.96)<4,(xx.min(),xx.max(),radius)
   out['overlayPixels']=int(mask.sum());out['center']=[float(xx.mean()),float(yy.mean())]
 elif mode=='identical':
  with Image.open(args[1]) as b:assert b.size==a.size;np.testing.assert_array_equal(np.asarray(a),np.asarray(b));out['identical']=True
 else:raise ValueError(mode)
 print(json.dumps(out))
