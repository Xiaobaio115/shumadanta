# R4 局部柔肤与细节保护契约

状态：2026-11-26 已完成本增量，81项真实生产检查通过，交付证据见 [R4报告](../verification/R4-DELIVERY.md)。R4是R3之后的独立增量；不代表完整人像精修、语义皮肤识别或M3完成。

## 范围与分工

使用已有手动画笔/橡皮擦/椭圆/渐变选择范围，提供局部柔肤、强度、作用半径及细节保护。两个模式共用草稿、蒙版、历史、任务、背景与冻结导出。无模型、无新增依赖、无云服务。专业入口「人像精修」、轻松入口「美颜」必须接通真实处理并说明手动选区。不包含自动皮肤识别、祛痘、五官/身体变形、妆发或超分。

A仅修改backend代码/API/测试及backend/verification/r4；B仅修改frontend及frontend/verification/r4；C仅修改worker及worker/verification/r4。主端负责本契约、整合验收脚本、文档、打包。

## 配方与兼容

数据库仍v3，配方schemaVersion=2、pipelineVersion=dual-v2。新增版本化局部层，旧配方默认值不变：

```json
{"id":"retouch-uuid","kind":"LOCAL_RETOUCH","version":1,"enabled":true,"params":{"amount":0.35,"radius":0.006,"detailProtection":0.65},"mask":{"kind":"BRUSH","version":1,"inverted":false,"strokes":[]}}
```

层字段必须恰为id/kind/version/enabled/params/mask；params必须恰为amount/radius/detailProtection。amount与detailProtection是[0,1]有限JSON数，radius是[0.001,0.03]有限JSON数；布尔值、null、字符串、未知/缺失字段均拒绝。版本为整数1。禁用和零强度仍完整校验与计数。沿用R3最多8层、64笔/蒙版、256点/笔、2048点/蒙版、8192点/配方、唯一非空id等全部约束。所有三种手动mask均可用。背景引用LOCAL_RETOUCH层的mask与其他层相同；启停只控制柔肤，删除引用层同步恢复KEEP，撤销恢复两者。

## 图像语义（LOCAL_RETOUCH@1固定）

处理顺序：全局颜色→有序局部层→背景→构图→编码。相邻LOCAL_EXPOSURE/LOCAL_COLOR使用R3原有累积算法，字节兼容。每个有效LOCAL_RETOUCH是8bit输入/输出的处理边界；禁用、amount=0或覆盖全零的层严格跳过，不增加舍入边界。新层间的相邻旧层可按连续段调用原有算法。

柔肤使用逐RGB通道、alpha加权的自引导滤波，在线性sRGB中计算。参考He/Sun/Tang Guided Image Filtering (ECCV2010)，透明度加权、强度/半径映射和分块为本项目定义；不复制第三方实现。线性化/编码使用现有sRGB函数。

- W,H为方向归一后、构图前的完整分辨率，r=min(64,max(1,floor(radius*min(W,H)+0.5)))。UI作用半径显示短边百分比；上限64px如实说明。
- I为线性RGB[0,1]，A为原alpha[0,1]；RGB图A=1。方形窗口半径r，在真实图片边缘截断，不填充、不环绕。
- 对每个通道：mu=sum(A*I)/sum(A)，var=max(0,sum(A*I*I)/sum(A)-mu*mu)。epsilon=(0.005+0.095*(1-detailProtection))^2；a=var/(var+epsilon)，b=mu*(1-a)。sum(A)=0的窗口令mu,var,a,b为0。
- q=clip(sum(A*a)/sum(A)*I + sum(A*b)/sum(A),0,1)，第二次窗口仍为半径r，sum(A)=0时q=I。两次窗口总依赖半径2r。
- t=maskWeight*amount；outLinear=I*(1-t)+q*t。转sRGB后rint到8bit。alpha逐字节保持；A=0或t=0的RGB逐字节保持，不让完全透明隐藏RGB污染邻居。
- 每层读取不可变输入到独立结果；分块须使用2r真实邻域halo，避免块边界/顺序依赖，内存有界。单通道/双精度累加可用于控制误差。
- PREVIEW仍在完整分辨率处理后缩小，EXPORT相同配方渲染；无分辨率相关的另一套近似算法。

参考原论文：`https://people.csail.mit.edu/kaiming/publications/eccv10guidedfilter.pdf`。

## UI/交互约定

专业「人像精修」、轻松「美颜」展示「局部柔肤」，明确「手动涂抹皮肤区域，避开眼睛、眉毛和嘴唇；不自动识别皮肤」。添加按钮可访问名「添加柔肤画笔」；也可添加柔肤椭圆。默认参数如上。添加后进入可见橙色选区，沿用现有绘制/擦除/移动、完成范围查看结果。对应层可在蒙版列表中看见、复制、排序、启停、删除；名字明确「柔肤」。

参数输入直接更新共享草稿与真实预览，不新增应用按钮。参数label使用「柔肤强度」「柔肤半径」「细节保护」，number控件label加「数值」，UI统一百分比(35、0.6、65)，内部分别除100。半径0.1–3%，步长0.1。强度/细节0–100。切模式/刷新保留；草稿撤销/重做、正式保存/恢复、导出冻结保持。收起轻松参数面板仍可继续绘制选区。

在普通局部调色控制中不能把柔肤层当作曝光/色彩层读取或静默转换。工具切换/选区选中/离开面板的生命周期需保证画布状态明确。未接入的祛痘、塑形、自动识别等保留真实能力说明。

## 验证与交付门槛

A：严格验证、预览/版本/重启/冻结导出/历史，非法输入不增加历史、不入任务。B：共享状态、控件实时draft、模式切换、层复制排序删除与背景引用、canvas真实pointer、面板收起恢复、旧功能回归。C：独立float64小图oracle、透明边界、零强度/禁用/零mask精确无操作、边缘保护、分块接缝、三种mask/反选/构图/层顺序、旧R3像素兼容、真实PNG/JPEG、既有worker套件。

主端：最终JAR+真实worker+Edge孤立data端到端，导入→画选区→调参数→跨模式/刷新→保存→导出→重启；独立像素检查、原用户数据哈希、旧完整流程回归、24MP有限CPU样本测量、最终运行文件哈希和运行包。合成图测试不能当作真人美颜质量验收；已有真实样本可辅助视觉检查，记录局限。
