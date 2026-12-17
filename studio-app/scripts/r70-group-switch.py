"""One checkbox changed at a time. Requires r70-group-run.py outputs."""
import copy,hashlib,json,os,sys,time,uuid
from pathlib import Path
sys.dont_write_bytecode=True
root=Path(__file__).resolve().parents[1];out=root/'verification/r70-group'
read=lambda p:json.loads(p.read_text('utf-8-sig'))
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
rel=lambda p:p.relative_to(root).as_posix()
uid=lambda:str(uuid.uuid4())
def save(p,data):p.write_text(json.dumps(data,ensure_ascii=False,allow_nan=False,indent=2)+'\n',encoding='utf8')
folder=root/'.run'/('r70-group-switch-'+uid());(folder/'originals').mkdir(parents=True);(folder/'tasks').mkdir()
os.environ.update(TEMP=str(folder),TMP=str(folder),PYTHONDONTWRITEBYTECODE='1')
sys.path.insert(0,str(root/'worker'))
from studio_worker.process import ChildProcess
from studio_worker.config import Settings,Limits
settings=Settings(folder,'http://127.0.0.1:1','','r70-group-offline',Limits())
orig=read(out/'jobs.json');src=root/'verification/r25-samples/group-four.jpg'
assert sha(src)==orig['hashes'][rel(src)]
for path,h in orig['hashes'].items(): assert sha(root/path)==h,path
(folder/'originals'/src.name).write_bytes(src.read_bytes())
plan={'cases':{},'details':[]}
control=read(root/orig['results']['separate']['task']);together=read(root/orig['results']['together']['task'])
info=dict(run=rel(folder),hashes={rel(p):sha(p) for p in [Path(__file__).resolve(),root/'frontend/src/components/SharedFaceProtection.vue',out/'recipes.json']},results={})
for i,n in enumerate([1,3]):
    tag=f'check{n}';task=copy.deepcopy(control);recipe=task['job']['request']['recipe']
    recipe['localAdjustments'][i]['params']['sharedProtection']=together['job']['request']['recipe']['localAdjustments'][i]['params']['sharedProtection']
    assert recipe['localAdjustments'][i]==together['job']['request']['recipe']['localAdjustments'][i]
    plan['cases'][tag]=dict(recipe=recipe)
    jid,attempt=uid(),uid();task['job']['id']=jid;task.update(outputPrefix=f'tmp/{jid}/{attempt}/',attemptId=attempt)
    request=folder/'tasks'/(tag+'.json');save(request,task)
    start=time.monotonic();child=ChildProcess(task,settings,start+310)
    try:
        child.process.wait(timeout=315);child.reader.join(timeout=5);events=child.drain()
        assert child.process.returncode==0 and child.failure is None and not child.reader.is_alive()
        result,=[e for e in events if e['event']=='result']
    finally:child.close()
    item,=result['outputs'];path=folder/item['tempKey'];assert path.resolve().is_relative_to(folder) and sha(path)==item['sha256']
    assert item['role']=='EXPORT' and item['mime']=='image/png'
    info['results'][tag]=dict(case=tag,task=rel(request),taskSha256=sha(request),png=rel(path),result=result,seconds=round(time.monotonic()-start,3))
    print(tag,rel(path),flush=True)
save(out/'switch-recipes.json',plan);info['planSha256']=sha(out/'switch-recipes.json');save(out/'switch-jobs.json',info)
