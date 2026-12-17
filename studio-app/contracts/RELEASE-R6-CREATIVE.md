# R6 · M2/M3 本机编辑扩展契约

状态：2026-11-26 已实现，完整生产验收117项通过；交付与限制见 [R6报告](../verification/R6-DELIVERY.md)。保持 schemaVersion=2 / pipelineVersion=dual-v2 / SQLite v3，原R1–R5配方与像素行为兼容，无新增数据库迁移。全部真实CPU功能，无网络调用、账号或新模型权重。

## 严格结构

所有数字必须为有限JSON number（禁止bool/string），未知字段、缺字段、越界、重复ID均拒绝；禁用/零强度同样完整校验。原8局部层/8192画笔点预算不变。新增localAdjustments kind复用id/kind/version=1/enabled/mask/params完整字段：

- LOCAL_TINT：params={color:'#RRGGBB',amount:0..1,preserveLuminance:boolean}。手动发色/唇色/妆容；共享三种蒙版，非自动定位。在线性sRGB中，以目标色替换色度，preserveLuminance=true时目标乘以原像素亮度/目标亮度（黑色目标为0），再clip、以amount×mask混合，alpha不变、透明隐藏RGB与选区外保持。
- LOCAL_BLUR：params={amount:0..1,radius:0.001..0.03}。半径round(radius×短边)，至少1至多64px，三次box平均近似柔焦；在线性RGB预乘alpha中滤波，再解除预乘、以amount×mask混合原RGB，原alpha保留。边缘repeat；每层不可变输入，局部分块带3r边界。
- LOCAL_HEAL：params={amount:0..1,sourceOffsetX:-1..1,sourceOffsetY:-1..1}。用户明确选择取样偏移的仿制修补，非内容生成/自动祛痘。对目标像素，从源图相对坐标(x+offsetX×width,y+offsetY×height)作双线性取样，图外clamp；预乘alpha线性RGB取样并解除；以amount×mask×源alpha混合，保留目标alpha/透明隐藏RGB；offset=0严格不变。与每层之前的结果取样，单层中输入不可变。

## 细节

detail.denoise与clarity由固定0扩展为[0,1]；detail可省略字段时用旧默认补齐；superResolution仍只能默认disabled/scale2/modelId:null，未知字段拒绝。denoise为局部3×3中值，clarity为线性RGB高频增强（radius按短边0.003、1..16px，上述alpha滤波，强度0..1）。保留alpha、完全透明隐藏RGB，零值精确不变。名称必须“基础降噪/清晰度”，不得称AI超分。

## 文字与内置贴纸

overlays从空数组扩展至最多16层，全部字段必需，唯一非空id<=100Unicode码点：

公共：{id,kind:'TEXT'|'STICKER',version:1,enabled:boolean,x:0..1,y:0..1,size:0.05..1,rotation:-180..180,opacity:0..1,color:'#RRGGBB'}。
TEXT额外{text:非空且非全空白字符串<=80Unicode码点，最多3行,font:'SYSTEM_SANS'}。
STICKER额外{shape:'STAR'|'HEART'|'CIRCLE'|'RING'}。

x/y为最终构图后的画布归一化中心；size为内容框宽度相对最终短边，文字自动适应width×0.4width框，贴纸正方形框。角度为屏幕顺时针；图外裁剪。按数组顺序source-over RGBA合成。没有外部字体/图像路径或URL输入；Windows使用现有Microsoft YaHei（缺字体报明确错误，不下载、不冒充已输出）。贴纸由本机矢量形状生成，不依赖第三方素材。预览/导出调用同一算子。尺寸与旋转/位置可由面板数值调整，支持删除/禁用/排序/撤销；完整图层自由变形另列范围，不声称PS全图层。

## 固定处理顺序

原调色 → 局部层（旧调色批累积规则不变，只有有覆盖且非零的新算子才切分）→ 背景 → 手动液化 → detail → 裁剪/旋转/翻转 → overlays → 预览缩小或实际导出。新功能空值/disabled不得改变旧图像或旧层量化边界。

## UI与助手

共用组件：专业编辑面板/轻松底部工具均可进入。局部工具显示手动选区位置，复用现有画笔/擦除/移动、原构图编辑与结果视图切换。参数立即写草稿与异步预览，不要求再点应用。修补要显示取样偏移和解释；妆发提供可编辑发色/唇色预设及强度。

本地规则助手：基于明确的确定性选项提供多步骤方案，例如自然提亮/温暖人像/清晰细节；显示具体数值、步骤状态与候选效果预览，用户确认后一次性写草稿，可一次撤销。记录photoId、草稿配方、revisionId；期间换图/改参/版本变化时禁止应用旧方案并提示重新生成。候选预览必须不覆盖当前草稿及预览身份；已有可靠preview API可复用。没有模型时明确“本地规则助手”，不冒充大模型/自由文本理解。

新增能力ID：LOCAL_TINT,LOCAL_BLUR,LOCAL_HEAL,DETAIL_ENHANCE,OVERLAYS；保留旧能力字段。RULE_ASSISTANT为前端确定性组合，不依赖后端新任务。

## 本轮验收

严格非法输入与Java/Python一致、无效请求不落历史；零强度/禁用/零位移不变、透明边缘/顺序/边界；真实PNG/JPEG预览导出、旧R1–R5回归、历史/刷新/跨模式/冻结导出、原用户数据保持。能力只在真实worker和生产链验证后宣布可交付。完整M2自然美颜与全部真人质量、M3自动识别/RAW实拍/AI超分仍保留未验收项。
