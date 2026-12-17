from pathlib import Path
import json,hashlib
import numpy as np
from PIL import Image
if not __debug__:raise RuntimeError('Assertions required')
def sha(p):return hashlib.sha256(Path(p).read_bytes()).hexdigest()
def load(p):return json.loads(Path(p).read_bytes())
def check(e):assert sha(e['file'])==e['sha256'],e['file']
def ref(p):return {'file':str(p).replace('\\','/'),'sha256':sha(p)}
folder=Path('.run/r75-hair-repair-ui-c75ab18d-b404-4661-8279-db941e91ed4b');ev=load('verification/R75-EVIDENCE.json');check(ev['report']);a=load(ev['report']['file']);b=ev['receipts']['build'];check(b)
r=load(folder/'report.json');m=load(folder/'pixel-report.json');u=load('releases/current-web-build.json')
assert u['sourceReceipt']==ev['report']['file'] and u['sha256']==sha(u['jar'])==r['build']['jarSha256']==a['webJar']['sha256']==sha(r['build']['jar'])
assert r['build']['report']==b['file'] and r['build']['sha256']==b['sha256'] and r['status']=='passed'
assert r['pageErrors']==[] and all(r['protectedUnchanged'].values()) and r['workerSourcesUnchanged'] and r['workerBytecodeUnchanged'] and r['productSourcesUnchanged']
assert [e['remaining'] for e in r['lifecycle'] if e['event']=='stopped']==[[],[]]
assert sha(folder/'runner.mjs')==sha('scripts/verify-r75-hair-repair-ui.mjs') and sha(folder/'pixel-checker.py')==sha('scripts/verify-r58-hair-pixels.py')
assert [c['name'][:3] for c in r['checks'] if c['passed']]==['H01','H02','H03','H04','H05']
h1,h2,h3,h4,h5=[c['result'] for c in r['checks']];assert len(h2['gestures'])==h5['savedStrokeCount']==m['strokes']==8 and all(h3.values())
assert h4['metrics']==m and h5['after']['revisionId']==h4['repairExport']['revisionId'] and h5['changedPixels']==0
for e in r['inputs']+r['screenshots']+[h1['beforeExport'],h4['repairExport'],h5['after']]:check(e)
for e in m['files']:assert sha(folder/e['file'])==e['sha256']
assert len(m['quality']['disks'])==22 and all(x['passed'] for x in m['quality']['disks'])
old=Path('.run/r74-hair-live-d9bb3a0f-59de-4106-bac3-7e59ab056ab6/after.png');assert sha(old) in Path('verification/r74-hair/live-report.json').read_text(encoding='utf8')
images=[Image.open(p).convert('RGBA') for p in [folder/'baseline.png',folder/'repaired.png',folder/'after-restart.png',old]]
assert all(x.size==(4024,6024) for x in images)
delta=peak=alpha=0
for y in range(0,6024,128):
 box=(0,y,4024,min(y+128,6024));orig,ui,restart,api=[np.array(im.crop(box)) for im in images];assert np.array_equal(ui,restart) and np.array_equal(orig[:,:,:3],ui[:,:,:3]);alpha+=int((orig[:,:,3]!=ui[:,:,3]).sum());d=np.abs(ui.astype(np.int16)-api);delta+=int(d.any(axis=2).sum());peak=max(peak,int(d.max()))
assert alpha==m['changedAlphaPixels'] and m['outsideBrushChangedPixels']==m['outsideRepairRegionChangedPixels']==0
result=dict(status='passed',qualityComplete=False,build=b,jarSha256=u['sha256'],selection=ev['report'],report=ref(folder/'report.json'),pixels=ref(folder/'pixel-report.json'),previousApi=ref(old),tests=5,strokes=8,disksPassed=22,changedAlpha=alpha,rgbChanges=0,outsideBrushChanges=0,restartChanges=0,versusR74Api=dict(changed=delta,peak=peak))
out=Path('verification/R75-SUPPLEMENT.json');print(result);assert not out.exists() or load(out)==result
if not out.exists():out.write_text(json.dumps(result,indent=2)+'\n',encoding='utf8')
