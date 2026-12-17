# R15：粗套索贴合物体边缘契约

## 范围与模式

专业工作室「蒙版与图层 → 智能套索选区 → 贴合物体边缘」使用本机 CPU OpenCV GrabCut，从用户粗圈内提取明显颜色/边缘反差的连通区域。结果替换当前 POLYGON 的顶点，直接写入草稿，只占一步撤销记录；仍可拖顶点、整体移动、反选、羽化、局部调色、保存历史与导出。

轻松创作沿用圈选和「提亮主体 / 压暗背景 / 更有色彩」三个结果预设，不展示 GrabCut 专业控件。两个模式共享照片、配方与历史。

这不是 SAM 或按名称识别物体，不保证复杂背景、遮挡、低反差、半透明物体或多物体的选区质量。输出为单一外轮廓，不表示洞或多个分离区域；不新增语义蒙版类别。不上传照片，不要求 GPU。

## API 与计算

- POST `/api/v1/photos/{photoId}/object-selections`：`{version:"grabcut-object-v1",points:[[x,y],...]}`。
- GET `/api/v1/photos/{photoId}/object-selections/{jobId}`：读取 `jobId/photoId/state/progress/errorCode/selection`。
- 输入 3–256 个归一化顶点，坐标有限且在 0..1，围成面积至少 0.0001。
- 内部复用 ANALYZE，持久化请求为 `analysisVersion + points`；同照片同请求的活动任务去重，终态允许重试。
- 分析长边最多1280px，不放大，5次GrabCut迭代。原图长边>1280时，粗圈包围盒加四周至少16px、或最长边25%的背景上下文；裁切后面积≤全图25%时局部分析，否则保持整图路径。小图保持原路径。轮廓映回EXIF归一后全图坐标，`areaRatio`与小噪点门槛仍按全图面积计算；退化区域返回`OBJECT_NOT_FOUND`。结果字段仍为 `version/sourceSha256/width/height/points/areaRatio/iterations/inputPointCount`，见[R43局部选区补充](R43-LOCAL-OBJECT-SELECTION.md)。
- 分析任务只返回轮廓，不创建编辑版本或覆盖原图。继续使用 POLYGON v1、recipe schemaVersion 2、pipelineVersion dual-v2、SQLite v3。
- `OBJECT_REFINE` 能力必须 READY；Worker 启动时实际调用一次 GrabCut 进行探测并缓存结果，不能仅凭 import 成功声明可用。
- 没有足够边缘时返回 `OBJECT_NOT_FOUND`；界面解释原因并保留原粗圈，不能制造成功结果。

## 异步一致性

- 请求捕获照片、原图 SHA256、尺寸、编辑文档、图层 ID、原顶点及请求代次。
- 结果仅在照片、模式、选中图层、编辑基线和原顶点仍匹配时应用。
- 换照片、换模式、换图层、删除图层、重画/移动选区后，放弃旧结果并尽力取消后台任务；迟到结果不能写入新上下文。
- 取消旧任务的迟到响应不能覆盖新任务状态。90 秒超时或连续三次轮询错误后解除忙碌状态，可再次尝试。
- 返回轮廓校验版本、照片、来源 SHA、尺寸、顶点数与坐标；无效结果不写入草稿。
- 不在用户尚未完成圈选时启动贴合；卸载 store 时清理轮询和超时计时器。

## 验证入口

- `npm run verify:object-selection`：真实生产 JAR + Worker + 无头浏览器，在独立数据目录验收能力、去重、圆形贴合、空白失败、直接草稿、可见轮廓、撤销重做、拖动、预览、版本保存、PNG 像素效果及模式差异。
- `npm run verify:r15`：已有 R1–R11 生产回归 + R12 套索 + R13 美颜 + R15 专项。
- 单元/集成测试覆盖前端竞态、API 格式、Worker 能力探测、后台请求/结果校验与任务去重。
- 合成圆形和已有样片验证链路可用，不替代真实摄影样本质量评审；阶段 2/3 的其他质量与功能缺口仍独立保留。
