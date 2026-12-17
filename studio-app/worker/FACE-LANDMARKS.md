# R11 精细人脸定位：运行与验证

本页对应 2026-11-26 冻结的 worker 实现。Windows AMD64 / CPU / Python 3.12.13 / NumPy 2.3.5 已完成真实模型与协议验证；固定使用 MediaPipe **0.10.32**，不宣称最新版。完整 worker 回归 **1869 passed in 221.78s**。冻结身份见 [freeze-manifest.json](verification/r11/freeze-manifest.json)，交接见 [HANDOFF.md](verification/r11/HANDOFF.md)。本页补充文档，不改变冻结源码或模型 manifest。

## 运行与 doctor 自检

R11 使用现有 worker、任务租约和隔离子进程，不需要另建常驻模型服务。安装可选依赖、放置模型资产后，由现有启动器使用同一 `.venv` 启动 worker。手工启动入口如下（只作操作说明；先按原 worker 配置设置 `STUDIO_DATA_DIR`、`STUDIO_API_URL`、`STUDIO_WORKER_TOKEN`）：

```powershell
# 在 studio-app/worker 目录；启动既有 worker，不启动后端
../.venv/Scripts/python.exe -B -m studio_worker
```

仅检查 R11 模型能力、不启动服务、不需要 bearer token：

```powershell
# 在 studio-app/worker 目录
../.venv/Scripts/python.exe -B -c "from studio_worker.landmarks import landmarks_available; print(landmarks_available())"
```

集成 doctor 的精确入口为 `studio_worker.landmarks.landmarks_available()`，无参数，返回 `bool`。主 `.venv` 已实测返回 `True`。已有 `python -m studio_worker --check` 检查 decoder/runtime，不能代替这个正样本模型自检。

自检先核对固定 MediaPipe 版本及 YuNet/MediaPipe 权重 SHA，再在独立子进程使用附带公开人脸样片实际运行 YuNet 与478点模型。子进程超时30秒，Windows Job Object 内存上限512MiB；缺依赖、错版本、缺失或损坏模型/自检图、加载或推理失败、原生崩溃、超时均返回 `False`。该函数适合 doctor 和注册阶段，不应在每次 heartbeat 重复调用。

Supervisor 仅在同一 worker 已支持 `ANALYZE`、`FACE_DETECT` 且 R11 自检通过后注册 `FACE_LANDMARKS`。可选扩展不可用不会取消旧能力；运行时不会联网补装依赖或下载模型。

## 依赖安装与 pip check 的已知差异

完整固定版本清单为 [requirements-landmarks.txt](requirements-landmarks.txt)，安装必须使用 **`--no-deps`**。保留已有 `numpy==2.3.5`、`Pillow==12.0.0`、`opencv-python-headless==4.13.0.92`，不得覆盖基础 [requirements.txt](requirements.txt)、[requirements-face.txt](requirements-face.txt) 或 [requirements-dev.txt](requirements-dev.txt)。

本机主 `.venv` 没有 pip；实际安装通过实验 venv 的 pip 指向主 Python，并使用已下载、记录哈希的 wheelhouse。以下为仓库内复现命令，不要求发布包包含实验 venv/wheelhouse：

```powershell
# 在 studio-app 根目录；安装主端可选扩展
verification/r11-model/.venv/Scripts/python.exe -m pip --python .venv/Scripts/python.exe install --no-deps --no-index --find-links verification/r11-model/wheels -r worker/requirements-landmarks.txt

# 同一目标解释器的依赖元数据检查；本组合有下述已知非零退出
verification/r11-model/.venv/Scripts/python.exe -m pip --python .venv/Scripts/python.exe check
```

发布安装器可用其现有安装工具完成等价的固定清单安装，必须保留 `--no-deps` 语义，并先满足基线与 YuNet 的 headless 依赖。不要直接使用普通依赖解析的 `pip install mediapipe`：其元数据要求 `opencv-contrib-python`，该包与现有 headless 分发共同占用 `cv2` 文件，可能覆盖原环境。

本实现验证了 **headless cv2 替代 contrib** 的 FaceLandmarker IMAGE CPU 路径，但这不满足 MediaPipe 的分发包名依赖声明。实测 `pip check` 非零退出，唯一输出为：

```text
mediapipe 0.10.32 requires opencv-contrib-python, which is not installed.
```

这是明确保留的兼容性差异，不是 pip check 全通过；未改写包元数据或创建假 distribution 隐藏缺项。不要为了消除这条提示安装另一个 cv2 包。若检查出现其它冲突，不能归入这条已知差异。该替代也不代表 MediaPipe 的所有其它任务均可用。

主 `.venv` 已按用户授权安装精确扩展。最终比对确认已有 distribution 版本无变化，NumPy/Pillow/cv2/psutil 共1170个非pyc文件（含 dist-info 安装记录）逐字节不变。15个固定 wheel 约21.20MiB，实际新增14个 distribution 约80.54MiB，模型另约3.584MiB；完整实验环境体积不能当作发布增量。证据见 [安装与兼容报告](../verification/r11-model/README.md)、[原依赖完整性](../verification/r11-model/main-baseline-preserved.json)、[安装记录](../verification/r11-model/main-install-report.json)、[体积及 wheel SHA](../verification/r11-model/dependency-footprint.json)、[pip check 原始输出](../verification/r11-model/main-pip-check.log)。

## 处理范围、坐标与线程

`ANALYZE` 请求精确为 `{"analysisVersion":"mediapipe-landmarks-v1"}`。契约见 [RELEASE-R11-FACE-LANDMARKS.md](../contracts/RELEASE-R11-FACE-LANDMARKS.md)；普通 `yunet-face-v1` 输出保持兼容，不混用版本。

处理顺序：原文件 hash 校验 → 既有 decoder / EXIF 摆正 → 透明图白底合成 → YuNet 多尺度检测与合并 → 最多20候选 → 每脸 MediaPipe → 原文件 hash 复验。YuNet 首尺度最长不超过1280，后续沿用640/320策略，不放大整图。原图解码仍受既有像素、文件大小、内存及执行时间预算约束。

每个候选取以脸框中心为中心、最长边1.6倍的方形扩框，按整数像素裁到原图边界，保留实际裁切范围；crop 只缩小到最长512，不放大。MediaPipe 使用 CPU、IMAGE、`num_faces=1`，检测/存在阈值均0.5，关闭 blendshape 与变换矩阵输出。模型返回点从实际 crop 映射回 **EXIF摆正后的完整原图**，输出归一化 `[x,y]`；不使用预览尺寸或裁切后的局部坐标冒充原图坐标。

返回 `outputs=[]`。`metrics.faceDetection` 包含版本、原图/两个模型哈希、原图/首检测尺度尺寸、`truncated`、`skippedFaces`、`faces`。每张脸保留 YuNet 的 `id,x,y,width,height,confidence,landmarks`，另加 `mesh`（恰好478对坐标）。原 `landmarks` 仍为5点，`confidence` 仍为 **YuNet检测置信度**，不是 mesh 分数。按原候选置信度排序，保留项重编号为 `face-1...face-N`。`faces.length + skippedFaces <= 20`；有第21个候选时 `truncated=true`，该和为20。

R8/R11子进程设置 `OMP_NUM_THREADS=1`、`OPENBLAS_NUM_THREADS=1`；YuNet载入时 OpenCV线程数为1、OpenCL关闭。MediaPipe内部执行器线程数没有由当前Tasks接口单独指定，因此不能称为全进程单线程。R11使用临时 `MPLCONFIGDIR` 与 `MPLBACKEND=Agg`，解决隔离环境缺用户目录时的间接Matplotlib导入问题，进程清理时释放；子进程不继承 worker bearer token。

这是定位能力，不修改照片、配方或历史，不生成新的配方类型。前端基于真实点拟合现有 `PROTECTED_RADIAL` 椭圆；椭圆是近似保护范围，不是语义皮肤分割。有限样片成功不能证明商业质量、全人群精度或所有侧脸/遮挡/小脸均可处理。

## 空结果、跳过与失败语义

| 情况 | 行为 |
| --- | --- |
| 没有YuNet候选，且模型/依赖正常 | 成功，`faces=[]`、`skippedFaces=0`，不写输出文件 |
| 单候选无mesh、多于一张mesh、非478点、bool/非有限数、crop或原图x/y越界、无效crop | 跳过该候选并增加 `skippedFaces`；不clamp掩盖异常、不用5点拟造478点、不静默降级成旧检测结果 |
| 所有候选均被跳过 | 允许成功空 `faces`，但保留实际 `skippedFaces`，供前端明确说明 |
| 缺失或损坏MediaPipe模型 | `LANDMARK_MODEL_MISSING` / `LANDMARK_MODEL_INVALID`，任务失败 |
| 导入失败或版本不符 | `LANDMARK_DEPENDENCY_UNAVAILABLE` / `LANDMARK_DEPENDENCY_VERSION_MISMATCH`，任务失败 |
| 模型初始化失败或原生调用抛出异常 | `LANDMARK_MODEL_LOAD_FAILED` / `LANDMARK_INFERENCE_FAILED`，任务失败，不伪装成成功无脸 |
| 内存错误/预算、超时、子进程异常退出 | 沿用既有 `MEMORY_BUDGET_EXCEEDED`、`JOB_TIMEOUT`、子进程失败等机制，不提交成功结果 |
| 输入缺失、过大、解码失败、前后hash不符 | 沿用既有输入/decoder错误；完整性不符为 `INPUT_INTEGRITY_FAILED` |
| 用户取消、lease失效、鉴权/连接丢失 | 沿用 supervisor 取消与租约处理，停止子进程，不提交过期成功结果；完成重试沿用原幂等语义 |

能力自检失败返回 `False`；任务已注册后模型被删除等情况仍会明确任务失败。两种语义不要混淆。具体错误码以冻结源码和既有 supervisor 为准；客户端重试按后端生命周期执行，不在模型函数中无限重试。

## 模型、组件许可与随包资产

权重：[face_landmarker.task](models/face_landmarker.task)，3,758,596 bytes；[Google官方固定下载](https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task)。实测SHA256：

```text
64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff
```

统一来源与哈希清单为 [mediapipe-manifest.json](models/mediapipe-manifest.json)，完整许可为 [MEDIAPIPE-LICENSE.txt](models/MEDIAPIPE-LICENSE.txt)，来源/署名说明为 [MEDIAPIPE-NOTICES.md](models/MEDIAPIPE-NOTICES.md)。许可全文固定来自 [MediaPipe v0.10.32/LICENSE](https://github.com/google-ai-edge/mediapipe/blob/v0.10.32/LICENSE)。三个神经网络组件各有自己的官方模型卡证据，均明确写明 Apache License Version 2.0：

| bundle成员 | 本地模型卡/依据 | 官方模型卡来源 |
| --- | --- | --- |
| `face_detector.tflite` | [BlazeFace Short Range](models/face-detector-model-card.pdf) | [Google PDF](https://storage.googleapis.com/mediapipe-assets/MediaPipe%20BlazeFace%20Model%20Card%20%28Short%20Range%29.pdf) |
| `face_landmarks_detector.tflite` | [Face Mesh V2](models/face-mesh-v2-model-card.pdf)，第1页同时明确478点 | [Google PDF](https://storage.googleapis.com/mediapipe-assets/Model%20Card%20MediaPipe%20Face%20Mesh%20V2.pdf) |
| `face_blendshapes.tflite` | [Blendshape V2](models/face-blendshape-v2-model-card.pdf)，本实现关闭该输出 | [Google PDF](https://storage.googleapis.com/mediapipe-assets/Model%20Card%20Blendshape%20V2.pdf) |
| `geometry_pipeline_metadata_landmarks.binarypb` | 项目Apache-2.0许可；无独立模型卡 | 见上方项目LICENSE |

PDF自身SHA、bundle各成员SHA、版本及运行参数均在 manifest。请将三份PDF随包保留，保证本页本地模型卡链接可用。YuNet继续使用 [既有模型清单](models/yunet-manifest.json) 与独立 [MIT许可](models/YUNET-LICENSE.txt)，其固定SHA为 `8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4`。Python依赖应保留各自许可，不能把整个运行环境统称Apache-2.0。

## 自检图来源与署名

[face-landmarker-selftest.png](models/face-landmarker-selftest.png) 仅裁自既有公开验证图 [astronaut.png](../verification/r8-model/astronaut.png)，画面人物为 NASA / Eileen Collins，没有加入新用户照片。

- [固定原图：scikit-image v0.19.3](https://raw.githubusercontent.com/scikit-image/scikit-image/v0.19.3/skimage/data/astronaut.png)。原图SHA：`88431cd9653ccd539741b555fb0a46b61558b301d4110412b5bc28b5e3ea6cb5`。
- [固定来源说明：astronaut() 文档，第405–424行](https://github.com/scikit-image/scikit-image/blob/v0.19.3/skimage/data/_fetchers.py#L405-L424)。注明原图来自 NASA Great Images database，且无已知版权限制、已进入公有领域；源码SHA与[原照片出处](https://flic.kr/p/r9qvLn)也保存在 manifest 的 `selfTest.licenseEvidence`。
- 裁切框 `[132,28,314,211]`，输出182×183无损PNG、66,512 bytes；裁切SHA：`fd64e5eba1c234ac4c0837189ac607e7b1efb6fa7f5f023194fb377ec07f98eb`。

随包携带现有 [MEDIAPIPE-NOTICES.md](models/MEDIAPIPE-NOTICES.md) 即保留自检图来源、NASA / Eileen Collins credit 和不暗示背书说明，无需第二份重复图片署名文件。原图/验证目录可留在开发仓库；运行自检使用随包裁切PNG。模型、自检PNG、manifest、LICENSE、NOTICES、三份PDF及既有YuNet资产应保持相应文件名与目录结构。

## 真实 worker 证据与复现

[production-samples.json](verification/r11/production-samples.json) 由 [run-public-samples.py](verification/r11/run-public-samples.py) 调用实际 `ChildProcess` / `execute_task` 生成，每张图新建隔离子进程。五图 `skippedFaces` 均0，输入前后SHA不变，`outputs=[]`；[生产预览拼图](verification/r11/production-contact.png)已人工查看。

| 公开样片 | 每脸点数 | analysisMs | 含冷启动总耗时ms | 采样峰值RSS MiB |
| --- | ---: | ---: | ---: | ---: |
| Koichi Wakata | 478 | 1985 | 2896.6 | 235.6 |
| NHQ202009150002 | 478 | 1860 | 2404.3 | 209.5 |
| NHQ202009150003 | 478 | 1578 | 2117.1 | 220.5 |
| two-faces | 478 + 478 | 1547 | 2099.5 | 172.2 |
| no-face | 0 | 1313 | 1837.1 | 144.7 |

RSS是现有watchdog每50ms采样的子进程与后代总和，非精确分配器峰值。测试可能与其它回归并行，不是标准化性能保证。探针复用模型时的单脸8–13ms不能替代上表整任务时间；整图直推对照曾漏掉Koichi及双人图，YuNet crop方案在这组样片找回五张脸。

[完整回归日志](verification/r11/full-tests.log)：**1869 passed in 221.78s**；[R11协议定向日志](verification/r11/protocol.log)：13 passed。覆盖真实CPU推理、重复结果、旧五点输出兼容、EXIF1–8、透明隐藏RGB、非法点/截断/重编号、错误模型与依赖、取消、lease、完成幂等及自检崩溃/超时模拟。原生崩溃场景的测试是模拟故障，不是声称本次真实推理发生崩溃。

```powershell
# studio-app根目录：仅跑公开样片生产子进程，不启动HTTP服务
.venv/Scripts/python.exe -B worker/verification/r11/run-public-samples.py

# worker目录：完整回归；测试使用自己的临时环境
../.venv/Scripts/python.exe -B -m pytest tests -q -p no:cacheprovider --basetemp verification/r11/full-tmp
```

离线证据：生产验证子进程禁用Python `socket.connect/connect_ex/create_connection` 后仍完成推理，运行代码使用本地已验SHA权重。本次没有上传照片；这不等同于OS防火墙/抓包证明所有原生库绝无网络访问。

官方六组轮廓拓扑在 [connections.json](../verification/r11-model/connections.json)，来自固定0.10.32 wheel源码，附源码与wheel哈希。更完整实验过程见 [模型可行性报告](../verification/r11-model/README.md)。本页与这些记录描述worker冻结验证；主端生产JAR、浏览器、保存/导出整流程验收另由主端记录，不以worker测试替代。
