# R9 五官保护柔肤契约（已通过生产验收，2026-11-26）

目标：R8 YuNet五点创建带可见五官保护孔的柔肤选区，支持整体移动/缩放，保护孔独立调节、实时预览、单次撤销、保存/历史/导出。仅近似保护，不能宣称皮肤分割或完整M2/M3。原R1–R8配方保持原样且不自动升级。

## 配方和坐标

recipe schemaVersion=2、pipelineVersion=dual-v2、SQLite v3不变。新增SelectionMask变体，精确字段如下：

```json
{"kind":"PROTECTED_RADIAL","version":1,"x1":0.2,"y1":0.1,"x2":0.7,"y2":0.8,"feather":0.5,"inverted":false,"protection":1,"features":[{"id":"eye-1","x":0.3,"y":0.32,"rx":0.16,"ry":0.11,"angle":0,"enabled":true},{"id":"eye-2","x":0.7,"y":0.32,"rx":0.16,"ry":0.11,"angle":0,"enabled":true},{"id":"mouth","x":0.5,"y":0.74,"rx":0.2,"ry":0.1,"angle":0,"enabled":true}]}
```

外框坐标、feather、inverted与RADIAL相同（归一原图，宽高均至少.01）。version严格整数1。protection为有限数0..1。features严格3项，顺序与id严格eye-1,eye-2,mouth，每项精确字段id,x,y,rx,ry,angle,enabled。x/y为相对外框归一坐标0..1，rx/ry为相对外框的半轴.01..1，angle为此局部坐标中旋转角度−180..180，enabled为boolean。椭圆可越出外框，由外层蒙版裁切。拒绝未知字段、布尔数值、NaN/Infinity、坏版本/重复ID等。

支持所有现有局部层及background引用，含disabled层仍严格校验。总8层及画笔点预算保持。整体变换只改外框，features在框内坐标不变，因此移动/缩放随动；重画外框同理。旧RADIAL/LINEAR/BRUSH不添加字段。

## 数学（前端覆盖图与worker一致）

对原图像素中心归一坐标px,py，u=(px-x1)/(x2-x1), v=(py-y1)/(y2-y1)。外椭圆距离d=sqrt((2u-1)^2+(2v-1)^2)。base在feather=0时为d<=1，否则clip((1-d)/feather,0,1)。

每个enabled保护孔：a=angle*pi/180，dx=u-x，dy=v-y；qx=(cos(a)*dx+sin(a)*dy)/rx，qy=(-sin(a)*dx+cos(a)*dy)/ry，r=hypot(qx,qy)。hole=clip((1-r)/.35,0,1)，即r<=.65全保护、.65..1线性羽化。w=base*product(1-protection*hole)。inverted=true最后w=1-w。protection=0或所有孔disabled必须逐像素等价RADIAL。100%保护孔核心w=0，除其他层/全局编辑外不改变这些像素。

CPU按已有tile计算，不增加整图float数组。保留alpha与选区外RGB字节、ICC/EXIF、预览/精确导出一致语义。保护区不会额外占图层。

## 能力与兼容

新worker注册FACE_PROTECTION（无需新权重）。后端对任何包含PROTECTED_RADIAL的PREVIEW/EXPORT任务，在创建和claim均要求对应格式及FACE_PROTECTION能力，旧worker不得领取。无能力清楚报错，不降级丢保护。/system/capabilities增加FACE_PROTECTION，仅支持PREVIEW+EXPORT且拥有此能力的在线worker时READY。旧recipe任务保持兼容。IMPORT、ANALYZE不额外要求。基于实际Jobs接口实现并测取消/重试或批量路径不能绕过。

## 前端

两模式共用原FaceDetectionControls。新建人脸柔肤层默认PROTECTED_RADIAL；只有FACE_DETECT与FACE_PROTECTION可用时才能确认，检测本身仍不改draft。复用现有8层上限、一次update、原图坐标/异步隔离。YuNet点0/1为双眼，3/4为嘴角（并非左右画面顺序，按x排序仅用于可读命名）。按外框归一转换，再生成3个几何孔。超出外框明显异常/点退化须拒绝创建并提示手动画区，不能悄悄丢保护。可调保护强度、各孔启用、中心/半轴；孔需在主蒙版与缩略图可见。整体拖动/缩放、键盘、Esc取消复用旧交互。

生成算法允许按真实公开样图校准，但存入recipe的几何结构和渲染数学必须固定一致。测试覆盖倾斜、人脸边缘、窄小框、多人独立、非方图。用户看到清楚说明：五点近似保护，请检查眼眉/嘴唇区域。

## 验收

后端严格schema/规范化/持久化、能力领取与旧配方回归；worker独立数学oracle、hole核心与选区外像素不变、强度0与旧RADIAL完全相同、羽化连续/旋转/非方/边界/tile、透明/metadata/导出；前端变换/undo与两模式实际浏览器；生产Java+worker+Edge真实检测、创建、可见孔、调整、保存重载/历史/实际下载对比。只在.run或verification隔离夹具。全部原回归保留。R9包必须基于受检产物；完整M2/M3仍按真实质量门槛标记未完成。
