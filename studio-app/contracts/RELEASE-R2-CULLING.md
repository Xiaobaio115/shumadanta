# R2 本地辅助选片 — 共享接口契约（2026-11-25）

本轮补 F07 的可交付子集：1–20 张已导入照片、本机清晰度/曝光统计、精确重复与相似分组、可解释推荐、手工 KEEP/SKIP/UNREVIEWED、刷新恢复、已保留照片交给编辑器批量编辑/导出。无模型，不宣称闭眼/表情/审美识别。原图、编辑历史、收藏星级不变；禁止自动删除。R1 验收包保持原样。

## 独占写入范围
- Agent A：backend/**、database/migrations/**。迁移3、API、ANALYZE工作流、分组推荐、真实 Java 测试。不得 clean/package，不操作8080。Maven测试与主Agent协调。
- Agent B：frontend/**。辅助选片界面/类型/服务/测试。不得改后端、worker或主脚本；无需mock为真AI。沿用现有主题，不重构编辑器。
- Agent C：worker/**。CPU分析、ANALYZE协议、独立测试。不得写DB，不操作8080。
- 主Agent：contracts/**、scripts/**、verification/**、项目总文档、最终构建及真实浏览器验收。负责集成问题修复（先协调独占）。

## 页面与交互
视觉：沿用石墨色专业工作台，照片为主要内容，暖橙强调当前操作，清楚的分组分隔，少装饰卡片。内容：编辑器共享入口“辅助选片”→当前选中照片/待分析范围→运行进度→分组照片与判断依据→手动标记→“将保留照片选入编辑器”。交互：真实任务进度；焦点与键盘可达；打开照片比对/放大不改变编辑草稿；只在明确点击选入编辑器时切换多选。移动减少动效。
- 默认使用当前编辑器已选中照片（若空则当前已加载的READY照片），1–20张，明确数量与范围；超过20不能悄悄截断。
- 列出最近运行，可恢复以前结果；显示分析失败/取消及重试。每张有真实缩略图；结果查看原图代理，不冒充当前调色结果。
- 质量分是相对提示，显示清晰度、暗部/高光占比、低纹理提示。不能直接称好片/废片。
- 每组推荐只给建议。可一键“保留每组推荐”但不自动SKIP其他照片，不覆盖已有人工SKIP；手工状态可撤销回UNREVIEWED。
- 选片结果持久化，版本冲突409重载提示，不能静默覆盖。失败可重试且沿用run中的item。

## API（/api/v1 前缀沿用工程现状；请先核实当前client前缀）
POST /projects/{projectId}/culling-runs
Header Idempotency-Key required；body {photoIds:string[]}，1..20、不重复、同项目、READY；拒绝不完整输入，不部分入队。能力缺失可409/503并明确文案；支持已在线ANALYZE。一次调用创建所有job，事务原子；同key同body返回原run，不同body409。
GET /projects/{projectId}/culling-runs → {items:CullingRunSummary[]}，最近20个。
GET /culling-runs/{runId} → CullingRun
PATCH /culling-runs/{runId}/decisions → CullingRun
body {expectedVersion:number,items:[{photoId,decision:'KEEP'|'SKIP'|'UNREVIEWED'}]}；1..20，唯一且属于run，事务原子；完成或部分失败的run均可手动决定。version仅用于decision并递增。
重试/取消沿用 POST /jobs/{id}/retry 和 /cancel。retry返回新job，后端必须把所属runitem的job_id更新；不能修改已成功项。

CullingRunSummary: {id,projectId,algorithmVersion:'cpu-cull-v1',state:'RUNNING'|'SUCCEEDED'|'PARTIAL'|'FAILED'|'CANCELLED',total:number,completed:number,failed:number,cancelled:number,createdAt:string,version:number}
CullingRun extends summary: {items:CullingItem[],groups:CullingGroup[]}
CullingItem: {photoId,displayName,thumbnailArtifactId:string|null,previewArtifactId:string|null,jobId,jobState:JobState,progress:number,stage:string,errorCode:string|null,decision:'UNREVIEWED'|'KEEP'|'SKIP',analysis:CullingAnalysis|null}
CullingGroup: {id:string,kind:'EXACT'|'SIMILAR'|'SINGLE',photoIds:string[],recommendedPhotoId:string|null}
- 每个成功分析项恰好属于一个group；groups仅当所有item terminal时生成，避免跳动；失败/取消不混入成功组但保留在items供手工选择。state有成功+非成功=PARTIAL，全取消=CANCELLED，0成功且有失败=FAILED，所有成功=SUCCEEDED。
- 分组ID从kind+有序成员ID稳定派生；同等分用输入序/ID稳定排序。
- 推荐按score最高、稳定打破并列。exact=sourcePixelHash+width+height相同。近似分组使用确定性 complete-link/全成员匹配，禁止传递链把不相似端点合并。阈值见下，算法版本写入运行。

## Worker协议
增加capability ANALYZE（原类型保持）。job.request 精确 {analysisVersion:'cpu-cull-v1'}，job.photoId必填、revisionId可空；input和outputPrefix沿用原协议和原图hash校验、路径/资源/lease/取消约束。
ANALYZE 不产生文件，完成 outputs:[]，metrics:{analysis:CullingAnalysis,analysisMs:number,decoderVersion:'cpu-m1'}。supervisor在提交时附加metrics.peakRssBytes（非负整数，必须允许并校验）；可选decodeMs/renderMs/encodeMs/totalMs只允许非负有限计时，其他未知字段拒绝。必须在统计前后验证原图；不跑全尺寸调色/蒙版render。
CullingAnalysis 精确字段：
{version:'cpu-cull-v1',sourceSha256:string64hex,sourcePixelHash:string64hex,width:positiveInt,height:positiveInt,sampleWidth:1..512,sampleHeight:1..512,dHash:string16hex,histogram:number[48],meanLuma:0..1,lumaStd:0..1,darkFraction:0..1,brightFraction:0..1,sharpness:0..100,score:0..100,flags:string[]}
flags枚举 LOW_DETAIL,LOW_SHARPNESS,DARK,BRIGHT,CLIPPED_SHADOWS,CLIPPED_HIGHLIGHTS,TRANSPARENCY；不输出路径/GPS/人脸信息。
- EXIF/ICC归一后的RGB/RGBA像素计算sourcePixelHash（含尺寸/模式定义，并写文档），只分析原始照片；透明像素先合成白底供统计和hash描述量，但pixelhash保留真实alpha，不把不同alpha当exact。
- 最长边≤512、有界内存，灰度亮度normalized，dHash使用9×8亮度相邻差产生64bit、固定高位顺序，RGB每通道16bins拼48维，总和1（每通道1/3）。
- sharpness建议归一化拉普拉斯方差评分，score结合清晰度/曝光；Agent C确定精确固定公式和flags阈值写worker文档，确定性同输入同指标，所有值finite。
- SIMILAR：两图比例ratio的相对差≤0.05；dHash Hamming≤8；histogram L1≤0.25；双方lumaStd≥0.02；未达则各自SINGLE；EXACT优先且可把同一exact小组作为相似组基元，不能拆散精确重复。
- Java严格校验字段/类型/范围/总和/hash/sourceSha256、尺寸一致原始归一尺寸；metrics分析只在有效lease完成后写photo_analysis（model_manifest_json='[]'）及runitem引用。拒绝伪造source/非法数值/多余输出，重复complete幂等。

## 持久化与验收
迁移3新增culling_run及item表（由A设计，不复用不完整旧selection_group以免改旧check），所有父子photo/project关系约束，升级前备份、外键和integrity验证，保留v1→v2→v3升级。runitem保存decision；analysis可引用已有photo_analysis；不清理旧数据。
A重点：原子创建、idempotency、跨项目拒绝、completion校验/租约/cancel/retry、迁移保留历史、精确/近似/低纹理和传递链分组、决策冲突/持久化。
B重点：正确作用范围、非真AI文案、loading/failure/重试、历史恢复、决策冲突、安全多选交接、弹层键盘、两个主题窗口尺寸。
C重点：清晰/模糊排序、暗亮/纯色/透明小图、EXIF方向、相同像素不同编码、不同内容防误组描述量、ANALYZE任务验证、原图不变、时空上限。
主验收：真实Java+Python+浏览器，样本原图/重复编码/模糊/曝光/不相关图→分析→组结果→手动决策→刷新/重启→编辑器多选→实际导出；原图hash不变。保留R1证据，另存R2报告。不宣称完整F07已通过人像语义与真实工作室样本质量验收。
