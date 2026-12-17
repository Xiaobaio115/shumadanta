"""Mutation selftest for the R27 independent multi-mask pixel oracle (not product tests)."""
from pathlib import Path
import contextlib,copy,hashlib,importlib.util,io,json
from PIL import Image,ImageCms
APP=Path(__file__).resolve().parents[1]
spec=importlib.util.spec_from_file_location('r27_oracle',APP/'scripts/r27-quality-images.py')
oracle=importlib.util.module_from_spec(spec);spec.loader.exec_module(oracle)
def main():
 root=APP/'.run/r27-oracle-selftest';root.mkdir(parents=True,exist_ok=True)
 reference=root/'reference.png';output=root/'output.png';source=root/'source.jpg';record=root/'record.json'
 icc=ImageCms.ImageCmsProfile(ImageCms.createProfile('sRGB')).tobytes()
 original=Image.new('RGB',(512,512),(100,110,120));original.save(reference,icc_profile=icc);original.save(source)
 source_sha=hashlib.sha256(source.read_bytes()).hexdigest()
 layers=[]
 for index,(x1,x2) in enumerate(((.05,.45),(.55,.95))):
  layers.append({'id':str(index),'kind':'LOCAL_RETOUCH','params':{'sharedProtection':{'version':1,'enabled':True},'amount':.58,'skinRange':{'enabled':True,'sampleX':(x1+x2)/2,'sampleY':.55}},'mask':{'kind':'PROTECTED_RADIAL','protection':1,'inverted':False,'x1':x1,'y1':.1,'x2':x2,'y2':.9,'features':[{'id':name,'enabled':True,'x':x,'y':y,'rx':.12,'ry':.07,'angle':0} for name,x,y in (('left-eye',.3,.35),('right-eye',.7,.35),('mouth',.5,.7))]}})
 base={'id':'synthetic','sample':{'localPath':source.relative_to(APP).as_posix(),'sha256':source_sha},'reference':str(reference),'output':str(output),'recipe':{'localAdjustments':layers}}
 valid=original.copy()
 for x in (128,384):valid.putpixel((x,282),(105,110,120))
 results=[]
 def run(name,image,accept,profile=icc):
  image.save(output,**({'icc_profile':profile} if profile else {}));record.write_text(json.dumps(base),'utf-8')
  try:
   with contextlib.redirect_stdout(io.StringIO()):oracle.inspect(record,root)
   passed=True
  except AssertionError:passed=False
  assert passed==accept,(name,passed,accept)
  results.append({'name':name,'expected':'accept' if accept else 'reject','passed':True})
 run('two-valid-disjoint-retouch-regions',valid,True)
 bad=valid.copy();bad.putpixel((0,0),(255,0,0));run('background-mutation',bad,False)
 for index,layer in enumerate(layers):
  for feature in layer['mask']['features']:
   m=layer['mask'];x=round((m['x1']+(m['x2']-m['x1'])*feature['x'])*512-.5);y=round((m['y1']+(m['y2']-m['y1'])*feature['y'])*512-.5)
   bad=valid.copy();bad.putpixel((x,y),(255,0,0));run('face-'+str(index+1)+'-'+feature['id']+'-mutation',bad,False)
 run('unchanged-output',original,False)
 run('missing-output-icc',valid,False,profile=None)
 run('changed-dimensions',valid.resize((256,256)),False)
 source.write_bytes(source.read_bytes()+b'modified');run('modified-source',valid,False)
 result={'status':'passed','scope':'Synthetic mutation validation of the independent pixel oracle only; not extra product, real-image or E2E cases.','checks':results,'oracleSha256':hashlib.sha256((APP/'scripts/r27-quality-images.py').read_bytes()).hexdigest(),'scriptSha256':hashlib.sha256(Path(__file__).read_bytes()).hexdigest()}
 (APP/'verification/r27-oracle-selftest.json').write_text(json.dumps(result,indent=2)+'\n','utf-8');print(json.dumps({'status':'passed','checks':len(results)}))
if __name__=='__main__':main()
