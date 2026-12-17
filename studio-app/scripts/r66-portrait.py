"""R66 offline project Worker PNG exports. From studio-app: .venv/Scripts/python.exe -B -X utf8 scripts/r66-portrait.py run"""
from pathlib import Path
import copy, hashlib, json, os, shutil, subprocess, sys, time, uuid
from datetime import datetime
sys.dont_write_bytecode=True
os.environ.update(OPENBLAS_NUM_THREADS='1',OMP_NUM_THREADS='1',OPENCV_OPENCL_RUNTIME='disabled')
import numpy as np
import psutil
from PIL import Image, ImageDraw, ImageChops, ImageFont
HERE=Path(__file__).resolve()
ROOT=HERE.parents[1]
OUT=ROOT/'verification/r66-portrait'
GUARD=HERE.with_name('r66-portrait-guard.cjs')
LENS=ROOT/'verification/r43-group-lens.json'
CHEEK=ROOT/'.run/r43-overlap-cheek-ddf1d2f2-3c07-4d44-97d5-82a26f5f7230/protocol.json'
MANIFEST=ROOT/'verification/r25-samples/manifest.json'
SIZE=(3088,2316)
# Non-overlapping visible cores hand-drawn on the existing 800x600 source overview.
# The extra blue lens and the rear cheek are separately scored using R43 annotations.
CORES={
 'face-1':[(591,250),(610,207),(644,178),(693,176),(751,195),(781,248),(778,335),(732,391),(678,413),(642,410),(611,380),(590,331),(589,313),(628,304),(638,258)],
 'face-2':[(352,217),(374,186),(409,179),(439,202),(451,242),(434,272),(399,295),(377,286),(356,262)],
 'face-3':[(500,242),(510,206),(534,190),(562,196),(575,222),(576,256),(558,263),(566,296),(580,315),(576,330),(542,341),(516,328),(498,291),(487,256)],
 'face-4':[(710,29),(725,19),(746,28),(754,46),(742,69),(724,79),(710,70),(703,45)],
 'face-5':[(173,57),(199,56),(205,70),(198,86),(181,85),(170,72)],
 'face-6':[(247,172),(273,145),(310,141),(331,176),(329,206),(306,228),(284,230),(264,215),(246,197)],
 'partial-7':[(265,0),(296,0),(287,17),(279,24),(269,15)]}
# One positive edit per detected face, a second near the occluder, then two direct Worker probes.
POS=[(1,'CHIN_LENGTH'),(2,'JAW_WIDTH'),(3,'NOSE_WIDTH'),(4,'EYE_WIDTH'),(5,'FACE_WIDTH'),(6,'EYE_HEIGHT'),(3,'EYE_HEIGHT')]
NEG=[(3,'FACE_WIDTH'),(1,'FACE_WIDTH')]

def rel(p):return p.relative_to(ROOT).as_posix()
def read(p):return json.loads(p.read_text('utf-8-sig'))
def sha(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def save(name,x): (OUT/name).write_text(json.dumps(x,ensure_ascii=False,indent=2,allow_nan=False)+'\n',encoding='utf8')
def uid():return str(uuid.uuid4())
def native(poly):return [(round(x*(SIZE[0]-1)/800),round(y*(SIZE[1]-1)/600)) for x,y in poly]
def polygon(points):
    mask=Image.new('1',SIZE)
    ImageDraw.Draw(mask).polygon(points,fill=1)
    return mask

def freeze():
    OUT.mkdir(exist_ok=True)
    guard=json.loads(subprocess.check_output(['node',str(GUARD)],cwd=ROOT,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0)))
    archive=ROOT/guard['archive']
    assert sha(archive)=='ac57e9a1affe58e8748dd3fd2b8b2853f6c61b79b52b06e3ef9fc2f802794b64'
    assert sha(LENS)=='0712fbbdd9244f5e6f27d352b184bc0ed4862d22824faf55a6a03bd117880e3d'
    sample=next(s for s in read(MANIFEST)['samples'] if s['filename']=='group-four.jpg')
    original=ROOT/sample['localPath']
    assert sha(original)==sample['sha256']==guard['src']['sourceSha256']==read(CHEEK)['sourceSha256']
    with Image.open(original) as src:assert src.size==SIZE and src.getexif().get(274,1)==1
    detection=read(archive)
    assert (detection['width'],detection['height'])==SIZE and len(detection['faces'])==6
    assert not detection['truncated'] and not detection['skippedFaces']
    fixed={rel(p):sha(p) for p in [HERE,GUARD,archive,LENS,CHEEK,MANIFEST,original,*(ROOT/'worker/studio_worker').glob('*.py')]}
    fixed.update(guard['sources'])
    regions={k:native(poly) for k,poly in CORES.items()}
    lens=read(LENS); v=lens['referenceView']
    assert [v['width'],v['height']]==[800,600]
    extra={'blueLens':native([(v['cropX']+x/v['magnification'],v['cropY']+y/v['magnification']) for x,y in lens['reference']]),'rearCheek':read(CHEEK)['visibleCheek']}
    boxes={}
    for f in detection['faces']:
        assert len(f['mesh'])==478
        x,y=f['x'],f['y']; w,h=SIZE
        boxes[f['id']]=[int(x*w),int(y*h),int(np.ceil((x+f['width'])*w)),int(np.ceil((y+f['height'])*h))]
    run=ROOT/'.run'/('r66-portrait-'+uid())
    (run/'originals').mkdir(parents=True)
    shutil.copyfile(original,run/'originals/group-four.jpg')
    cases=[]
    for mode,items in [('base',[(0,None)]),('zero',[(i,None) for i in range(1,7)]),('accepted',POS),('direct',NEG)]:
        for num,feature in items:
            fid=f'face-{num}' if num else None
            name=mode+(f'-{num}' if num else '')+('-'+feature if feature else '')
            targets=[];error=''
            if num:
                plan=next(c for c in guard['cases'] if c['id']==fid)
                error=plan['decisions'][feature or 'zero']
                assert bool(error)==(mode=='direct')
                targets=copy.deepcopy(plan['targets'])
                for t in targets:
                    if t['feature']==feature:t['amount']=.10
                assert len(targets)==7 and sum(t['amount']!=0 for t in targets)==int(bool(feature))
            cases.append(dict(name=name,mode=mode,owner=fid,feature=feature,guardError=error,targets=targets))
    save('guard.json',guard)
    p=dict(created=datetime.now().astimezone().isoformat(),run=rel(run),source=sample,protected=fixed,guardHash=sha(OUT/'guard.json'),
        cores=regions,extra=extra,rectangles=read(CHEEK)['probes'],detectionBoxes=boxes,cases=cases,
        criteria='Native RGB vs no-target Worker export. Each nonzero accepted edit must change its own core. All other visible cores, their probes, and the partial head must remain identical. Detection boxes reported separately. Zero must match everywhere. Direct cases test frontend-rejected geometry in the Worker only.',
        coreNotes='Independent non-overlapping visible cores in source pixels. Partial-7 is a cropped head at top, not an additional complete face. Blue lens and rear cheek are separate archived R43 annotations. Boxes are half-open.')
    save('protocol.json',p)
    (OUT/'protocol.sha256').write_text(sha(OUT/'protocol.json')+'\n',encoding='ascii')
    return p

def verify(p):
    assert sha(OUT/'protocol.json')==(OUT/'protocol.sha256').read_text().strip()
    assert sha(OUT/'guard.json')==p['guardHash']
    for path,h in p['protected'].items():assert sha(ROOT/path)==h,path
    run=ROOT/p['run']
    assert run.parent==ROOT/'.run' and run.name.startswith('r66-portrait-')
    assert sha(run/'originals/group-four.jpg')==p['source']['sha256']
    return run

def execute(p):
    run=verify(p)
    sys.path.insert(0,str(ROOT/'worker'))
    from studio_worker.rendering import execute_task
    from studio_worker.recipe import DEFAULTS
    from studio_worker.config import Limits
    data=run/'originals/group-four.jpg'
    photo=uid(); records=[]
    (OUT/'tasks').mkdir(exist_ok=True)
    for c in p['cases']:
        recipe=copy.deepcopy(DEFAULTS)
        recipe['source']=dict(photoId=photo,originalSha256=p['source']['sha256'],orientation=1)
        recipe['geometry']['targets']=copy.deepcopy(c['targets'])
        job,attempt=uid(),uid()
        task=dict(job=dict(id=job,type='EXPORT',photoId=photo,revisionId=uid(),request=dict(recipe=recipe,options=dict(format='PNG',quality=95))),
                  input=dict(storageKey='originals/group-four.jpg',size=data.stat().st_size,sha256=p['source']['sha256']),
                  attemptId=attempt,leaseToken=uid(),outputPrefix=f'tmp/{job}/{attempt}/')
        name=c['name'];save('tasks/'+name+'.json',task)
        start=time.perf_counter(); stages=[]
        result=execute_task(task,run,Limits(memory_bytes=768*1024**2,max_seconds=120),lambda k,v:stages.append(k))
        item=result['outputs'][0];path=run/item['tempKey']
        assert sha(path)==item['sha256'] and item['mime']=='image/png' and item['role']=='EXPORT'
        assert ('GEOMETRY' in stages)==bool(c['feature'])
        rec=dict(name=name,path=rel(path),taskSha256=sha(OUT/'tasks'/(name+'.json')),seconds=time.perf_counter()-start,result=result,geometrySteps=stages.count('GEOMETRY'))
        records.append(rec);save('exports.json',records)
        print(name,round(rec['seconds'],2),flush=True)
    verify(p)

def region_stats(delta,region):
    if isinstance(region,list):
        l,t,r,b=region
        sub=delta[t:b,l:r]
    else:
        l,t,r,b=region.getbbox()
        sub=delta[t:b,l:r][np.asarray(region.crop((l,t,r,b)),dtype=bool)]
    return dict(pixels=int(sub.size),changed=int(np.count_nonzero(sub)),maxChannel=int(sub.max()))

def load_export(rec):
    path=ROOT/rec['path']
    assert sha(path)==rec['result']['outputs'][0]['sha256']
    assert sha(OUT/'tasks'/(rec['name']+'.json'))==rec['taskSha256']
    im=Image.open(path);im.load()
    assert im.mode=='RGB' and im.size==SIZE
    return im

def delta_image(a,b):
    x,y,z=ImageChops.difference(a,b).split()
    return ImageChops.lighter(x,ImageChops.lighter(y,z))

def analyze(p):
    verify(p)
    records=read(OUT/'exports.json')
    base=load_export(records[0]);masks={k:polygon(v) for k,v in p['cores'].items()}
    combined=Image.new('1',SIZE)
    for mask in masks.values():
        assert ImageChops.logical_and(combined,mask).getbbox() is None
        combined=ImageChops.logical_or(combined,mask)
    extra={k:polygon(v) for k,v in p['extra'].items()};extra.update(p['rectangles'])
    owners={'blueLens':'face-1','rearCheek':'face-3','rearGreenLensCore':'face-3','foregroundBlueLensCore':'face-1','otherPersonsCheek':'face-2'}
    rows=[]
    for c,rec in zip(p['cases'],records,strict=True):
        assert c['name']==rec['name']
        task=read(OUT/'tasks'/(c['name']+'.json'))
        assert task['job']['request']['recipe']['geometry']==dict(targets=c['targets'],manualControlPoints=[])
        im=load_export(rec);assert im.info['icc_profile']==base.info['icc_profile']
        diff=delta_image(base,im);delta=np.asarray(diff)
        stats=lambda source:{k:region_stats(delta,v) for k,v in source.items()}
        cores,probes,boxes=map(stats,[masks,extra,p['detectionBoxes']])
        owner=c['owner'];hits=[k for k,v in cores.items() if k!=owner and v['changed']]
        hits.extend(k for k,v in probes.items() if owners[k]!=owner and v['changed'])
        n=int(np.count_nonzero(delta));own=cores[owner]['changed'] if owner else 0
        ok=(n==0) if not c['feature'] else (own>0 and not hits)
        row=dict(name=c['name'],mode=c['mode'],owner=owner,feature=c['feature'],allChanged=n,bbox=diff.getbbox(),maxChannel=int(delta.max()),
                 ownerCoreChanged=own,visibleCores=cores,probes=probes,unselectedHits=hits,detectorBoxes=boxes,passedPixels=ok,
                 pngMatchesBaseline=rec['result']['outputs'][0]['sha256']==records[0]['result']['outputs'][0]['sha256'])
        rows.append(row)
        print(c['name'],n,own,hits,'probes', {k:v['changed'] for k,v in probes.items() if v['changed']},'boxes',{k:v['changed'] for k,v in boxes.items() if v['changed'] and k!=owner})
    save('report.json',dict(protocolSha256=sha(OUT/'protocol.json'),exportsSha256=sha(OUT/'exports.json'),probeOwners=owners,rows=rows,
       positivePassed=sum(r['passedPixels'] for r in rows if r['mode']=='accepted'),zeroPassed=sum(r['passedPixels'] for r in rows if r['mode']=='zero'),
       directWithOtherPersonChanges=[r['name'] for r in rows if r['mode']=='direct' and r['unselectedHits']],peakMiB=getattr(psutil.Process().memory_info(),'peak_wset',0)/1024**2))
    verify(p)

if __name__=='__main__':
    if not __debug__:raise ValueError('Run without -O')
    proc=psutil.Process();proc.cpu_affinity(proc.cpu_affinity()[:2]);proc.nice(psutil.BELOW_NORMAL_PRIORITY_CLASS if os.name=='nt' else 10)
    if sys.argv[1]=='run':
        protocol=freeze();execute(protocol);analyze(protocol)
    elif sys.argv[1]=='analyze':analyze(read(OUT/'protocol.json'))
    else:raise ValueError('run or analyze')
