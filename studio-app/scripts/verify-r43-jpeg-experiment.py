"""Sequential, offline, full-frame JPEG candidate experiment; never promotes itself."""
from pathlib import Path
from datetime import datetime, timezone
import hashlib, importlib.metadata, json, math, os, shutil, socket, subprocess, sys, threading, time, uuid
for key, value in {'OMP_NUM_THREADS':'4','OPENBLAS_NUM_THREADS':'1','MKL_NUM_THREADS':'1','NUMEXPR_NUM_THREADS':'1','PYTHONDONTWRITEBYTECODE':'1'}.items(): os.environ[key]=value
ROOT=Path(__file__).resolve().parents[1]

def sha(path):
    with Path(path).open('rb') as file: return hashlib.file_digest(file, 'sha256').hexdigest()
def load(path): return json.loads(Path(path).read_text('utf8'))
def save(path, data): Path(path).write_text(json.dumps(data, ensure_ascii=False, indent=2)+'\n', encoding='utf8')
def now(): return datetime.now(timezone.utc).isoformat()
def rel(path): return Path(path).relative_to(ROOT).as_posix()
def rec(path): return {'path':rel(path), 'sha256':sha(path)}
def tree(path): return {rel(p):sha(p) for p in sorted(Path(path).rglob('*')) if p.is_file() and '__pycache__' not in p.parts}
def source_hashes(): return {key:value for base in ['worker/studio_worker','frontend/src','backend/src'] for key,value in tree(ROOT/base).items()}
def offline(*args, **kwargs): raise RuntimeError('Network disabled for candidate computation')

if len(sys.argv)>1 and sys.argv[1]=='--child':
    spec=load(sys.argv[2]); ROOT=Path(spec['root'])
    socket.create_connection=socket.socket.connect=socket.socket.connect_ex=offline
    import psutil
    from PIL import Image
    from jpeg_repair_candidates import apply
    stop=threading.Event(); peak=[psutil.Process().memory_info().rss]; start=time.monotonic()
    def watch():
        while not stop.wait(.05):
            peak[0]=max(peak[0], psutil.Process().memory_info().rss)
            if peak[0]>2*1024**3 or time.monotonic()-start>300: os._exit(3)
    threading.Thread(target=watch, daemon=True).start()
    assert Path(spec['input']).stat().st_size <= 100*1024**2
    with Image.open(spec['input']) as opened:
        assert opened.width*opened.height<=25000000
        opened.load(); image=opened.copy(); icc=opened.info.get('icc_profile')
    before=hashlib.sha256(image.tobytes()).hexdigest()
    output=apply(image, spec['candidate'])
    assert output.mode==image.mode and output.size==image.size
    assert image.info.get('icc_profile')==output.info.get('icc_profile')
    assert before==hashlib.sha256(image.tobytes()).hexdigest()
    output.save(spec['output'], 'PNG', icc_profile=icc)
    with Image.open(spec['output']) as saved:
        assert saved.info.get('icc_profile')==icc and saved.size==image.size and saved.mode==image.mode
    result={'status':'passed', 'inputPixelsUnchanged':True, 'size':list(output.size), 'mode':output.mode,
            'iccPreserved':True,'seconds':round(time.monotonic()-start,4),'sampledPeakRssBytes':peak[0],
            'resourceScope':'actual isolated compute process; excludes controller', 'sampleSeconds':.05}
    stop.set(); save(spec['result'], result); sys.exit(0)

from PIL import Image, ImageDraw, ImageCms
import numpy as np
from detail_quality_metrics import degrade, metrics, regions, signal_gate


def controls(run):
    w,h=768,512; y,x=np.indices((h,w)); icc=ImageCms.ImageCmsProfile(ImageCms.createProfile('sRGB')).tobytes()
    arrays={}
    arrays['ramp']=np.stack((32+160*x/(w-1),48+140*y/(h-1),64+100*(x+y)/(w+h-2)),axis=2)
    lines=np.full((h,w),128.); lines[(x%32==8)|(y%32==8)]=160.; lines[(x-y)%63==0]=96.
    arrays['thin-lines']=np.repeat(lines[...,None],3,axis=2)
    texture=128+6*np.sin(2*np.pi*x/4)+6*np.cos(2*np.pi*y/8)
    arrays['low-contrast-texture']=np.repeat(texture[...,None],3,axis=2)
    edges=np.where((x > .7*y+200)[...,None], np.array([232,232,232]), np.array([24,24,24]))
    edges[120:122,100:660]=[128,128,128]; arrays['slanted-edges']=edges
    saturated=np.zeros((h,w,3)); palette=np.array([[224,32,40],[32,208,56],[40,56,224],[224,192,32]])
    saturated[:]=palette[(x>=w//2).astype(int)+2*(y>=h//2).astype(int)]; arrays['saturated-boundaries']=saturated
    records=[]
    for name,a in arrays.items():
        path=run/(name+'-native.png'); im=Image.fromarray(np.rint(np.clip(a,0,255)).astype(np.uint8)); im.save(path,icc_profile=icc)
        records.append({'id':name,'kind':'synthetic-negative-control','reference':rec(path),
                        'contrastGate':name in ['thin-lines','low-contrast-texture']})
    return records


def contrast_ratio(reference, output):
    # Projection onto the original centered luminance tests loss of fine-line
    # and low-amplitude texture contrast, not just a global range/extrema.
    a=np.asarray(reference,dtype=float)@np.array([.2126,.7152,.0722]); b=np.asarray(output,dtype=float)@np.array([.2126,.7152,.0722])
    a-=a.mean(); b-=b.mean(); return float(np.sum(a*b)/np.sum(a*a))


def compute(run,label,input_path,output_path,candidate):
    spec={'root':str(ROOT),'input':str(input_path),'output':str(output_path),'candidate':candidate,'result':str(run/(label+'-result.json'))}
    task=run/(label+'-task.json');save(task,spec)
    result=subprocess.run([sys.executable,'-B','-X','utf8',str(run/'runner.py'),'--child',str(task)],capture_output=True,text=True,encoding='utf8',
                          timeout=330,env={**os.environ,'TMP':str(run),'TEMP':str(run),'TMPDIR':str(run)},
                          creationflags=subprocess.CREATE_NO_WINDOW if os.name=='nt' else 0)
    (run/(label+'.log')).write_text(result.stdout+result.stderr,encoding='utf8')
    if result.returncode: raise RuntimeError(label+' failed: '+result.stderr[-1200:])
    return load(spec['result'])


def sheets(run,scene,case,reference,input_image,outputs):
    panels=[('Reference', reference),('Input '+case['id'],input_image),*outputs]
    result=[]
    for region in regions(*reference.size):
        sheet=Image.new('RGB',(3*256,2*(256+28)),(34,34,34)); draw=ImageDraw.Draw(sheet)
        for i,(label,image) in enumerate(panels):
            xx,yy=(i%3)*256,(i//3)*284
            draw.text((xx+6,yy+7),label,fill=(240,240,240))
            sheet.paste(image.crop(region['box']),(xx,yy+28))
        path=run/(scene['id']+'-'+case['id']+'-'+region['id']+'.png');sheet.save(path,icc_profile=reference.info.get('icc_profile'))
        result.append({**rec(path),'region':region})
    return result


def main():
    protocol_path=ROOT/'contracts/R43-JPEG-REPAIR-EXPERIMENT-v1.json'; protocol=load(protocol_path)
    baseline_path=ROOT/protocol['baseline']['path'];assert sha(baseline_path)==protocol['baseline']['sha256'];baseline=load(baseline_path)
    old_scene=baseline['samples'][0]; native=next(c for c in old_scene['cases'] if c['id']=='native'); jpeg=next(c for c in old_scene['cases'] if c['id']=='jpeg12x30')
    for item in [native['reference'],jpeg['input']]: assert sha(ROOT/item['path'])==item['sha256']
    run=ROOT/'.run'/('r43-jpeg-experiment-'+str(uuid.uuid4()));run.mkdir()
    shutil.copyfile(__file__,run/'runner.py')
    for name in ['jpeg_repair_candidates.py','detail_quality_metrics.py']:shutil.copyfile(ROOT/'scripts'/name,run/name)
    shutil.copyfile(protocol_path,run/'protocol.frozen.json')
    shutil.copyfile(ROOT/'verification/R43-EVIDENCE.json',run/'before-index.json')
    report={'status':'running','startedAt':now(),'runDir':rel(run),'protocol':rec(run/'protocol.frozen.json'),
            'baseline':protocol['baseline'],'previousIndex':rec(run/'before-index.json'),
            'frozenCode':[rec(run/name) for name in ['runner.py','jpeg_repair_candidates.py','detail_quality_metrics.py']],
            'sourceHashes':source_hashes(),'protectedBefore':{name:tree(ROOT/name) for name in ['data','backend/target','frontend/dist']},
            'protectedFiles':load(run/'before-index.json')['protected'],
            'versions':{name:importlib.metadata.version(name) for name in ['numpy','Pillow','psutil']},
            'concurrency':1,'visibleAppsStarted':False,'productionIntegrated':False,'humanAcceptance':'pending','stageClosure':False,'scenes':[]}
    save(run/'report.json',report);print(rel(run),flush=True)
    try:
        scene_specs=[{'id':'panasonic-rowan','kind':'disclosed-development-photo','reference':native['reference'],'degraded':jpeg['input'],'contrastGate':False},*controls(run)]
        # Hash all generated inputs before the first candidate processes them.
        save(run/'inputs.frozen.json',scene_specs);report['frozenInputs']=rec(run/'inputs.frozen.json')
        degradation={'id':'jpeg12x30','quality':[12,30],'subsampling':2}
        for scene_spec in scene_specs:
            scene={**scene_spec,'cases':[]};report['scenes'].append(scene)
            with Image.open(ROOT/scene['reference']['path']) as opened: opened.load();reference=opened.copy()
            for case_id in ['jpeg12x30','native']:
                if case_id=='native': input_path=ROOT/scene['reference']['path']
                elif 'degraded' in scene: input_path=ROOT/scene['degraded']['path']
                else:
                    input_path=run/(scene['id']+'-jpeg12x30.png');degraded=degrade(reference,degradation);degraded.save(input_path,icc_profile=reference.info.get('icc_profile'));degraded.close()
                with Image.open(input_path) as opened: opened.load();input_image=opened.copy()
                input_metrics=metrics(reference,input_image)
                case={'id':case_id,'input':rec(input_path),'inputMetrics':input_metrics,'variants':[]};scene['cases'].append(case);panels=[]
                for candidate in protocol['candidates']:
                    label=scene['id']+'-'+case_id+'-'+candidate['id'];output_path=run/(label+'.png')
                    measurement=compute(run,label,input_path,output_path,candidate)
                    with Image.open(output_path) as opened: opened.load();output=opened.copy()
                    score=metrics(reference,output); region_results=[]
                    for region in regions(*reference.size):
                        ref_crop=reference.crop(region['box']);before=metrics(ref_crop,input_image.crop(region['box']));after=metrics(ref_crop,output.crop(region['box']))
                        region_results.append({'region':region,'input':before,'output':after,'noRegression':after['lumaRmse']<=1.02*before['lumaRmse']})
                    clean=score['lumaRmse']<=1.2 and score['lumaGradientErrorMae']<=.75
                    ratio=contrast_ratio(reference,output) if case_id=='native' and scene['contrastGate'] else None
                    gates={'fullFrame':signal_gate(input_metrics,score) and score['rgbRmse']<=input_metrics['rgbRmse'],
                           'regions':all(r['noRegression'] for r in region_results)} if case_id!='native' else {'cleanChange':clean,'contrast':ratio is None or .9<=ratio<=1.1}
                    row={'id':candidate['id'],'output':rec(output_path),'metrics':score,'regions':region_results,'contrastRetention':ratio,
                         'gates':gates,'allNumericGatesPassed':all(gates.values()),'measurement':measurement}
                    case['variants'].append(row);panels.append((candidate['id'],output))
                    save(run/'report.json',report)
                    print(label,json.dumps({'lumaRmse':round(score['lumaRmse'],5),'gainPct':round(100*(1-score['lumaRmse']/input_metrics['lumaRmse']),3) if input_metrics['lumaRmse'] else None,'gates':gates,'seconds':measurement['seconds']},ensure_ascii=False),flush=True)
                case['comparisonSheets']=sheets(run,scene,case,reference,input_image,panels)
                for _,image in panels:image.close()
                input_image.close();save(run/'report.json',report)
            reference.close()
        report['candidateDecisions']=[]
        for candidate in protocol['candidates']:
            failed=[{'scene':s['id'],'case':c['id'],'gates':[key for key,value in row['gates'].items() if not value]} for s in report['scenes'] for c in s['cases'] for row in c['variants'] if row['id']==candidate['id'] and not row['allNumericGatesPassed']]
            report['candidateDecisions'].append({'id':candidate['id'],'allNumericGatesPassed':not failed,'failures':failed,'productPromotion':False})
        report['status']='evaluated';report['technicalChecksPassed']=True
    except BaseException as exc:
        report['status']='failed';report['error']={'type':type(exc).__name__,'message':str(exc)};raise
    finally:
        report['sourceUnchanged']=source_hashes()==report['sourceHashes']
        report['protectedUnchanged']={name:tree(ROOT/name)==before for name,before in report['protectedBefore'].items()}
        report['protectedFilesUnchanged']=all(sha(ROOT/item['path'])==item['sha256'] for item in report['protectedFiles'])
        report['protocolUnchanged']=sha(protocol_path)==report['protocol']['sha256']
        report['finishedAt']=now();save(run/'report.json',report)
        assert report['sourceUnchanged'] and all(report['protectedUnchanged'].values()) and report['protectedFilesUnchanged'] and report['protocolUnchanged']
    print(json.dumps(report['candidateDecisions'],ensure_ascii=False),flush=True)

if __name__=='__main__':main()
