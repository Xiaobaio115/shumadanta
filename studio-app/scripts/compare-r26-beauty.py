"""R26 full-size preset comparison with independent pixel safety measurements."""
from pathlib import Path
import copy,hashlib,json,math,sys,time
import numpy as np
from PIL import Image,ImageDraw
APP=Path(__file__).resolve().parents[1];sys.path.insert(0,str(APP/'worker'))
from studio_worker.retouch import retouch
OUT=APP/'verification/r26-beauty';RUN=APP/'.run/r26-beauty-final';RUN.mkdir(parents=True,exist_ok=True)
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
def safety(original,image,layers):
 w,h=original.size;x=(np.arange(w)[None,:]+.5)/w;changed=maximum=outside=protected=0;absolute=0
 for top in range(0,h,64):
  b=min(h,top+64);y=(np.arange(top,b)[:,None]+.5)/h
  diff=np.abs(np.asarray(image.crop((0,top,w,b)),dtype=np.int16)-np.asarray(original.crop((0,top,w,b)),dtype=np.int16)).max(2)
  union=np.zeros(diff.shape,dtype=bool);holes=np.zeros_like(union)
  for layer in layers:
   m=layer['mask'];u=(x-m['x1'])/(m['x2']-m['x1']);v=(y-m['y1'])/(m['y2']-m['y1'])
   union|=np.hypot(2*u-1,2*v-1)<=1.00001
   for f in m['features']:
    if not f['enabled']:continue
    c,s=math.cos(math.radians(f['angle'])),math.sin(math.radians(f['angle']));rx=u-f['x'];ry=v-f['y']
    holes|=np.hypot((c*rx+s*ry)/f['rx'],(-s*rx+c*ry)/f['ry'])<.64
  if (~union).any():outside=max(outside,int(diff[~union].max()))
  if holes.any():protected=max(protected,int(diff[holes].max()))
  changed+=int(np.count_nonzero(diff));maximum=max(maximum,int(diff.max()));absolute+=int(diff.sum())
 assert outside==0, outside
 return {'changedPixels':changed,'maxChannelDifference':maximum,'meanMaxChannelDifference':absolute/(w*h),'outsideMaxChange':outside,'protectedCoreMaxChange':protected}
def reusable_sample(sample, prior, source):
 # Reuse only byte-hashed output with identical effective recipes/input and worker.
 old=OUT/'recipes-before-overlap-guard.json'
 if not old.exists() or prior.get('recipeSha256')!=sha(old):return False
 if not prior.get('runtimeHashes') or any(sha(APP/p)!=h for p,h in prior['runtimeHashes'].items()):return False
 earlier=next((s for s in json.loads(old.read_text())['samples'] if s['file']==sample['file']),None)
 if not earlier or earlier['referenceSha256']!=sample['referenceSha256']:return False
 effective=lambda s:[{k:l[k] for k in ['mask','params','oldParams','levels']} for l in s['layers']]
 return effective(earlier)==effective(sample)
def main():
 source=OUT/'recipes.json';recipe=json.loads(source.read_text());prior=json.loads((OUT/'comparison.json').read_text()) if (OUT/'comparison.json').exists() else {};report={'status':'running','scope':'Five independent real photos, full-resolution production retouch; independent geometry checks. Changed pixels do not measure quality.','recipeSha256':sha(source),'samples':[]}
 for sample in recipe['samples']:
  assert sha(APP/sample['source']['localPath'])==sample['source']['sha256'];reference=Path(sample['reference']);assert sha(reference)==sample['referenceSha256']
  original=Image.open(reference).convert('RGB');w,h=original.size;entry={'file':sample['file'],'dimensions':[w,h],'faces':len(sample['layers']),'variants':[],'crops':[]};pictures={'Original':original}
  levels=['OLD_NATURAL','NATURAL','BALANCED','POLISHED']+(['OLD_BALANCED','OLD_POLISHED'] if sample['file']=='group-four.jpg' else [])
  for level in levels:
   start=time.monotonic();image=original.copy()
   cached=next((v for item in prior.get('samples',[]) if item['file']==sample['file'] for v in item['variants'] if v['level']==level and Path(v['output']).exists() and sha(Path(v['output']))==v['sha256']),None) if reusable_sample(sample,prior,source) else None
   if cached:image=Image.open(cached['output']).convert('RGB')
   for layer in ([] if cached else sample['layers']):
    params=copy.deepcopy(layer['levels'][level.removeprefix('OLD_')])
    if level.startswith('OLD_'):params['skinRange'].update(sampleX=layer['oldParams']['skinRange']['sampleX'],sampleY=layer['oldParams']['skinRange']['sampleY'])
    image=retouch(image,params,layer['mask'])
   p=RUN/(Path(sample['file']).stem+'-'+level+'.png');image.save(p)
   metrics=safety(original,image,sample['layers']);entry['variants'].append({'level':level,**metrics,'seconds':round(time.monotonic()-start,2),'reusedVerifiedOutput':bool(cached),'output':str(p),'sha256':sha(p)});pictures[level]=image
   print(sample['file'],level,json.dumps(metrics),flush=True)
  for index,layer in enumerate(sample['layers']):
   cfg=layer['params']['skinRange'];cx=int(cfg['sampleX']*w);cy=int(cfg['sampleY']*h);l=max(0,min(w-384,cx-192));t=max(0,min(h-384,cy-192));box=(l,t,min(w,l+384),min(h,t+384));cw,ch=box[2]-l,box[3]-t
   sheet=Image.new('RGB',(cw*5,ch+30),'#202020');draw=ImageDraw.Draw(sheet)
   for j,(name,im) in enumerate(zip(['Original','Old natural','New natural','Balanced','Polished'],[pictures[k] for k in ['Original','OLD_NATURAL','NATURAL','BALANCED','POLISHED']])):
    sheet.paste(im.crop(box),(j*cw,30));draw.text((j*cw+8,8),name+' | 100%',fill='white')
   p=OUT/(Path(sample['file']).stem+'-face-'+str(index+1)+'-levels.png');sheet.save(p);entry['crops'].append({'path':p.relative_to(APP).as_posix(),'box':list(box),'sha256':sha(p)})
  report['samples'].append(entry);(OUT/'comparison.json').write_text(json.dumps(report,indent=2)+'\n','utf-8')
 report['status']='completed-with-findings' if any(v['protectedCoreMaxChange'] for s in report['samples'] for v in s['variants']) else 'passed';report['scriptSha256']=sha(Path(__file__));report['runtimeHashes']={p.relative_to(APP).as_posix():sha(p) for p in (APP/'worker/studio_worker').glob('*.py')};(OUT/'comparison.json').write_text(json.dumps(report,indent=2)+'\n','utf-8')
if __name__=='__main__':main()
