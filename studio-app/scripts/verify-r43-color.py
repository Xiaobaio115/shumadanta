"""Frozen A16 CPU comparison: no browser, desktop or production data writes."""
from pathlib import Path
import copy, datetime, hashlib, io, json, math, os, shutil, subprocess, sys, time, uuid

ROOT = Path(__file__).resolve().parents[1]
def sha(path):
    h = hashlib.sha256()
    with Path(path).open('rb') as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b''): h.update(chunk)
    return h.hexdigest()
def write(path, value): Path(path).write_text(json.dumps(value, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
def now(): return datetime.datetime.now(datetime.timezone.utc).isoformat()

if '--execute-task' in sys.argv:
    payload = json.loads(Path(sys.argv[2]).read_text(encoding='utf-8'))
    sys.path.insert(0, payload['source'])
    from studio_worker.rendering import execute_task
    from studio_worker.config import Limits
    write(payload['result'], execute_task(payload['task'], Path(payload['data']), Limits()))
    raise SystemExit(0)

import numpy as np
from PIL import Image, ImageCms
RUN = ROOT / '.run' / ('r43-color-' + str(uuid.uuid4()))
RUN.mkdir(); DATA = RUN / 'data'; (DATA / 'originals').mkdir(parents=True)
SOURCE = RUN / 'source'; SOURCE.mkdir()
contract_path = ROOT / 'contracts/R43-A16-COLOR-TOLERANCES-v2.json'
contract = json.loads(contract_path.read_text(encoding='utf-8'))
shutil.copyfile(contract_path, RUN / contract_path.name)
shutil.copyfile(__file__, RUN / 'runner.py')
source_hashes = {}
for p in sorted((ROOT / 'worker/studio_worker').glob('*.py')):
    target = SOURCE / 'studio_worker' / p.name; target.parent.mkdir(exist_ok=True)
    shutil.copyfile(p, target); source_hashes[str(p.relative_to(ROOT))] = sha(p)
sys.path.insert(0, str(SOURCE))
from studio_worker.recipe import DEFAULTS, PARAMS

report = {'status':'running','startedAt':now(),'runDir':str(RUN.relative_to(ROOT)),
          'scope':'Frozen A16 CPU comparison only; not whole-stage or display certification',
          'contract':{'path':str(contract_path.relative_to(ROOT)),'sha256':sha(contract_path),'frozenAt':contract['frozenAt']},
          'workerSources':source_hashes, 'cases':[], 'controls':[], 'errors':[],
          'runtime':{'python':sys.version,'pillow':Image.__version__,'numpy':np.__version__}}

def tree(directory):
    return {str(p.relative_to(ROOT)):sha(p) for p in sorted(directory.rglob('*')) if p.is_file()}
protected = {name:tree(ROOT/name) for name in ['data','backend/target','frontend/dist']}
report['protectedBefore'] = protected
write(RUN/'report.json',report)
env = {**os.environ,'PYTHONDONTWRITEBYTECODE':'1','PYTHONIOENCODING':'utf-8','OMP_NUM_THREADS':'1','OPENBLAS_NUM_THREADS':'1',
       'TEMP':str(RUN),'TMP':str(RUN),'TMPDIR':str(RUN)}
ICC = ImageCms.ImageCmsProfile(ImageCms.createProfile('sRGB')).tobytes()

def chart():
    colors = [(115,82,68),(194,150,130),(98,122,157),(87,108,67),(133,128,177),(103,189,170),
      (214,126,44),(80,91,166),(193,90,99),(94,60,108),(157,188,64),(224,163,46),
      (56,61,150),(70,148,73),(175,54,60),(231,199,31),(187,86,149),(8,133,161),
      (243,243,242),(200,200,200),(160,160,160),(122,122,121),(85,85,85),(52,52,52)]
    arr=np.empty((1280,1920,3),dtype=np.uint8)
    for i,c in enumerate(colors): arr[(i//6)*256:(i//6+1)*256,(i%6)*320:(i%6+1)*320]=c
    ramp=np.rint(np.linspace(0,255,1920)).astype(np.uint8)
    arr[1024:1216]=np.stack([ramp,np.roll(ramp,640),ramp[::-1]],axis=-1)
    arr[1216:]=np.where((np.arange(1920)%2)[:,None],np.array([240,120,30]),np.array([20,100,210])).astype(np.uint8)
    return arr

base=chart()
fixtures=[]
for spec in contract['fixtures']:
    spec=copy.deepcopy(spec)
    if 'path' in spec:
        original=ROOT/spec['path']; assert sha(original)==spec['sha256']
        dest=DATA/'originals'/original.name; shutil.copyfile(original,dest)
        import rawpy
        with rawpy.RawPy() as raw:
            raw.open_file(str(dest)); sizes=raw.sizes
            spec['orientation']={0:1,1:2,2:4,3:3,4:5,5:8,6:6,7:7}[sizes.flip]
            spec['orientedSize']=[sizes.height,sizes.width] if spec['orientation'] in [5,6,7,8] else [sizes.width,sizes.height]
        spec['raw']=True
    else:
        arr=base.copy(); fmt='JPEG' if spec['id']=='oriented-chart' else 'PNG'
        if spec['id']=='transparent-chart':
            alpha=np.full(base.shape[:2],255,np.uint8)
            alpha[:,480:960]=np.rint(np.linspace(0,255,480)).astype(np.uint8)
            yy,xx=np.ogrid[:1280,:1920]; alpha[(xx-1440)**2+(yy-640)**2<280**2]=0
            alpha[:,0:160]=0
            arr=np.dstack([arr,alpha]); arr[alpha==0,:3]=[255,0,0]
        dest=DATA/'originals'/(spec['id']+('.jpg' if fmt=='JPEG' else '.png'))
        exif=Image.Exif(); exif[274]=spec['orientation']
        Image.fromarray(arr).save(dest,format=fmt,icc_profile=ICC,exif=exif,**({'quality':95,'subsampling':0} if fmt=='JPEG' else {}))
        spec['orientedSize']=list(reversed(spec['size'])) if spec['orientation']==6 else spec['size']
        spec['raw']=False
    spec.update(storageKey=str(dest.relative_to(DATA)).replace('\\','/'),sha256=sha(dest),size=dest.stat().st_size,photoId=str(uuid.uuid4()))
    fixtures.append(spec)
write(RUN/'fixtures.json',fixtures)

def task_for(spec, recipe, kind, quality='EXACT', edge=1600, fmt='PNG'):
    job=str(uuid.uuid4()); attempt=str(uuid.uuid4())
    return {'job':{'id':job,'type':kind,'photoId':spec['photoId'],'revisionId':str(uuid.uuid4()),
        'request':{'recipe':copy.deepcopy(recipe),'previewQuality':quality,'maxEdge':edge,'options':{'format':fmt,'quality':95}}},
        'input':{k:spec[k] for k in ['storageKey','sha256','size']},
        'outputPrefix':f'tmp/{job}/{attempt}/','attemptId':attempt,'leaseToken':str(uuid.uuid4())}

def execute(task, directory, label):
    request=directory/(label+'-task.json'); result=directory/(label+'-result.json')
    write(request,{'source':str(SOURCE),'data':str(DATA),'task':task,'result':str(result)})
    started=time.monotonic()
    completed=subprocess.run([sys.executable,'-B','-X','utf8',str(Path(__file__).resolve()),'--execute-task',str(request)],
        cwd=RUN,env=env,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,encoding='utf-8',timeout=300,
        creationflags=subprocess.CREATE_NO_WINDOW if os.name=='nt' else 0)
    (directory/(label+'.log')).write_text(completed.stdout+'\n'+completed.stderr,encoding='utf-8')
    if completed.returncode: raise RuntimeError(f'{label} worker failed: {completed.stderr[-1200:]}')
    value=json.loads(result.read_text(encoding='utf-8')); value['elapsedSeconds']=round(time.monotonic()-started,3)
    output=DATA/value['outputs'][0]['tempKey']; assert sha(output)==value['outputs'][0]['sha256']
    return output,value

def inspect(path):
    with Image.open(path) as im:
        im.load(); icc=im.info.get('icc_profile',b''); orientation=im.getexif().get(274,1)
        assert icc and 'sRGB' in ImageCms.getProfileDescription(ImageCms.ImageCmsProfile(io.BytesIO(icc))) and orientation==1, 'Missing sRGB profile or stale orientation'
        return {'size':list(im.size),'mode':im.mode,'orientation':orientation,
          'pixelsSha256':hashlib.sha256(im.tobytes()).hexdigest(),
          'iccSha256ExceptCreation':hashlib.sha256(icc[:24]+b'\0'*12+icc[36:]).hexdigest(), 'sha256':sha(path)}

def statistics(left,right):
    assert left.shape==right.shape, (left.shape,right.shape)
    delta=np.abs(left.astype(np.int16)-right.astype(np.int16))
    return {'mean':float(delta.mean()),'p99':float(np.quantile(delta,.99)),'max':int(delta.max())}
def within(stats,bounds,prefix):
    return all(stats[k]<=bounds[prefix+k[0].upper()+k[1:]] for k in ['mean','p99','max'])
def composite(a,value):
    if a.shape[2]==3:return a
    rgb=a[...,:3].astype(np.float64); alpha=a[...,3:4].astype(np.float64)/255
    return np.rint(rgb*alpha+value*(1-alpha)).astype(np.uint8)
def expected_size(spec,recipe,edge=None,fast=False):
    w,h=spec['orientedSize']
    if fast:
        thumb=Image.new('L',(w,h));thumb.thumbnail((edge,edge),Image.Resampling.LANCZOS);w,h=thumb.size
    c=recipe['framing']['crop']
    l=min(w-1,math.floor(c['x']*w));t=min(h-1,math.floor(c['y']*h))
    r=min(w,max(l+1,math.ceil((c['x']+c['width'])*w)));b=min(h,max(t+1,math.ceil((c['y']+c['height'])*h)))
    size=(r-l,b-t)
    if recipe['framing']['rotateQuarterTurns']%2:size=size[::-1]
    if edge:
        im=Image.new('L',size);im.thumbnail((edge,edge),Image.Resampling.LANCZOS);size=im.size
    return list(size)

def run_case(spec,recipe_name,edge):
    name=f"{spec['id']}-{recipe_name}-{edge}"; directory=RUN/name;directory.mkdir()
    recipe=copy.deepcopy(DEFAULTS)
    recipe['source']={'photoId':spec['photoId'],'originalSha256':spec['sha256'],'orientation':spec['orientation']}
    params={**PARAMS,**contract['recipes'][recipe_name]}
    recipe['colorNodes']=[{'id':'color-1','kind':'BASIC_COLOR','version':1,'enabled':True,'params':params}]
    if recipe_name=='combinedCropRotate':recipe['framing']=copy.deepcopy(contract['framing'])
    write(directory/'recipe.json',recipe)
    row={'id':name,'passed':False,'recipeSha256':sha(directory/'recipe.json'),'sourceSha256':spec['sha256'],'checks':{},'metrics':{}}
    report['cases'].append(row);write(RUN/'report.json',report)
    png,full=execute(task_for(spec,recipe,'EXPORT'),directory,'export')
    again,_=execute(task_for(spec,recipe,'EXPORT'),directory,'export-fresh-process')
    info=inspect(png);repeat=inspect(again)
    row['fullPNG']={'first':info,'freshProcess':repeat}
    row['checks']['fullDimensions']=info['size']==expected_size(spec,recipe)
    row['checks']['repeatPNG']=info['pixelsSha256']==repeat['pixelsSha256'] and info['iccSha256ExceptCreation']==repeat['iccSha256ExceptCreation']
    previews={}
    for quality in ['EXACT','FAST']:
        path,result=execute(task_for(spec,recipe,'PREVIEW',quality,edge),directory,quality.lower())
        output=inspect(path);m=result['metrics'];row['metrics'][quality]=m
        is_fast=quality=='FAST' and not spec['raw'] and not (spec['id']=='transparent-chart' and recipe_name=='combinedCropRotate')
        row['checks'][quality+'Dimensions']=output['size']==expected_size(spec,recipe,edge,is_fast)
        row['checks'][quality+'Mode']=m['effectivePreviewQuality']==('FAST' if is_fast else 'EXACT')
        if spec['raw']:row['checks'][quality+'RawWorkingSize']=[m['workingWidth'],m['workingHeight']]==spec['orientedSize']
        with Image.open(png) as original:
            reference=original.copy();reference.thumbnail(tuple(output['size']) if is_fast and recipe_name=='combinedCropRotate' else (edge,edge),Image.Resampling.LANCZOS)
            # Only compensate integer aspect rounding, at most one pixel. No general warping or upscaling.
            if list(reference.size)!=output['size']:
                assert max(abs(reference.size[i]-output['size'][i]) for i in [0,1])<=1
                reference=reference.resize(tuple(output['size']),Image.Resampling.LANCZOS)
            a=np.array(reference)
        with Image.open(path) as im:b=np.array(im)
        previews[quality]=b
        comparisons={f'composite{v}':statistics(composite(a,v),composite(b,v)) for v in [0,128,255]}
        rgb=statistics(a[...,:3],b[...,:3]);comparisons['rgb']=rgb
        if is_fast:
            bounds=contract['tolerances8bit']['fastApprox']
            # Hidden RGB is not visible; use the three composites for RGBA color acceptance.
            row['checks'][quality+'Color']=all(within(v,bounds,'rgb') for k,v in comparisons.items() if k!='rgb' or b.shape[2]==3)
        elif b.shape[2]==4:row['checks'][quality+'Color']=rgb['max']==0
        else:row['checks'][quality+'Color']=within(rgb,contract['tolerances8bit']['exactRGBjpeg95'],'rgb')
        if b.shape[2]==4:
            alpha=statistics(a[...,3],b[...,3]);comparisons['alpha']=alpha
            row['checks'][quality+'Alpha']=within(alpha,contract['tolerances8bit']['fastApprox'],'alpha') if is_fast else alpha['max']==0
        row[quality]={'output':output,'comparisons':comparisons}
        Image.fromarray(a).save(directory/(quality.lower()+'-reference.png'))
    if spec['raw']:row['checks']['rawFASTequalsEXACT']=np.array_equal(previews['FAST'],previews['EXACT'])
    if spec['id']=='transparent-chart':
        jpg,_=execute(task_for(spec,recipe,'EXPORT',fmt='JPEG'),directory,'white-matte')
        with Image.open(png) as im:
            white=Image.new('RGB',im.size,'white');white.paste(im,mask=im.getchannel('A'));white.thumbnail((1600,1600),Image.Resampling.LANCZOS)
        # Compare full-size JPEG so resampling cannot hide a wrong matte. Process strips to limit memory.
        with Image.open(png) as im,Image.open(jpg) as j:
            ref=Image.new('RGB',im.size,'white');ref.paste(im,mask=im.getchannel('A'))
            matte=statistics(np.array(ref),np.array(j))
        row['whiteMatte']=matte;row['checks']['jpegWhiteMatte']=within(matte,contract['tolerances8bit']['jpegWhiteMatte95'],'rgb')
        row['checks']['jpegICC']=bool(inspect(jpg))
    row['passed']=all(row['checks'].values());write(RUN/'report.json',report)
    print(json.dumps({'case':name,'passed':row['passed'],'failed':[k for k,v in row['checks'].items() if not v]},ensure_ascii=False),flush=True)
    return recipe

try:
    for spec in fixtures:
        matrix=[('combinedCropRotate',1600)] if spec['raw'] else [(name,512) for name in contract['recipes']]+[('combinedCropRotate',1600)]
        for name,edge in matrix:
            try:run_case(spec,name,edge)
            except Exception as error:
                report['errors'].append({'case':spec['id']+'-'+name+'-'+str(edge),'error':repr(error)})
                write(RUN/'report.json',report);print(repr(error),flush=True)
    # A fully transparent color change must not affect visible composites or alpha.
    spec=copy.deepcopy(next(f for f in fixtures if f['id']=='transparent-chart'))
    with Image.open(DATA/spec['storageKey']) as im:green=np.array(im)
    green[green[...,3]==0,:3]=[0,255,0]
    dest=DATA/'originals/hidden-green.png';Image.fromarray(green).save(dest,icc_profile=ICC)
    variants=[spec,{**spec,'storageKey':'originals/hidden-green.png','sha256':sha(dest),'size':dest.stat().st_size}]
    control_dir=RUN/'hidden-rgb';control_dir.mkdir()
    for quality in ['EXACT','FAST']:
        arrays=[]
        for i,variant in enumerate(variants):
            recipe=copy.deepcopy(DEFAULTS);recipe['source']={'photoId':variant['photoId'],'originalSha256':variant['sha256'],'orientation':1}
            p,_=execute(task_for(variant,recipe,'PREVIEW',quality,512),control_dir,quality+str(i))
            with Image.open(p) as im:arrays.append(np.array(im))
        checks=[np.array_equal(arrays[0][...,3],arrays[1][...,3])]+[np.array_equal(composite(arrays[0],v),composite(arrays[1],v)) for v in [0,128,255]]
        report['controls'].append({'name':'hiddenRGB-'+quality,'passed':all(checks)})
    # Negative controls prove the numeric comparator rejects brightness/alpha changes.
    probe=np.full((8,8,3),100,np.uint8)
    bad=statistics(probe,probe+40)
    report['controls'].append({'name':'wrong-color-rejected','passed':not within(bad,contract['tolerances8bit']['fastApprox'],'rgb')})
    bad=statistics(probe[...,0],probe[...,0]+100)
    report['controls'].append({'name':'wrong-alpha-rejected','passed':not within(bad,contract['tolerances8bit']['fastApprox'],'alpha')})
finally:
    report['contractUnchanged']=sha(contract_path)==report['contract']['sha256']
    report['sourcesUnchanged']=all(sha(ROOT/p)==h for p,h in source_hashes.items())
    report['inputsUnchanged']=all(sha(DATA/s['storageKey'])==s['sha256'] for s in fixtures)
    report['protectedUnchanged']={name:tree(ROOT/name)==before for name,before in protected.items()}
    report['finishedAt']=now()
    report['status']='passed' if (len(report['cases'])==20 and all(r['passed'] for r in report['cases']) and len(report['controls'])==4 and all(c['passed'] for c in report['controls']) and not report['errors'] and report['contractUnchanged'] and report['sourcesUnchanged'] and report['inputsUnchanged'] and all(report['protectedUnchanged'].values())) else 'failed'
    write(RUN/'report.json',report)
    print(json.dumps({'status':report['status'],'report':str(RUN/'report.json'),'cases':len(report['cases']),'passed':sum(r['passed'] for r in report['cases'])}),flush=True)
sys.exit(0 if report['status']=='passed' else 1)
