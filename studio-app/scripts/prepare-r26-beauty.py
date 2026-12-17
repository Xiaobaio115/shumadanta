"""Prepare sRGB proxy pixels for production TS cheek sampling, no network."""
from pathlib import Path
import sys,json,hashlib
from PIL import Image
APP=Path(__file__).resolve().parents[1];sys.path.insert(0,str(APP/'worker'))
from studio_worker.imaging import decode_image
from studio_worker.config import Limits
OUT=APP/'.run/r26-beauty';OUT.mkdir(parents=True,exist_ok=True)
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
landmarks=APP/'verification/r25-quality/landmarks.json'
manifest=json.loads((APP/'verification/r25-samples/manifest.json').read_text())['samples']
web=json.loads((APP/'verification/r25-samples-e2e.json').read_text());records=[json.loads(p.read_text()) for p in (APP/web['runDirectory']).glob('*-record.json')]
result={'scope':'sRGB originals/proxies, existing real landmark outputs; offline production algorithm evaluation, not browser acceptance or population quality.','landmarksSha256':sha(landmarks),'samples':[]}
for row in json.loads(landmarks.read_text())['samples']:
 if not row['metrics']['faceDetection']['faces']:continue
 source=next(x for x in manifest if x['filename']==row['file']);assert sha(APP/source['localPath'])==source['sha256']
 record=next((r for r in records if r['name']==row['file']),None)
 if record:reference=Path(record['reference']);image=Image.open(reference).convert('RGB')
 else:
  image=decode_image(APP/source['localPath'],Limits()).image.convert('RGB');reference=OUT/(Path(row['file']).stem+'-reference.png');image.save(reference)
 w,h=image.size;image.thumbnail((1600,1600),Image.Resampling.LANCZOS);proxy=OUT/(Path(row['file']).stem+'.rgba');proxy.write_bytes(image.convert('RGBA').tobytes())
 result['samples'].append({'file':row['file'],'source':source,'reference':str(reference),'referenceSha256':sha(reference),'width':w,'height':h,'proxy':str(proxy),'proxyWidth':image.width,'proxyHeight':image.height,'detection':row['metrics']['faceDetection']})
(OUT/'input.json').write_text(json.dumps(result,indent=2)+'\n','utf-8')
print('Prepared',len(result['samples']),'real-image proxies')
