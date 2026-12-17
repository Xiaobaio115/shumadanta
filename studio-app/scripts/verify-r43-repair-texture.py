"""Frozen real-photo comparison, exact legacy replay and isolated pixel regression."""
import os,sys,json,math,uuid,hashlib,subprocess,time
from pathlib import Path
from datetime import datetime,timezone
import numpy as np
from PIL import Image,ImageDraw
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'worker'))
from studio_worker.creative import local_edit
from studio_worker.imaging import mask_weights
run=ROOT/'.run'/('r43-repair-texture-'+str(uuid.uuid4()));run.mkdir()
rel=lambda p:Path(p).relative_to(ROOT).as_posix()
sha=lambda p:hashlib.sha256(Path(p).read_bytes()).hexdigest()
record=lambda p:dict(path=rel(p),sha256=sha(p))
def manifest(folder):
 return {rel(p):sha(p) for p in sorted(folder.rglob('*')) if p.is_file() and '__pycache__' not in p.parts}
old=ROOT/'.run/r43-creative-workspace-live-194b8b0f-5d2a-4349-8dec-ed42e2c6c6dc'
legacy_report=json.loads((old/'report.json').read_text())
layer=legacy_report['checks'][4]['result']['layer']
report=dict(status='running',startedAt=datetime.now(timezone.utc).isoformat(),runDir=rel(run),checks=[],
 scope='Explicit TEXTURE_V1 repair: frozen real road patch and controlled pixel behavior; not portrait naturalness acceptance',
 limits=['One road region on one group JPEG; source contains a crack that remains in transferred detail',
 'Controlled microspot fixture is synthetic, not a new independent portrait or natural blemish benchmark',
 'Large defects, hair edges and broad portrait aesthetics remain unaccepted'],
 inputs=[record(old/n) for n in ['report.json','filtered-before-repair.png','repaired.png']],
 workerSources=manifest(ROOT/'worker/studio_worker'),
 testSources={rel(p):sha(p) for p in (ROOT/'worker/tests').glob('*.py')},
 thresholds=dict(legacyChangedComponents=0,outsideChangedPixels=0,otherFaceChangedPixels=0,
 meanSignedToneBiasReductionMinimum=.5),layer=layer)
(run/'runner.py').write_bytes(Path(__file__).read_bytes())
def write(): (run/'report.json').write_text(json.dumps(report,indent=2,ensure_ascii=False)+'\n',encoding='utf8')
write(); print(rel(run),flush=True)
try:
 im=Image.open(old/'filtered-before-repair.png'); im.load()
 w,h=im.size
 before=np.asarray(im)
 legacy=np.asarray(local_edit(im,layer,layer['mask']))
 expected=np.asarray(Image.open(old/'repaired.png').convert(im.mode))
 assert np.array_equal(legacy,expected)
 report['checks'].append(dict(name='Old omitted-method recipe reproduces frozen PNG bytes as decoded pixels',passed=True,changedComponents=0))
 textured=json.loads(json.dumps(layer));textured['params']['method']='TEXTURE_V1'
 start=time.perf_counter();result=local_edit(im,textured,textured['mask']);report['elapsedSeconds']=time.perf_counter()-start
 result.save(run/'textured.png');arr=np.asarray(result)
 changed=np.any(arr!=before,axis=2)
 regions=legacy_report['frozenRegions']; box=regions['safeOuterRepairBox']
 l,t,r,b=math.floor(box[0]*w),math.floor(box[1]*h),math.ceil(box[2]*w),math.ceil(box[3]*h)
 outside=changed.copy();outside[t:b,l:r]=False;assert not outside.any();assert changed.any()
 faces=[]
 for x1,y1,x2,y2 in regions['otherVisibleFaces']:
  n=int(changed[math.floor(y1*h):math.ceil(y2*h),math.floor(x1*w):math.ceil(x2*w)].sum());assert n==0;faces.append(n)
 assert np.array_equal(arr[...,3],before[...,3]) if arr.shape[2]==4 else True
 report['checks'].append(dict(name='Only selected pixels change; all seven other visible face regions remain exact',passed=True,changedPixels=int(changed.sum()),outsideChangedPixels=0,otherFaces=faces))
 selected=mask_weights(layer['mask'],w,h,t,b,l,r)>.5
 delta_legacy=legacy[t:b,l:r,:3].astype(float)-before[t:b,l:r,:3]
 delta_texture=arr[t:b,l:r,:3].astype(float)-before[t:b,l:r,:3]
 old_bias=float(abs(delta_legacy[selected].mean()));new_bias=float(abs(delta_texture[selected].mean()))
 assert new_bias < old_bias*.5
 report['checks'].append(dict(name='Frozen mismatched-source road patch reduces mean signed brightness bias by at least half',passed=True,legacyMeanSignedBias=old_bias,textureMeanSignedBias=new_bias,reduction=1-new_bias/old_bias,qualityLimit='Bias alone does not prove defect removal or natural texture'))
 crops=[Image.fromarray(v[t:b,l:r]) for v in [before,legacy,arr]]
 for name,crop in zip(['before','legacy','texture'],crops):crop.save(run/(name+'-native.png'))
 contact=Image.new('RGB',(crops[0].width*3,crops[0].height+28),'#202020');d=ImageDraw.Draw(contact)
 for i,(name,crop) in enumerate(zip(['Before','Legacy clone','Texture blend v1'],crops)):
  contact.paste(crop,(i*crop.width,28));d.text((i*crop.width+8,7),name,fill='white')
 contact.save(run/'comparison.png')
 env={**os.environ,'PYTHONPATH':str(ROOT/'worker'),'PYTHONDONTWRITEBYTECODE':'1','TEMP':str(run),'TMP':str(run),'TMPDIR':str(run)}
 args=[sys.executable,'-B','-X','utf8','-m','pytest','worker/tests/test_r43_repair_texture.py','worker/tests/test_r43_repair_boundary.py','worker/tests/test_r6_pixels.py','worker/tests/test_r6_recipe.py','worker/tests/test_process_environment.py','worker/tests/test_process_tree.py','worker/tests/test_protocol.py','-q','-p','no:cacheprovider','--basetemp='+str(run/'pytest-temp'),'--junitxml='+str(run/'worker-tests.xml')]
 done=subprocess.run(args,cwd=ROOT,env=env,capture_output=True,text=True,encoding='utf8',timeout=120)
 (run/'worker-tests.log').write_text(done.stdout+done.stderr,encoding='utf8');assert done.returncode==0,done.stdout+done.stderr
 from xml.etree import ElementTree
 suites=ElementTree.parse(run/'worker-tests.xml').getroot()
 totals={k:sum(int(s.get(k,'0')) for s in suites.iter('testsuite')) for k in ['tests','failures','errors','skipped']}
 # 320 unchanged cases + 26 collected boundary cases (the initial 348 estimate miscounted parametrization).
 expected_counts={'tests.test_r43_repair_texture':22,'tests.test_r43_repair_boundary':26,'tests.test_r6_pixels':75,'tests.test_r6_recipe':204,'tests.test_process_environment':2,'tests.test_process_tree':2,'tests.test_protocol':15}
 actual_counts={name:sum(1 for case in suites.iter('testcase') if case.get('classname')==name) for name in expected_counts}
 report['workerTestCollection']={'expected':expected_counts,'actual':actual_counts}
 assert actual_counts==expected_counts and totals['tests']==sum(expected_counts.values())
 assert all(totals[k]==0 for k in ['failures','errors','skipped'])
 report['workerTests']=totals;report['checks'].append(dict(name='Targeted Worker behavior, legacy independent oracle and validation regressions',passed=True,**totals))
 assert manifest(ROOT/'worker/studio_worker')==report['workerSources']
 report['status']='passed'
except Exception as error:
 report['status']='failed';report['error']=repr(error);raise
finally:
 report['finishedAt']=datetime.now(timezone.utc).isoformat();write()
print(json.dumps(dict(report=rel(run/'report.json'),status=report['status'],checks=len(report['checks'])),ensure_ascii=False))
