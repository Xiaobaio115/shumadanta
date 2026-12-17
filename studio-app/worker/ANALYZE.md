# ANALYZE：CPU 辅助选片 cpu-cull-v1

本模块实现 `contracts/RELEASE-R2-CULLING.md` 中的 ANALYZE。只分析原始照片；没有模型、网络请求、DB 写入、编辑配方或图像产物。清晰度、曝光与描述量用于辅助比较，不识别闭眼、表情、人物身份、审美或“好片/废片”。本算法版本的公式和阈值固定如下；变更算法定义时应升级版本。

## 请求、结果及生命周期

登记能力保留 INGEST / PREVIEW / EXPORT，增加 ANALYZE。任务要求：

```json
{
  "job": {
    "id": "规范的小写 UUID",
    "type": "ANALYZE",
    "photoId": "规范的小写 UUID，必填",
    "revisionId": null,
    "request": {"analysisVersion": "cpu-cull-v1"}
  },
  "input": {"storageKey": "originals/...", "sha256": "64位小写hex", "size": 123},
  "outputPrefix": "tmp/{jobId}/{attemptId}/"
}
```

`request` 只允许 `analysisVersion` 这一个键，值必须完全匹配；recipe、maxEdge、options、多余键、错误类型与未来版本均拒绝。`revisionId` 可省略或为 null；非 null 时须为规范 UUID，但不读取或应用任何编辑版本。input 其它现有字段沿用原协议。

输出顶层精确为 `outputs: []` 和 `metrics`。子进程返回：

```text
metrics = {
  analysis: CullingAnalysis,
  analysisMs: 非负整数毫秒,
  decoderVersion: "cpu-m1"
}
```

Supervisor 保持既有行为，在提交时加 `metrics.peakRssBytes`。不返回 `metrics.metadata`、配方、原始 EXIF、文件路径、GPS 或人脸信息。`analysis` 精确包含契约的 16 个字段，不增加内部方差或曝光分字段。`analysisMs` 是算法入口至二次原图校验完成的 wall 时间，包含解码、文件哈希与像素哈希；不包含子进程启动/模块导入，也不等同于纯 CPU 时间。

执行阶段为 VERIFY_INPUT → DECODE → DECODED →（RAW 的 NORMALIZE）→ PIXEL_HASH → SAMPLE → VERIFY_SOURCE → ANALYSIS_READY。最终进度 .98，由服务端有效租约完成确认成功。ANALYZE 不创建 attempt 目录，也不调用 render、color_block、encode 或图像保存函数。

沿用原有进程隔离、凭证白名单、单任务并发、心跳、租约、本地截止、停止后确认取消、完成重试和进程树回收。开始前及统计完成后均调用 `Storage.verify_input`，校验 size、SHA256、originals 路径和重解析点限制。中途改变源文件不会提交分析。outputPrefix 即使不写文件也必须合法，并匹配 job ID / attempt UUID。路径校验仍以应用自管本机存储为边界，不承诺抵抗另一恶意本机进程的原子替换攻击。

新错误码为 `INVALID_ANALYSIS_REQUEST`、`INVALID_ANALYSIS_PHOTO`、`INVALID_ANALYSIS_REVISION`；内部异常像素/样本保护为 `INVALID_ANALYSIS_PIXELS`、`INVALID_ANALYSIS_SAMPLE`。原有 INPUT_INTEGRITY_FAILED、UNSAFE_STORAGE_PATH、INVALID_OUTPUT_PREFIX、解码/资源/lease 等错误语义不变。

## 原始像素归一与 sourcePixelHash

复用 `cpu-m1` 解码策略，先按 EXIF orientation 1–8 归一方向，再通过嵌入 ICC 转 sRGB，保留 alpha。无 ICC 的兼容模式假设 sRGB；异常 ICC、16-bit PNG、无 ICC CMYK、动画等原有不支持输入继续拒绝，不静默忽略。解码后的像素模式为 RGB8 或 RGBA8。

可用 RAW 解码器时，沿用相机白平衡和线性 sRGB16 解码，仅分块转为 sRGB8：对线性通道 x（uint16/65535），先限制到 [0,1]，`x<=0.0031308` 时 `12.92*x`，否则 `1.055*x^(1/2.4)-0.055`，乘 255 后 `numpy.rint` 为 uint8。没有调色、裁剪、蒙版或编辑 render。本轮 RAW 只测合成适配器，不构成真实机型验收。

哈希字节布局固定为：

```text
SHA256(
  ASCII("cpu-cull-v1") + 0x00
  + ASCII(mode: "RGB" 或 "RGBA") + 0x00
  + width 的 4 字节 unsigned big-endian
  + height 的 4 字节 unsigned big-endian
  + 所有归一像素的行优先、左到右 interleaved RGB/RGBA uint8 字节
)
```

没有 EXIF/ICC 原始字节、编码参数、显示文件名或原文件压缩字节。尺寸为方向归一后的尺寸。输出是 64 位小写 hex。

- 同一归一像素用不同 PNG 压缩/元数据编码，pixel hash 相同，sourceSha256 可以不同。
- JPEG 的解码像素另存无损 PNG 后可以相同；重新做有损 JPEG 压缩不保证 exact。
- RGBA 的真实 alpha 和 alpha=0 下面的 RGB 都保留在像素哈希中，不以白底结果判 exact。
- 模式进入哈希：RGB 与 alpha 全 255 的 RGBA 保守地视为不同 exact；它们可以有相同描述量。不同尺寸但同一字节序列也不会混淆。
- 哈希用最多 262144 像素的块按字节顺序更新；通常最多 128 行。宽度本身大于 262144 时逐行拆横向块，避免单行突破该上限。

## bounded512 样本、亮度、dHash 与直方图

最长边 E≤512 时不放大；否则样本尺寸固定为 `(max(1,floor(W*512/E)), max(1,floor(H*512/E)))`。缩放采用 Pillow LANCZOS，`reducing_gap=3.0`。例如 600×400 → 512×341；1×10000 → 1×512。

RGBA **先**以 Pillow RGB uint8 白底合成，再缩小。概念为 `C = A/255 * RGB + (1-A/255)*255`，整数舍入遵循 Pillow paste。透明区域不影响可见统计；alpha 是否曾小于 255 在全尺寸像素哈希过程中检测，不因缩小丢失。

在样本上：

```text
Y = clip((0.2126*R + 0.7152*G + 0.0722*B)/255, 0, 1)
meanLuma = round(mean(Y), 12)
lumaStd  = round(population_std(Y), 12)       # ddof=0
 darkFraction = count(Y <= 0.05) / N
brightFraction = count(Y >= 0.95) / N
```

使用 float64 统计。Y 是 sRGB 编码值的加权亮度，不是线性光照/相机曝光估计。纯灰度像素的暗部范围是 0..12，亮部范围是 243..255。mean、std 四舍六入五留双到 12 位小数，避免理论上等于 .8 的灰度 204 由于浮点累积被误标 BRIGHT。所有输出数值均 finite。

**dHash64：** 将同一个 Y 转 float32 Pillow `F` 图，LANCZOS 缩放到 **9×8**（这里允许小图放大，仅用来固定描述量形状）。对每行相邻 8 对比较 `左 > 右`，相等为 0；第 0 行第 0 对是 bit63，逐行左到右，最后一对为 bit0。按 big bit order 打包为恰好 16 个小写 hex 字符。降序梯度为 `ffffffffffffffff`，升序/纯色为 `0000000000000000`。

**RGB48 histogram：** 对白底样本 RGB 的每个通道用 `floor(channel/16)` 得到 16 bins（0..15、16..31、…、240..255），按 R16、G16、B16 拼接。每格是 `count/(3*N)`，每通道和为 1/3，总和在浮点精度内为 1，不分别归一为 1。长度固定 48。

Pillow / numpy / 解码器依赖版本固定时，相同输入的 analysis 确定一致；运行耗时与 RSS 不要求一致。不同库版本或不同解码器导致的亚像素/色彩舍入差异不保证跨版本一致。

## 清晰度、分数与固定 flags

样本宽高都≥3时，仅在内部像素计算四邻域拉普拉斯，不对边界填充：

```text
L[y,x] = Y[y-1,x] + Y[y+1,x] + Y[y,x-1] + Y[y,x+1] - 4*Y[y,x]
V = population_variance(L)                   # ddof=0
sharpness = round(100 * V/(V + 0.0025), 12)
```

任一边小于 3 时令 V=0。清晰度范围 [0,100]。0.0025 是本版本的固定归一尺度，没有按照片集自适应拟合。

曝光贡献与最终相对分数：

```text
balance = max(0, 1 - 2*abs(meanLuma - 0.5))
unclipped = max(0, 1 - darkFraction - brightFraction)
exposure = 100 * balance * unclipped
score = round(0.7*sharpness + 0.3*exposure, 12)
```

`exposure` 仅为内部量，不在 analysis 加字段。score 范围 [0,100]。它用于同组候选的解释性排序，不是照片质量概率。

| flag | 精确规则 |
|---|---|
| LOW_DETAIL | lumaStd < 0.02，或样本任一边 < 3 |
| LOW_SHARPNESS | 未触发 LOW_DETAIL 且 sharpness < 25 |
| DARK | meanLuma < 0.20；等于 .20 不触发 |
| BRIGHT | meanLuma > 0.80；等于 .80 不触发 |
| CLIPPED_SHADOWS | darkFraction >= 0.20 |
| CLIPPED_HIGHLIGHTS | brightFraction >= 0.20 |
| TRANSPARENCY | 全尺寸归一 RGBA 中至少一个 alpha < 255 |

flags 按上表次序输出，不重复；LOW_DETAIL 与 LOW_SHARPNESS 不同时出现。纯色与极小图不能据此断言“失焦”。裁切 flags 表示样本中接近黑/白的像素占比达到门槛，不证明相机原始信号已经不可恢复。

## 资源、局限与分组责任

浮点统计与描述量最多 512×512；像素哈希字节及 RAW 转码浮点临时块最多 262144 像素。**仍需完整解码原图并遍历所有归一像素**，因此总体时间 O(原始像素数)，总体内存不是固定 512×512。RGBA 白底合成和 RAW sRGB8 归一会保留受限的全尺寸 uint8 图；没有创建全尺寸浮点调色图。

沿用现有 Limits：默认 24MP / 100MiB 文件 / 2GiB 内存 / 300s；实际运行内存配置可能更低。解码前估算为普通图 `32*N + 128MiB`、RAW `64*N + 128MiB`，并比较可用内存的 80%。父进程每 50ms 采样整棵子进程树 RSS；Windows Job Object 硬限制及进程树终止策略保持。精确内存峰值可能落在采样间隔内。

以下限制必须保留在产品解释中：

- 拉普拉斯响应会被噪声、锐化、纹理/局部对比度、缩小尺度影响，暗图也可能降低清晰度分；不能识别对焦位置、人物眼睛是否清楚或运动类型。
- 大图缩小会掩盖细微失焦；小图和低纹理不具备可靠的清晰度依据。纯灰图也有曝光分，不能拿它和不同内容直接评判优劣。
- 主动低调/高调摄影、大片背景、透明图白底、通道裁切会影响曝光指标；这里不检查逐通道传感器裁切。
- dHash 和直方图不是语义特征，可能碰撞；近似组只给建议。不同亮度的相同场景可因 histogram L1 超限而不归为相似。任何分数都不能触发自动删除或自动判废。
- worker 只出描述量，不实现分组或写 photo_analysis。Java 负责有效 lease 完成、严格校验、EXACT 优先、SIMILAR 全成员门槛和稳定推荐。`lumaStd>=.02` 是 SIMILAR 的必要条件，不可用全零 dHash 把纯色照片自动合并；pixelhash 相同的真实重复仍可 EXACT。

## 复现与证据

命令在 `studio-app/worker` 执行，使用已有虚拟环境，无需联网或安装包：

```powershell
& '../.venv/Scripts/python.exe' -m pytest tests/test_analysis.py tests/test_analysis_protocol.py -q -p no:cacheprovider --basetemp=.test-data/r2-focused-new-run
& '../.venv/Scripts/python.exe' scripts/benchmark_analysis.py
```

每次 pytest 的 basetemp 应取新的 worker 内目录，避免清理其它运行。小样片脚本独立生成与主夹具一致的 astronaut 压缩变体、GaussianBlur(3)、brightness×0.18、coffee、flat512，分别做一次进程内计时和一次真实 ChildProcess 验证。每次产生新的 worker 内报告与夹具，原始共享样片不变；所有 15 对的描述量距离写入报告，但不把这些 pair 检查表述为真实 Java 分组验收。

最终测试结果、精确公式修正和本机耗时见 [R2-ANALYZE-ACCEPTANCE.md](verification/R2-ANALYZE-ACCEPTANCE.md)。R1 报告和样本保持原样；本轮不重跑 24MP/20 张压测。
