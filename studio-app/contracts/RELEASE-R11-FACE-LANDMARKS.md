# R11 精细五官定位契约（开发中）

目标：在本地CPU使用YuNet候选和MediaPipe FaceLandmarker生成478个真实模型点，画布显示脸廓/眼眉/嘴唇参考轮廓，确认后拟合现有PROTECTED_RADIAL柔肤保护椭圆。不是语义皮肤分割、身份识别、完整自然美颜或新配方渲染算法。R1–R10不自动升级。SQLite3、recipe2、dual-v2与8层限制不变。

## 模型与worker

MediaPipe官方固定bundle URL https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task ，预期SHA256 `64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff`，须实际下载核验、固定来源/许可与依赖。YuNet沿用R8固定哈希。仅在两个模型哈希与实际加载推理自检通过时注册FACE_LANDMARKS，必须同时声明ANALYZE与FACE_DETECT。缺依赖/模型不影响旧能力，不下载运行时模型，不上传照片。

新ANALYZE请求精确为 {"analysisVersion":"mediapipe-landmarks-v1"}。沿用任务存储/lease/幂等/取消/重试机制。YuNet原图EXIF摆正多尺度检测→最多20候选→按候选扩框裁图单脸IMAGE模式MediaPipe CPU推理→478点转换为原图归一化坐标。透明图先白底合成，隐藏RGB不参与；不放大整张原图做推理。若无可信mesh或点非有限/越界，则跳过该候选并计数；不可用5点拟合冒充478点。原图处理前后hash复验。阶段进度与取消沿用worker机制。

## API与结果

POST /api/v1/photos/{photoId}/face-landmarks，JSON {}。
GET /api/v1/photos/{photoId}/face-landmarks 返回最新任务（无记录404）。
GET /api/v1/photos/{photoId}/face-landmarks/{jobId}。
返回与R8一致 {jobId,photoId,state,progress,errorCode,detection}，仅SUCCEEDED带结果。
普通face-detections API与yunet-face-v1字段完全兼容，不新增字段。
同照片同版本活动任务复用；两个版本互不混用。创建/claim/retry必须由同一worker具ANALYZE、FACE_DETECT、FACE_LANDMARKS及照片decoder；旧worker不能领取。失败/取消可重试；检测不写配方/历史/原图。/system/capabilities加入FACE_LANDMARKS，未配置UNAVAILABLE，其余未实现AI保持原状态。

outputs=[]，metrics沿用R8外壳(faceDetection,analysisMs,decoderVersion=cpu-m1及既有可选时长/内存)。faceDetection精确字段：
- version="mediapipe-landmarks-v1"
- sourceSha256：匹配原图64位小写sha
- modelSha256：上方MediaPipe bundle hash
- detectorModelSha256：YuNet `8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4`
- width,height,detectorWidth,detectorHeight：与R8相同的原图/首尺度尺寸规则
- truncated：boolean，YuNet存在第21个候选（跳过后不再要求faces恰好20）
- skippedFaces：0..20整数；faces.length+skippedFaces<=20；truncated时该和恰好20
- faces：0..20项，按YuNet confidence降序，对留下的候选顺序重编号face-1..face-N。
每项精确{id,x,y,width,height,confidence,landmarks,mesh}。前7项语义/范围与R8一致；landmarks恰好5个[x,y]，mesh恰好478个[x,y]，均0..1有限数。confidence为YuNet检测置信度，不能叫mesh置信度。严格验证未知/缺字段、模型hash、原图/尺寸/顺序/数量、bool冒充数字等。

## 前端

复用共享FaceDetectionControls/store/API骨架，提供快速五点与精细478点的明确选择。能力不同分别禁用与说明；切换算法停止旧轮询、隔离迟到结果且不改草稿；按算法恢复最新任务。未通过精细定位的人脸数量需显示，不静默降级。结果只有匹配当前照片/原图hash/基线/完整原图预览时允许确认，容量仍8层，多脸一次原子创建与一次撤销。精细点在共享画布显示脸廓/眼睛/眉毛/嘴唇轮廓（不是显示478个拥挤标签）；可选择脸框，空格拖动画布不冲突。

精细结果用官方MediaPipe拓扑索引取face oval、左右眼眉与外唇，拟合现有PROTECTED_RADIAL：脸廓外接框；眼眉和嘴唇分别按主要轴求保护椭圆，确保参考轮廓点被核心椭圆覆盖并增加少量余量；各坐标保持现有局部脸框规范。极小、越界、退化或异常轮廓明确拒绝，不悄悄创建错误层。该椭圆是可编辑的近似范围，不是轮廓形状的蒙版。生成后现有拖动/缩放/独立保护孔/实时草稿/取色/保存历史/导出直接贯通。

## 验证与交付

模型真实CPU测试：NASA三图、双人、无脸；核查官方许可、离线推理和资源记录。backend生命周期/严格schema/旧worker/同worker能力及decoder/恢复/旧接口兼容。worker真模型与异常/坐标/透明/取消。前端模型版本/轮廓拟合覆盖/切换算法迟到结果隔离、双模式、一次撤销。生产JAR+worker+Edge定向验收：精细定位→轮廓→选区→调节/撤销→保存/刷新→EXACT→PNG导出，使用隔离data并核对真实像素。修改后运行适当回归；不覆盖旧包/报告，不把测试数量当M2/M3完成率。
