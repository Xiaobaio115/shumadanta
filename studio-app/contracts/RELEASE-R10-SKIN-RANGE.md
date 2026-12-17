# R10 肤色取样约束（实现契约）

状态：已通过155项完整生产验收，2026-11-26。新增手动取样的色度约束，非语义皮肤分割；不宣称完成自然美颜或M2/M3。schemaVersion=2、pipelineVersion=dual-v2、SQLite3、LOCAL_RETOUCH@1与8层上限不变。

## 数据
LOCAL_RETOUCH.params 仍必须有 amount/radius/detailProtection，可选 skinRange。缺省时不得补入字段、不得改旧配方输出。存在时必须为完整对象，禁止null/未知字段，禁用时仍严格验证：

```json
{"version":1,"enabled":true,"sampleX":0.5,"sampleY":0.5,"tolerance":0.08,"softness":0.5}
```

version为整数1；enabled布尔；sampleX/Y有限数0..1；tolerance有限数0.01..0.3；softness有限数0.05..1；拒绝字符串/布尔数字/非有限值。仅LOCAL_RETOUCH支持此字段。新旧格式必须均严格校验。记录和输出保留实际配置；旧层不自动开启。

## 数学与坐标
sampleX/Y是该柔肤层输入（EXIF摆正、上游全局/局部编辑后、构图前）图像归一化坐标。与画布编辑原构图坐标一致。取样点独立于外层蒙版，不随蒙版整体变换隐式移动。FAST按工作图近似，EXACT/导出使用完整图。

px=min(w-1,floor(sampleX*w))，py类同；取样方形半径 min(16,max(1,floor(.005*min(w,h)+.5)))，图片边界截断。RGB转0..1，Y=.299R+.587G+.114B，Cb=.564*(B-Y)，Cr=.713*(R-Y)。取样平均Cb/Cr按alpha/255加权，RGB视为alpha1。无任何非透明取样像素时，此层原样返回，禁止退回全区域柔肤。

每像素色度欧氏距离d。outer=tolerance，inner=tolerance*(1-softness)，u=clip((d-inner)/(outer-inner),0,1)，rangeWeight=1-u*u*(3-2*u)。该权重不依赖明度或固定肤色区间。与肤色接近的衣物/背景仍可能被选中，用户必须结合蒙版与五官保护。

现有柔肤输出t=maskWeight*amount*rangeWeight。导向滤波两遍加权alpha使用原alpha*rangeWeight，降低异色区域邻域污染。权重应从同一不可变层输入取样并计算，不能使用已处理tile；与旧2r halo一致。保持原alpha和原alpha=0的隐藏RGB。maskWeight=0或rangeWeight=0位置逐字节不变。skinRange缺失或enabled=false严格保留原R4/R9算法路径。amount0、layer disabled原有零值行为不变。PNG可检验逐像素，JPEG不承诺压缩后逐像素。

## 能力
新worker声明SKIN_RANGE。配方任何LOCAL_RETOUCH含skinRange字段（即使disabled/amount0）时，创建PREVIEW/EXPORT、claim、单项/批次重试、批量任务均要求同一在线worker拥有任务类型+格式decoder+SKIN_RANGE，若同时PROTECTED_RADIAL也须FACE_PROTECTION。旧worker不能领取，缺能力503 SKIN_RANGE_UNAVAILABLE，不能静默丢参数。INGEST/ANALYZE不额外要求；FACE_DETECT独立。tools接口公开该能力及真实状态。

## 界面
双模式共享局部柔肤面板。明确手动取样，在照片上显示可定位的取样点，支持选择点及坐标微调；容差/过渡实时写入草稿，撤销/重做/保存/切照片/版本和导出沿用统一配方。首次开启默认点为当前几何选区内偏左下(.3,.62)，画笔为图像中心；此位置是建议，须能手动修正。旧层不自动改写。关闭开关保留设置并恢复旧柔肤，删除该字段可兼容旧worker。

## 验收
严格校验及旧配方不变；能力门控全路径；无颜色/透明取样、边界、黑白/低色度、不同输入色度、色彩顺序、tiling、保护孔、PNG/FAST/EXACT/导出；独立色度公式验证；真实照片有限样本质量及原用户数据保持。不把合成图、同图拼接或像素不变自动等同自然人像质量。
