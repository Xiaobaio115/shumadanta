"""Positive/negative controls for the R37 replay oracle, isolated fixtures only."""
from pathlib import Path
from PIL import Image, ImageCms, PngImagePlugin
from datetime import datetime, timezone
import runpy, uuid, json, hashlib
APP=Path(__file__).resolve().parents[1]
helper=APP/'scripts/verify-r37-png-replay.py'
compare=runpy.run_path(str(helper))['compare']
folder=APP/'.run'/('r37-png-oracle-'+uuid.uuid4().hex); folder.mkdir()
profile=ImageCms.ImageCmsProfile(ImageCms.createProfile('sRGB')).tobytes()
base=Image.new('RGBA',(3,2),(100,110,120,255)); first=folder/'base.png'; base.save(first,icc_profile=profile)
checks=[]
def run(name,image,icc,passed,metadata=None):
    file=folder/(name+'.png'); options={} if icc is None else {'icc_profile':icc}
    if metadata is not None: options['pnginfo']=metadata
    image.save(file,**options)
    try: detail=compare(first,file); actual=True
    except ValueError as e: detail=str(e); actual=False
    if actual != passed: raise RuntimeError(name+': oracle classified incorrectly: '+str(detail))
    checks.append({'name':name,'passed':True,'expectedAcceptance':passed,'detail':detail})
run('identical',base,profile,True)
p=bytearray(profile); p[34:36]=(17 if int.from_bytes(p[34:36],'big') != 17 else 18).to_bytes(2,'big')
run('creation-timestamp-only',base,bytes(p),True)
image=base.copy(); image.putpixel((0,0),(101,110,120,255)); run('rgb-one-unit',image,profile,False)
image=base.copy(); image.putpixel((0,0),(100,110,120,254)); run('alpha-one-unit',image,profile,False)
run('dimensions',Image.new('RGBA',(2,2),(100,110,120,255)),profile,False)
p=bytearray(profile); p[64:68]=(1).to_bytes(4,'big'); run('icc-rendering-intent',base,bytes(p),False)
meta=PngImagePlugin.PngInfo(); meta.add_text('different','metadata'); run('other-metadata',base,profile,False,meta)
run('missing-icc',base,None,False)
result={'status':'passed','recordedAt':datetime.now(timezone.utc).isoformat(),'runDir':str(folder),'helperSha256':hashlib.sha256(helper.read_bytes()).hexdigest(),'checks':checks}
original=folder/'report.json'; original.write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
with (APP/'verification/r37-png-oracle-tests.json').open('x',encoding='utf-8',newline='\n') as f:f.write(original.read_text(encoding='utf-8'))
print(json.dumps({'status':result['status'],'checks':len(checks),'runDir':str(folder)}))
