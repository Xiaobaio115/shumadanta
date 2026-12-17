"""R34 independent spot-repair fixtures and native pixel acceptance; no worker imports."""
from pathlib import Path
import json,sys,hashlib
import numpy as np
from PIL import Image,ImageDraw

def digest(p): return hashlib.sha256(p.read_bytes()).hexdigest()
def generate(folder):
 folder=Path(folder);folder.mkdir(parents=True,exist_ok=True)
 w,h=800,600;y,x=np.mgrid[:h,:w];v=3*np.sin(x*2*np.pi/120)+2*np.cos(y*2*np.pi/60)
 rgb=np.stack([177+v,153+v,129+v],axis=-1).round().clip(0,255).astype('uint8')
 clean=Image.fromarray(rgb);marked=clean.copy();ImageDraw.Draw(marked).ellipse((392,292,408,308),fill=(35,27,20))
 clean.save(folder/'repair-clean.png');marked.save(folder/'repair-mark.png')
 other=Image.new('RGB',(800,600),'#69837A');ImageDraw.Draw(other).rectangle((120,100,680,500),outline='#E0D7C8',width=8);other.save(folder/'repair-other.png')
 print(json.dumps({'dimensions':[w,h],'defectCenter':[.5,.5],'cleanSample':[.65,.5],'sourcePeriodPixels':120,'files':{p.name:digest(p) for p in folder.glob('repair-*.png')}}))
def check(before,after,recipe_path,output):
 before_p,after_p=Path(before),Path(after);a=np.asarray(Image.open(before_p).convert('RGB'));b=np.asarray(Image.open(after_p).convert('RGB'));assert a.shape==b.shape
 recipe=json.loads(Path(recipe_path).read_text('utf-8'));layers=recipe['localAdjustments'];assert len(layers)==1
 layer=layers[0];assert layer['kind']=='LOCAL_HEAL' and layer['enabled'] and layer['mask']['kind']=='RADIAL';m=layer['mask'];p=layer['params'];assert not m['inverted'] and p['amount']==1
 h,w=a.shape[:2];dx=p['sourceOffsetX']*w;dy=p['sourceOffsetY']*h
 # Assert outside the conservative target box is untouched, independent of renderer weighting.
 y,x=np.mgrid[:h,:w];inside=(x>=int(m['x1']*w)-2)&(x<=int(m['x2']*w)+2)&(y>=int(m['y1']*h)-2)&(y<=int(m['y2']*h)+2)
 changed=np.any(a!=b,axis=2);assert not changed[~inside].any(),'Pixels outside target bounds changed'
 cx,cy=w//2,h//2;core=(slice(cy-4,cy+5),slice(cx-4,cx+5));before_core=a[core].astype(float);after_core=b[core].astype(float)
 # Constant/periodic source oracle: selected clean patch must replace a real dark dot.
 sx,sy=round(cx+dx),round(cy+dy);source=a[sy-4:sy+5,sx-4:sx+5].astype(float);assert source.shape==before_core.shape
 before_error=float(np.abs(before_core-source).mean());after_error=float(np.abs(after_core-source).mean())
 assert before_error>70,before_error;assert after_error<3,(before_error,after_error)
 assert int(changed.sum())>150,'No actual repair'
 out=Path(output);out.mkdir(parents=True,exist_ok=True)
 left=Image.open(before_p).convert('RGB').crop((340,240,460,360));right=Image.open(after_p).convert('RGB').crop((340,240,460,360));pair=Image.new('RGB',(264,150),'#222325');pair.paste(left,(0,30));pair.paste(right,(144,30));d=ImageDraw.Draw(pair);d.text((8,8),'ORIGINAL',fill='white');d.text((152,8),'REPAIRED',fill='white');pair.save(out/'repair-native.png')
 result={'status':'passed','beforeSha256':digest(before_p),'afterSha256':digest(after_p),'changedPixels':int(changed.sum()),'outsideTargetChangedPixels':int(changed[~inside].sum()),'beforeCoreMeanError':before_error,'afterCoreMeanError':after_error,'sampleOffsetPixels':[dx,dy],'nativeComparisonSha256':digest(out/'repair-native.png'),'limits':'Synthetic defect validates actual clone rendering and scope; not a proof of generative removal or natural skin quality.'}
 (out/'repair-pixels.json').write_text(json.dumps(result,indent=2)+'\n','utf-8');print(json.dumps(result))
if __name__=='__main__':
 if sys.argv[1]=='generate':generate(sys.argv[2])
 elif sys.argv[1]=='check':check(*sys.argv[2:])
 else:raise ValueError('generate/check required')
