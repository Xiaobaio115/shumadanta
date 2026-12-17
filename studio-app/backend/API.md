# 数码蛋挞后端接入协议（R11）

## R11 精细五官定位

新增 POST /api/v1/photos/{photoId}/face-landmarks（严格空对象）、GET 同路径最新任务与 GET /{jobId}。任务返回沿用R8；新分析版本为 mediapipe-landmarks-v1，每脸增加478个原图归一化[x,y]点，保留YuNet五点与脸框置信度，并记录两个模型哈希及 skippedFaces。失败候选计数，禁止用五点伪造mesh或静默降级。

创建、领取和重试要求同一worker具备ANALYZE、FACE_DETECT、FACE_LANDMARKS及对应decoder；普通face-detections与新接口结果隔离，完成结果必须匹配请求版本。检测不改配方历史/原图，沿用nonce、lease、取消、幂等与恢复。无新增数据库迁移。精确字段及数量约束见 [R11契约](../contracts/RELEASE-R11-FACE-LANDMARKS.md)。

本轮后端生产构建1053项回归通过；协议/HTTP细节见 [后端交接](verification/r11/HANDOFF.md)。整体验收见 [R11交付](../verification/R11-DELIVERY.md)。以下R8段落保留旧接口兼容范围。

## R8 本地人脸候选

- POST /api/v1/photos/{photoId}/face-detections，严格空对象body {}，沿用nonce认证，返回202；照片须READY且在线worker支持该格式及FACE_DETECT。已有同图活动任务会复用。
- GET /api/v1/photos/{photoId}/face-detections/{jobId} 返回指定任务，GET不带jobId返回最近任务。没有最近记录时404/NOT_FOUND属于正常空状态。
- data为 {jobId,photoId,state,progress,errorCode,detection}；仅SUCCEEDED带检测结果。取消/重试复用既有jobs接口，重试仍校验来源及能力。
- ANALYZE请求严格 {"analysisVersion":"yunet-face-v1"}，不能由只支持旧选片能力的worker领取。成功结果保存在job_attempt.metrics_json；不写配方、正式版本、选片表或图像产物，SQLite保持v3。
- 检测结果包含固定模型SHA256、sourceSha256、EXIF归一原图宽高、实际检测宽高、truncated及最多20项faces；坐标有限且归一化，候选框不越界。原图哈希、尺寸、模型版本、租约及完成幂等由后端验证。
- FACE_DETECT仅在worker真实自检通过且在线时READY；AI_BEAUTIFY等完整功能不因此变成就绪。

完整字段和失败边界见 [R8契约](../contracts/RELEASE-R8-FACE-DETECTION.md)，527项Java测试及生产证据见 [R8交付](../verification/R8-DELIVERY.md)。

## R7 预览质量与兼容

POST /api/v1/photos/{id}/draft-previews 和 /previews 可选 previewQuality，严格字符串 EXACT 或 FAST，省略默认 EXACT。null、非字符串和其他值返回400，不创建任务。票据及任务请求均返回/记录previewQuality；EXACT维持既有renderKey，FAST使用独立键。质量不写入recipe、draftHash或历史。

Photo列表/详情的previewQuality与previewArtifactId对应，表示已缓存产物的请求质量；无产物为null，旧任务及INGEST代理为EXACT。草稿任务仍不替换正式照片缓存。RAW FAST请求会由worker按原工作尺寸精确计算，实际有效质量通过任务metrics记录，票据仍标识FAST。

FAST只对JPEG/PNG先限制工作图长边至maxEdge，再运行编辑算子和最终尺寸限制；EXACT先原尺寸处理再缩小。FAST可能改变细节/像素半径效果，不是导出质量。POST /export-batches在顶层、options和每个item中均拒绝previewQuality，包括幂等重放；原尺寸冻结导出保持。

完整契约见 ../contracts/RELEASE-R7-INTERACTION.md；Java协议证据见 verification/r7/HANDOFF.md。后文R1–R6段落记录各增量当时语义，预览质量以本节为准。


本文件是前端 B / worker C 的实现契约。Java17 + Spring Boot 3.5.16；服务绑定 127.0.0.1:8080。所有时间为 UTC ISO8601，ID 为 UUID。正常响应 {data,requestId}，错误 {error:{code,message,retryable,details},requestId}。轮询 /jobs/{id}（建议 1 秒），M1 不提供 SSE。

## 鉴权
GET /api/v1/system/bootstrap → {nonce,apiVersion:"v1"}。所有 /api 写请求携带 X-Studio-Nonce；浏览器 Origin 仅允许 http://127.0.0.1:8080、http://localhost:8080、http://127.0.0.1:5173、http://localhost:5173。无 Origin 的本机脚本仍须 nonce。Host 仅上述本机主机/端口。内部路由禁止浏览器 Origin，必须 Authorization: Bearer $STUDIO_WORKER_TOKEN；无配置 token 则 503，浏览器不能取得该 token。STUDIO_DATA_DIR 指向 data 根。

## 前端接口（/api/v1）
- GET /system/health → {status,workerConfigured,workerOnline,databaseVersion}。
- GET /system/capabilities → {tools:[{toolId,implementationState,availability,reason,supportedRecipeVersions,inputLimits,executorKinds}],worker}。
- GET /projects → {items:[project]}；POST /projects {name} → 201 project。
- POST /projects/{id}/imports：multipart files（1–20），可选 groupName；必须 Idempotency-Key。→ 202 {importGroupId,photoIds,ingestJobIds,rejected:[]}。同 key+内容安全重放；不同内容 409。
- GET /projects/{id}/photos 支持 q、importGroupId、favorite(true/false)、minRating(0..5)、format(RAW/JPEG/PNG)、processingState(IMPORTING/PROCESSING/FAILED/READY/STALE)、sort(createdAt/name)、limit(1..100)、cursor。→ {items,nextCursor}。未知筛选 400。
- GET /photos/{id} → photo；ETag 为带引号的 photo.version。
- photo 字段：id、photoId、projectId、displayName、importState、format、isRaw、width、height、orientation、metadata、currentRevisionId、version、organization:{favorite,rating,version}、thumbnailArtifactId、previewArtifactId、processingState、createdAt。详情另含 currentRevision。
- GET /photos/{id}/revisions → {items:[{id,photoId,parentId,seq,recipeVersion,recipe,recipeHash,label,createdAt}]}（seq升序完整树）。
- POST /photos/{id}/revisions {parentId,recipe,label} + If-Match: "version" → 201 {revision,photo}。parentId 必须为当前版本；冲突409；旧分支保留。
- PUT /photos/{id}/current-revision {revisionId} + If-Match → {photo}，仅移动游标。
- PATCH /photos/{id}/organization {favorite?,rating?} + If-Match（organization.version）→ organization，独立 ETag，不写编辑版本。
- POST /photos/{id}/draft-previews {basisRevisionId,recipe,draftHash?,maxEdge?:1600} + If-Match → 202 {jobId,draftHash,renderKey,revisionId}。recipe.source 由服务生成/覆写；draftHash 如提供是客户端关联标识，服务同时用规范配方哈希计算renderKey；basisRevisionId 必须等于当前版本。
- POST /photos/{id}/previews {revisionId,maxEdge?:1600} → 202 {jobId,renderKey,revisionId}（固定历史版本，无需 If-Match）。maxEdge 64..1600。完成产物在 job.artifacts。
- POST /export-batches {projectId,items:[{photoId,revisionId}],options:{format:"JPEG"或"PNG",quality?:95}} + Idempotency-Key → 202 batch。1–20项，固定版本，JPEG白底，PNG透明，完整分辨率。
- GET /export-batches/{id} → {id,projectId,options,createdAt,items:[{id,photoId,revisionId,jobId,outputName,state,artifacts}]}。
- GET /export-batches/{id}/download → application/zip 附件，文件名 digitaltart-export-{id}.zip；R1 状态、清单及错误规则见下文。
- GET /jobs/{id} → {id,type,state,photoId,revisionId,progress,stage,errorCode,errorDetails,request,artifacts,createdAt,updatedAt}。终态 SUCCEEDED/FAILED/CANCELLED；暂态 QUEUED/RUNNING/RETRY_WAIT/CANCEL_REQUESTED。
- POST /jobs/{id}/cancel → job；POST /jobs/{id}/retry → 202 job（仅FAILED/CANCELLED，创建新任务，固定旧revision，EXPORT更新执行指针）。
- GET /artifacts/{id}/content 返回真实文件流。artifact:{id,role,mime,width,height,size,sha256,url}。无绝对路径。

## 配方 v2
schemaVersion=2、pipelineVersion=dual-v2；source={photoId,originalSha256,orientation}由Java生成；decode={profileId:"raw-linear-srgb-v1",decoderVersion:"cpu-m1"}。
colorNodes 为一个 {id:"color-1",kind:"BASIC_COLOR",version:1,enabled:true,params:{exposureEv:0,temperatureOffset:0,tint:0,contrast:0,highlights:0,shadows:0,saturation:0}}；也允许空数组，表示无调色。曝光[-5,5]其余[-1,1]。
geometry 默认 {targets:[],manualControlPoints:[]}，R5 manualControlPoints 支持最多16个 TRANSLATE@1 手动液化点，严格字段和位移约束见下文；localAdjustments 默认 []，最多8层，支持 LOCAL_EXPOSURE@1、LOCAL_COLOR@1（全部七项局部参数）、LOCAL_RETOUCH@1 及 R6 的 LOCAL_TINT@1 / LOCAL_BLUR@1 / LOCAL_HEAL@1。mask 为 RADIAL/LINEAR 或 BRUSH@1，完整字段、范围及画笔总预算见 [R3蒙版契约](../contracts/RELEASE-R3-MASKS.md)。旧几何蒙版语义见 [原蒙版契约](../contracts/M3-manual-masks.md)。

background 必须为完整 KEEP、TRANSPARENT 或 SOLID 对象；缺少整个字段默认 KEEP。透明/纯色模式的 foregroundMaskId 必须引用同配方存在的局部层，backgroundBlobId 为 null；SOLID 还需六位十六进制 color，服务归一化为大写。停用局部调色仍可作为背景选区；删除引用层时调用方必须在同一配方中恢复 KEEP。未知、缺失或悬空字段400。

detail={denoise:0,clarity:0,superResolution:{enabled:false,scale:2,modelId:null}}；framing={crop:{x:0,y:0,width:1,height:1},rotateQuarterTurns:0,flipX:false,flipY:false}；overlays=[]；modelManifest=[]。R6允许detail.denoise/clarity在[0,1]内、overlays最多16层；superResolution仍只允许禁用默认值。顺序为全局调色→有序局部层→背景→有序手动液化→detail→crop→顺时针旋转→flip→overlays。缺少可选默认字段由服务补齐；未知字段/未支持非默认能力400。v1历史保留，但当前引擎不能重新渲染v1；返回明确错误。R3整体验收67项通过，证据见 [R3交付记录](../verification/R3-DELIVERY.md)。


## R6 创作、细节与规则助手

完整字段、数值范围、透明度和处理顺序见 [R6契约](../contracts/RELEASE-R6-CREATIVE.md)。新增LOCAL_TINT（颜色/强度/亮度保持）、LOCAL_BLUR（强度/半径）、LOCAL_HEAL（强度/源取样偏移）共用原手动蒙版与8层预算；文字和四种内置贴纸共用16层覆盖物预算，位置相对构图后的画布。禁用、零值也严格校验；未知字段、重复ID、非法颜色、外部字体路径、超额层数均400且不写入历史。

能力接口新增LOCAL_TINT、LOCAL_BLUR、LOCAL_HEAL、DETAIL_ENHANCE、OVERLAYS，保持IMPLEMENTED/CPU与既有worker在线门控。文字使用SYSTEM_SANS枚举，在本机解析Microsoft YaHei；字体不可用返回SYSTEM_FONT_UNAVAILABLE。AI_BEAUTIFY仍为PLANNED，不用手动工具冒充自动AI。

助手没有新增服务端接口。前端为三个固定规则方案创建独立draft-previews候选，保留照片/项目/正式版本/草稿基线；候选完成且确认前重新读取服务器照片版本，通过后一次更新本地草稿。生成候选不创建正式历史，也不覆盖当前画布票据；正式保存和导出复用上述版本与冻结接口。

## R4 手动局部柔肤（LOCAL_RETOUCH@1）

完整图像与交互语义以 [R4 契约](../contracts/RELEASE-R4-RETOUCH.md) 为准。数据库仍 v3，配方仍 schemaVersion=2 / pipelineVersion=dual-v2；旧配方默认值、历史和任务协议不变，不增加数据库迁移或模型。

~~~json
{"id":"retouch-uuid","kind":"LOCAL_RETOUCH","version":1,"enabled":true,"params":{"amount":0.35,"radius":0.006,"detailProtection":0.65},"mask":{"kind":"BRUSH","version":1,"inverted":false,"strokes":[]}}
~~~

- 层字段必须恰为 id/kind/version/enabled/params/mask。version 必须为整数 1，enabled 必须为布尔值；id 非空、最多 100 个 Unicode 码点且在所有局部层种类间唯一。
- params 必须恰为 amount/radius/detailProtection；amount、detailProtection 为 [0,1] 有限 JSON 数，radius 为 [0.001,0.03] 有限 JSON 数。拒绝字符串、布尔值、null、缺失和未知字段、非有限数及越界值。UI 百分比由前端换算；半径按构图前短边比例计算，上限 64px。
- RADIAL、LINEAR、BRUSH@1 沿用 R3 校验；空 strokes 合法。所有局部层共用最多 8 层、64 笔/蒙版、256 点/笔、2048 点/蒙版、8192 点/配方的预算。enabled=false、amount=0 仍完整验证并计数。
- 背景可引用柔肤层的 mask；柔肤启停不使引用失效。删除引用层必须在同一次提交中将 background 恢复为完整 KEEP；悬空引用返回 400。恢复历史版本同时恢复柔肤层及背景，不静默修正错误配方。
- 保存版本及草稿预览在写入前规范化；非法输入不新增版本、不入队，不更改版本游标。正式预览/导出冻结所选已保存版本，后续修改和重启不会覆盖任务中的 recipe；draftHash 仅作关联，renderKey 仍由完整规范配方计算。
- GET /system/capabilities 新增 toolId=LOCAL_RETOUCH，implementationState=IMPLEMENTED，supportedRecipeVersions=[2]，executorKinds=[CPU]。配置 worker token 且在线 worker 登记 PREVIEW 和 EXPORT 时 availability=READY，否则 NOT_CONFIGURED。reason 始终明确“手动选区局部柔肤，不自动识别皮肤，不含祛痘、塑形或妆发”。AI_BEAUTIFY 继续 PLANNED/BLOCKED。
- 上述 READY 沿用现有任务能力登记机制，并非算子版本协商；应配套发布 R4 worker，旧 worker 只有 PREVIEW/EXPORT 登记时无法据此证明支持 R4 算子。后端不运行柔肤像素算法，实际画质、算法一致性与性能须由 worker/主端验收。

后端验证及范围限制见 [R4 HANDOFF](verification/r4/HANDOFF.md)。

## Worker API（/internal/v1）
所有响应同样有 data 外层。worker不访问SQLite，仅操作获准storageKey。
- POST /workers/register {workerId,capabilities:["INGEST","PREVIEW","EXPORT"],runtime?:{},decoders?:["JPEG","PNG","RAW"]} → {workerId,heartbeatSeconds:5,leaseSeconds:30,maxConcurrency:1}。每次启动登记，30秒内可持续claim刷新在线；能力按真实运行库登记。
- POST /jobs/claim {workerId} → data 为 null（无任务）或以下对象。只有一个全局重计算槽位。

~~~json
{
  "job":{"id":"uuid","type":"PREVIEW","photoId":"uuid","revisionId":"uuid","request":{"recipe":{},"maxEdge":1600,"renderKey":"hash","draftHash":"client-hash","basisRevisionId":"uuid"}},
  "attemptId":"uuid","leaseToken":"random-uuid","deadline":"2026-11-24T00:00:30Z",
  "input":{"storageKey":"originals/uuid.png","sha256":"64hex","size":123,"mime":"image/png","displayName":"照片.png"},
  "outputPrefix":"tmp/job-uuid/attempt-uuid/"
}
~~~
INGEST request={pipelineVersion:"dual-v2"}（无需recipe）；PREVIEW包含完整recipe、maxEdge、renderKey；草稿额外含draftHash/basisRevisionId；EXPORT request={recipe,options:{format:"JPEG",quality:95},outputName,batchId}，完整分辨率。
- POST /jobs/{id}/heartbeat {attemptId,leaseToken,stage,progress,metrics?:{}} → {cancelRequested,deadline}。5秒一次，progress 0..1；取消后仍续租至子进程停止并确认。
- POST /jobs/{id}/complete {attemptId,leaseToken,outputs:[...],metrics:{metadata?:{...}}} → job。只接受有效RUNNING租约；CANCEL_REQUESTED拒绝完成。重复同attempt+同清单返回原job。
- POST /jobs/{id}/fail {attemptId,leaseToken,errorCode,retryable,metrics?:{}} → job。最多3次；退避2、10秒。
- POST /jobs/{id}/cancelled {attemptId,leaseToken} → job，子进程确认停止后调用。

outputs 每项：{role,tempKey,sha256,size,mime,width,height}。tempKey 必须在该 attempt 的 outputPrefix 下；仅PNG/JPEG，真实文件必须存在且格式、尺寸、哈希和大小一致。角色严格：INGEST需要 THUMBNAIL 和 PROXY 两项；PREVIEW只 PREVIEW；EXPORT只 EXPORT。THUMBNAIL 建议最长边320，PROXY/PREVIEW最长边1600。PNG透明保留。INGEST metrics.metadata 至少 {width,height,orientation,isRaw,format}，其中width/height为EXIF方向归一后的原尺寸，orientation为原EXIF 1..8，format为JPEG/PNG/RAW；可附 camera、lens 等普通元数据。Java仅在成功接收INGEST时创建seq0版本并标READY。

重启/过期 attempt 失效，旧提交409 STALE_ATTEMPT；cancel后complete409 CANCEL_REQUESTED。Java重新启动后所有在途attempt回收。worker发生持续断连或授权失败必须在本地deadline前停止子进程，不再提交过期产物。worker只有在旧子进程退出后才能claim。

## 当前边界
SSE、生成AI、曲线/HSL、自动语义蒙版、自由路径/混合图层、100%瓦片均未实现。R3手动画笔与透明/纯色背景不代表AI自动抠图或生成背景。最近打开和草稿恢复由前端本机偏好管理。原始文件仅受控导入，不提供任意路径读取。图像计算由Python完成；Java只验证、落盘、调度和管理版本。


## 2026-11-25 验证后补充约束

- If-Match 接受非负十进制版本，如 3 或 "3"；拒绝弱 ETag、负数、混合引号、通配符、列表和前导零。与 photo.version / organization.version 分别比较。
- API JSON 响应（包括 bootstrap）使用 Cache-Control: no-store；nonce 每次进程启动重新生成。重复 JSON 对象键、尾随 JSON 会被拒绝。
- 拒绝路径参数、点段、双斜线及 ASCII 百分号编码等歧义 URL，防止 Servlet 路径解码与鉴权前缀判断不一致；请求路径使用协议列出的规范 ASCII 路径。
- capabilities 按在线 worker 真实登记的任务类型和解码器生成。在线不等于所有工具可用；RAW READY 仅代表解码器已登记，runtime 中的相机验收状态仍需保留。
- EXPORT 完成登记必须符合请求的 PNG/JPEG 格式和固定配方构图后的完整分辨率。PREVIEW 不得超过请求 maxEdge。产物仍须通过格式头、实际尺寸、大小、SHA256 和 attempt 目录验证。
- 缺失产物 GET 返回 410 ARTIFACT_MISSING，并标记 file_blob 为 MISSING。启动时会扫描登记文件并隔离正式目录的孤立文件；不会把失踪文件伪装成可用预览。
- v1 迁移原样保留旧 JSON（包括旧 schema 所允许的非标准字段）；v2 新写入由 Java 严格校验。迁移失败不提交版本号，也不保留占用锁。
- 当前无预览缓存命中协议：renderKey 是一致性标识，每次请求仍创建任务。旧 tmp attempt 文件无自动清理；后台恢复只隔离正式目录的未登记文件。

## R1 批次 ZIP 下载（2026-11-25）

GET /api/v1/export-batches/{id}/download 是原生浏览器下载接口，可直接作为 anchor 的 href。成功为 HTTP 200，Content-Type: application/zip，Content-Disposition: attachment; filename="digitaltart-export-{id}.zip"，Content-Length 为实际 ZIP 大小，Cache-Control: private, no-store。沿用 Host、Origin、Sec-Fetch-Site 和歧义路径校验；GET 不需要 nonce 或 worker token。没有增加独立 HEAD 路由。现有批次查询及 items 对象不变。

- 任一项处于 QUEUED、RUNNING、RETRY_WAIT、CANCEL_REQUESTED：HTTP 409，error.code=BATCH_NOT_READY。
- 所有项终态，但无 SUCCEEDED 的 EXPORT 产物（包括全失败、全取消）：HTTP 409，error.code=NO_SUCCESSFUL_EXPORTS。
- 全部终态且至少一项成功：下载成功 EXPORT 的原字节及 manifest.json；FAILED/CANCELLED 不阻断成功项，也不产生占位图片。
- 不存在的批次：404 NOT_FOUND。成功产物丢失或已非 READY：410 ARTIFACT_MISSING；磁盘字节与登记 SHA-256/size 不符：410 ARTIFACT_INTEGRITY_FAILED。上述错误在 ZIP 响应开始之前返回标准 JSON 错误封装，绝不返回损坏的成功 ZIP。

manifest.json 为 UTF-8 JSON，顶层仅有 schemaVersion:1、batchId、createdAt、items；createdAt 是原批次创建时间。每项仅含 photoId、revisionId、outputName、state，以及成功时的 sha256/size，或失败/取消时的 errorCode。成功项的 outputName 精确对应 ZIP 根目录 entry，sha256/size 在复制原字节时实际计算并与登记值比对。失败/取消项的 outputName 是预留的安全名称，没有对应文件；state 是本次快照中的原任务终态。未登记的失败码回退 EXPORT_FAILED，取消项无错误码时使用 CANCELLED；路径或自由文本错误码不进入清单。

归档名称保留安全 basename，统一 Unicode、去除路径和控制/格式字符、替换 Windows 非法字符与保留设备名、限制为 160 个 UTF-8 字节；大小写不敏感去重并保留 manifest.json，冲突以 -2、-3 等后缀处理。因此清单 outputName 在必要时会不同于原批次 items.outputName；前端应以 ZIP 内清单为准。只投影契约字段，不复制 storageKey、绝对路径、worker/lease token、请求配方、metrics 或堆栈。

每次请求在数据库锁内一次读取批次、任务和 EXPORT 产物指针，随后释放锁并使用不可变快照。后续重试、更换当前编辑版本、重命名不会改写本次快照；新请求会看到重试后的状态。未变化的快照顺序、清单和 ZIP 元数据固定，可重复得到相同 ZIP 字节。

内存使用为单个 64 KiB 拷贝缓冲及小型清单/压缩器状态；逐产物流式写入 data/tmp/batch-downloads/<随机ID>.zip，全部校验完成后流式发送磁盘文件。成功、准备失败、客户端连接中断均清理本次临时 ZIP；不会重新渲染、不读取原片替代产物。下载需要容纳 ZIP 的临时磁盘空间；进程被强制终止时的残留文件暂无自动清理策略。


## R5 手动液化（MANUAL_RESHAPE / TRANSLATE@1）

完整行为遵循 [R5 共享契约](../contracts/RELEASE-R5-RESHAPE.md)。本轮只实现手动局部推移，不代表自动人脸、五官或多人识别，也不代表完整 F03。schemaVersion=2、pipelineVersion=dual-v2、数据库 schema3 均不变，无新增依赖、模型或迁移。

整个 geometry 可省略，默认空数组；提供时必须为对象且恰好包含 targets 和 manualControlPoints 两个字段。targets 必须为数组：空数组可用，任何非空数组返回 HTTP 400 / UNSUPPORTED_FEATURE；错误类型、缺字段、未知字段返回 HTTP 400 / INVALID_REQUEST。未知未来几何不得静默丢弃。

~~~json
{
  "geometry": {
    "targets": [],
    "manualControlPoints": [
      {"id":"warp-1","kind":"TRANSLATE","version":1,"enabled":true,"x":0.5,"y":0.5,"dx":0.05,"dy":0,"radius":0.2,"strength":0.5}
    ]
  }
}
~~~

manualControlPoints 必须为数组，最多16项（包括禁用、零强度、零位移点）。每项完整且只能含示例中的10个字段：

| 字段 | 严格约束 |
| --- | --- |
| id | 非空且非全空白字符串，最多100个 Unicode 字符，同一控制点数组内唯一；保持原值，不裁剪空白 |
| kind | 精确字符串 TRANSLATE，区分大小写 |
| version | JSON 整数1；1.0、1e0、字符串、布尔及溢出整数均拒绝 |
| enabled | JSON 布尔值 |
| x、y | 有限数字，闭区间 [0,1]；EXIF 定向后的完整原图归一化坐标 |
| dx、dy | 有限数字，各闭区间 [-0.15,0.15]；以图片短边为单位 |
| radius | 有限数字，闭区间 [0.02,0.5]；以短边为单位 |
| strength | 有限数字，闭区间 [0,1]；0保留为0 |

还必须满足 hypot(dx,dy) <= min(radius/2,0.15) + 1e-12。误差只用于这个向量长度判断，不放宽各字段区间。禁用或零强度点仍完整校验，后端不替调用方钳制位移，也不丢弃无操作点。数值拒绝布尔、字符串、null、对象、数组及非有限值。ID 长度与已有局部层一致按 Unicode code point 计算。错误消息包含 geometry.manualControlPoints[i] 或具体字段路径；失败保存/草稿请求不创建版本、任务或批次，也不移动当前版本。

保存/预览/导出复用现有接口，无新增路由：

- POST /api/v1/photos/{id}/revisions：发送完整 recipe、当前 parentId 和 If-Match，201 返回规范配方、recipeHash、版本和新 photo.version。点顺序、ID、启停、零强度与位移完整保留；source 始终由服务根据原图覆写。
- POST /api/v1/photos/{id}/draft-previews：发送完整 recipe、basisRevisionId 和 If-Match，202 创建冻结草稿任务；可带 draftHash、maxEdge。不会创建历史版本。draftHash 是关联标识，renderKey 来自规范配方及 maxEdge，点参数和顺序参与哈希。
- POST /api/v1/photos/{id}/previews：固定已保存 revisionId。相同规范配方和 maxEdge 的草稿/正式预览 renderKey 一致；本轮不增加缓存协议。
- POST /api/v1/export-batches：按既有 items 中的 revisionId 冻结完整配方，支持 PNG/JPEG。之后修改控制点、清空、恢复历史、关闭应用再重启都不改变已入队任务的 request.recipe。
- PUT /api/v1/photos/{id}/current-revision：恢复/重做时移动游标，不新建版本，恢复该版本的全部控制点及旧局部调色、柔肤、背景、构图。清空点应提交 manualControlPoints:[]；省略整个 geometry 同样规范为空数组，不能用于局部补丁。

GET /api/v1/system/capabilities 新增 MANUAL_RESHAPE：implementationState=IMPLEMENTED，supportedRecipeVersions=[2]，executorKinds=[CPU]；配置 worker token 且在线 worker 登记的任务能力同时具备 PREVIEW、EXPORT 时 availability=READY，否则 NOT_CONFIGURED。reason 明确为“手动液化，拖动照片局部调整形状；不自动识别人脸，不含AI瘦脸/五官/多人识别”。AI_BEAUTIFY、AI_BACKGROUND、AI_ERASE、CURVES、HSL、LAYERS、TILES_100 仍 PLANNED/BLOCKED。沿用既有任务级能力登记，没有新增算子版本握手；需配套 R5 worker，READY 本身不能证明旧 worker 理解 TRANSLATE。

后端只负责验证、规范化、持久化与任务快照。像素算法由 worker 按共享契约执行：背景之后、构图之前按数组顺序逐点处理，完整原图坐标；PREVIEW/EXPORT 共用全分辨率处理后缩小。RGB 在线性空间双线性采样，RGBA 使用预乘 alpha；边界 clamp、确定舍入及逐字节无操作要求见共享契约。不得以客户端变换或后端测试产物夹具替代真实处理验收。

旧默认 Recipe 的规范 JSON、SHA-256、renderKey 维持原语义；既有 R3/R4 调色、蒙版、柔肤、背景和保存/冻结机制不变。backend/verification/r5/HANDOFF.md 记录本轮后端测试、实际隔离路径与不能证明的像素/性能边界。


## R9：PROTECTED_RADIAL 五官保护蒙版

配方 schemaVersion=2、pipelineVersion=dual-v2、SQLite schema3 保持不变。新增 mask.kind=PROTECTED_RADIAL，适用于全部六种局部层（LOCAL_EXPOSURE、LOCAL_COLOR、LOCAL_RETOUCH、LOCAL_TINT、LOCAL_BLUR、LOCAL_HEAL），也可通过现有 background.foregroundMaskId 引用。旧 RADIAL、LINEAR、BRUSH 的字段、默认值和规范化不变，不自动升级历史配方。五点仅提供近似几何保护，不是皮肤分割或完整 M2/M3。

~~~json
{"kind":"PROTECTED_RADIAL","version":1,"x1":0.2,"y1":0.1,"x2":0.7,"y2":0.8,"feather":0.5,"inverted":false,"protection":1,"features":[{"id":"eye-1","x":0.3,"y":0.32,"rx":0.16,"ry":0.11,"angle":0,"enabled":true},{"id":"eye-2","x":0.7,"y":0.32,"rx":0.16,"ry":0.11,"angle":0,"enabled":true},{"id":"mouth","x":0.5,"y":0.74,"rx":0.2,"ry":0.1,"angle":0,"enabled":true}]}
~~~

以上字段均必需且拒绝未知字段。version 必须为 JSON 整数 1（拒绝 1.0、1e0、布尔及溢出整数）。外框 x1/y1/x2/y2 与 feather 为有限数字 0..1，宽高各至少 .01，沿用 RADIAL 的浮点边界误差；inverted 为布尔。protection 为有限数字 0..1。features 恰好三项，固定顺序及 ID 为 eye-1、eye-2、mouth；每项精确包含 id/x/y/rx/ry/angle/enabled。x/y 为框内归一坐标 0..1，rx/ry 为框内半轴 .01..1，angle 为局部坐标旋转角 −180..180，enabled 为布尔。数值不接受布尔、字符串、null、NaN、Infinity。保护椭圆可越出外框，不在后端裁剪、钳制或重排；外框变换不会重算孔坐标。禁用层、禁用孔、protection=0 同样严格验证。保护孔不占用独立层，原有八层、每蒙版 2048 个画笔点及整配方 8192 个点预算保持。

继续使用 revisions、current-revision、draft-previews、previews、export-batches 及 jobs 的既有路由。保存无需在线 FACE_PROTECTION worker，存入完整规范配方及 recipeHash；历史恢复原样保留孔参数。草稿和正式预览使用冻结配方，EXACT/FAST 均包括完整保护字段，孔参数参与 renderKey。PNG/JPEG 导出批次冻结 recipe；修改当前版本、恢复历史、重启及重试不改变旧任务快照。非法保存/草稿以及不满足能力的批量导出整体回滚，不创建部分批次或部分任务。

worker 的 capabilities 新增 FACE_PROTECTION，不要求新权重，也不要求同时登记 FACE_DETECT。注册可只支持部分任务，但单个 PREVIEW 或 EXPORT 的创建和领取，必须由同一台 worker 同时具备该任务能力、FACE_PROTECTION 及对应原图解码器（JPEG/PNG/RAW）；创建还要求 worker 在既有 35 秒在线窗口内。输出格式沿用 PNG/JPEG 选项，格式门控检查的是原图解码能力。无匹配 worker 时创建返回 HTTP 503 / FACE_PROTECTION_UNAVAILABLE（retryable=true），提示所缺任务及原图格式；不丢弃保护孔，也不降级为 RADIAL。

统一入队门控覆盖正式/草稿预览、每个批量导出项和失败/取消后的手动重试；claim 对 QUEUED、RETRY_WAIT 及租约恢复后任务再次检查冻结 request.recipe。即使保护强度为零、孔全部禁用或仅 background 引用禁用层，旧 worker 也不能领取。自动重试可等待支持能力的 worker 回来；队列扫描跳过不支持的保护任务，仍可领取兼容的旧配方任务。批次幂等重放可返回已存在的批次，不重复入队；原任务仍受 claim 门控。IMPORT（内部任务类型 INGEST）和 ANALYZE 不额外要求 FACE_PROTECTION。

GET /api/v1/system/capabilities 新增 FACE_PROTECTION：implementationState=IMPLEMENTED、supportedRecipeVersions=[2]、executorKinds=[CPU]。配置 worker token 且同一台在线 worker 同时声明 PREVIEW、EXPORT、FACE_PROTECTION 时 availability=READY，否则 NOT_CONFIGURED。不同 worker 的能力不能拼接成 READY；FACE_DETECT 继续独立判断。reason 提醒“五点近似五官保护，请检查眼眉/嘴唇区域；不是皮肤分割”。实际单张照片任务还需上述格式匹配。

后端只验 schema、持久化、快照和能力路由，不执行保护像素数学。真实孔核心/羽化/旋转、透明像素、metadata、全尺寸导出、前端交互和生产联合验收须由对应模块及主端验证。后端受检源码与测试证据见 backend/verification/r9/HANDOFF.md 和 source-frozen.json。


## R10 手动肤色取样约束

LOCAL_RETOUCH@1 的 params 仍必须包含 amount、radius、detailProtection，可选 skinRange。缺省不补字段、不自动开启，也不改变旧规范配方字节。存在时必须为完整对象：

```json
{"version":1,"enabled":true,"sampleX":0.3,"sampleY":0.62,"tolerance":0.08,"softness":0.5}
```

version 必须为整数 1，enabled 必须为布尔值；sampleX/Y 为 0..1，tolerance 为 0.01..0.3，softness 为 0.05..1 的有限数。禁止 null、未知/缺失字段、数字字符串、布尔数值、非有限值和越界值。关闭开关、amount=0 或层 disabled 仍严格校验并完整保存配置。仅 LOCAL_RETOUCH.params 支持该字段；schemaVersion=2、pipelineVersion=dual-v2、SQLite3、层版本和八层上限不变。

取样坐标属于该柔肤层输入图像：EXIF 摆正、上游编辑后、构图前；与外层蒙版独立。后端保存这些坐标而不执行颜色取样或像素计算。手动色度约束不是语义皮肤分割，近色衣物/背景仍可能选中，应结合蒙版和五官保护。完整像素算法与 FAST/EXACT 约束见 contracts/RELEASE-R10-SKIN-RANGE.md。

worker 可登记 SKIN_RANGE。配方任何 LOCAL_RETOUCH 含 skinRange（包括关闭、amount=0、disabled 层），正式/草稿 PREVIEW、EXPORT 批次每一项、单项失败/取消重试都要求同一在线 worker 同时具有目标任务能力、原图 JPEG/PNG/RAW 解码器和 SKIN_RANGE；配方任一层含 PROTECTED_RADIAL 时还必须具有 FACE_PROTECTION。不同 worker 的能力不能合并，缺完整组合返回 HTTP 503 / SKIN_RANGE_UNAVAILABLE，retryable=true。仅含保护蒙版的旧配方保留 FACE_PROTECTION_UNAVAILABLE。保存版本不要求在线 worker。

claim 对冻结 request.recipe 再次检查同机完整组合，覆盖 QUEUED、RETRY_WAIT、租约过期和应用重启恢复；不能由当前版本移除字段来绕过旧任务的能力要求。批次创建整体事务回滚；批次失败项沿用 POST /jobs/{id}/retry，每项更新原 export_item 执行指针并通过相同门控；未新增批次重试路由。幂等重放返回已有批次，不新入队，已有任务仍受 claim 门控。INGEST/ANALYZE 不额外要求这两项渲染能力，FACE_DETECT 保持独立。删除 skinRange 后可重新使用没有此能力的旧 worker；仅关闭 enabled 仍要求 SKIN_RANGE。

GET /system/capabilities 的 tools 新增 SKIN_RANGE，implementationState=IMPLEMENTED、supportedRecipeVersions=[2]、executorKinds=[CPU]。token 已配置且同一在线 worker 有 PREVIEW+EXPORT+SKIN_RANGE 和至少一个登记解码器时为 READY，否则为 NOT_CONFIGURED；具体照片与五官保护的组合仍以任务门控为准。它不会自动使 FACE_DETECT 可用。
