import hashlib,json,sys,time
from pathlib import Path
import requests
import urllib.request
session=requests.Session()
session.proxies.update(urllib.request.getproxies())
print(json.dumps({"system_proxy_configured":bool(session.proxies)}),flush=True)
out=Path(sys.argv[1]).resolve()
assert out.parent.name=='.run' and out.name.startswith('r43-matting-')
revision='fa2fa546052fba4c08921230a26cc69a333fca12'
host='hf-mirror.com' if '--mirror' in sys.argv[2:] else 'huggingface.co'
base='https://'+host+'/Xenova/modnet/resolve/'+revision+'/'
items=[('modnet.onnx',base+'onnx/model.onnx','07c308cf0fc7e6e8b2065a12ed7fc07e1de8febb7dc7839d7b7f15dd66584df9',27000000),('preprocessor_config.json',base+'preprocessor_config.json',None,100000),('model-card.md',base+'README.md',None,100000),('MODNET-LICENSE.txt','https://raw.githubusercontent.com/ZHKKKe/MODNet/master/LICENSE',None,100000)]
records=[]
for name,url,expected,limit in items:
    target=out/name
    if target.exists():
        data=target.read_bytes()
        if expected: assert hashlib.sha256(data).hexdigest()==expected
    else:
        with session.get(url,stream=True,timeout=(15,40)) as response:
            response.raise_for_status()
            data=bytearray()
            for chunk in response.iter_content(1024*1024):
                data.extend(chunk)
                if len(data)>limit:raise ValueError('download size limit')
        if expected:assert hashlib.sha256(data).hexdigest()==expected
        target.write_bytes(data)
    records.append({'file':name,'url':url,'bytes':len(data),'sha256':hashlib.sha256(data).hexdigest()})
    print(json.dumps(records[-1]),flush=True)
(out/'download-manifest.json').write_text(json.dumps({'revision':revision,'files':records,'purpose':'isolated quality evaluation, not shipped or enabled','licenseDeclared':'Apache-2.0'},indent=2),encoding='utf8')
