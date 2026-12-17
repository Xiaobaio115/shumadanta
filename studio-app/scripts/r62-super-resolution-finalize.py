"""Finalize R62 evidence from preserved outputs; no model/operator execution."""
import hashlib,json,math
from pathlib import Path
from datetime import datetime
ROOT=Path(__file__).resolve().parents[1];OUT=ROOT/'verification/r62-super-resolution'
def sha(p):
    with Path(p).open('rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()
def read(p):return json.loads(Path(p).read_text('utf8'))
def write(name,d):(OUT/name).write_text(json.dumps(d,ensure_ascii=False,indent=2,allow_nan=False)+'\n',encoding='utf8')
def rel(p):return Path(p).relative_to(ROOT).as_posix()
def strict(p):
    def reject(v):raise ValueError(v)
    return json.loads(Path(p).read_text('utf8'),parse_constant=reject)
p=read(OUT/'protocol.json');ph=sha(OUT/'protocol.json');assert ph==(OUT/'protocol.sha256').read_text().strip()
protected=[]
for path,h in {**p['protected'],**p['scripts']}.items():
    actual=sha(ROOT/path);protected.append({'path':path,'expected':h,'actual':actual,'match':actual==h})
drift=[r for r in protected if not r['match']]
assert not any(r['path'].startswith(('verification/r61-super-resolution/','scripts/r62-super-resolution-')) for r in drift)
# Current product changes were explicitly confirmed by the user as parallel authorized clarity work.
parallel_paths={"worker/studio_worker/creative.py","worker/studio_worker/creative_validation.py","worker/studio_worker/rendering.py","worker/studio_worker/supervisor.py"}
for r in drift:
    r['classification']='parallel_authorized_clarity_change' if r['path'] in parallel_paths else 'unclassified_change'
    r['authorizationBasis']='User confirmed product unfreeze and parallel clarity cross-layer edits; do not restore/overwrite.' if r['path'] in parallel_paths else None
sr_path='worker/studio_worker/super_resolution.py'
sr_check=next(r for r in protected if r['path']==sr_path);assert sr_check['match']
experiment_checks=[r for r in protected if r['path'].startswith(('verification/r61-super-resolution/','scripts/r61-super-resolution-','scripts/r62-super-resolution-'))]
assert all(r['match'] for r in experiment_checks)
source_checks=[]
for source in p['sources']:
    for kind in ('modelInput','modelOutput','bicubic'):
        item=source[kind];actual=sha(ROOT/item['path']);assert actual==item['sha256']
        source_checks.append({'sample':source['id'],'kind':kind,'path':item['path'],'expected':item['sha256'],'actual':actual,'match':True})
import ast
imports={}
for name in ('candidate','experiment','diagnose'):
    path=ROOT/'scripts'/f'r62-super-resolution-{name}.py';tree=ast.parse(path.read_text('utf-8-sig'))
    modules=sorted({alias.name for node in ast.walk(tree) if isinstance(node,ast.Import) for alias in node.names}|{node.module for node in ast.walk(tree) if isinstance(node,ast.ImportFrom) and node.module})
    assert not any(x.startswith('studio_worker') or 'creative' in x for x in modules)
    imports[rel(path)]=modules
parallel_audit={'checkedAt':datetime.now().astimezone().isoformat(),'userConfirmedProductUnfrozen':True,
    'classification':'Parallel authorized clarity edits, not experiment corruption or an instruction to restore product.',
    'currentProductChanges':drift,'superResolutionCheck':sr_check,'experimentAndR61Checks':experiment_checks,'reusedPngChecks':source_checks,
    'imports':imports,'dynamicImportReview':'experiment.load() imports only frozen scripts/r62-super-resolution-candidate.py by explicit path. Candidate imports numpy, cv2 and PIL.Image. No current creative/product code is executed.',
    'executionDependency':'Offline computation reads only frozen R61 decoded modelInput, prior modelOutput and bicubic PNGs. Current creative is not a computational dependency.',
    'legacyValidatorDependency':'Frozen experiment.verify() hashes a broader historical product list and therefore reports authorized product changes as hash mismatches. This metadata guard is not a pixel-processing dependency. Original protocol and validator stay unchanged.',
    'productRestoreOrOverwrite':False,'candidateRerun':False,'interpretation':'Historical broad product hashes can change normally after unfreeze; SR and experiment evidence identity is checked separately.'}
write('parallel-change-audit.json',parallel_audit)
raw=[read(OUT/'tasks'/f'{s["id"]}-result.json') for s in p['sources']]
synthetic=read(OUT/'tasks/synthetic-result.json');diag=read(OUT/'numerical-diagnostic.json')
nonfinite=[]
def clean(value,path=''):
    if isinstance(value,float) and not math.isfinite(value):nonfinite.append(path);return None
    if isinstance(value,dict):return {k:clean(v,path+'/'+k) for k,v in value.items()}
    if isinstance(value,list):return [clean(v,path+'/'+str(i)) for i,v in enumerate(value)]
    return value
normalized=clean(raw,'records');write('normalized-results.json',{'records':normalized,'nonfiniteFieldsReplacedWithNull':nonfinite,'originalReceiptsPreserved':True,'warning':'Nulls explicitly represent rejected nonfinite raw values, not zero or valid measurements.'})
observations=[
 ('singer-1024','hair-grain',False,'长亮发束边缘仍可见；暗部卷钩颗粒的对比度稍降，显著短弧仍密集存在。未达到消除。'),
 ('singer-1024','hair-highlight',False,'斜向长亮发丝连续保留；周边尤其右侧暗部仍有大量弯曲钩纹，局部减弱不足以通过。'),
 ('singer-1024','hair-dark',False,'长斜边与粗发束保留；中央和暗缝中短弧/卷粒仍在，仅有轻微软化。'),
 ('hat-full','weave',True,'弯曲平行帽纹与细织纹可见，接近旧FSRCNN；此ROI未见明显新断裂/合并，也未证实真实细节恢复。'),
 ('hat-full','skin',True,'皮肤颗粒局部减弱，唇边和鼻唇线仍在；此ROI未见明显新增块状或色边。整图数值失败仍否决候选。'),
 ('hat-full','arm-sky',True,'天空与手臂斜边保持，帽缘仍可见；此ROI未见新增色边/块状。数值坏点在本ROI外，不能外推整图安全。')]
views=[]
for id,name,local_pass,note in observations:
    r=next(x for x in raw if x['sample']==id);roi=next(x for x in r['rois'] if x['name']==name);f=ROOT/roi['comparison']['path'];assert sha(f)==roi['comparison']['sha256']
    views.append({'sample':id,'roi':name,'sourceBox':roi['sourceBox'],'outputBox':roi['outputBox'],'comparison':roi['comparison'],
                  'reviewMethod':'Assistant visual inspection using local image viewer, native-output 384px crop in three-column sheet; not human acceptance.',
                  'columns':['same-source bicubic','preserved R61 FSRCNN','R62 offline candidate'],'localVisualGate':local_pass,'observation':note})
write('visual-review.json',{'protocolSha256':ph,'sixRoisReviewed':True,'records':views,'shortArcEliminatedInAllSingerRois':False,'visibleLongEdgesAndHatWeaveRetained':True,'visualAccepted':False,
      'diagnosticCloseupReviewed':diag['records'][1]['closeupPath'],'diagnosticObservation':'暗部新黑块与非有限权重mask对应，既有模型输出无此黑块。此额外诊断窗不是替换固定ROI或追加候选。'})
records=[]
for r,n,d in zip(raw,normalized,diag['records']):
    records.append({'sample':r['sample'],'modelInput':next(s['modelInput'] for s in p['sources'] if s['id']==r['sample']),
        'candidate':r['output'],'operatorSeconds':r['operatorSeconds'],'measurement':r['measurement'],'overallMetrics':n['overallMetrics'],
        'numericallyValid':d['numericallyValid'],'newBlackPixels':d['newBlackPixelsAtNonfiniteWeight'],'iccExact':r['iccExact'],
        'rawMetricGatesAreAcceptance':False})
decision={'candidateId':p['candidateId'],'candidateCount':1,'modelRuns':0,'parameterRetunes':0,'candidateOutputRepairs':0,
          'offlinePostprocessingOnly':True,'productionIntegrated':False,'qualityAccepted':False,'status':'REJECTED_STOPPED','a09Status':'OPEN',
          'reasons':['三个人像ROI的短弧均未消除；只降低对比度不满足冻结通过条件。','帽图权重NaN经整数转换产生824个新增黑像素，数值有效性不通过。'],
          'integrationDecision':'不集成，不提供版本化跨层产品写集。保留旧版模型输出；未授权也未执行产品修改。',
          'futureDiagnosticNote':'若另行授权实验，需先确保非负能量和有限值断言、严格JSON、整图坏像素检查；这只能修正实现缺陷，不证明短弧质量问题已解决。本轮不修正/重跑。',
          'r60Context':'用户告知R60已正式select，默认cb74e226…；本轮未验证或更改该选择。R62仍复用冻结R61解码及模型输出，不代表与R60默认组合的完整导出。',
          'clarityIntegration':'主线程将处理清晰度版本化；本实验不修改或占用该写集。'}
write('decision.json',decision)
write('cause-analysis.json',{'qualityFinding':'局部方向一致性/梯度置信度使长边和帽纹残差较多保留，但不能在这三个ROI中选择性消除卷钩颗粒。此为有限样片实证，非所有图像的普遍结论。',
    'numericFinding':'非负平方梯度的7x7浮点boxFilter在帽图平坦暗区得到最小-1.1600698124282407e-14的能量；126处直接float64窗口求和均为0。未作非负保护即sqrt，产生126个源网格NaN，双线性上采样后824个输出NaN；cast写为黑色。',
    'coverageFinding':'六固定ROI均无非有限权重；全图诊断揭露固定ROI不能覆盖的退化。13项合成检查未覆盖此浮点病理。',
    'serializationFinding':'冻结runner未assert finite并使用默认json.dumps，原帽图收据含4处非标准NaN；退出码0和辅助gate为true均不构成实验通过。原文件保留，规范摘要显式用null并记录错误字段。',
    'scope':'候选代码缺陷，不能归因于原产品FSRCNN数值实现；本轮未新增模型运行。', 'diagnostic':'numerical-diagnostic.json'})
report={'schema':1,'completedAt':datetime.now().astimezone().isoformat(),'protocolSha256':ph,'frozenAt':p['frozenAt'],
        **decision,'sources':p['sources'],'records':records,'visualReview':'visual-review.json','numericalDiagnostic':'numerical-diagnostic.json',
        'synthetic':{'passed':sum(synthetic['checks'].values()),'total':len(synthetic['checks']),'checks':synthetic['checks'],'scope':synthetic['scope'],'measurement':synthetic['measurement']},
        'resources':p['resourceLimits'],'protectedChecks':len(protected),'parallelChangeAudit':'parallel-change-audit.json','productChangesClassification':'parallel_authorized_clarity_change','superResolutionUnchanged':True,'experimentEvidenceUnchanged':True,'currentCreativeComputationDependency':False,'protectedHashDrift':drift,'protectedHashMatches':sum(r['match'] for r in protected),'sourceCopies':0,'newOriginalDecodes':0,
        'nonfiniteReceiptFields':nonfinite,'rawHatMetricsCaution':'Whole-image hat metrics include 824 corrupted pixels and cannot establish safety or improvement.',
        'inheritedR61Evidence':'Existing whole-image inference and oversize recovery only inherited by hashes; no rerun and no new end-to-end/export performance claim.'}
write('report.json',report)
lines=['# R62 单组超分亮度残差置信度候选：不通过，停止','',
'结论：候选仅减弱部分颗粒，三个 singer ROI 的显著短弧均未消除；长亮发边和帽纹仍可见。帽图另出现 824 个新增黑像素。没有达到明确改善，不集成、不提供产品跨层写集，A09仍开放。','',
'这是现有 R61 解码/FSRCNN 输出上的离线后处理，不是完整产品集成或与 R60 新默认组合的导出验证。用户告知 R60 默认 cb74e226… 已 select；本轮未验证或修改该选择。本任务未修改产品，旧R61证据保持冻结，未重推模型、下载模型、复制环境或源图。','',
'## 冻结与执行','',f'- 冻结时间：{p["frozenAt"]}；protocol SHA256：`{ph}`。',
'- 候选：`SR_LUMA_CONFIDENCE_BLEND_EXPERIMENT_1`。单组参数，0 次模型运行，0 次调参/输出修补。两图顺序处理，2 CPU、低优先级、768 MiB / 120 s上限。',
'- 原尺寸亮度的7×7 Gaussian sigma=1、Sobel与7×7结构张量；方向一致性smoothstep [.25,.75]、强度[1,4]；权重 .08+.92×confidence，双线性放大2倍。保留旧模型色度，混合亮度残差。处理的是编码sRGB亮度。',
'- RGBA仅在源图全不透明半径16支持内改变；其他边界保持旧颜色、alpha逐字节不变、alpha0 RGB清零。ICC沿用已有模型ICC字节。两实图为RGB，透明结论只来自合成算子。','',
'## 两整图结果','', '| 输入 | 算子秒 | 总秒 | 采样峰值RSS MiB | OS峰值MiB | RGB残差比 C-B / M-B | 结论 |','|---|---:|---:|---:|---:|---:|---|']
for r in records:
    m=r['measurement'];lines.append(f'| {r["sample"]} | {r["operatorSeconds"]:.3f} | {m["totalSeconds"]:.3f} | {m["sampledPeakRssBytes"]/1048576:.1f} | {m["osPeakWorkingSetBytes"]/1048576:.1f} | {r["overallMetrics"]["rgbResidualRatioVsBicubic"]:.4f} | '+('短弧未消除' if r['numericallyValid'] else '数值失败，指标不可作通过依据')+' |')
lines+=['','总秒含现有PNG读取、算子、保存和ROI比较；不含原图解码/模型推理，不能当完整导出性能。两图与bicubic不同的RGB像素比例分别为94.08%、24.26%，未整体退化到bicubic；这也不证明质量成功。强权重区残差/边缘辅助指标通过，但不能覆盖视觉或数值失败。','',
'## 实际看图','', '| 固定ROI | 观察 |','|---|---|']
for v in views:lines.append(f'| [{v["sample"]}/{v["roi"]}]({Path(v["comparison"]["path"]).relative_to("verification/r62-super-resolution").as_posix()}) | {v["observation"]} |')
lines+=['','上述为助手查看原生输出尺寸三列对照的记录，不冒充真人验收。','',
'## 数值失败与验证边界','',
'帽图非负梯度能量受boxFilter浮点舍入影响，126个源位置能量为微小负数（最小−1.16e−14，直接float64窗口求和均为0）。sqrt产生NaN，上采样传播到824个输出位置，整数转换使824个像素新变黑。输出影响包围框为[1213,927,1347,1203]，六固定ROI内均为0。首个坏点(1309,927)：旧模型/bicubic [11,11,11] → 候选[0,0,0]。',
'','[局部诊断对照](diagnostics/hat-full-nonfinite-closeup.png) / [全图非有限mask](diagnostics/hat-full-nonfinite-mask.png) / [诊断数据](numerical-diagnostic.json)。诊断只重建冻结权重算术，未调用候选apply或模型、未生成第二候选；新增诊断窗不替换六个冻结ROI。','',
'原始 `tasks/hat-full-result.json` 有4处裸NaN，是非严格JSON，连同警告日志原样保留；[normalized-results.json](normalized-results.json)显式转null并列字段。不能将退出码0或原收据中的辅助gate=true解释为通过。冻结脚本、原始输出和收据均未修补。','',
'合成透明/ICC等13/13检查通过，真实两图ICC字节一致；合成检查没有覆盖上述浮点病理，不能据此宣称整图安全或端到端通过。未来若另行立项，有限值断言/非负能量保护是最低实现修正，但不会自动解决本轮仍存的短弧问题。本轮按失败停止。','',
'## 文件与复核','',
'- [protocol.json](protocol.json)、protocol.sha256：参数/输入/代码/旧证据身份冻结。',
'- [report.json](report.json)、[decision.json](decision.json)、[cause-analysis.json](cause-analysis.json)：结果与停止原因。',
'- [visual-review.json](visual-review.json)、[numerical-diagnostic.json](numerical-diagnostic.json)、[normalized-results.json](normalized-results.json)：六ROI审阅与数值诊断。',
'- outputs/ 两候选整图及两权重图；crops/ 六组对照及六权重图；tasks/ 三份原始收据/日志；synthetic/ 透明小图；diagnostics/ 两诊断图。',
'- scripts/r62-super-resolution-candidate.py、experiment.py为冻结候选/执行器；diagnose.py、finalize.py为失败诊断/证据收束。',
'- [validation.json](validation.json)记录冻结对象哈希复核（包含已确认的并行授权清晰度改动，见下文）；[artifacts.json](artifacts.json)记录本次文件哈希（索引不自哈希）。没有git仓库元数据，修改范围以本轮写操作与冻结哈希检查为证。',
'','复核命令（不重推模型）：','```powershell','.venv\\Scripts\\python.exe -B -X utf8 scripts/r62-super-resolution-experiment.py validate','```','',
'只有scripts/r62-super-resolution-*及verification/r62-super-resolution/被本任务写入。未改产品源码/.venv/正式data/backend target/frontend dist；未启动桌面或浏览器，未递归搜索根.run。R61超预算恢复证据精确继承，本轮没有重跑，也不扩大其证明范围。','']
if drift:
    lines+=['## 并行授权清晰度改动','', '用户已明确确认产品解冻并开展清晰度跨层修改。以下历史protected哈希变化属于并行授权改动，不是实验损坏；本任务没有恢复、覆盖或回滚任何产品文件。super_resolution.py、R61证据及两份冻结R62脚本仍与冻结哈希一致；六个复用PNG逐一核验一致。离线计算不导入或调用当前creative，结果不依赖它的后续变化。详情见[parallel-change-audit.json](parallel-change-audit.json)。','']
    lines += [f'- `{r["path"]}`：冻结 `{r["expected"]}` → 当前 `{r["actual"]}`。' for r in drift]
    lines += ['', '冻结experiment.py validate包含过宽的历史产品哈希保护，在产品解冻后会正常报告这些不一致；这是历史元数据检查，不是候选计算对creative的依赖，不作为产品恢复理由。原protocol与冻结验证器保持不变；本次将并行授权产品变化与SR/实验身份校验分别记录。','']
(OUT/'README.md').write_text('\n'.join(lines),encoding='utf8')
# Verify output identities referenced by raw receipts, and strict JSON except preserved raw NaN receipt.
output_checks=[]
def check_refs(v):
    if isinstance(v,dict):
        if 'path' in v and 'sha256' in v:
            actual=sha(ROOT/v['path']);assert actual==v['sha256'];output_checks.append(v['path'])
        for a in v.values():check_refs(a)
    elif isinstance(v,list):
        for a in v:check_refs(a)
check_refs(raw);check_refs(synthetic)
exceptions=[];strict_count=0
for f in OUT.rglob('*.json'):
    if f.name in ('validation.json','artifacts.json'):continue
    try:strict(f);strict_count+=1
    except ValueError as exc:
        assert f==OUT/'tasks/hat-full-result.json';exceptions.append({'path':rel(f),'error':str(exc),'preservedFailureEvidence':True})
write('validation.json',{'checkedAt':datetime.now().astimezone().isoformat(),'frozenProtocolMatch':True,'protectedAndFrozenScriptChecks':protected,'parallelChangeAudit':'parallel-change-audit.json','productChangesAuthorizedByUser':True,'superResolutionUnchanged':True,'experimentEvidenceUnchanged':True,'currentCreativeComputationDependency':False,'allProtectedHashesMatch':not drift,'protectedHashDrift':drift,'protectedCount':len(p['protected']),'frozenScriptCount':len(p['scripts']),
    'receiptReferencedFileCount':len(output_checks),'receiptReferencedFileHashesMatch':True,'strictJsonPassCountBeforeValidationAndManifest':strict_count,'strictJsonKnownFailures':exceptions,
    'synthetic13ChecksPass':all(synthetic['checks'].values()),'qualityAccepted':False,'numericalAccepted':False,'overallExperimentPassed':False,
    'interpretation':'R61 evidence and frozen candidate identity pass; user-confirmed parallel authorized clarity changes are recorded separately and are not experiment corruption. Candidate quality and real-image numerical validity fail. No claim that all tests passed.'})
files=sorted([f for f in OUT.rglob('*') if f.is_file() and f.name!='artifacts.json']+list((ROOT/'scripts').glob('r62-super-resolution-*.py')))
manifest={'files':[{'path':rel(f),'sha256':sha(f),'bytes':f.stat().st_size} for f in files],'selfExcluded':'verification/r62-super-resolution/artifacts.json'}
write('artifacts.json',manifest)
assert all(sha(ROOT/r['path'])==r['sha256'] for r in strict(OUT/'artifacts.json')['files']);strict(OUT/'validation.json')
print(json.dumps({'status':decision['status'],'files':len(files),'protected':len(p['protected']),'frozenScripts':len(p['scripts']),'rawNonfiniteFields':nonfinite,'modelRuns':0,'integration':False,'workspaceDrift':[r['path'] for r in drift]},ensure_ascii=False))
