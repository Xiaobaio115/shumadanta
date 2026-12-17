# M3-R14 语义主体 / 发丝 alpha 蒙版契约

目标：用真实本机语义分割模型生成“背景之外的人像主体（含发丝）”逐像素软 alpha，供专业模式的背景保留区域、局部调整和导出使用。输出是模型置信度转换的软蒙版，不是生成式换背景，也不是物体级交互分割。

## 能力边界

- 模型：MediaPipe `selfie_multiclass_256x256.tflite`，固定大小 16,371,837 bytes、SHA256 `c6748b1253a99067ef71f7e26ca71096cd449baefa8f101900ea23016507e0e0`。
- 类别：`background / hair / body-skin / face-skin / clothes / accessory`；空类别表示除背景外的整个人像主体。
- 运行：本机 CPU（XNNPACK），不联网、不上传照片、不保存人脸身份数据；无独显也可运行。
- 输入保护：送入模型前把长边限制到 1024px；24MP 照片不建立整图浮点蒙版，alpha 以 512×512 置信度表按 tile 双线性采样。
- 输出：概率 0.30–0.70 映射为软边，低于 0.30 归零、高于 0.70 归满；羽化 0–5%。
- 无人物或主体占比过低时明确失败 `SUBJECT_NOT_FOUND`，绝不导出全透明图片冒充成功。

## 数据结构

新增蒙版类型 `ALPHA`，与 `RADIAL / LINEAR / BRUSH / POLYGON / PROTECTED_RADIAL` 并列。用户配方只保存语义参数：

```json
{"kind":"ALPHA","version":1,"inverted":false,"feather":0.01,"classes":[]}
```

- 字段必须恰好为 `kind/version/inverted/feather/classes`；未知或缺失字段拒绝。
- `version` 必须为 1；`inverted` 必须为布尔。
- `classes` 为 0–5 个允许类别；后端统一大写并去重；未知类别拒绝。
- `feather` 为 0..0.05，超过拒绝，不静默截断。
- `alphaTable` 是 worker 运行时缓存，**不得进入用户配方、草稿、版本或导出请求**；后端与前端都必须拒绝。
- 不新增数据库迁移；继续使用 recipe schemaVersion 2、pipelineVersion dual-v2、8 层预算。

## 能力门控

- worker 只有在模型 SHA 校验通过且 MediaPipe 可导入时才注册 `SUBJECT_SEGMENT`。
- 后端 `SUBJECT_SEGMENT` 能力项只有在在线 worker 同时支持 `PREVIEW` 与 `SUBJECT_SEGMENT` 时显示 `READY`。
- 含 ALPHA 蒙版的 PREVIEW/EXPORT 在排队前要求同一 worker 支持 `SUBJECT_SEGMENT` 与原图格式；不满足返回 `503 SUBJECT_SEGMENT_UNAVAILABLE`，不降级丢弃蒙版。
- 渲染失败码：模型缺失 `SUBJECT_MODEL_MISSING`、校验失败 `SUBJECT_MODEL_INVALID`、加载失败 `SUBJECT_MODEL_LOAD_FAILED`、推理失败 `SUBJECT_SEGMENT_FAILED`、无主体 `SUBJECT_NOT_FOUND`。

## 渲染

worker 在 tile 渲染前解析所有 ALPHA 蒙版并附加整帧 alpha 表：

1. RAW 先降采样并转 sRGB；普通图直接使用解码结果。
2. 长边 >1024 时先 LANCZOS 缩小，再送入模型。
3. 6 类 confidence 按选择类别求和；空类别用 `1 - background`。
4. 3 层 LRU 缓存，键为源 SHA + 类别 + 羽化；同一照片改色不重复推理。
5. tile 用双线性采样整帧 alpha 表，`inverted` 最后取反；透明背景写入 PNG alpha，JPEG 按既有规则合成白底。

不改变局部调整、背景合成、导出格式与历史的既有顺序。

## 两种模式必须是不同工作流

- 专业工作室：`蒙版与图层 → 手动背景` 提供“AI 识别主体（人像 + 发丝）”，创建可选中的 ALPHA 层；蒙版面板显示类别语义与羽化，可反选、可继续升级为局部色彩/曝光层，可进入完整蒙版列表。
- 轻松创作：只保留一个“一键抠人像”结果入口和透明/纯色两种结果预设，不暴露类别、羽化、反选、层列表等专业参数；两者共用同一后端与渲染引擎，但入口与参数密度不同，不能互相复制布局。

> 现状：专业模式提供完整 ALPHA 层；轻松模式的「换背景」是一个“一键抠出人像”按钮加透明/白色/自定义三种结果，不出现蒙版列表、类别、羽化、反选或保留区域下拉。两者共用同一后端与渲染引擎，但入口与参数密度不同。

## 已知限制

- 模型面向自拍/单人主体；多人重叠、主体过小、强逆光、遮挡、低分辨率时边缘可能不准。
- 发丝质量必须用真实商片评审；单张 astronaut 自检图只能证明链路可用，不能证明商业交付质量。
- 背景只有透明与纯色，生成式背景合成未提供。
- 不含眼/唇等五官部件、身体部位（腰/腿等）或物体语义；皮肤只有 `face-skin / body-skin` 两类粗粒度像素类别，不能用于精准祛痘或局部柔肤定位。

## 验收

- worker：模型 SHA、六类置信度、主体/发丝区域、缓存、空白图失败、tile 采样一致性、真实 render 透明背景、大图降采样。
- backend：ALPHA 严格 schema、类别归一化、羽化上限、`alphaTable` 拒绝、能力契约、含 ALPHA 的导出排队门控。
- 前端：ALPHA 校验、`addSubject` 创建零曝光层、8 层上限、透明背景引用、ALPHA 不进入几何拖动；`setSubjectClasses` 去重、固定顺序、空数组清空、非 ALPHA 层无副作用。\n- 前端真实界面：专业模式类别 chips 立即写入草稿且可多选/清空；轻松模式不出现类别控件（`scripts/verify-subject-classes.mjs` 5/5）。
- 生产链路：真实 JAR + worker，导入人像 → 保存 ALPHA 版本 → 预览 PNG → 导出 PNG → 重启后再次预览；空白图必须 `SUBJECT_NOT_FOUND`。
