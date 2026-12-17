"""Operator protection fixtures only; no new quality samples or production tests."""
import importlib.util,json,sys,hashlib
from pathlib import Path
import numpy as np
from PIL import Image
ROOT=Path(__file__).resolve().parents[1];OUT=ROOT/'verification/r61-clarity'
sys.path.insert(0,str(ROOT/'verification/r60-detail/source'))
import studio_worker.creative as legacy
sp=importlib.util.spec_from_file_location('r61',ROOT/'scripts/r61-clarity-candidate.py');c=importlib.util.module_from_spec(sp);sp.loader.exec_module(c)
def main():
 rows=[]
 for w,h in [(321,289),(701,533)]:
  y,x=np.mgrid[:h,:w];rgb=np.stack([(3*x+y)%256,(x+2*y)%256,((x//19+y//23)%2)*180+35],axis=-1).astype('uint8')
  alpha=np.full((h,w),255,dtype='uint8');alpha[:,w//2-4:w//2+4]=128;alpha[:,:11]=0;alpha[h//2:h//2+2,:]=0
  for mode,arr in [('RGB',rgb),('RGBA',np.dstack([rgb,alpha]))]:
   im=Image.fromarray(arr);im.info['icc_profile']=b'fixture-icc';before=im.tobytes()
   zero=c.apply_detail(im,{'clarity':0});out=c.apply_detail(im,{'clarity':.30});actual=np.asarray(out)
   saved=c.tiles
   c.tiles=lambda width,height:iter([(0,0,width,height)])
   try:oracle=np.asarray(c.apply_detail(im,{'clarity':.30}))
   finally:c.tiles=saved
   c.tiles=lambda width,height:((xx,yy,min(xx+73,width),min(yy+73,height)) for yy in range(0,height,73) for xx in range(0,width,73))
   try:offset=np.asarray(c.apply_detail(im,{'clarity':.30}))
   finally:c.tiles=saved
   old=np.asarray(legacy.apply_detail(im,{'clarity':.30}))
   delta=actual[...,:3].astype('int16')-arr[...,:3];old_delta=old[...,:3].astype('int16')-arr[...,:3]
   checks={'amount0PixelIdentity':zero.tobytes()==before,'amount0Metadata':zero.info==im.info,'inputImmutable':im.tobytes()==before,
    'tiledEqualsWholeImage':bool(np.array_equal(actual,oracle)),'alternateTilesEqual':bool(np.array_equal(actual,offset)),
    'encodedDirectionPreserved':bool(np.all(delta.astype('int32')*old_delta>=0)),
    'encodedGainBoundedByLegacy':bool(np.all(np.abs(delta)<=np.abs(old_delta))), 'metadataPreserved':out.info==im.info}
   if mode=='RGBA':
    unsafe=legacy._box(alpha.astype(float)/255,5)<1-1e-12
    checks.update(alphaExact=bool(np.array_equal(actual[...,3],alpha)),transparentRGBExact=bool(np.array_equal(actual[alpha==0],arr[alpha==0])),
      partialAlphaFallbackExact=bool(np.array_equal(actual[unsafe],old[unsafe])))
    altered=arr.copy();altered[alpha==0,:3]=255-altered[alpha==0,:3]
    hidden=np.asarray(c.apply_detail(Image.fromarray(altered),{'clarity':.30}))
    checks['hiddenRGBDoesNotLeak']=bool(np.array_equal(hidden[alpha>0],actual[alpha>0]))
   rows.append({'size':[w,h],'mode':mode,'checks':checks,'maxWholeTileDifference':int(np.abs(actual.astype('int16')-oracle).max())})
 result={'scope':'Deterministic operator protection fixtures only; not added to quality sample/ROI set. No application save/restart acceptance.',
 'candidateSha256':hashlib.sha256((ROOT/'scripts/r61-clarity-candidate.py').read_bytes()).hexdigest(),'rows':rows,'passed':all(all(r['checks'].values()) for r in rows)}
 (OUT/'protection.json').write_text(json.dumps(result,indent=2)+'\n',encoding='utf8');print(json.dumps(result,indent=2))
 if not result['passed']:raise SystemExit('Protection failed; no quality execution')
if __name__=='__main__':main()
