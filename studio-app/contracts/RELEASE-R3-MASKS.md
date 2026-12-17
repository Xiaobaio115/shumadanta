# R3 画笔蒙版、局部调色与手动背景合成契约

状态：2026-11-25 实现并通过67项完整生产检查，见 [R3交付验收](../verification/R3-DELIVERY.md)。A/B/C已依次完成模块，主Agent完成集成验收。本轮是独立发布增量，不替代完整M3或F01–F07验收。

## 范围与兼容

保留schemaVersion=2、pipelineVersion=dual-v2、SQLite v3。旧配方、LOCAL_EXPOSURE v1、RADIAL/LINEAR语义与像素结果保持。新算子独立kind/version；旧接口继续保存完整配方，无独立文件或外部素材，不增加DB迁移。保留草稿实时预览、撤销重做、历史分支、跨模式、版本冻结导出与原图哈希。

R3包含画笔/橡皮擦、笔径/硬度/不透明度、笔画撤回与整层删除/复制/排序、可见覆盖与整体移动；局部七项调色；以现有手动蒙版为前景的透明抠图/纯色背景。UI明确手动选区，不宣称AI识别、发丝分割、自动人像或生成式背景。

## 配方

旧LOCAL_EXPOSURE的字段完全不变，mask扩展为以下联合类型。新增层：

```json
{"id":"mask-uuid","kind":"LOCAL_COLOR","version":1,"enabled":true,"params":{"exposureEv":0,"temperatureOffset":0,"tint":0,"contrast":0,"highlights":0,"shadows":0,"saturation":0},"mask":{"kind":"BRUSH","version":1,"inverted":false,"strokes":[{"mode":"ADD","radius":0.05,"hardness":0.5,"opacity":1,"points":[[0.25,0.5],[0.6,0.5]]}]}}
```

层字段全部必需，未知字段拒绝；params必须含全部7项，曝光[-5,5]，其余[-1,1]，有限JSON数字，不接受bool。最多8层，id非空非全空白、<=100字符且唯一。禁用层仍校验。新局部调色也支持旧椭圆/渐变mask。

BRUSH字段必须且仅为kind/version/inverted/strokes。version严格整数1；inverted严格bool。strokes允许空数组，最多64条；每条必须且仅mode/radius/hardness/opacity/points。mode为ADD/ERASE；radius [0.002,0.5]（原图短边半径比例），hardness/opacity [0,1]。points为1–256个[x,y]二元数组，坐标[0,1]。每蒙版总点数<=2048，配方总画笔点数<=8192；前后端与worker一致。超限显式报错，UI主动提示并阻止超限笔画，不能静默截断。

坐标为EXIF归一后、裁剪/旋转/翻转前完整原图。每像素中心((x+.5)/W,(y+.5)/H)，实际距离使用像素坐标，radiusPx=radius*min(W,H)。单笔coverage按像素中心到折线的最短欧氏距离d计算：hardness=1时d<=radiusPx为1否则0；hardness<1时clip((1-d/radiusPx)/(1-hardness),0,1)。单点笔画为圆点，重复点不产生NaN。单笔自身相交不叠加，a=coverage*opacity。初始w=0，按笔画顺序ADD:w=w+(1-w)*a，ERASE:w=w*(1-a)；最后统一inverted则1-w。橡皮擦只减已有覆盖。算法需分块与有界区域，不能分配所有笔画×整张图矩阵。

## 局部调色与背景运算

全局调色→按数组顺序的局部层→背景→裁剪/旋转/翻转→现有输出。LOCAL_EXPOSURE旧算式不变。LOCAL_COLOR使用既有BASIC_COLOR七参数算法，输入当前局部累积的sRGB 8位表示；把调色目标与当前值转为线性sRGB，用mask权重插值。局部计算保持线性累积，层结束统一转sRGB 8位；禁用/全零参数直接跳过，完全无局部修改时精确无操作。旧全曝光配方不得因新增逻辑引入逐层8位舍入。

background为以下精确字段，未知字段拒绝：

```json
{"mode":"KEEP","foregroundMaskId":null,"backgroundBlobId":null}
{"mode":"TRANSPARENT","foregroundMaskId":"mask-uuid","backgroundBlobId":null}
{"mode":"SOLID","foregroundMaskId":"mask-uuid","backgroundBlobId":null,"color":"#336699"}
```

foregroundMaskId引用当前配方localAdjustments中存在的层id，使用该mask覆盖（包含反选）；enabled只控制该层调色，不控制背景引用。颜色必须#加6位十六进制，规范化大写。原alpha A0（RGB视为1），新alpha A=A0*w。TRANSPARENT输出RGBA，RGB为调色后的原RGB；PNG保留alpha，现有JPEG编码白底合成，导出界面提前说明。SOLID在线性sRGB以A合成前景与背景，输出不透明RGB。KEEP完全不改变旧行为。删除被背景引用的层时UI同一草稿操作恢复KEEP；后端与worker拒绝悬空引用。关闭背景保留所有蒙版。移动/编辑被引用蒙版同步改变真实背景预览。

## 界面与操作

沿用摄影画布为主体及双主题，无新增后台页面。画笔范围编辑显示完整原构图，橙色覆盖/圆形光标、明确“画笔添加/橡皮擦/移动”，参数位于右侧；松手一次进入草稿，拖动仅本地预览。取消指针/失焦/Esc/切图/版本变化不提交半笔，Space可平移。屏幕缩放不改变源坐标和笔径。单笔超限取消该笔并提示，可继续下一笔。移动夹紧全部点到[0,1]，保留笔径/硬度/透明度，笔刷边缘可被图像边界裁切；本轮不承诺画笔形状非均匀缩放。

新画笔初始曝光0、mask空；可先画后调。单笔撤回删除末笔，正常草稿撤销可恢复；重复/上下移/删除为可撤销操作。已有椭圆/渐变移动缩放保留。复制层生成新id且不切换现有背景引用。背景面板明确保留区域来源与当前手动模式、颜色选择、恢复原背景，透明结果显示棋盘格。两个模式共享参数、草稿、历史。

## 分工与验收

A只写backend/，严格验证/归一、跨接口保存预览导出、历史兼容与引用保护测试。B只写frontend/，完整交互/类型/草稿恢复校验及单元与模拟浏览器测试。C只写worker/，校验/分块蒙版和真实像素合成、导出/原图安全及资源测试。主Agent维护contracts/、scripts/、文档与整体构建/真实浏览器验收。不得覆盖其他Agent目录，不动用户data，不下载模型，不引入云服务。

退出条件：3端严格参数一致；旧R2回归通过；真实画笔添加/擦除/撤回/移动、局部调色、透明/纯色背景；真实PNG alpha与JPEG白底/像素结果、裁剪旋转、草稿历史重启、双模式与选择并发；输出字节/哈希核验；实际运行包与通过测试的文件一致；原数据不变。CPU性能独立记录小图及大图样本，不能把代理效果宣传为原尺寸精修质量。
