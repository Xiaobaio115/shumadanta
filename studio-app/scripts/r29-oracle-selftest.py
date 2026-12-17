"""Ensure independent R29 export checker rejects plausible transform regressions."""
from pathlib import Path
from copy import deepcopy
import json, subprocess, sys, re, hashlib
APP=Path(__file__).resolve().parents[1]
report=json.loads((APP/'verification/r29-alpha-affine-e2e.json').read_text('utf-8'))
assert report['status']=='passed'
record=report['records'][0]
source=next(s for s in report['sources'] if s['filename']=='closed-eyes-event.jpg')
folder=APP/'verification/r29-oracle-selftest';folder.mkdir(exist_ok=True)
cases={
 'opposite-rotation':lambda m:m.update(rotation=-m['rotation']),
 'missing-scale':lambda m:m.update(scale=1),
 'missing-offset':lambda m:m.update(offsetX=0,offsetY=0),
 'lost-repairs':lambda m:m.update(strokes=[]),
}
results=[]
for name,mutate in cases.items():
 recipe=deepcopy(record['recipe']);mask=next(l['mask'] for l in recipe['localAdjustments'] if l['id']==recipe['background']['foregroundMaskId']);mutate(mask)
 file=folder/(name+'.json');file.write_text(json.dumps(recipe),'utf-8')
 run=subprocess.run([sys.executable,'-X','utf8',str(APP/'scripts/r29-alpha-oracle.py'),str(APP/source['localPath']),str(file),record['file'],'',str(folder/name)],cwd=APP,capture_output=True,text=True,encoding='utf-8',creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0),timeout=120)
 (folder/(name+'.log')).write_text(run.stdout+run.stderr,'utf-8')
 failure=re.search(r'AssertionError: (\d+)',run.stderr)
 assert run.returncode!=0 and 'assert int(diff.max())<=1' in run.stderr and failure,name+' not rejected by pixel comparison'
 results.append({'case':name,'rejected':True,'maxAlphaError':int(failure.group(1))})
 print(name+': rejected',flush=True)
output={'status':'passed','scope':'Mutation checks on exported real portrait; independent alpha oracle rejects incorrect rotation, scale, translation and lost repairs. Not additional product tests.', 'oracleSha256':hashlib.sha256((APP/'scripts/r29-alpha-oracle.py').read_bytes()).hexdigest(),'cases':results}
(folder/'result.json').write_text(json.dumps(output,indent=2)+'\n','utf-8')
print(json.dumps(output))
