"""Freeze one candidate, reuse R59 baselines, full EXPORT then identical crops.
Run .venv/Scripts/python.exe -B -X utf8 scripts/r60-detail-experiment.py
Only new r60 files are written. No network, browser, services or product mutation.
"""
from __future__ import annotations
import os
for k,v in {'OMP_NUM_THREADS':'2','OPENBLAS_NUM_THREADS':'1','MKL_NUM_THREADS':'1','NUMEXPR_NUM_THREADS':'1','PYTHONDONTWRITEBYTECODE':'1'}.items(): os.environ[k]=v
import copy, hashlib, importlib.util, json, shutil, subprocess, sys, uuid
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
OUT=ROOT/'verification/r60-detail'
OLD=ROOT/'verification/r59-detail'
def module(name,path):
    spec=importlib.util.spec_from_file_location(name,path); m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m);return m
base=module('r59_reuse',ROOT/'scripts/r59-detail-reproduce.py')
sha,read,write,now,rel=base.sha,base.read,base.write,base.now,base.rel

def freeze():
    if (OUT/'protocol.json').exists():
        p=read(OUT/'protocol.json')
        assert p['runnerSha256']==sha(__file__)
        assert p['candidateSha256']==sha(ROOT/'scripts/r60-detail-candidate.py')
        return p
    prior=read(OLD/'protocol.json');report=read(OLD/'report.json')
    current={rel(p):sha(p) for p in (ROOT/'worker/studio_worker').glob('*.py')}
    assert current==prior['workerSources'], 'R59 source identity changed; stop instead of silently reusing'
    for sub in ['source/studio_worker','data/originals','tasks','crops']:(OUT/sub).mkdir(parents=True,exist_ok=True)
    for p in (ROOT/'worker/studio_worker').glob('*.py'):shutil.copyfile(p,OUT/'source/studio_worker'/p.name)
    shutil.copyfile(ROOT/'scripts/r60-detail-candidate.py',OUT/'source/r60-detail-candidate.py')
    references={rel(p):sha(p) for p in [OLD/'protocol.json',OLD/'report.json',OLD/'visual-review.json',OLD/'pair-review.json',ROOT/'verification/r34-detail/quality.json',ROOT/'verification/r34-detail/visual-review.json',ROOT/'contracts/R59-EXIT-AUDIT.md',ROOT/'scripts/r59-detail-reproduce.py']}
    for s in prior['samples']:
        original=OLD/'data'/s['storageKey'];assert sha(original)==s['sha256']
        references[rel(original)]=sha(original)
        shutil.copyfile(original,OUT/'data'/s['storageKey'])
    for s in report['samples']:
        for variant in ('neutral','denoise','clarity'):
            r=s['results'][variant];assert sha(ROOT/r['output'])==r['image']['sha256']
            references[r['output']]=r['image']['sha256']
    sys.path.insert(0,str(OUT/'source'))
    cand=module('candidate_freeze',ROOT/'scripts/r60-detail-candidate.py')
    p={'schema':1,'frozenAt':now(),'candidateId':'STRUCTURE_RESIDUAL_EXPERIMENT_1','candidateCount':1,
       'runnerSha256':sha(__file__),'candidateSha256':sha(ROOT/'scripts/r60-detail-candidate.py'),'constants':cand.CONSTANTS,
       'workerSources':current,'protectedReferences':references,'samples':prior['samples'],
       'variants':{'denoise':{'denoise':.35,'clarity':0},'clarity':{'denoise':0,'clarity':.30}},
       'baselineReuse':'R59 complete PNG exports, all worker source hashes match current; no baseline rerender',
       'pipeline':'fresh process / frozen current worker / in-memory apply_detail injection / execute_task EXPORT / full PNG / fixed original ROIs',
       'recipeMechanism':{'schemaVersion':2,'pipelineVersion':'dual-v2','files':['worker/studio_worker/recipe.py','worker/studio_worker/creative_validation.py'],
         'observed':'detail denoise/clarity have no method today; LOCAL_HEAL and colorDenoise use strict explicit method identifiers; missing LOCAL_HEAL method preserves canonical hash',
         'conditionalIntegration':'Only after quality passes, add an explicit opt-in detail method with strict validation; omission must preserve old normalized recipe and pixels. Experiment injection is NOT a production recipe version.'},
       'decisionRules':{
         'historicalThresholds':'unchanged; historical controlled degradation 10% RMSE gate not applicable to these real captures; no noise/degradation added',
         'objective':'Use paired diagnostic directions per fixed ROI, without treating noisy input or ISO100 exposure as clean truth. All frozen protection comparisons must be non-regressing; strict improvement required in target failure regions.',
         'denoiseSmoothProtection':['nikon-d90/smooth','singer/background','nikon-lights/shadow','canon-m5/background'],
         'denoiseTextureProtection':['nikon-d90/texture','singer/texture','singer/skin','closed-eyes-hat/texture','nikon-lights/sign','canon-m5/feathers','canon-m5/eye','canon-pair-100/r1c2','canon-pair-100/r2c2','canon-pair-100/r3c2','canon-pair-6400/r1c2','canon-pair-6400/r2c2','canon-pair-6400/r3c2'],
         'denoiseChecks':'smooth: local high-pass RMS <= legacy; protected texture: gradient error to neutral on neutral-derived coherent pixels <= legacy; retain noise reduction (high-pass RMS < neutral) in smooth ROIs',
         'clarityChecks':'all ROIs: local high-pass RMS <= legacy and new 3x3 local-extrema excursion <= legacy; protected texture: coherent gradient magnitude >= neutral; target noise and halo must improve visually',
         'visual':'Review same-scale neutral/legacy/candidate on all 17 fixed ROIs; any texture/skin/noise/halo regression rejects combined candidate; agent review is not independent human acceptance',
         'integration':'both objective and visual improvement AND no protection regression; otherwise reject without production changes',
         'stop':'one candidate; no tuning, new samples, new ROI selection or rerun of completed tasks'},
       'productionIntegrated':False,'limits':prior['limits'],'versions':prior['versions']}
    write(OUT/'protocol.json',p);return p

def child(path):
    base.OUT=OUT
    sys.path.insert(0,str(OUT/'source'))
    import studio_worker.creative as creative
    creative.apply_detail=module('r60_candidate',OUT/'source/r60-detail-candidate.py').apply_detail
    base.child(path)

def task(s,v,p):
    label=s['id']+'-'+v;specpath=OUT/'tasks'/(label+'.json');resultpath=OUT/'tasks'/(label+'-result.json')
    if not specpath.exists():
        request=copy.deepcopy(read(OLD/'tasks'/(label+'.json'))['task'])
        request['job']['id']=str(uuid.uuid4());request['attemptId']=str(uuid.uuid4());request['leaseToken']=str(uuid.uuid4())
        request['outputPrefix']=f"tmp/{request['job']['id']}/{request['attemptId']}/"
        write(specpath,{'task':request,'result':str(resultpath),'experimentalCandidateSha256':p['candidateSha256']})
    if resultpath.exists():
        result=read(resultpath);assert result['specSha256']==sha(specpath) and sha(ROOT/result['output'])==result['image']['sha256'];return result
    print('start',label,flush=True)
    run=subprocess.run([sys.executable,'-B','-X','utf8',str(Path(__file__).resolve()),'--task',str(specpath)],capture_output=True,text=True,encoding='utf8',timeout=320,creationflags=subprocess.CREATE_NO_WINDOW if os.name=='nt' else 0)
    (OUT/'tasks'/(label+'.log')).write_text(run.stdout+'\n'+run.stderr,encoding='utf8')
    if run.returncode:raise RuntimeError(label+': '+run.stderr[-3000:])
    result=read(resultpath);assert result['image']['size']==s['size'] and result['image']['iccPresent']
    print('done',label,round(result['measurement']['seconds'],2),flush=True);return result

def main():
    p=freeze()
    assert sha(OUT/'source/r60-detail-candidate.py')==p['candidateSha256']
    for path,h in p['workerSources'].items():assert sha(OUT/'source/studio_worker'/Path(path).name)==h
    report={'startedAt':now(),'status':'running','protocolSha256':sha(OUT/'protocol.json'),'samples':[], 'productionIntegrated':False,'qualityAccepted':False}
    try:
        for s in p['samples']:
            report['samples'].append({'id':s['id'],'results':{v:task(s,v,p) for v in p['variants']}})
            write(OUT/'report.json',report)
        report['status']='computed-awaiting-objective-and-visual-review'
    finally:
        report['finishedAt']=now()
        report['protectedReferencesChanged']=[f for f,h in p['protectedReferences'].items() if sha(ROOT/f)!=h]
        report['workerChangesDuringRun']=[f for f,h in p['workerSources'].items() if sha(ROOT/f)!=h]
        write(OUT/'report.json',report)
    print(report['status'],flush=True)
if __name__=='__main__':
    if len(sys.argv)>1 and sys.argv[1]=='--task':child(Path(sys.argv[2]))
    else:main()
