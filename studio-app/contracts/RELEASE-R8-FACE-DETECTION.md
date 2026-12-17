# R8 本地人脸候选契约（2026-11-26 完整生产验收通过）

目标：离线 CPU 人脸检测，候选经用户确认后转换为现有可编辑 RADIAL 柔肤层。不是皮肤分割、身份识别、身体检测或完整自然美颜。照片不上传。双模式共享。

## 任务与 HTTP

不迁移数据库。沿用 ANALYZE 任务，通过 request.analysisVersion 区分 cpu-cull-v1 与 yunet-face-v1。face 请求严格为 {"analysisVersion":"yunet-face-v1"}。worker 只有模型哈希/依赖自检通过才额外注册 FACE_DETECT 能力，同时保留 ANALYZE；后端 claim 需防旧 worker 领取人脸任务，选片任务不受影响。

POST /api/v1/photos/{photoId}/face-detections，JSON {}。GET /api/v1/photos/{photoId}/face-detections/{jobId}。
响应 {jobId,photoId,state,progress,errorCode,detection}；detection 仅 SUCCEEDED 有值。photo 必须 READY、worker 对格式有 FACE_DETECT 能力，否则拒绝创建。相同照片已有活动人脸任务则复用。取消/重试复用现有 jobs 接口；重试需检查 FACE_DETECT 可用且不要求 culling_run_item。检测不写配方、版本或原图。结果持久化于成功 job_attempt.metrics_json，不需要新表；complete 保留租约、幂等、取消与重启恢复语义。

/system/capabilities tools 中加入 FACE_DETECT，READY 仅在线 worker 通过检查；否则 UNAVAILABLE（沿用当前 capability 类型具体字段）。其他自动人像工具不得因此变 READY。

## worker 输出

outputs 必须 []。metrics 包含 faceDetection、analysisMs、decoderVersion="cpu-m1"；允许既有 decodeMs/renderMs/encodeMs/totalMs/peakRssBytes。faceDetection 严格字段：

- version: "yunet-face-v1"
- sourceSha256: 与该照片 ORIGINAL blob 一致的 64 位小写 SHA256
- modelSha256: 固定值 8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4
- width,height: 解码且 EXIF 归一后的原图正整数尺寸，与导入元数据一致
- detectorWidth,detectorHeight: 最大检测尺度的实际尺寸，正整数且不超过 1280，也不超过原图
- truncated: boolean，候选超过20时为true
- faces: 0..20 个候选，稳定按置信度降序；每项严格 {id,x,y,width,height,confidence,landmarks}
- id: face-1 ... face-20 顺序唯一
- x,y,width,height: EXIF 归一后原图坐标，0..1 有限数，width/height>0，x+width/y+height<=1
- confidence: 0.85..1
- landmarks: 恰好5个 [x,y]，每个有限归一化0..1；为人脸5点参考，不用于身份识别

实现检测使用 YuNet 2023mar + 固定兼容 OpenCV 4.x，CPU 单线程，多尺度最大边1280/640/320（去掉重复尺寸，不放大），全局 NMS 合并，最多20候选。模型缺失/损坏/依赖缺失均明确失败/不声明能力。失败不回退假结果。

## 前端

共享 FaceDetectionControls 放在 MaskControls 的 retouch 入口，适配专业/轻松模式。显示任务进度、取消、错误、空结果、候选编号/置信度；选中候选时在原图坐标画布显示矩形框/编号，可多选。用户确认后一次 editor.update 加入现有 LOCAL_RETOUCH+RADIAL 层，默认柔肤参数、feather=.5，最多总计8层，不截断用户选择。选区添加后调用 masks.select/locate 显示可拖动椭圆控制点。检测本身不改草稿，取消不改草稿；创建后撤销一次撤回全部新增层。

换照片、切换项目、重置/保存基线等场景隔离异步结果，不得把旧检测应用到新图；候选基于原图，与当前草稿裁剪/旋转无关。结果预览使用原图交互坐标（复用现有蒙版编辑原图视图）；没有强制用户保存草稿的要求。创建前必须再次核对照片ID、sourceSha256、canEdit、层容量。请求错误可重试，卸载停止轮询。文案明确：人脸定位仅提供近似椭圆，不是自动皮肤分割；需避开眼睛、眉毛、嘴唇。

## 验证

固定许可与模型哈希，公开许可真实人像+无脸图+多人合成夹具验证；模型真实加载推理；服务任务完整循环、非法结果拒收、取消/重试、旧 worker 兼容；双模式浏览器端确认/撤销/换图隔离/8层限制；真实生产 Java+worker+浏览器验收及下载导出核验。所有夹具写 .run 或 verification，不接触默认 data。
