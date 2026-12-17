"""Conclude the existing single run; no image filtering or new experiments."""
import json
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1];OUT=ROOT/'verification/r61-denoise'
def load(name):return json.loads((OUT/name).read_text('utf-8'))
notes={
'nikon-d90/texture':'细枝较legacy与R60更软，细小分叉对比变弱；不支持保纹理优势。',
'nikon-d90/smooth':'颗粒较R60减轻；相对legacy差异很小，不能将1.32%代理变化宣称显著观感改善。',
'singer/texture':'较legacy保留更多细颗粒/细节，但噪声也较多；不能从这张图区分真实纹理与噪声。',
'singer/skin':'较R60平滑，皮肤细纹同时变软；相对legacy无明确综合优势。',
'singer/background':'背景亮度颗粒轻微减少；差异有限。',
'closed-eyes-hat/texture':'帽子编织细纹较legacy保留更好，接近R60；脸部颗粒减轻但皮肤有平滑。属于局部有利证据。',
'nikon-lights/shadow':'暗部彩色点仍明显；仅亮度处理没有解决彩色噪声。与legacy相比无可靠明显优势。',
'nikon-lights/sign':'文字轮廓仍在，背景彩色颗粒保留；没有可确认的纹理/噪点共同优势。',
'canon-m5/feathers':'羽毛大方向仍在，亮度颗粒较R60减少；细羽纹也软化，彩色颗粒明显。',
'canon-m5/eye':'眼部边界仍在，彩色噪点仍明显；相对legacy无明确提升。',
'canon-m5/background':'彩色颗粒仍明显；亮度高通代理反而比legacy高4.19%，不支持总体背景改善。',
'canon-pair-6400/r1c2':'色块亮度颗粒较R60减少，颜色颗粒仍在；边界未见明显新光晕。',
'canon-pair-6400/r2c2':'文字可读性仍在，雕纹较R60平滑；未证明比legacy更保细纹。',
'canon-pair-6400/r3c2':'字边保留但纸张/装饰细节稍平滑；残留彩色噪点，综合优势不明确。',
'canon-pair-100/r1c2':'较干净输入也被平滑，色块平坦处轻微减粒；并非纹理改善证据。',
'canon-pair-100/r2c2':'低ISO装饰细线较neutral/R60柔化；固定h未对干净图主动减弱。',
'canon-pair-100/r3c2':'文字主体保持，装饰细纹轻微平滑；无明确净收益。'}
a=load('objective-review.json');r=load('report.json');p=load('protocol.json')
visual={'reviewer':'AI image inspection, not independent human acceptance','display':'17 saved sheets inspected; each tile retains original ROI pixels, no resampling in saved sheets; 2x2 neutral/legacy/R60/R61','humanReceipts':0,'rows':[{'id':x['id'],'sheet':x['sheet'],'observation':notes[x['id']]} for x in a['rows']],'decision':'REJECT_INTEGRATION_MIXED_QUALITY','qualityAccepted':False,'productionIntegrated':False}
(OUT/'visual-review.json').write_text(json.dumps(visual,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
lines=['# R61 独立亮度 NLM 单候选结论','',
'**拒绝集成。局部改善存在，但没有证明保纹理与降噪的总体净收益。** 本轮已结束；不扫描参数，不新增实验。用户告知 R60 已正式 select，默认 `cb74e226…`；本实验不改变该选择，也不将历史 R60 混合候选的结论移用于当前正式版本。','',
'唯一候选 `LUMA_PATCH_NLM_EXPERIMENT_1`：既有 OpenCV 单通道 fastNlMeansDenoising，h=10、template=7、search=21；完整自然图编码域亮度处理，denoise=.35、clarity=0、chromaDenoise=0。7张固定输入、17ROI，各全图只运行一次，输出原尺寸后取ROI，无新增照片、下载模型、依赖安装或源图副本。','',
'## 非重复性与依据','',
'R43 JPEG NLM为彩色h6/hColor8、7/21、人工压缩/对照ROI；R43色度对照为彩色h2/hColor7、3/11、局部上下文。此次问题、输入范围、颜色语义和处理顺序不同，并未重做JPEG修复。官方原始教程已经下载为 opencv-official-tutorial.md，URL及哈希见 official-source.json。h=10/7/21是教程给出的通用建议，非经本组样本标定。web工具未返回可用内容，官方docs站HTTP403；实际保存的是官方opencv仓库4.13.0标签原文。','',
'代码先round(.2126R+.7152G+.0722B)得到8位亮度，过滤后round(.35*(目标-原亮度))，将相同整数增量加给三个RGB通道。增量按[-minRGB,255-maxRGB]约束，避免独立通道裁剪改变色差。因此R-G、G-B严格不变；不声称感知饱和度恒定。与legacy线性RGB median的.35强度语义不同，不能静默替换旧recipe。','',
'## 实际结果','',
'17张固定ROI四格对照已由代理逐张查看，记录在 visual-review.json；没有独立真人验收，也没有干净真值。高通RMS含真实纹理、梯度误差也含噪声，仅作描述诊断，不是新硬门槛。','',
'| 固定平坦ROI | legacy亮度高通RMS | R61 | 相对legacy |','|---|---:|---:|---:|']
for x in a['rows']:
 if x['id'] in p['smoothROIs']:
  lines.append(f"| {x['id']} | {x['metrics']['legacy']['highPassLumaRms']:.3f} | {x['metrics']['r61']['highPassLumaRms']:.3f} | {100*x['noiseProxyRelativeToLegacy']:+.2f}% |")
lines += ['',
'帽纹比legacy保留更多，是局部有利证据；D90天空与singer背景亮度颗粒略减。相反，D90细枝变软（相对legacy的coherent gradient error增加130.4%，结合看图而非单独判定），singer皮肤和低ISO装饰细纹也有平滑。M5背景未优于legacy；彩色颗粒受本轮“色度不动”约束继续保留。不能以更平滑的亮度或保留更多噪声中的细节宣称总体成功。','',
'归因限于本实现：固定h缺乏信号/噪声自适应；编码亮度与旧线性RGB处理的相同滑杆值不是等效强度；等通道增量的色域约束会削弱暗部修正。M5整图2,683,007像素、night-lights整图411,302像素触发增量约束（全图统计，不推断某个ROI全部来自此机制）。未做额外消融，不宣称已分离所有原因。','',
'## 不变量与成本','',
'7张实际输入均RGB；全图逐像素检查等通道增量通过，尺寸/mode/ICC保存通过。单独确定性合成数组检查amount=0完全不变、alpha精确保留、hidden RGB精确保留、半透明像素锁定，以及改变隐藏RGB不影响可见结果，均通过。这不是新增摄影素材，也不等于真实透明照片验收。非opaque附近13像素锁定由NLM search半径10+patch半径3依赖范围决定，不是质量调参。','',
'现有依赖：NumPy 2.3.5、Pillow 12.0.0、opencv-python-headless 4.13.0.92、psutil 7.1.3。CPU线程固定8、禁用OpenCL。实验冻结上限20分钟/子进程RSS 8GiB。','',
'| 输入 | 候选计算秒 | 含PNG读写/校验子进程墙钟秒 |','|---|---:|---:|']
for s in r['samples']:lines.append(f"| {s['id']} | {s['computeSeconds']:.3f} | {s['measurement']['wallSeconds']:.3f} |")
lines += ['',f"全部7图墙钟 **{r['batchSeconds']:.2f}秒**；不含原RAW解码及生产EXPORT全链，不能直接等同产品端到端性能。证据含7张新派生全图与17张对照图，约195MiB；未复制中性输入/源照片/环境。",'',
'**内存记录缺陷：** report.json的peakRssBytes约5MiB只是Windows venv启动器，不能作为实际计算RSS。保留原记录并以resource-correction.json显式更正。独立晚期监测仅取得canon-pair-100运行进程Windows peak_wset 470,171,648 bytes（448.4MiB），不是整批峰值；前6张内存峰值与8GiB完整强制执行无法补证。未为补成本重跑，不宣称完整资源验收通过。','',
'## 最小版本接入方案','',
'本候选不接入；当前最小产品改动为0，保留用户已正式选择的R60默认。若将来有另行批准且质量通过的亮度实现，新增明确denoiseMethod/schema版本，旧recipe缺省继续旧实现，新方法显式选择；不复用旧.35强度语义。最小接入点仅DETAIL的denoise分支，clarity和色度不联动；必须维持amount0字节不变、alpha/hidden RGB隔离、保存/重开/导出方法一致，以及明确预览与原尺寸处理关系。以上是未来接口约束，不是批准本候选或启动下一实验。','',
'## 文件与收尾','',
'- scripts/r61-denoise-experiment.py：冻结协议、一次全图处理、固定ROI分析；冻结后未修改。',
'- scripts/r61-denoise-conclude.py：只整理本次结果和逐图观察，无重新过滤。',
'- verification/r61-denoise/protocol.json：运行前冻结的参数、输入哈希、ROI、许可来源、依赖与限制。',
'- report.json、*-result.json、*-execution.log、progress.json、resource-correction.json：执行事实和成本限制。',
'- objective-review.json、visual-review.json、*-full.png、crops/*-compare.png：结果与17ROI证据。',
'- official-source.json、opencv-official-tutorial.md：官方原始依据。',
'- REPORT.md：本结论。','',
'本次分析完成时，所列引用文件与7个中性输入哈希一致（当时结果记录于objective-review.json）；这不是对后续并行工作区状态的保证。本实验没有修改产品、.venv或旧证据。qualityAccepted=false，productionIntegrated=false。','']
lines += ['并行授权说明（2026-12-14）：主线程已解冻R61产品并实施CLARITY_PROTECTED_V1的worker/backend/frontend跨层改动，属于独立授权工作，与本NLM候选无关。“本候选产品改动为0”只描述本实验写集，不要求整个工作区保持冻结。本轮protocol.json的直接protectedReferences不包含当前产品worker/backend/frontend源文件；引用的R60协议内历史workerSources哈希也不约束当前产品。后续授权改动不得视为NLM污染，不应据此恢复、覆盖产品或回滚主线程工作。', '', '依赖边界：候选从既有R59 neutral PNG离线开始，仅调用现有NumPy/OpenCV/Pillow；指标复用scripts/r60-detail-analyze.py，其creative导入来自verification/r60-detail/source/studio_worker/creative.py冻结副本，不依赖当前产品creative。结果不代表当前清晰度跨层版本的端到端验证。冻结协议与既有数值结果保持原样；本次只补充说明，没有重跑或新增审计。', '']
(OUT/'REPORT.md').write_text('\n'.join(lines),encoding='utf-8')
print('Concluded: REJECT_INTEGRATION_MIXED_QUALITY; 17 reviewed; no rerun.')
