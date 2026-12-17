"""Finalize R59 agent visual observations and verify saved receipts without rerendering.
Observations below were authored after opening all 17 triptychs and 3 registered pairs.
This is a developer-agent review, never an independent human acceptance receipt.
"""
import ast, hashlib, json, struct, zlib
from datetime import datetime
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]; OUT=ROOT/'verification/r59-detail'
def read(p):return json.loads(Path(p).read_text('utf8'))
def write(p,d):Path(p).write_text(json.dumps(d,ensure_ascii=False,indent=2)+'\n',encoding='utf8')
def sha(p):
    with Path(p).open('rb') as f:return hashlib.file_digest(f,'sha256').hexdigest()
def rel(p):return Path(p).resolve().relative_to(ROOT).as_posix()
def chunks(p):
    data=p.read_bytes();i=8;result=[]
    assert data[:8]==b'\x89PNG\r\n\x1a\n'
    while i<len(data):
        size=int.from_bytes(data[i:i+4],'big');kind=data[i+4:i+8].decode();value=data[i+8:i+8+size]
        result.append((kind,value));i+=size+12
    return result

def main():
    report=read(OUT/'report.json');protocol=read(OUT/'protocol.json')
    differences=[]
    for replay in report['replay']:
        first=next(s for s in report['samples'] if s['id']==replay['sample'])['results'][replay['variant']]
        left=chunks(ROOT/first['output']);right=chunks(ROOT/replay['result']['output'])
        types_equal=[k for k,v in left]==[k for k,v in right]
        row={'sample':replay['sample'],'pixelsEqual':replay['pixelsEqual'], 'pngBytesEqual':replay['pngBytesEqual'],
             'chunkTypesSame':types_equal, 'chunkCount':len(left),
             'differentChunkTypes':sorted({ka for (ka,a),(kb,b) in zip(left,right) if ka!=kb or a!=b}),
             'allIdatChunksEqual':types_equal and all(a==b for (ka,a),(kb,b) in zip(left,right) if ka=='IDAT')}
        for (ka,a),(kb,b) in zip(left,right):
            if ka=='iCCP' and kb=='iCCP':
                a=zlib.decompress(a.split(b'\0',1)[1][1:]);b=zlib.decompress(b.split(b'\0',1)[1][1:])
                row['icc']={'lengths':[len(a),len(b)],'differentByteOffsets':[i for i,(x,y) in enumerate(zip(a,b)) if x!=y],
                            'creationDateBefore':list(struct.unpack('>6H',a[24:36])), 'creationDateAfter':list(struct.unpack('>6H',b[24:36])),
                            'equalExceptCreationDate':a[:24]+a[36:]==b[:24]+b[36:]}
        differences.append(row)
    write(OUT/'png-replay-byte-diff.json',{'scope':'Original PNGs kept unchanged. ICC creation-time header accounts for differing bytes; file-level identity is false.', 'results':differences})
    viewed=[{'path':roi['sheet'],'sha256':sha(ROOT/roi['sheet'])} for s in report['samples'] for roi in s['rois']]
    viewed += [{'path':r['sheet'],'sha256':sha(ROOT/r['sheet'])} for r in read(OUT/'pair-review.json')['crops']]
    review={'reviewedAt':datetime.now().astimezone().isoformat(),'reviewer':'Codex developer agent',
        'method':'Actually opened 17 fixed native triptychs and 3 registered ISO-pair sheets through local image viewer; sheet pixels not resized, labels outside pixels. No visible browser/desktop started.',
        'viewedImages':viewed,'independentHumanReceipts':0,'qualityAccepted':False,
        'observations':[
            {'sample':'nikon-d90','fineTexture':'denoise softens thin branch ends; clarity increases branch contrast without recovering missing structure',
             'waxyAppearance':'No skin in these ROIs; waxiness not applicable', 'noise':'sky grain lower with denoise and stronger with clarity',
             'brightEdges':'branch/sky boundary emphasis visible; no calibrated halo-width measurement'},
            {'sample':'singer','fineTexture':'denoise softens faint hair and skin texture along with fine speckle; clarity exaggerates coarse texture',
             'waxyAppearance':'skin looks smoother/flatter, but this .35 case does not establish severe waxiness; do not exaggerate',
             'noise':'residual patterned grain persists; clarity increases skin, hair and smooth-background grain',
             'brightEdges':'bright hair/skin contours emphasized; hat is the clearer halo example',
             'qualification':'ISO3200 camera EXIF in pre-existing JPEG edited by Photoshop; not untouched RAW or clean truth'},
            {'sample':'closed-eyes-hat','fineTexture':'denoise softens fine woven ridges and face texture; clarity strengthens coarse ridges',
             'waxyAppearance':'face smoother, no proof of severe wax-like skin at .35',
             'noise':'clarity also strengthens face/neck grain',
             'brightEdges':'light rims along hat ridges and face boundaries are stronger with clarity; unwanted halo/edge emphasis reproduced',
             'qualification':'existing ISO100 1000x667 JPEG; cannot isolate compression from prior processing'},
            {'sample':'nikon-lights','fineTexture':'sign strokes soften slightly; shadow too dark to establish recovery of fine detail',
             'waxyAppearance':'not a suitable skin ROI','noise':'denoise reduces fine speckle, coarse colored mottling remains; clarity emphasizes grain',
             'brightEdges':'no convincing isolated bright halo in these dark crops'},
            {'sample':'canon-m5','fineTexture':'feather striations become softer with denoise; clarity brings out grain together with feather edges',
             'waxyAppearance':'not human skin; feather smoothing is observable, human waxiness not assessed',
             'noise':'strong chromatic speckle remains, especially near eye and background; colorDenoise is off, so this is not a chroma-algorithm failure',
             'brightEdges':'eye/feather edges stronger; noise is a stronger demonstrated failure than a separate halo measurement'},
            {'sample':'canon-pair-6400','fineTexture':'denoise reduces speckle but softens fine printed cover strokes; low ISO reference shows clearer small structure',
             'waxyAppearance':'not applicable','noise':'clarity intensifies colored grain on flat cover regions and around lettering',
             'brightEdges':'book-cover and lettering boundaries more emphatic; no genuine-detail recovery established',
             'qualification':'3 fixed central-column ROIs registered using unchanged prior settings; different exposures, no clean-target claim'},
            {'sample':'canon-pair-100','fineTexture':'small denoise softening of printed fine lines even at low ISO',
             'waxyAppearance':'not applicable','noise':'minor grain smoothing; clarity adds grain/contrast',
             'brightEdges':'clarity emphasizes pale cover edges and letter boundaries; no universal improvement'}],
        'decision':'P1-G3a remains a real current quality failure. No candidate tested, no production changes, no A08/stage closure.',
        'limits':['Agent review is not independent user acceptance','No calibrated halo-width or severe-waxiness gate added',
                  'No full application save/restart or final-JAR acceptance in this offline worker run','A09/SR and JPEG candidate experiments not rerun']}
    write(OUT/'visual-review.json',review)
    changed=[p for p,h in protocol['protectedInputs'].items() if sha(ROOT/p)!=h]
    worker_changed=[p for p,h in protocol['workerSources'].items() if sha(ROOT/p)!=h]
    source_intact=all(sha(OUT/'source/studio_worker'/Path(p).name)==h for p,h in protocol['workerSources'].items())
    tasks=list((OUT/'tasks').glob('*-result.json'));validated=[]
    for p in tasks:
        result=read(p);spec=p.with_name(p.name.replace('-result.json','.json'))
        assert sha(spec)==result['specSha256'] and sha(ROOT/result['output'])==result['image']['sha256']
        validated.append(rel(p))
    for p in (ROOT/'scripts').glob('r59-detail-*.py'):ast.parse(p.read_text('utf-8-sig'))
    assert not changed and not worker_changed and source_intact
    assert len(viewed)==20 and len(tasks)==30
    validation={'checkedAt':datetime.now().astimezone().isoformat(),'protectedInputsChanged':changed,'currentWorkerChanged':worker_changed,
                'frozenWorkerIntact':source_intact,'taskReceiptsValidated':validated,'viewedImages':len(viewed),
                'scriptSyntax':'all r59-detail scripts parsed','sameExperimentRerenderedDuringAnalysis':False,
                'qualityAccepted':False,'pipeline':'current source snapshot matches live source hashes before and after'}
    write(OUT/'validation.json',validation)
    summary=read(OUT/'receipt-summary.json');raw=read(OUT/'historical-raw-comparison.json')
    lines=['# R59 有界增强质量复现','',
      '**结论：P1-G3a 当前真实失败复现，qualityAccepted=false。未做候选实验，未修改产品源码、阈值或历史证据。**','',
      '以冻结时当前 worker 全部 Python 源文件快照运行生产 `execute_task(EXPORT)`：输入哈希/配方校验 → 完整解码与方向/颜色处理 → 完整 render → sRGB8 PNG。输出整图后才按冻结坐标裁 ROI；没有先裁图、缩图或 FAST 工作画布。源文件哈希前后保持一致，既有 manifest/来源许可随 protocol 保留。','',
      '范围为 R34 三张源图、Nikon D90 ISO1600 / Canon M5 ISO12800 既有 RAW，以及 Canon 5DII ISO100/6400 两次曝光。17 个固定 ROI，另有 3 张配对四列对照。没有新素材或网络，没有递归搜索 .run；只读取契约/脚本/报告明确引用的路径。','',
      '## 真实失败与证据复用','',
      '- R34 六处 ROI × 中性/denoise .35/clarity .30 = **18 张裁块与历史逐像素相等**。R43 两张高 ISO RAW 的完整中性像素一致，五处 ROI × 三变体 = **15 张裁块与历史逐像素相等**。这说明当前链仍保留旧失败；后续同源码/依赖/素材/参数/ROI可直接继承本收据，不重跑。',
      '- 旧报告未覆盖当前完整增强导出链：R34/R43增强对照为中性整图后直接 apply_detail；现有配对网页验证的是色噪 .75。因此本轮补完整 EXPORT 链，而没有重跑旧超分、JPEG 候选或完整回归。',
      '- 已查看全部20张原生拼图。降噪减轻细颗粒，同时软化细枝、发丝、织纹和羽毛；清晰度加强天空、皮肤和羽毛颗粒，帽檐/面部亮边更明显。没有据此宣称所有场景失败或严重蜡感已被量化。',
      '- 辅助量：D90天空相邻亮度变化量在 clarity .30 下 +23.80%；singer皮肤 +29.41%；M5羽毛 +29.79%。denoise .35 后 singer发丝为中性值的72.08%，M5羽毛为73.76%。这些量混合纹理与噪声，只支持观察，不是通过阈值。','',
      '## 最小可修原因','',
      '1. 亮度降噪逐RGB通道在线性光执行固定3×3中值，并与原图按 .35 混合；没有纹理/噪声置信度判断。细线与孤立颗粒会一起被改写。整图计算的radius不控制median分支，因此不能把失败归因为“降噪用了12像素模糊”。',
      '2. 清晰度以三遍box blur提取残差，`T=clip(2I-F,0,1)`，`.7I+.3T`。未饱和时残差放大1.3倍，噪声同样被放大；宽边缘残差与裁切会加强亮/暗边。缺少噪声抑制和边缘过冲限制。',
      '3. R43与当前denoise/clarity循环及依赖AST一致；新增colorDenoise前置分支本轮关闭。最小下一步是版本化的局部保护/过冲限制实验，保留旧算法以重放历史配方。此方向尚未实证，不能当修复已完成。本轮到此停止，不穷举算法、不调阈值。','',
      '## 一致性与实际资源','',
      f'- 七张源图的省略detail与显式0均整图像素一致。共{summary["exportCount"]}份独立进程导出收据（28份矩阵+2份配方重放），任务耗时合计{summary["totalTaskSeconds"]:.3f}秒，最高50ms采样RSS为{summary["maxSampledRssBytes"]/1024**2:.2f}MiB。单项耗时/RSS在report及tasks中；不是通用性能承诺。',
      '- hat和M5的 .35 配方从落盘task重读，在新worker进程重放，PNG解码像素和全部IDAT数据一致；**PNG字节不一致**，仅iCCP的ICC创建日期变化。原文件及两个哈希均保留，未归一化伪造一致。',
      '- effective quality记为EXACT，依据EXPORT的完整工作尺寸及代码分支；EXPORT本身不返回effectivePreviewQuality字段，不伪造worker原始指标。',
      '- 这是worker落盘配方/进程重启验证，**不是应用保存版本、数据库恢复、backend/JAR重启验收**。未运行应用服务或界面；此项由最终集成验收承担。','',
      '## 文件入口','',
      '- [冻结协议、源图/许可/源码哈希及ROI](protocol.json)',
      '- [完整导出收据与逐ROI指标](report.json) · [资源/关闭/重放摘要](receipt-summary.json)',
      '- [逐图视觉判断与查看哈希](visual-review.json) · [算法归因](cause-analysis.json)',
      '- [历史RAW像素对照](historical-raw-comparison.json) · [配对注册](pair-review.json)',
      '- [PNG字节差异](png-replay-byte-diff.json) · [最终保护与收据校验](validation.json)',
      '- [hat亮边与织纹](crops/closed-eyes-hat-texture-compare.png) · [M5羽毛](crops/canon-m5-feathers-compare.png) · [Canon配对细纹](crops/canon-pair-r2c2-registered.png)',
      '- 所有原生三列/四列对照位于`crops/`；原尺寸PNG位于`data/tmp/`，任务和测量位于`tasks/`，只读冻结worker位于`source/`。','',
      '脚本：`scripts/r59-detail-reproduce.py`、`scripts/r59-detail-analyze.py`、`scripts/r59-detail-finalize.py`。复现脚本遇已完成任务先验证哈希并复用；不要删除protocol或改冻结runner后冒充同一实验。分析/整理不重新执行产品处理。','',
      '独立人工收据为0，A08质量与阶段退出继续开放。singer为已编辑JPEG；高低ISO为不同曝光；无干净真值、无严重蜡感/halo宽度量化，也没有A09/超分结论。']
    (OUT/'README.md').write_text('\n'.join(lines)+'\n',encoding='utf8')
    artifacts=[]
    for p in sorted(OUT.rglob('*')):
        if p.is_file() and p.name!='artifacts.json':artifacts.append({'path':rel(p),'sha256':sha(p),'bytes':p.stat().st_size})
    artifacts += [{'path':rel(p),'sha256':sha(p),'bytes':p.stat().st_size} for p in sorted((ROOT/'scripts').glob('r59-detail-*.py'))]
    write(OUT/'artifacts.json',{'scope':'R59 new files only; self excluded','files':artifacts})
    print(json.dumps({'status':'reproduced-quality-not-accepted','files':len(artifacts),'workerChanged':worker_changed,'protectedInputsChanged':changed,'reviewedSheets':len(viewed),'report':rel(OUT/'README.md')},ensure_ascii=False))
if __name__=='__main__':main()
