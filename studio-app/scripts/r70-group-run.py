"""Offline replay only. Run from studio-app with .venv/Scripts/python.exe -B -X utf8 scripts/r70-group-run.py"""
from pathlib import Path
from datetime import datetime
import hashlib, json, os, shutil, subprocess, sys, time, uuid
sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT/'verification/r70-group'
SRC = ROOT/'verification/r25-samples/group-four.jpg'
R40 = ROOT/'verification/r40-beauty-sampling-live'
PROTO = ROOT/'verification/r66-portrait/protocol.json'
JS = ROOT/'scripts/r70-group-recipes.cjs'
uid = lambda: str(uuid.uuid4())
sha = lambda p: hashlib.sha256(p.read_bytes()).hexdigest()
rel = lambda p: p.relative_to(ROOT).as_posix()
read = lambda p: json.loads(p.read_text('utf-8-sig'))

def save(p,obj):
    p.write_text(json.dumps(obj,ensure_ascii=False,allow_nan=False,indent=2)+'\n',encoding='utf8')

def run():
    folder=ROOT/'.run'/('r70-group-'+uid())
    folder.mkdir(); (folder/'originals').mkdir(); (folder/'tasks').mkdir()
    OUT.mkdir(exist_ok=True)
    print(rel(folder),flush=True)
    os.environ.update(TEMP=str(folder),TMP=str(folder),PYTHONDONTWRITEBYTECODE='1',OPENBLAS_NUM_THREADS='1')
    sys.path.insert(0,str(ROOT/'worker'))
    from studio_worker.process import ChildProcess
    from studio_worker.config import Settings,Limits
    settings=Settings(folder,'http://127.0.0.1:1','','r70-group-offline',Limits())
    plan=json.loads(subprocess.check_output(['node',str(JS)],cwd=ROOT,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0)))
    image=folder/'originals'/SRC.name
    source=read(PROTO)['source']; assert source['localPath']==rel(SRC)
    assert sha(SRC)==source['sha256']==plan['cases']['balanced']['recipe']['source']['originalSha256']
    shutil.copyfile(SRC,image)
    files=[Path(__file__).resolve(),JS,PROTO,SRC,R40/'group-actual-face-landmarks.json',R40/'group-full-six-beauty-balanced-saved-recipe.json',
           ROOT/'frontend/src/components/DetailLoupe.vue',*sorted((ROOT/'worker/studio_worker').glob('*.py'))]
    hashes={rel(p):sha(p) for p in files}; hashes.update(plan['sources'])
    info=dict(run=rel(folder),created=datetime.now().astimezone().isoformat(),python=sys.version,hashes=hashes,results={})
    save(folder/'plan.json',plan); info['planSha256']=sha(folder/'plan.json')
    basis=uid()
    def job(name,detail=None):
        case=plan['cases'][name]; recipe=case['recipe']; photo=recipe['source']['photoId']
        tag=name; req=dict(recipe=recipe)
        if detail:
            tag+='-'+detail['location']
            req.update(previewQuality='EXACT',maxEdge=256,detailRegion=detail['point'],draftHash=case['draftHash'],basisRevisionId=basis)
        else: req['options']=dict(format='PNG',quality=95)
        jid,attempt=uid(),uid()
        task=dict(job=dict(id=jid,type='PREVIEW' if detail else 'EXPORT',photoId=photo,revisionId=basis,request=req),
                  input=dict(storageKey='originals/'+SRC.name,size=image.stat().st_size,sha256=source['sha256']),
                  outputPrefix=f'tmp/{jid}/{attempt}/',attemptId=attempt)
        request=folder/'tasks'/(tag+'.json');save(request,task)
        start=time.monotonic(); child=ChildProcess(task,settings,start+310)
        try:
            child.process.wait(timeout=315); child.reader.join(timeout=5); events=child.drain()
            assert child.process.returncode==0 and child.failure is None and not child.reader.is_alive(), (tag,child.failure)
            assert not any(e['event']=='error' for e in events),(tag,events[-1])
            result,=[e for e in events if e['event']=='result']
        finally: child.close()
        item,=result['outputs']; path=folder/item['tempKey']; m=result['metrics']
        assert path.resolve().is_relative_to(folder) and item['sha256']==sha(path) and item['mime']=='image/png'
        assert item['role']==task['job']['type'] and (item['width'],item['height'])==((256,256) if detail else (3088,2316))
        if detail:
            assert m['detailRegion']==detail['box'] and m['effectivePreviewQuality']=='EXACT'
            assert (m['workingWidth'],m['workingHeight'])==(3088,2316)
        info['results'][tag]=dict(case=name,task=rel(request),taskSha256=sha(request),png=rel(path),result=result,seconds=round(time.monotonic()-start,3))
        save(folder/'jobs.json',info)
        print(tag,info['results'][tag]['seconds'],flush=True)
    for name in plan['cases']: job(name)
    for d in plan['details']: job(d['id'],d)
    assert sha(image)==source['sha256']
    for p,h in hashes.items(): assert sha(ROOT/p)==h,p
    save(OUT/'jobs.json',info); save(OUT/'recipes.json',plan)

if __name__=='__main__': run()
