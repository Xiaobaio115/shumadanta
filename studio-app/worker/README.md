# 数码蛋挞 CPU 图像 worker（R23）

## R23 真实相机 RAW 与资源边界（2026-11-27）

真实 RAW 暴露并修复了 `camera_whitebalance` 懒解包后再次调用 `unpack()` 的顺序错误。现在先检查文件头尺寸和预算，再显式解包一次，之后读取相机白平衡。默认像素预算统一为 25,000,000，容纳名义 24MP 相机的传感器边缘；内存、文件大小、任务超时与用户显式上限仍独立生效。

当前完整 Worker 回归 **1963 项通过**，含懒解包、过大传感器提前拒绝及像素/内存/配置边界。具体真实相机与人像结果以 [R23 质量记录](../verification/R23-QUALITY.md) 和 [R23 契约](../contracts/RELEASE-R23-RAW.md) 为准，不据有限样本声明全机型兼容。下文各版本数字属于历史记录。


## R15 本机物体边缘贴合（2026-11-27）

新增 `OBJECT_REFINE` 能力与 ANALYZE `grabcut-object-v1` 分支。复用 `requirements-face.txt` 中的 OpenCV，CPU GrabCut 根据粗多边形提取单一明显物体外轮廓；推理长边上限 1280px、5 次迭代，结果回到归一化原图坐标。无需新权重、GPU 或上传。注册前执行一次真实 GrabCut 自检，失败不声明能力；空白/低反差区域返回 `OBJECT_NOT_FOUND`，不把输入粗圈当作成功结果。

分析不修改原图或创建版本。前端专业模式把结果写入现有 POLYGON 草稿，沿用后续渲染、历史与导出。此能力不认识物体名称，不是 SAM，不支持单次多物体/孔洞语义。接口与质量边界见 [R15 契约](../contracts/RELEASE-R15-OBJECT-SELECTION.md)，实际验收见 [R15 记录](../verification/R15-DELIVERY.md)。

## R12 智能套索选区（2026-11-26）

新增 `POLYGON v1` 蒙版：3–256 个归一化顶点、`feather` 0–0.05、`inverted`。在既有 2048×128 tile 流程内按奇偶填充加固定 2×2 超采样栅格化，羽化用裁剪到 tile+padding 的两次盒式模糊近似，反选在最后统一取反；中间数组只覆盖当前 tile 及其 padding，24MP 图片不建立整图浮点蒙版。顶点计入既有单层 2048、整配方 8192、最多 8 层的预算。本轮无新增依赖、模型、GPU 或云调用。

完整 worker **1877 项通过（既有 1869 + R12 新增 8）**，其中 3 项为真实渲染像素核对（形状、羽化、反选、tile 接缝、透明图、中文路径）。边缘吸附（Sobel 梯度、光标附近最强边缘、RDP 简化到 ≤256 点）在前端本地完成，是确定性图像处理，不是语义分割，也不是 SAM 类模型。

## R11 本地精细五官定位（2026-11-26）

新增可选FACE_LANDMARKS：YuNet最多20候选，扩框裁切后逐脸由固定MediaPipe 0.10.32在CPU输出478点，回到EXIF归一原图坐标。真实正样本自检通过才注册；失败候选计入skippedFaces，不改配方、历史或图片，不运行时下载模型。完整worker1869项通过，真实生产子进程三张真人、双人和无脸均已验证。详见源工程 worker/verification/r11/HANDOFF.md。

运行包已带固定权重、许可、模型卡及公开自检图；安装扩展须采用requirements-landmarks.txt与 --no-deps，保留现有headless OpenCV，已知pip check会报MediaPipe声明的contrib包缺失，此差异明确记录且真实推理已验证。自检/依赖/边界见 [精细定位说明](FACE-LANDMARKS.md)。本功能只提供定位；轮廓转可编辑保护椭圆在前端完成，不等于语义皮肤分割或完整自然美颜。


## R8 本地人脸定位

2026-11-26：ANALYZE的yunet-face-v1分支已接入固定OpenCV Zoo YuNet权重和CPU推理，原有cpu-cull-v1选片保留。额外安装requirements-face.txt；只有依赖、模型哈希和真实推理自检通过才登记FACE_DETECT。检测不写图片或修图版本，返回EXIF归一原图候选坐标，用户确认后由编辑器创建现有RADIAL柔肤层。实现与边界见 [人脸定位说明](FACE-DETECTION.md)，接口见 [R8契约](../contracts/RELEASE-R8-FACE-DETECTION.md)。

R8当时worker全量1357项通过；主端139项完整真实生产检查另见源工程verification/R8-DELIVERY.md。以下旧验收段落保留当时范围，不替代R8最终证据。

2026-11-25：图像模块与独立进程/协议测试已交付，可供主 Agent 集成。当前不是整套应用验收：真实 Java HTTP 全链路与具体相机 RAW 不属于本 worker 验收。R1 已补充明确标记的 24MP 合成 JPEG/PNG 与 20 张串行资源实测，结果及限制见下文。实际接入协议以 `../backend/API.md` 为准，验证记录见 `INTEGRATION.md`。


## R7 快速草稿预览

2026-11-26：PREVIEW 请求可选严格字符串 `previewQuality`：EXACT / FAST；省略默认 EXACT。null、bool、数值、数组、对象、大小写或空白变体均在原图校验/解码之前返回 INVALID_PREVIEW_QUALITY。maxEdge 保持严格整数 64..1600，省略为 1600。质量不属于配方。

JPEG/PNG 的 FAST 仍完整解码并完成 EXIF 方向、ICC/sRGB 和 alpha 归一；随后使用既有 Lanczos 缩图将工作图长边限制到 maxEdge，创建新的 Decoded，深复制 metadata 并更新 width/height，保留原 Decoded。之后执行全部编辑：全局调色 → 有序局部层 → 背景 → 手动几何 → detail → 裁剪/旋转/翻转 → 文字/贴纸 → 最终 maxEdge 缩图。裁剪后可以小于 maxEdge，不放大。工作图不需要缩小时，FAST 与 EXACT 像素相同。

归一化坐标在工作图上保持；文字/贴纸仍相对最终构图。降采样改变像素半径与细节结果，FAST 是近似草稿，不能代替精确预览或导出。RGBA 通过 Pillow 预乘 alpha 缩图，隐藏 RGB 不污染可见边缘；降采样会改变 alpha 覆盖率并可能清零全透明位置的隐藏 RGB，不承诺缩图前后隐藏像素逐字节保持。原始图像不变；未发生缩图时保留隐藏 RGB。

RAW 的 FAST 请求保留原工作尺寸与 16 位线性 sRGB 解码精度，有效质量回退 EXACT；最终预览仍按 maxEdge 输出既有 sRGB8。PREVIEW metrics 新增 requestedPreviewQuality、effectivePreviewQuality、workingWidth、workingHeight、sourceWidth、sourceHeight；source 是方向归一后的原尺寸，working 是进入 render 的尺寸。RAW 回退只影响 effective，不改请求质量。小图 FAST 仍记录 FAST，但工作尺寸不扩大。

EXACT 保持原尺寸处理后缩小；INGEST、EXPORT、ANALYZE 的路径和 metrics 结构保持。导出请求的质量字段由主端 API 拒绝；即使直接向 worker EXPORT 注入 FAST/maxEdge，也不会触发工作图缩小。ANALYZE 继续严格拒绝多余请求字段。FAST 不绕过原图像素/解码内存预算，因此不能保证大图一定能导入或在所有机器上都更省内存。

完整 worker suite **1280 项通过（既有 1206 + R7 新增 74）**；生产子进程非法类型、默认 EXACT、降采样与原对象不可变、ICC/方向、透明度与隐藏 RGB、归一坐标/完整顺序、RAW 回退和非预览回归均有验证。RAW 测试使用合成 LibRaw 适配器，不能替代具体相机 RAW 验收。测试、有限 24MP EXACT/FAST 实测、命令与冻结身份见 [R7 HANDOFF](verification/r7/HANDOFF.md) 和 [R7 BENCHMARK](verification/r7/BENCHMARK.md)。

有限24MP实测（6000×4000、denoise=.5 + clarity=.6、maxEdge1600）：JPEG EXACT/FAST task wall为51.83/3.22秒，PNG为55.62/4.09秒；四条件均通过生产ChildProcess/ProcessGuard的1GiB/300秒限制。每条件仅一次，采样树RSS与Windows OS峰值及漏峰限制见R7性能报告，不是普遍保证。

本轮不增加依赖、模型、GPU 或收费服务，不宣称完整 M2/M3、自动美颜、真正 AI 超清或普遍性能保证。主端负责真实服务/浏览器/保存/冻结导出验收和打包。以下 R1–R6 章节与计数均保留为历史记录；其中全尺寸预览描述适用于 EXACT。

## R4 局部柔肤与细节保护

2026-11-26：已实现 [R4 契约](../contracts/RELEASE-R4-RETOUCH.md) 的 `LOCAL_RETOUCH@1`。三种手动蒙版共享，`params` 精确包含 amount[0,1]、radius[.001,.03]、detailProtection[0,1]；禁用/零强度仍校验与计预算。保留8层、既有画笔点数限制和背景引用语义。

逐RGB通道在线性 sRGB 执行 alpha 加权自引导滤波，两次真实截断半径r窗口；r按转正后完整原图短边计算并上限64px。每层读取不可变输入到独立结果，512×512核心块加2r halo，单通道float64求和；像素浮点数组最多768×768，累计和数组多一行或一列。alpha、A0隐藏RGB和零覆盖RGB逐字节保持。

R4 阶段顺序为全局→有序局部→背景→构图→编码；R6 当前完整顺序见末尾章节。只有有效柔肤形成8位边界；禁用、amount0、全零覆盖从序列跳过，两侧相邻旧曝光/颜色继续按R3累积与最终舍入。PREVIEW在完整分辨率处理后缩图，和EXPORT共用同一实现。

完整worker **677项通过（504既有+173新增）**，独立float64窗口oracle、接缝/透明/精确noops、旧R3字节兼容、EXIF1–8和真实PNG/JPEG见 [测试报告](verification/r4/TEST-REPORT.md)。单层640×480/24MP有限样本、预算及限制见 [性能报告](verification/r4/BENCHMARK.md)。交接和冻结源码入口：[HANDOFF](verification/r4/HANDOFF.md)、[STABLE-RUNTIME.json](verification/r4/STABLE-RUNTIME.json)。

这是手动局部柔肤，不自动识别皮肤，不含祛痘、塑形、模型或云服务；合成图验证不代表真人审美质量，不承诺最坏8层24MP时限。下面R3小节及其报告为历史交付；其中“最后一次量化”适用于R4中相邻旧局部层的连续段。

## R3 手动画笔、局部七参数与背景

已实现 [R3 契约](../contracts/RELEASE-R3-MASKS.md)，仍使用 schemaVersion=2 / pipelineVersion=dual-v2。R3 阶段预览与导出共用：EXIF 归一 → 全局调色 → 按数组顺序局部层 → 背景 → 裁剪/旋转/翻转 → 编码；R6 当前完整顺序见末尾章节。没有新增依赖、模型、云调用或数据库写入。

- `LOCAL_COLOR v1` 严格包含全部七个 BASIC_COLOR 参数；旧 `LOCAL_EXPOSURE v1` 字段和线性累积算式保留。局部层之间不对累积结果做 8 位舍入，仅新局部调色的目标输入按契约取当前累积的 sRGB8 表示；全部局部层完成后统一量化。全零/禁用层精确跳过。
- `BRUSH v1` 支持 ADD/ERASE、软硬笔刷、不透明度、单点、重复点与反选。按像素中心到整条折线的最短欧氏距离取单笔覆盖，自交不重复叠加。坐标在转正后完整原图内，半径以原图短边计。
- 严格校验最多 8 层、64 笔/蒙版、256 点/笔、2048 点/蒙版、8192 点/配方；禁用层、零不透明度和 ERASE 仍计入预算。层 ID 按 Unicode code point 计数、非空白、最多 100、不得重复。缺失/未知字段、bool 冒充数字、非有限数、悬空背景引用均拒绝。
- `background` 精确支持 KEEP / TRANSPARENT / SOLID，可引用禁用调色层的 mask。TRANSPARENT 使用 A0×覆盖且保留调色后的 RGB；PNG 保留透明度，JPEG 沿用 8 位 sRGB 白底编码。SOLID 用 A0×覆盖在线性 sRGB 合成指定颜色并输出 RGB；颜色规范化为大写 #RRGGBB。
- 新局部/背景浮点计算每块最多 2048×128 像素。笔画及线段先裁至 ROI，斜线再按当前行带缩小横向范围；仅保留当前块/当前笔画距离，避免笔画×整图矩阵。超长合法配方仍受现有进程内存/超时预算约束，不承诺最坏 8192 点的 24MP 响应时限。

全量 504 项 pytest（新增 R3 279 项）通过；旧 225 项保留。独立标量 oracle、EXIF 1–8、真实 JPEG 输入、透明 PNG / 白底 JPEG、旧曝光逐字节对比和极限合法预算均见 [测试报告](verification/r3/TEST-REPORT.md)。离线 640×480 与原尺寸 6000×4000 的新画笔+两层七参数调色+透明/纯色真实导出见 [性能报告](verification/r3/BENCHMARK.md)。该报告是有限合成样本，不代表自动识别、发丝分割或相机 RAW 质量。

交接入口：[HANDOFF](verification/r3/HANDOFF.md)，运行源码身份：[STABLE-RUNTIME.json](verification/r3/STABLE-RUNTIME.json)。主端生产联调/完整发布验收由主 Agent 独立负责。

## R2 辅助选片

新增 CPU `ANALYZE`，严格 request `{analysisVersion:"cpu-cull-v1"}`，只返回 `metrics.analysis`、耗时/解码版本等安全指标，`outputs:[]`。最长边 512 的统计、dHash64、RGB48 histogram、EXIF/ICC 归一后含 alpha 的像素哈希、固定清晰度/曝光公式均见 [ANALYZE.md](ANALYZE.md)；实际小样片耗时与独立回归见 [R2 验证记录](verification/R2-ANALYZE-ACCEPTANCE.md)。只辅助比较，不识别闭眼、表情或审美。

## 运行

使用项目 Python 3.12，所有命令在 `studio-app/worker` 执行：

```powershell
# 只检查解码器与版本，不连接服务，也不需要 token
& '../.venv/Scripts/python.exe' -m studio_worker --check

# 需要安装/复现环境时使用项目虚拟环境，不修改全局 Python
& '../.venv/Scripts/python.exe' -m pip install -r requirements.txt
```

正常启动优先使用工程根目录 `studio-app` 的 `npm run dev`。主 Agent 的启动器负责启动 Java，并向 Java 和 Python 传入同一临时凭证。后端必须先可用；不能把 worker 进程启动等同于任务可处理。

在 IDEA/终端独立调试时，先由启动器或运行配置传入下表环境变量，再执行：

```powershell
& '../.venv/Scripts/python.exe' -m studio_worker
```

不要将凭证写入仓库、截图、浏览器配置或命令输出。此模块缺少 token 时输出固定错误码 `WORKER_TOKEN_REQUIRED`，退出码 2。鉴权失败停止 worker；普通断连停止当前计算，2 秒后尝试重新登记。Ctrl+C 停止子进程，由 Java 回收任务租约。

| 环境变量 | 默认/约束 |
|---|---|
| `STUDIO_DATA_DIR` | 必填，已存在的绝对本机目录，与 Java 相同；路径链不能含符号链接/重解析点 |
| `STUDIO_WORKER_TOKEN` | 必填，与 Java 相同；不进入子进程或业务日志 |
| `STUDIO_API_URL` | `http://127.0.0.1:8080`；仅允许带显式端口的本机 HTTP，无路径/查询/账号信息 |
| `STUDIO_MAX_PIXELS` | 24,000,000；允许 1–80,000,000，调高不代表这些像素规模已验收 |
| `STUDIO_MAX_FILE_MB` | 100；允许 1–100，单位 MiB |
| `STUDIO_WORKER_MEMORY_MB` | `min(2048, 启动时可用内存的35%)`；允许 256–8192，单位 MiB |
| `STUDIO_JOB_TIMEOUT_SECONDS` | 300；允许 1–3600 |

`--check` 显示静态 `Limits` 默认值及已安装能力，不读取任务运行配置，不验证服务器或相机兼容性。实际登记使用从环境变量生成的 limits。内存不足以满足最低配置时明确失败。

## 模块结构

- `studio_worker/config.py`：配置与资源预算。
- `storage.py`：受限 storageKey、输入哈希/大小校验、路径链验证。
- `recipe.py`：配方 v2 校验与固定裁剪规则。
- `imaging.py`：JPEG/PNG/RAW 解码、色彩转换、全局/局部调色、背景合成、构图。
- `masks.py`：有界 ROI 与分块画笔折线距离/ADD/ERASE 覆盖。
- `rendering.py`：INGEST/PREVIEW/EXPORT、编码、临时产物清单。
- `child.py`：不携带凭证的单任务进程入口。
- `process.py` / `process_guard.py`：进程生命周期、独立看门狗、Windows Job Object。
- `client.py` / `supervisor.py`：本机 HTTP、领取任务、心跳、完成/失败/取消。
- `tests/`：像素、存储、HTTP、进程与资源限制验证。
- `scripts/smoke_samples.py`：三张有署名的共享样片复现脚本。

## 图像与色彩约定

### JPEG/PNG

按文件签名解码，Pillow 验证后读取真实像素。EXIF 1–8 方向归一一次；元数据的宽高为归一后的源尺寸，orientation 保留原始值。RGBA/LA/调色板透明转换后保留 alpha。动画图像不支持。

存在 ICC 时使用 LittleCMS 相对色度意图转为 sRGB；不支持或损坏的 profile 明确报错。无 ICC 的 RGB/RGBA/L/LA/P/1 按 sRGB 解释，并在元数据标明假设；无 ICC 的 CMYK、非兼容 gamma/chromaticity 明确拒绝。16-bit PNG 返回 `UNSUPPORTED_PNG_BIT_DEPTH`，避免经 Pillow 发生静默降位深。

编码产物嵌入 sRGB ICC，输出 8-bit；不继承 EXIF、GPS、注释或原方向标签。PNG 保留 alpha；JPEG 将透明区域在白底上合成，质量 1–100（默认 95），4:4:4 编码。原文件不会重写。

### RAW

调用 rawpy/LibRaw 完整传感器解码，不提取内嵌 JPEG 充当完整 RAW：读取头部 → 预算检查 → unpack → postprocess。要求有效相机白平衡；使用 `use_camera_wb=True`、`use_auto_wb=False`、`no_auto_bright=True`、`bright=1`、`output_color=sRGB`、`output_bps=16`、`gamma=(1,1)`、高光 Clip。

`user_flip=0` 禁止 LibRaw 再旋转，随后按 LibRaw flip 映射手动归一一次：`0→1, 1→2, 2→4, 3→3, 4→5, 5→8, 6→6, 7→7`（右侧为 EXIF）。保存线性 uint16 RGB 至调色阶段；最终进行 sRGB 编码及 8-bit 输出。裁剪坐标依据归一后的实际解码尺寸。

已验证安装并调用 rawpy 0.28.0 / LibRaw 0.22.2，以及合成适配器参数/旋转与损坏 RAW 的拒绝路径。**没有实拍 RAW 样本通过本轮验收**，运行时上报 `rawCameraAcceptance=UNVERIFIED`。不保证所有机型支持；当前也不提供相机风格匹配、镜头矫正、RAW 高光重建或场景线性文件导出。

### 基础调色的固定像素语义

只支持 `schemaVersion=2`、`pipelineVersion=dual-v2`、`decode={profileId:raw-linear-srgb-v1,decoderVersion:cpu-m1}`。一个 `BASIC_COLOR@1` 节点或空节点数组。曝光范围 [-5,5] EV，其余参数 [-1,1]，默认均为 0。

处理顺序：

1. 普通图像 RGB 从 0–255 归一，按 sRGB 分段逆传递函数转线性；RAW 将 uint16 除以 65535，不做第二次逆 gamma。
2. 曝光乘以 `2^exposureEv`。
3. 温度/色调分别设 `t=temperatureOffset, u=tint`，RGB 增益为 `[2^(.5t+.25u), 2^(-.25u), 2^(-.5t+.25u)]`。温度是相对暖冷偏移，不是 Kelvin 或相机白平衡元数据。
4. 线性亮度 `L=clip(.2126R+.7152G+.0722B,0,1)`；阴影/高光增益为 `2^[shadows*(1-L)^2 + highlights*L^2]`。这是明确的亮度区域曝光操作，不声称恢复传感器已裁掉的高光。
5. 重新计算线性亮度 `Y`，饱和度为 `Y+(RGB-Y)*(1+saturation)`。
6. RGB 截断到 [0,1] 后按 sRGB 分段传递函数编码。
7. 对比度为 `(encoded-.5)*2^contrast+.5`，最后截断、乘 255、四舍五入为 uint8。
8. 应用 framing，再按任务需要缩小及编码。

JPEG/PNG 默认参数绕过浮点调色，保证已解码且已归一色彩/方向的像素不变；JPEG 再编码仍有有损压缩。调色不改变 alpha，缩小图像时 alpha 会随图像正常重采样。调色分块最多 128 行且目标约 262144 像素，限制浮点中间数组。PREVIEW/EXPORT 共享这一实现，不使用 CSS 滤镜。

### 构图与尺寸

`crop` 使用方向归一后的源坐标，范围 [0,1]。顺序：裁剪 → 顺时针 0/90/180/270 度 → 水平翻转 → 垂直翻转。

裁剪像素边界为 `left=floor(x*W), top=floor(y*H), right=ceil((x+width)*W), bottom=ceil((y+height)*H)`，半开区间，并限制在源尺寸内、至少保留一个像素。奇数次 90 度旋转交换输出宽高。前端框选与导出尺寸应遵循同一规则。

| 任务 | 产物角色 | 尺寸/格式 |
|---|---|---|
| INGEST | THUMBNAIL + PROXY | 最长边分别 ≤320、≤1600；透明用 PNG，其他 JPEG |
| PREVIEW | PREVIEW | maxEdge 整数 64–1600；透明 PNG，其他 JPEG |
| EXPORT | EXPORT | 完整构图后分辨率；PNG 或 JPEG |
| ANALYZE | 无文件；metrics.analysis | 原图归一像素 hash，统计样本最长边 ≤512 |

缩略图/代理/预览都只缩小，不放大小图。普通 RGB 预览是有损 JPEG，PNG 导出更适合严格像素比较。无原尺寸瓦片、GPU、AI 权重和云服务。

## 任务与资源管理

主进程只登记/领取/汇报任务，同时最多一个重计算子进程。登记能力为真实解码器和 INGEST/PREVIEW/EXPORT/ANALYZE。空 claim 是 `data:null`，1 秒轮询；正常每 5 秒心跳，服务端租约 30 秒。本地截止基于单调时钟，为服务器过期留 1 秒余量，并将截止限制在请求开始后 29 秒内。

HTTP 禁用代理继承和重定向，连接/读取超时 0.5/1.5 秒，调用方最多等 3 秒；响应上限 2 MiB，要求未压缩 JSON。流式正文使用总截止时间检查，未结束的请求线程不会再并发发起请求。日志只保留固定错误码，不打印服务端原始诊断、文件名、EXIF 或凭证。

取消时先 terminate/必要时 kill，并等待退出，再 `/cancelled`；退出失败就停止流程，不能领取下一项。断连、鉴权失败、租约失效或格式错误的心跳也会停止子进程，不提交旧产物。任务完成前再做一次心跳；完成响应丢失时在有效租约内最多重发一次完全相同的 manifest。完成与取消竞争时以取消状态处理。

子进程环境采用白名单，不传 token、attemptId 或 leaseToken。任务只传 job/input/outputPrefix 和数据目录/资源预算。实际阶段进度最高到 0.98，成功由 Java 接收清单后确定，不虚构定时进度。

预检估算为普通图 `像素数*32+128MiB`、RAW `像素数*64+128MiB`，同时不超过配置预算及当前可用内存的 80%。RAW 使用传感器原尺寸预检。Windows Job Object 限制进程提交内存并在父进程/句柄关闭时终止子进程；另有每 50ms 的 RSS/任务超时/租约看门狗。设置失败返回 `PROCESS_GUARD_UNAVAILABLE`。非 Windows 的 RSS 看门狗不等价于 Windows 硬上限，本轮仅验收 Windows。

输入只读 `originals/...`，处理前后校验 size/SHA256；输出只写分配的 `tmp/{jobId}/{attemptId}/`。使用 `.part`、flush/fsync 后在同目录发布临时产物，提交 role/tempKey/sha256/size/mime/width/height，由 Java 负责正式存储与数据库。没有 SQLite 连接。拒绝越界路径、重解析点/符号链接、硬链接、Windows 保留名等。数据目录应由本机应用管理；路径逐次验证不构成对并发恶意修改目录的完全沙箱隔离。失败/中止残留临时文件由主应用清理策略处理，worker 不擅自删除原文件或其他 attempt。

## 不支持能力与错误

未知版本、未知节点、非法数值、非默认未实现能力直接拒绝，即使未知节点 disabled 也不忽略。v1 历史可以由业务层保留，本 worker 不重新渲染。AI 精修/生成、曲线/HSL、自动语义蒙版/通用图层混合仍未实现；R6 已支持基础中值降噪与清晰度调整，详见末尾章节。旧手动椭圆和线性渐变局部曝光继续兼容；R3 新增手动画笔、局部七参数和透明/纯色背景，规则见上方 R3 章节及 [旧蒙版契约](../contracts/M3-manual-masks.md)。

常见错误码：

| 类型 | 错误码 |
|---|---|
| 配置/连接 | WORKER_TOKEN_REQUIRED、INVALID_API_URL、AUTH_FAILED、CONNECTION_LOST、INVALID_API_RESPONSE |
| 协议/租约 | INVALID_CLAIM、INVALID_LEASE、STALE_ATTEMPT、LEASE_EXPIRED |
| 输入/路径 | UNSAFE_STORAGE_PATH、INPUT_MISSING、INPUT_INTEGRITY_FAILED、INPUT_TOO_LARGE |
| 解码/色彩 | IMAGE_DECODE_FAILED、RAW_DECODE_FAILED、UNSUPPORTED_COLOR_PROFILE、UNSUPPORTED_PNG_BIT_DEPTH |
| 配方 | UNSUPPORTED_RECIPE_VERSION、UNSUPPORTED_PIPELINE、UNSUPPORTED_DECODER、UNSUPPORTED_COLOR_NODE、UNSUPPORTED_FEATURE、INVALID_RECIPE_PARAMETER、SOURCE_MISMATCH |
| 资源/进程 | IMAGE_TOO_LARGE、MEMORY_BUDGET_EXCEEDED、JOB_TIMEOUT、CHILD_START_FAILED、CHILD_PROCESS_FAILED、PROCESS_GUARD_UNAVAILABLE |

## 复现验证

```powershell
& '../.venv/Scripts/python.exe' -m pip install -r requirements-dev.txt
New-Item -ItemType Directory -Path '.test-data' -Force | Out-Null
& '../.venv/Scripts/python.exe' -m pytest -q
& '../.venv/Scripts/python.exe' -m compileall -q studio_worker scripts
& '../.venv/Scripts/python.exe' -m studio_worker --check
& '../.venv/Scripts/python.exe' scripts/smoke_samples.py
```

样片脚本每次建立新的 `.test-data/sample-smoke-*` 目录，保存报告、原图副本、临时产物与来源说明；只写 worker 目录，不启动 Java、不访问数据库。内置 NASA/Rachel Michetti/Stefan van der Walt 样片来源保留在 `../assets/samples/README.md`。详细覆盖和本轮实测结果见 `INTEGRATION.md`。


## R1 合成性能与资源复现（2026-11-25）

```powershell
$env:PYTHONUTF8='1'
# 默认：2张24MP + 串行20张小/中图；所有任务启动生产 ChildProcess
& '../.venv/Scripts/python.exe' scripts/benchmark_r1.py
# 若需要完整回归，同一调用末尾只运行一次 pytest
& '../.venv/Scripts/python.exe' scripts/benchmark_r1.py --regression
# 仅复查24MP，不重复20张或完整回归
& '../.venv/Scripts/python.exe' scripts/benchmark_r1.py --single-only
```

每次创建新的 `.test-data/r1-<run-id>` 和 `verification/r1-<run-id>`，重复 run-id 会拒绝覆盖。固定 PCG64 种子生成 RGB8 梯度、棋盘和噪声图；源图无 ICC、按现有 sRGB 假设处理。6000×4000 JPEG/PNG 各一张，串行组为 10 张 640×480、10 张 2400×1600，各尺寸的 JPEG/PNG 各5张。每张依次 INGEST、PREVIEW、PNG EXPORT、JPEG EXPORT，共88任务、110产物。INGEST 保持原协议的无编辑输入；PREVIEW/EXPORT 应用全局调色、8层启用的椭圆/线性局部曝光、75%×75%裁剪和顺时针90°旋转。24MP 导出为3000×4500，预览1067×1600。

`report.json` 包含环境、运行源码 SHA256、完整请求配方、每任务 wall time、RSS时间序列、源/产物尺寸与SHA256、原图前后mtime/size、子进程回收和资源门槛。`REPORT.md` 为摘要。所有产物完整解码并核验 ICC、尺寸、hash/size；原图每任务前后及全轮结束复核。未访问 Java/8080、默认 data、模型或云服务。

计时用 `perf_counter`，从生产 `ChildProcess` 构造前至检测到进程退出，包含启动/导入、输入校验、解码、处理、编码/fsync和退出观测；不含生成输入、独立结果验证及完整测试时间。采样并行运行，其调度/竞争开销包含在 wall time 内，未测量或扣除无采样基线，不能解释为纯算法耗时。

RSS 为同一轮采样中任务根进程与所有递归后代 `psutil.memory_info().rss` 的和，再取最大值；不是各进程历史峰值相加。包括 Windows Python 启动器及解释器运行开销，不包括 benchmark 父进程和采样器自身内存（父进程RSS另列）。共享页可能重复计数，逐进程读取并非原子快照，短时峰值可能漏采。目标间隔20ms，但还需加上采样耗时与调度；各任务保留实际最大间隔与原始样本，不作为OS精确高水位。生产watchdog目标50ms，R1修复后同样覆盖任务进程树；Windows Job Object保持每进程commit硬上限。

benchmark 固定2GiB预算，任务超时300秒，本地lease310秒，外围超时305秒；pytest超时600秒。首张24MP、第二张24MP及进入20张之前必须满足：此前任务全部成功并退出、测得峰值低于预算80%（1638.4MiB），可用物理内存至少 `max((24,000,000×32+128MiB)/0.8, 上轮峰值×1.5)`，最低约1075.53MiB。每次解码仍保留生产维度/内存预检。生产启动可能按当时可用内存的35%选择低于2GiB的预算，本次固定预算不代表每台机器默认都可用。

验收汇总见 [R1验收报告](verification/R1-ACCEPTANCE.md)。合成图仅支持资源、协议及完整性结论，不代表真实相机RAW、人像修饰效果、冷缓存吞吐分布或实时预览承诺。**发行包只需 worker运行源码和requirements；不应打包 `.test-data`、`verification`、性能脚本或测试输入。**


## R6 手动局部编辑、基础细节和覆盖层

在 R1–R5 兼容基线上新增本机 CPU 工具，配方仍为 schemaVersion=2 / dual-v2：

- LOCAL_TINT：手动妆发/唇色选区，线性 sRGB 混色，可选择保持亮度；不自动识别人脸、头发或嘴唇。
- LOCAL_BLUR：手动选区柔焦，预乘 alpha 的三次 box 平均，实际半径 1–64px；保持原 alpha、完全透明像素隐藏 RGB 和选区外字节。
- LOCAL_HEAL：按明确 sourceOffsetX/Y 取样的仿制修补，线性预乘 alpha 双线性采样；不生成内容、不自动祛痘。零偏移严格无操作。
- detail.denoise / clarity：0–1 基础降噪（3×3 中值）和线性高频清晰度；零值不变，超分仍不支持。
- TEXT 与 STAR/HEART/CIRCLE/RING 四种内置矢量贴纸：最多16层，最终构图画布上的归一化中心、尺寸、顺时针角度、opacity、颜色及数组顺序 source-over；文字固定使用本机 Microsoft YaHei。缺失或无法读取该字体时明确返回 SYSTEM_FONT_UNAVAILABLE；不接受外部字体路径/URL，不下载字体。

固定处理顺序：全局调色 → 局部层 → 背景 → 手动几何 → detail → 裁剪/旋转/翻转 → overlays → 预览缩小或实际导出。disabled/zero 仍严格校验；无效新局部操作不切分旧调色批次。局部编辑仍为最多8层、总8192画笔点预算。

本轮 worker **1206 项测试通过（原927 + 新279）**，独立像素/alpha/接缝/顺序/严格输入证据见 [TEST-REPORT](verification/r6/TEST-REPORT.md)。6项有限合成基准全部通过生产 ChildProcess/ProcessGuard 的 **1GiB / 300秒**门槛；6000×4000 的局部 blur、全局 detail、多工具组合分别实测约68.72/62.81/121.72秒，峰值进程树 RSS 373.89/438.94/450.22MiB，详见 [BENCHMARK](verification/r6/BENCHMARK.md)。每条件仅n=1；首个24MP blur初期与主端小图UI短暂重叠，后续detail/mixed无主端图像任务，未隔离整机负载。不能解释为p95、最坏情况保证或实时预览承诺。

本轮验证不代表完整 M2 自然美颜/全部真人质量、M3 自动识别、AI 超分、生成式修补或完整自由变形图层已经交付。主端生产 UI/历史/预览/导出验收独立进行。旧 SRGB_PROFILE 保持原样；跨进程 ICC 创建时间可能不同，产物自身 SHA 仍须核验，不能仅用跨进程文件 SHA 判定像素一致性。

交接与文件清单见 [HANDOFF](verification/r6/HANDOFF.md)，运行源码冻结身份见 [STABLE-RUNTIME.json](verification/r6/STABLE-RUNTIME.json)。


## R9：PROTECTED_RADIAL@1 五官保护

在 schemaVersion=2 / dual-v2 中新增严格的 PROTECTED_RADIAL 蒙版，外框与
RADIAL 完全相同。version 必须是整数 1；protection 为有限数 0..1；features
必须按 eye-1、eye-2、mouth 顺序恰好包含三项，每项仅允许
id/x/y/rx/ry/angle/enabled。位置在框内归一到 0..1，半轴 .01..1，局部角度
−180..180，enabled/inverted 必须为 boolean。即使层、保护孔禁用或强度为 0，
仍校验所有字段。支持现有六种局部层和 background 引用，保持 8 层及画笔点预算；
旧 RADIAL/LINEAR/BRUSH 不升级、不添加字段。

实现复用既有 RADIAL float32 外椭圆和 .01 尺寸容差。保护孔按契约在框内局部坐标旋转，
孔半径 r<=.65 的核心覆盖率严格为 1，.65..1 线性羽化；外层权重乘以三个
(1-protection*hole)，最后才处理 inverted。protection=0 或所有孔禁用时，
权重及渲染结果逐像素等价旧 RADIAL。孔坐标采用 float64 避免最小框内的精度放大，
工作数组只覆盖当前 tile；不创建全图浮点蒙版，也不增加模型或依赖。

新 worker 总是注册 FACE_PROTECTION，是否注册 FACE_DETECT 仍由既有 YuNet 探测决定。
后端必须在含 PROTECTED_RADIAL 的 PREVIEW/EXPORT 创建及 claim 时，同时检查对应格式
和 FACE_PROTECTION；本 worker 注册不能替代后端 gate。IMPORT/ANALYZE 行为保持原样。

100% 保护核心及选区外的 RGB 在局部操作工作画布和 PNG 中保持原字节，alpha 沿用各层原语义；
其他局部层、全局调色、背景和后续变换仍按既有管线生效，inverted 反选也遵从最终取反。
ICC/EXIF 沿用既有策略：解码先规范方向及色彩，源文件不变，导出写入 sRGB ICC 并清理
EXIF/方向/GPS 等元数据。JPEG 保持既有白底合成及有损编码语义，不能承诺其压缩后的
局部像素逐字节不变。EXACT 在完整画布上渲染后缩小；FAST 先缩小画布再渲染。

独立标量几何及直接窗口求和 oracle 位于 tests/r9_oracle.py；验收记录、完整 pytest
日志/XML、源码与模型哈希及交接见 [R9 HANDOFF](verification/r9/HANDOFF.md) 和
[source-frozen.json](verification/r9/source-frozen.json)。复现命令（studio-app 根目录）：

	.venv/Scripts/python.exe worker/verification/r9/run_verification.py

上面的解释器路径使用现有 .venv；所有测试夹具、pytest 缓存和报告均在 worker/verification/r9，
不会创建默认 data。五点几何只是近似保护，不代表皮肤分割或完整 M2/M3 质量验收；
主端负责前端交互及生产 Java+worker 的真实图片验收。


## R10：手动肤色取样约束

LOCAL_RETOUCH.params 可选完整 skinRange 对象：version=整数1、enabled=布尔，
sampleX/sampleY 为有限数 0..1，tolerance 为 .01.. .3，softness 为 .05..1。
未知字段、null、字符串、布尔数值和非有限值均拒绝；disabled/amount0 仍严格校验。
缺省不补字段，关闭保留设置；schemaVersion=2、dual-v2、LOCAL_RETOUCH@1 与8层预算保持不变。

坐标指向 EXIF 摆正、上游全局/局部处理后、构图前的当前层输入，独立于外层蒙版。
从固定输入按 alpha 加权取样 encoded sRGB 的 Cb/Cr，以欧氏距离和 smoothstep 得到范围。
导向滤波两遍的 alpha 及最终 mask×amount 混合权重均乘该范围；保留原 alpha、透明隐藏 RGB、
范围外和蒙版外像素。每个 tile 读取同一不可变输入和 2r halo，不建立整图浮点范围图。
FAST 在工作图取样，EXACT/导出在完整图取样；缺省/关闭严格沿用旧 R4/R9 算法路径。

空透明取样、范围与蒙版无交集或交集 alpha 全空均视为无效层。若此前存在尚未量化的
局部调色，先在副本上形成取样输入，仅在存在有效覆盖时提交；无覆盖时不刷新 pending，
因此插入这些无效柔肤层不会引入额外量化。该保证不扩展到“有覆盖但恰好量化为相同字节”的层。

worker 固定注册 SKIN_RANGE，无需新依赖或模型。包含该字段（包括 disabled/amount0）的
PREVIEW/EXPORT 须由后端在创建、claim、重试及批量路径要求同一 worker 具备任务类型、
decoder、SKIN_RANGE；同时包含 PROTECTED_RADIAL 时也要求 FACE_PROTECTION。
本模块注册和回环协议测试不能替代主端的生产服务 gate 验收。

验证使用现有 .venv，数据仅写入 worker/.run/r10 或 worker/verification/r10，
历史 R4/R5 测试的产物经插件重定向，不覆写 R1–R9 证据：

    .venv/Scripts/python.exe worker/verification/r10/run_verification.py
    .venv/Scripts/python.exe worker/verification/r10/benchmark.py

完整结果、运行源码哈希、有限 CPU 基准与交接见 [R10 HANDOFF](verification/r10/HANDOFF.md)。
这是手动色度取样约束，不是自动语义皮肤分割；相近色衣物或背景可能入选，须结合蒙版与
五官保护。合成像素正确性或有限公开照片样本不代表自然人像质量、完整 M2/M3 已验收。
前端、生产服务及浏览器真实导出由主端验收。
