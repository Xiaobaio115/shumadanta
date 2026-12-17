# R5 手动液化塑形：共享实现契约

日期：2026-11-26。状态：实施中。R4兼容增量，recipe schemaVersion=2、pipelineVersion=dual-v2、数据库schema3不变；无需模型、GPU、云服务或新依赖。完整F03自动人脸/五官/多人识别仍未完成，本轮仅手动局部推移。

## 数据与严格校验

geometry 保持且仅允许 targets: []、manualControlPoints: []。manualControlPoints最多16项，每项完整且仅有以下字段：

~~~json
{"id":"warp-uuid","kind":"TRANSLATE","version":1,"enabled":true,"x":0.5,"y":0.5,"dx":0.05,"dy":0,"radius":0.2,"strength":0.5}
~~~

id非空、非空白、最长100个Unicode code point（Java codePointCount / JS Array.from(id).length / Python len）、集合内唯一；kind精确TRANSLATE，version严格整数1，enabled严格布尔；其余严格有限数字，拒绝布尔/字符串/null/未知字段/缺字段。x,y为EXIF定向后的完整原图归一化坐标[0,1]；dx,dy均以图片短边为单位，各[-0.15,0.15]；radius为短边比例[0.02,0.5]；strength[0,1]。hypot(dx,dy)<=min(radius/2,0.15)+1e-12。targets非空继续UNSUPPORTED_FEATURE。geometry省略使用默认；提供时要求两个字段。旧默认配方规范化/哈希及像素语义不变。

新增 capability MANUAL_RESHAPE READY（明确手动液化，不称AI瘦脸）；其余未实现能力不得顺带标READY。

## 像素算法（确定且可独立验证）

流水线：原有基础调色 → 局部调色/柔肤 → 背景处理 → 本轮手动几何 → 裁剪/旋转/翻转。这样原图蒙版和前景一起移动。控制点按数组顺序处理，每点读取该点不可变输入，不从正在写入的结果采样。

W,H，S=min(W,H)。像素坐标采用中心索引0..W-1、0..H-1；起点C=(x*(W-1), y*(H-1))；位移D=(dx*S*strength,dy*S*strength)；目标中心T=C+D；R=radius*S。对于输出像素P，u=distance(P,T)/R；若u>=1保留原字节，否则w=(1-u*u)^2，采样Q=clamp(P-D*w,图片边界)。RGB在标准sRGB转线性后双线性采样；RGBA先对线性RGB乘alpha，双线性采样premultiplied RGB与alpha，再除alpha；最终8bit alpha经rint后=0的受影响像素RGB置0。转sRGB、rint到8bit，alpha亦rint。权重为0的像素、禁用点、strength=0、dx=dy=0必须逐字节精确无操作（含完全透明隐藏RGB）。整数坐标等无采样改变点亦保留原字节，防止无意义量化。边界clamp，禁止wrap。

逐点、局部矩形+固定tile处理；仅对受影响区域分配浮点缓冲，避免24MP全图浮点位移网格。真实PREVIEW/EXPORT共用全分辨率处理后缩小；不可用CSS变换冒充真实处理。遵守现有ProcessGuard300秒产品时限，不修改产品内存/时限配置；本轮性能实测额外使用1GiB内存预算（产品现有默认2GiB），如失败如实记录。

## UI

新增共享 ReshapeControls 与可见画布控制点/箭头/范围圈（区别于蒙版橙色叠加即可，仍同一暖色系）。专业人像精修、轻松美颜均能进入「手动液化」。入口说明「拖动照片局部调整形状；不自动识别人脸」。可访问名称：按钮「开始手动液化」「完成液化，查看结果」；参数label「液化范围」「液化强度」，number控件加「数值」，百分比展示，默认范围20%、强度0%。画布编辑使用完整原构图/原始预览定位，明确标注，完成后看真实处理结果，不在变形图上误把坐标当原图。

进入工具不改变照片。使用当前范围/强度画一条推移箭头：pointerdown起点，move更新可见箭头但不逐帧请求服务，pointerup提交一次草稿历史和一次预览；Esc/pointercancel/换图/换模式/离开工具/裁剪/蒙版切换必须取消未完成手势。零强度时可留控制点并提示调强度；不得静默变成非零。拖动距离按契约钳制。点列表支持选中、启停、删除、清空；选中点的范围/强度修改立即预览、无应用按钮；缩小范围同时钳制已有位移，保证草稿始终合法。可重画选中点或单独移动其终点，至少能在画布识别起点/终点/范围和重新调整。进入液化与mask/crop互斥，Space平移、滚轮缩放、0适应保持可用。工具折叠不删除控制点或草稿。

共享草稿跨模式/刷新恢复、保存正式版本/恢复/冻结导出保持，旧蒙版/柔肤/调色/背景无回归。严禁将未知未来几何静默丢弃。UI不大改现有布局，不删除业务逻辑。

## 写入分工

A仅backend/**：Recipe严格校验、capability、契约/API说明、后端测试、verification/r5/HANDOFF.md。不要构建最终包/修改前端或worker。
B仅frontend/**：类型/严格草稿校验/共享store/控件与画布交互/单元与必要浏览器测试、verification/r5/HANDOFF.md。不要修改后端/worker/scripts。
C仅worker/**：独立geometry模块、严格校验/真实render、独立oracle与边界/无操作/图层顺序/分块测试、性能样本、verification/r5/HANDOFF.md。不要改主端scripts/前端/后端。
主端contracts/**、scripts/**、整体真实服务验收、文档/交付包/默认用户data保护。子agent直接在共享workspace内编辑，交接列出改动路径、命令、实际测试数及边界。任何契约问题先汇报，不私改三方语义。

## 退出门槛

各端严格一致校验、旧测试回归；主端真实JAR+worker+Edge（隔离data）导入→拖点→调强度/范围→跨模式/刷新→保存/导出→历史/重启；独立像素oracle覆盖RGB/RGBA、顺序、多点、裁剪翻转背景、无操作；实际CPU资源样本如实记录，原默认数据/原图不变。最终运行代码hash与验收对应，新R5包保留R4历史包。不能把手动液化交付等同完整F03或商业级人像质量达标。
