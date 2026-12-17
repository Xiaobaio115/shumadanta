"""Finalize reviewed R61 evidence and verify artifacts; no inference."""
import importlib.util,json,sys,xml.etree.ElementTree as ET
from pathlib import Path
sys.dont_write_bytecode=True
spec=importlib.util.spec_from_file_location('r61',Path(__file__).with_name('r61-super-resolution-reproduce.py'));m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
p=m.verify();OUT=m.OUT;ROOT=m.ROOT;r=m.read(OUT/'report.json')
observations={
'singer-1024/hair-grain':'FSRCNN把暗部既有细颗粒连接为更明显的弯曲、短钩状结构，亮发束内也出现颗粒轮廓；Bicubic较软。不能将这些结构称为真实发丝恢复。',
'singer-1024/hair-highlight':'细亮发丝仍可辨，但其两侧暗发区出现密集短弧和方向不稳定的纹理；源图已有噪声，模型强化并重新组织了它。',
'singer-1024/hair-dark':'FSRCNN在较亮发束及相邻暗区都有明显卷曲颗粒，长线边缘较强并不能证明细发重建；当前假细节复现成立。',
'hat-full/weave':'帽子同心织纹边界略强，细织纹仍断续、带颗粒；没有可靠新增真实结构，也没有与singer同程度的明显卷曲伪纹理。',
'hat-full/skin':'皮肤微颗粒略显，唇部/鼻翼边界更明确；差异较小，无干净真值，不能认证毛孔恢复，也不能据此宣称严重蜡感或全图失败。',
'hat-full/arm-sky':'天空整体相近，手臂/天空斜边略强；本ROI没有明显大尺度假结构。单一梯度增幅不构成失败阈值。'}
views=[]
for rec in r['records']:
    for roi in rec['rois']:
        key=rec['sample']+'/'+roi['name'];f=ROOT/roi['comparison']['path'];assert m.sha(f)==roi['comparison']['sha256']
        views.append({'roi':key,'path':m.rel(f),'sha256':m.sha(f),'observation':observations[key]})
m.write(OUT/'visual-review.json',{'reviewedAt':m.now(),'reviewer':'assistant image inspection','method':'All six 1176x414 three-column PNG sheets actually opened via local image viewer. Source column nearest 2x explicitly labelled; bicubic and model are native output pixels. No browser.','views':views,'qualityAccepted':False,'independentHumanReceipts':0,'limits':['singer is already edited ISO3200 JPEG, not clean high-ISO RAW','no higher-resolution truth or calibrated noise measurement','hat observations do not establish every scene fails']})
notice=ROOT/'worker/models/FSRCNN-NOTICES.md'
m.write(OUT/'model-attribution.json',{'manifest':p['model'],'files':{**p['modelFiles'],m.rel(notice):m.sha(notice)},'noticeText':notice.read_text('utf8'),'note':'Notice read and hashed at finalization; original protocol correctly froze model, Apache license and manifest, but optional NOTICE.txt filename was absent. No new model/download.'})
xml=ET.parse(ROOT/'verification/r28-worker-tests.xml');cases=[]
for c in xml.iter('testcase'):
    if 'r28_super_resolution' in c.attrib.get('classname','') and any(x in c.attrib['name'] for x in ['transparency','opaque_rgba','output_limits','disabled_identity','tiles_match']):
        cases.append({'name':c.attrib['name'],'passed':not any(c.find(t) is not None for t in ['failure','error','skipped'])})
assert all(c['passed'] for c in cases) and len(cases)==6
m.write(OUT/'inherited-alpha-tests.json',{'historicalReport':'verification/r28-worker-tests.xml','sha256':m.sha(ROOT/'verification/r28-worker-tests.xml'),'cases':cases,'srModuleByteIdentical':True,'currentPhotoAlpha':'Both RGB, no alpha channel; no fresh translucent fixture run','boundary':'Inherited historical test outcomes + identical implementation, not current dependency-complete retest.'})
cause={'observed':'Current full EXPORTs retain R34 singer granular/curl artifacts; no product regression or improvement established.',
       'implementation':[{'path':'worker/studio_worker/super_resolution.py','functions':['_tile','_predict'],'finding':'RGB converted to quantized YCrCb; luminance enters fixed FSRCNN directly, no noise confidence or residual limiter; model chroma is only bilinear. Therefore learned high-frequency luminance response also acts on JPEG/noise texture.'},
                         {'path':'worker/studio_worker/super_resolution.py','functions':['apply'],'finding':'256 core +16 halo; current historical aligned core hat is pixel-identical, singer max difference 1 and mean 0.00001526 across RGB components. This supports persistent model/input behavior, not a large tiling/context regression.'}],
       'notEstablished':['No clean HR truth, no attribution of individual structures to sensor noise versus compression/prior editing','No evidence for blanket failure of FSRCNN or all portraits','No current translucent edge defect found: not exercised by RGB photos'],
       'qualityAccepted':False,'candidateExecuted':False,'minimalProposal':'Version an opt-in luminance model-residual confidence blend; preserve fsrcnn-x2-v1 exact legacy behavior. Suppress residual in low-coherence noisy areas while protecting long hair/hat edges. Do not apply the known fixed RGB median prefilter blindly.'}
m.write(OUT/'cause-analysis.json',cause)
r['status']='completed-quality-open';r['visualReview']='visual-review.json';r['causeAnalysis']='cause-analysis.json';r['analysisCorrection']='analysis-correction.json';r['finishedAt']=m.now();m.write(OUT/'report.json',r)
proposal='''# A09 最小修复提案（未实施）

当前机会是控制 FSRCNN 在噪声/压缩纹理上的亮度残差，而不是扩大预算或换模型。singer 三处固定ROI均出现卷曲短纹，帽纹又提示需要保住真实长边缘，因此全局降噪或简单削弱所有高频会有损伤细发/织纹的风险。

建议只试一个版本化、默认关闭的亮度残差置信度混合：保留现有 FSRCNN 亮度输出 M，用同源基线 B，形成 B+w×(M−B)。w 在低方向一致性、以颗粒为主的区域减小，在连续发丝/织纹边缘保留；色度和预乘 alpha 边界策略沿用现有实现。这里的 B 是显式候选基线，不能伪装成原算法。没有在本轮设定或搜索 w 的阈值；这是一项待冻结的实验设计，尚无改进实证。

若进入下一轮，只冻结一组参数并沿用这六处ROI、两张完整输入；必须同时检查 singer 卷曲颗粒是否减少、长亮发丝是否被截断、hat 织纹是否被抹掉、天空/皮肤是否出现块状或色偏。不得用锐度或平均PSNR代替逐ROI判断。候选无优势即停止，A09继续开放。

产品落点仅需 super_resolution.py 的亮度路径与显式算法版本契约；若以后集成，保留 fsrcnn-x2-v1 的原始输出语义、旧配方重放和现有禁用行为，新策略用新版本/选项表示。届时补版本验证、RGBA安全边界和受影响保存/重启/超限恢复集成。本轮未编辑产品、未运行候选、未承诺修复完成。
'''
(OUT/'minimal-fix-proposal.md').write_text(proposal,'utf8')
rows=[]
for x in r['records']:
    q=x['measurement'];rows.append(f"| {x['sample']} | {'×'.join(map(str,x['modelInput']['size']))} → {'×'.join(map(str,x['output']['size']))} | {q['elapsedSeconds']:.3f} s | {q['sampledPeakRssBytes']/1024**2:.2f} MiB | {q['osPeakWorkingSetBytes']/1024**2:.2f} MiB |")
text='''# R61 · A09 当前超分假细节有限复现

**已完成两张当前源码完整EXPORT与六处固定ROI检查；singer卷曲颗粒仍可复现，qualityAccepted=false，A09质量子项继续开放。** 未运行候选，未改产品源码。当前构建口径是冻结的当前Python源码与现有依赖，不冒充当前JAR/网页整套验收。

先读R59退出审计第3 P1-G3b及r59-detail/README，再冻结protocol及SHA256，之后顺序执行两次生产execute_task(EXPORT)。冻结runner保持不变；2核亲和、低优先级、768MiB/120秒上限，OpenCV两线程，无网络、无桌面/浏览器。写入仅在scripts/r61-super-resolution-*与本目录（隔离.run在本目录内）。未递归搜索根.run，未改.venv、正式data、backend target或frontend dist。

## 样本与复用

- singer：从既有R59中性原尺寸PNG的[2380,1280,3404,2304]无缩放截取1024×1024，再得到2048×2048。所读证据中未定位现成1024文件，因此本轮明确新生成派生裁块，不能称既有裁块文件复用。素材仍为已授权R25 singer JPEG（编辑过的ISO3200），没有下载新照片。
- hat：原始1000×667授权JPEG完整处理，输出2000×1334，不先裁图。六处ROI都在完整输入经过模型之后才截取；Bicubic从实际捕获的完整模型输入一次放大再取ROI。
- R28完整导出文件存在且哈希可验证，但全渲染链与当前不同；R34只有上下文裁块，故未充当当前整图收据。复用R59中性像素、R28模型/关闭/预算/透明策略证据。
- 实际模型输入像素与对应R59中性结果一致，文件、像素及原始授权来源哈希均记录。FSRCNN模型SHA256为`366b33f0084c7b3f2bf6724f0a2c77bca94fcec9d7b6d72389d330073b380d5c`，Apache-2.0、固定提交及归属见model-attribution.json。

## 结果

| 样本 | 真正尺寸 | EXPORT耗时 | 50ms采样峰值RSS | OS进程峰值工作集 |
|---|---|---:|---:|---:|
'''+ '\n'.join(rows)+'''

计时覆盖decode/render/PNG encode及模型输入取证；不含进程导入，OS峰值覆盖整个子进程。两图顺序完成，无重新推理。输出都是RGB，sRGB ICC存在且可解析；RGB样本无alpha，不能据此宣称新跑透明边界验收。透明边界只继承同模块的既有6项相关测试收据。

已实际打开六张原生三列图。singer暗发和亮发束产生较Bicubic更明显的短弧、钩状、卷曲颗粒，不能当真实发丝；三处亮度相邻变化量增加约5.89%–7.64%，仅作辅助描述。hat织纹边界略强但没有真实细节恢复证据，皮肤和天空差异较小，不能将它判为同程度严重失败。

与R34正确同位512×512输出核心比较，hat完全逐像素相同；singer最大通道差1，平均绝对差0.00001526。支持“旧问题持续存在”，没有证据归因为新渲染回归。冻结protocol里可选历史核心说明漏了R34的+64偏移，初次分析定位错误；已在analysis-correction.json明确更正，读取原收据坐标重算。冻结协议、六处正式ROI及模型输出未改，也未重跑推理。

## 恢复继承及限制

super_resolution.py与R28实际运行哈希逐字节一致，继承旧报告中的SUPER_RESOLUTION_TOO_LARGE拒绝及关闭后恢复。历史裁剪旋转正例是另一用例，不能称同张超限图裁剪恢复。当前max_pixels仍为2500万、预算没有扩大。历史发布zip已不存在，故不声称整个旧config/rendering或当前UI与R28等价；不重跑历史大图。详见inherited-recovery.json。

模型直接处理含噪亮度且没有残差置信度门控，是本轮支持的改进方向。最小提案为版本化的亮度残差保护，保留旧模型/配方语义；仅提案，尚无改善实证。独立人工收据0，不关闭阶段2–3或A09质量项。

## 文件和复现

- [冻结协议](protocol.json) · [完整结果](report.json) · [视觉判断](visual-review.json) · [归因](cause-analysis.json)
- [最小修复提案](minimal-fix-proposal.md) · [历史恢复](inherited-recovery.json) · [透明测试继承](inherited-alpha-tests.json)
- [历史对齐更正](analysis-correction.json) · [模型归属](model-attribution.json) · [校验](validation.json) · [完整文件清单](artifacts.json)
- [singer卷曲颗粒](crops/singer-1024-hair-grain-compare.png) · [hat织纹](crops/hat-full-weave-compare.png)
- inputs/保留实际模型输入和整图Bicubic；tasks/保留任务配方、输出收据及日志；.run/source为冻结worker和模型，.run/data为隔离原件/实际PNG导出。

执行入口：`.venv/Scripts/python.exe -B -X utf8 scripts/r61-super-resolution-reproduce.py freeze`，随后`run`；已有收据验证哈希后复用。分析`r61-super-resolution-analyze.py`，整理`r61-super-resolution-finalize.py`，均不执行模型。冻结协议/源码漂移时拒绝继续，不删除协议伪装同一实验。
'''
(OUT/'README.md').write_text(text,'utf8')
# Validate the actual saved tasks and outputs, not just claims in the summary.
checks=[]
for rec in r['records']:
    d=m.read(OUT/'tasks'/(rec['sample']+'-result.json'));specpath=OUT/'tasks'/(rec['sample']+'.json')
    assert d['protocolSha256']==m.sha(OUT/'protocol.json') and d['specSha256']==m.sha(specpath)
    for k in ['modelInput','output']:
        actual=m.image_info(ROOT/d[k]['path']);assert actual==d[k]
    assert d['measurement']['sampledPeakRssBytes']<p['limits']['memoryBytes'] and d['measurement']['elapsedSeconds']<p['limits']['taskSeconds']
    assert rec['modelInputEqualsExistingNeutral'] and len(rec['rois'])==3
    checks.append({'sample':rec['sample'],'taskAndOutputHashes':True,'modelInputMatchesNeutral':True,'true2x':True,'rgbAndSRGB':True,'withinBudget':True})
m.verify()
m.write(OUT/'validation.json',{'validatedAt':m.now(),'protocolSha256':m.sha(OUT/'protocol.json'),'protectedHashesChecked':len(p['protected']),'changedProtected':[],'frozenRunnerUnchanged':True,'checks':checks,'viewedROIs':6,'modelRuns':2,'historicalRecoveryRerun':False,'productEdited':False,'independentHumanReceipts':0,'qualityAccepted':False,'scopeLimit':'Hash protection covers frozen source/model/reference inputs; no blanket before-after claim for concurrently written unrelated verification directories.'})
artifacts=[]
for f in sorted(OUT.rglob('*')):
    if f.is_file() and f.name!='artifacts.json':artifacts.append({'path':m.rel(f),'sha256':m.sha(f),'bytes':f.stat().st_size})
for f in sorted((ROOT/'scripts').glob('r61-super-resolution-*.py')):artifacts.append({'path':m.rel(f),'sha256':m.sha(f),'bytes':f.stat().st_size})
m.write(OUT/'artifacts.json',{'scope':'Only new R61 files plus its own isolated .run; excludes this manifest itself. Root .run never recursively scanned.','files':artifacts})
print(json.dumps({'status':'completed-quality-open','artifacts':len(artifacts),'checks':checks},ensure_ascii=False))
