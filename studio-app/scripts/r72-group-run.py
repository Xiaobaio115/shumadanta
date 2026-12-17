"""R72 professional selection regression. Only the local production child renders images."""
from pathlib import Path
import os,sys,hashlib,json,uuid,time,subprocess,shutil
from datetime import datetime
sys.dont_write_bytecode=True
root=Path(__file__).resolve().parents[1];out=root/'verification/r72-group';old=root/'verification/r70-group'
uid=lambda:str(uuid.uuid4())
rel=lambda p:p.relative_to(root).as_posix()
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
read=lambda p:json.loads(p.read_text('utf-8-sig'))
def save(p,d):p.write_text(json.dumps(d,ensure_ascii=False,indent=2,allow_nan=False)+'\n',encoding='utf8')

def main():
    folder=root/'.run'/('r72-group-'+uid());snap=folder/'fixture';out.mkdir(exist_ok=True)
    for d in [folder/'tasks',folder/'originals',snap/'tests']:d.mkdir(parents=True)
    print(rel(folder),flush=True)
    os.environ.update(TEMP=str(folder),TMP=str(folder),PYTHONDONTWRITEBYTECODE='1',OPENBLAS_NUM_THREADS='1',NODE_PATH=str(root/'frontend/node_modules'))
    os.environ.pop('NODE_COMPILE_CACHE',None)
    js=root/'scripts/r72-group-recipes.cjs';src=root/'verification/r25-samples/group-four.jpg'
    inputs=[src,js,Path(__file__).resolve(),root/'verification/r40-beauty-sampling-live/group-actual-face-landmarks.json',root/'verification/r66-portrait/protocol.json',root/'scripts/r70-group-measure.py',*old.glob('*.*'),*(root/'worker/studio_worker').glob('*.py')]
    hashes={rel(p):sha(p) for p in inputs if p.is_file()}
    prior=read(old/'jobs.json');assert sha(old/'recipes.json')==prior['planSha256']
    for p in [src,*inputs[3:5]]:assert sha(p)==prior['hashes'][rel(p)]
    for p in [*(root/'frontend/src').rglob('*.ts'),root/'frontend/tests/face-detection.fixture.ts']:
        dest=snap/p.relative_to(root/'frontend');dest.parent.mkdir(exist_ok=True,parents=True);shutil.copyfile(p,dest)
    plan=json.loads(subprocess.check_output(['node',str(js)],cwd=snap,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0)))
    hashes.update(plan['sources']);save(folder/'plan.json',plan)
    changed=[p for p in plan['sources'] if hashes[p]!=prior['hashes'].get(p)]
    print('TS changes from R70',changed,flush=True)
    for k,v in plan['cases'].items():print(k,v['order'],v['shared'],v.get('action'),flush=True)
    routes={k:c['recipe'] for k,c in plan['cases'].items()};routes.update(plan['controls']);routes['base']=read(old/'recipes.json')['cases']['base']['recipe']
    info=dict(run=rel(folder),created=datetime.now().astimezone().isoformat(),hashes=hashes,planSha256=sha(folder/'plan.json'),changedFrontend=changed,results={})
    image=folder/'originals'/src.name;shutil.copyfile(src,image)
    assert sha(image)==routes['base']['source']['originalSha256']
    sys.path.insert(0,str(root/'worker'))
    from studio_worker.process import ChildProcess
    from studio_worker.config import Settings,Limits
    settings=Settings(folder,'http://127.0.0.1:1','','r72-group-offline',Limits());basis=uid()
    for tag in ['base','reverse','reverseAll','forward','together','legacyReverse','legacyForward','forwardAll','mixed','reverseMixed','forwardOff1','forwardOff3','reverseOff1','reverseOff3']:
        recipe=routes[tag];jid,attempt=uid(),uid()
        task=dict(job=dict(id=jid,type='EXPORT',photoId=recipe['source']['photoId'],revisionId=basis,request=dict(recipe=recipe,options=dict(format='PNG',quality=95))),input=dict(storageKey='originals/'+src.name,size=image.stat().st_size,sha256=hashes[rel(src)]),outputPrefix=f'tmp/{jid}/{attempt}/',attemptId=attempt)
        request=folder/'tasks'/(tag+'.json');save(request,task)
        start=time.monotonic();child=ChildProcess(task,settings,start+310)
        try:
            child.process.wait(timeout=315);child.reader.join(timeout=5);events=child.drain()
            assert child.process.returncode==0 and child.failure is None and not child.reader.is_alive(),(tag,child.failure)
            assert not any(e['event']=='error' for e in events),(tag,events[-1])
            result,=[e for e in events if e['event']=='result']
        finally:child.close()
        item,=result['outputs'];png=folder/item['tempKey'];assert png.resolve().is_relative_to(folder)
        assert sha(png)==item['sha256'] and item['role']=='EXPORT' and item['mime']=='image/png' and (item['width'],item['height'])==(3088,2316)
        info['results'][tag]=dict(task=rel(request),taskSha256=sha(request),png=rel(png),result=result,seconds=round(time.monotonic()-start,3))
        save(folder/'jobs.json',info);print(tag,info['results'][tag]['seconds'],item['sha256'][:14],flush=True)
    assert set(routes)==set(info['results'])
    for path,h in hashes.items():assert sha(root/path)==h,path
    save(out/'recipes.json',plan);save(out/'jobs.json',info)
if __name__=='__main__':main()
