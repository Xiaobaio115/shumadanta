"""Replay current automatic sampling from a production INGEST proxy."""
from pathlib import Path
import hashlib,json,os,sys,subprocess,shutil,time,uuid
from PIL import Image
sys.dont_write_bytecode=True
ROOT=Path(__file__).resolve().parents[1]
OUT=ROOT/'verification/r70-group'
REF=ROOT/'.run/r43-overlap-cheek-ddf1d2f2-3c07-4d44-97d5-82a26f5f7230/recipe.json'
DET=ROOT/'verification/r40-beauty-sampling-live/group-actual-face-landmarks.json'
SRC=ROOT/'verification/r25-samples/group-four.jpg'
JS=ROOT/'scripts/r70-group-sampling.cjs'
uid=lambda:str(uuid.uuid4())
rel=lambda p:p.relative_to(ROOT).as_posix()
sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
read=lambda p:json.loads(p.read_text('utf-8-sig'))
def save(p,v):p.write_text(json.dumps(v,ensure_ascii=False,indent=2,allow_nan=False)+'\n',encoding='utf8')

def main():
    folder=ROOT/'.run'/('r70-group-current-'+uid());(folder/'originals').mkdir(parents=True);(folder/'tasks').mkdir()
    print(rel(folder),flush=True); OUT.mkdir(exist_ok=True)
    os.environ.update(TEMP=str(folder),TMP=str(folder),PYTHONDONTWRITEBYTECODE='1',OPENBLAS_NUM_THREADS='1')
    sys.path.insert(0,str(ROOT/'worker'))
    from studio_worker.process import ChildProcess
    from studio_worker.config import Settings,Limits
    settings=Settings(folder,'http://127.0.0.1:1','','r70-group-offline',Limits())
    reference=read(REF);det=read(DET)['detection'];image=folder/'originals'/SRC.name;basis=uid()
    assert sha(REF)=='3fe267fc6f277c319de9e2a73a97ece38c71549dac4ef128c5cd73c47fbb16a2'
    assert sha(SRC)==reference['source']['originalSha256']==det['sourceSha256']
    shutil.copyfile(SRC,image)
    files=[Path(__file__).resolve(),JS,SRC,REF,DET,*sorted((ROOT/'worker/studio_worker').glob('*.py')),
           *(ROOT/f'frontend/src/domain/{name}.ts' for name in ['beauty','beauty-sampling','recipe','face-detection','face-landmarks','skin-region','detail-region','mask-validation'])]
    info=dict(run=rel(folder),hashes={rel(p):sha(p) for p in files},results={})
    def execute(tag,name,kind,req):
        jid,attempt=uid(),uid();task=dict(job=dict(id=jid,type=kind,photoId=reference['source']['photoId'],revisionId=basis,request=req),
           input=dict(storageKey='originals/'+SRC.name,sha256=det['sourceSha256'],size=image.stat().st_size),outputPrefix=f'tmp/{jid}/{attempt}/',attemptId=attempt)
        request=folder/'tasks'/(tag+'.json');save(request,task)
        start=time.monotonic();child=ChildProcess(task,settings,start+310)
        try:
            child.process.wait(timeout=315);child.reader.join(timeout=5);events=child.drain()
            assert child.process.returncode==0 and child.failure is None and not child.reader.is_alive()
            assert not any(e['event']=='error' for e in events),events[-1]
            result,=[e for e in events if e['event']=='result']
        finally:child.close()
        item,=[i for i in result['outputs'] if i['role']==('PROXY' if kind=='INGEST' else kind)]
        path=folder/item['tempKey'];assert path.resolve().is_relative_to(folder) and sha(path)==item['sha256']
        if kind!='INGEST':assert item['mime']=='image/png'
        info['results'][tag]=dict(case=name,task=rel(request),taskSha256=sha(request),png=rel(path),result=result,seconds=round(time.monotonic()-start,3))
        save(folder/'jobs.json',info);print(tag,info['results'][tag]['seconds'],flush=True);return path
    proxy=execute('proxy','proxy','INGEST',dict(pipelineVersion='dual-v2'))
    rgba=folder/'proxy.rgba'
    with Image.open(proxy) as im:
        assert im.size==(1600,1200);rgba.write_bytes(im.convert('RGBA').tobytes())
    payload=dict(proxy=str(rgba),det=det,reference=reference)
    plan=json.loads(subprocess.check_output(['node',str(JS)],input=json.dumps(payload).encode(),cwd=ROOT,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0)))
    save(folder/'plan.json',plan);info['planSha256']=sha(folder/'plan.json')
    for name,case in plan['cases'].items():execute(name,name,'EXPORT',dict(recipe=case['recipe'],options=dict(format='PNG',quality=95)))
    for d in plan['details']:
        name=d['id'];case=plan['cases'][name];tag=name+'-'+d['location']
        execute(tag,name,'PREVIEW',dict(recipe=case['recipe'],draftHash=case['draftHash'],basisRevisionId=basis,previewQuality='EXACT',maxEdge=256,detailRegion=d['point']))
        m=info['results'][tag]['result']['metrics'];assert m['detailRegion']==d['box'] and m['effectivePreviewQuality']=='EXACT'
    assert sha(image)==det['sourceSha256']
    for p,h in info['hashes'].items():assert sha(ROOT/p)==h,p
    save(OUT/'current-jobs.json',info);save(OUT/'current-recipes.json',plan)
if __name__=='__main__':main()
