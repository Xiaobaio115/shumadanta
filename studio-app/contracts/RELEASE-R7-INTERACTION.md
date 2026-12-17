# R7 · 画布直接操作与快速草稿预览

状态：2026-11-26 已通过132项完整生产检查并打包交付；默认服务恢复、原项目和原图保持。证据见 [R7交付验收](../verification/R7-DELIVERY.md)。M2/M3持续推进，不代表完整阶段全部完成。

## 范围与兼容

配方schemaVersion=2、pipelineVersion=dual-v2、SQLite v3保持。R6文字/贴纸字段不变；新增的是画布操作和预览请求质量，不写入配方、不改变导出。无新模型与依赖。

## 预览协议

POST /photos/{id}/draft-previews 与 /previews 新增可选 previewQuality，严格字符串 EXACT 或 FAST，省略默认 EXACT；null、其他类型、未知值拒绝。返回票据包含previewQuality，请求任务也记录，renderKey区分质量。EXACT省略/显式同键，保持旧EXACT渲染键规则。导出请求不允许previewQuality（顶层、options及items均拒绝），导出原流程不变。保存与撤销只保存配方。

Photo详情/列表的previewQuality与previewArtifactId配对，表示该缓存产物的请求质量；无产物为null，旧任务/导入代理为EXACT。正式FAST缓存恢复时保持FAST标签并另请求EXACT。RAW的FAST票据仍表示请求质量，其实际精确计算由worker metrics与界面说明表达，不改写票据或renderKey。

FAST为近似草稿：JPEG/PNG完成方向与色彩归一化后，先限制工作图长边至maxEdge，再执行完整编辑顺序和最终尺寸限制。最大maxEdge仍1600；裁剪后可更小。只有工作尺寸确实变小时才与EXACT不同。归一化坐标保持，像素半径/细节强度可能与精确结果有差异，UI明确提示。RAW暂回退到EXACT工作分辨率，不降低RAW色彩精度。metrics记录requestedPreviewQuality、effectivePreviewQuality、workingWidth、workingHeight与sourceWidth/sourceHeight；RAW回退为EXACT。

EXACT保持原路径：原尺寸处理再缩小。INGEST、EXPORT、ANALYZE路径不变。fast与exact不能复用错误票据或显示成另一种质量；过期请求按renderKey/generation隔离。

前端当前草稿默认FAST，提供快速/精确切换，切换不改变草稿内容/脏状态/历史。当前显示图像的质量和等待中的目标质量分开标识。助手候选保留EXACT默认；不影响确认及失效保护。原始/正式版本预览保持EXACT，以已有缓存展示时不虚称原图100%细节。

## 画布文字贴纸

专业/轻松共享同一组件。面板提供“画布调整”，画布结果视图显示所选图层控制框，拖中心移动、拖角等比缩放、拖旋转柄旋转，面板数值同步。x/y以最终裁剪旋转后的图像归一化，size相对最终短边，角度屏幕顺时针。文字内容框比例宽:高=1:0.4，贴纸1:1，与R6算子一致。选区显示内容框，不冒充精确字形轮廓。

拖动期间只更新交互预示框，松手提交一次配方变更与预览、一次撤销；Esc/pointercancel/换图/模式失效取消，不能把旧照片操作写入新照片。Space/中键平移不修改图层；禁用层、不可编辑状态、对比/裁剪/蒙版/液化下不争抢事件。控制点与内容框不进入实际导出。位置/大小/旋转边界严格满足R6契约，缩放平移和窗口尺寸变化后坐标仍正确。空白点击可退出；键盘微调/删除需避免输入框焦点误触。

## 验收

Java严格协议/队列/键隔离；前端交互几何/撤销/过期状态；PythonFAST缩小/EXACT兼容/透明度/RAW回退/导出保持；真实浏览器拖拽、精确切换、历史保存、跨模式、刷新和冻结导出；有限24MP性能对比；原数据保持、运行包内容与验收文件一致。失败证据独立保存，旧R1–R6证据与包保留。
