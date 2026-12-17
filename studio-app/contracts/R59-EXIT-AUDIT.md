# R59 · 阶段2–3有界退出审计

审计日期：2026-12-14（Asia/Shanghai）。聚焦第3组增强/RAW与第5组最终流程。本文是独立审计意见，不修改原方案、总清单或产品；不把历史记录中的每条“下一步”自动升级为退出条件。

后续状态：默认网页现已选择R59，见[交付记录](../verification/R59-DELIVERY.md)。下文R57状态为准备审计快照；阶段退出结论仍开放。

## 1. 结论与原始承诺

**阶段2、3尚不能退出；但不能再把已有的RAW、真实超分、批量、恢复、迁移和安全能力列成待开发。** 本范围真正剩余的工作是：①复现并有界修复增强画质问题；②形成最终构建的可追溯验收矩阵，仅补受影响链路；③取得真实用户与实体环境的有限验收。蒙版真实缺陷由主agent处理，本报告不另开实现任务。

| 依据 | 原承诺及本次边界 |
|---|---|
| [原始项目方案](../../AI摄影后期桌面软件项目方案.md)第12节，559–560行 | M2：一键建议、基础自然美颜、滤镜/模板、模糊、小区域修补、文字贴纸、规则助手；退出要求普通用户独立完成美化，资源/参数可编辑可撤销。M3：图库、RAW sRGB、人像/蒙版/选片/增强、预设同步和可靠批量；F01–F07有真实结果，20张异常/取消/恢复可验证。 |
| [验收与实施计划](../../outputs/project-plan/05-验收与实施计划.md)321–383行 | F06承诺降噪、清晰度、真实2×模型；A08要求高ISO人像与纹理、可关闭、无明显蜡感/光晕；A09要求模型、尺寸、耗时/峰值内存/假细节及适用上限。没有单独承诺通用重压缩JPEG修复。 |
| [质量收敛清单](NEXT-M2-M3-QUALITY-CLOSURE.md)780–792、808–823行 | 第3组明确先复现R34坏例，只改确认缺陷；第5组明确复用已有证据，只补空白及最终受影响流程，禁止混合构建凑通过。 |

A01–A18及U01–U12按实际阶段适用范围逐项归属；M2文字/规则助手涉及A20/A21的已有部分也保留原验收，不能因编号在18之后就删掉。M4拼图/参考追色/广色域/16-bit TIFF/镜头校正、M5生成式能力及D1安装器不加入本次退出条件。20个输入文件是可靠性工作量，不等于20张独立实拍；不要求格式×算子×故障的笛卡尔积或所有相机认证。

审计准备时默认构建为[R57 JAR](../releases/r57-web/e34d299c3c6911e7/studio-backend-0.1.0.jar)，SHA256：

`e34d299c3c6911e71363cdcdc743001812cfafa84c7f8d7d910b072f6c9fe9cb`

[R57证据](../verification/R57-EVIDENCE.json)中的8组同JAR流程与[R58验证](../verification/R58-VALIDATION.md)的5组手修流程各自有效；R58是验证轮次，未发布新产品。两者都不是全阶段通过证明。R58明确qualityAccepted=false、independentHumanReceipts=0。

## 2. 第3组：已经有的能力，不重复造

| 已有能力 | 具体实现/证据 | 审计结论 |
|---|---|---|
| 基础降噪/清晰度、彩色降噪、双模式即时草稿 | [creative.py](../worker/studio_worker/creative.py)的apply_detail；[chroma_denoise.py](../worker/studio_worker/chroma_denoise.py)；[DetailControls.vue](../frontend/src/components/DetailControls.vue)；[彩色降噪契约](R43-COLOR-DENOISE.md) | 不是缺按钮或缺处理链。亮度平滑和色噪处理分开评判，不能让色噪算法承担亮度修复指标。 |
| 真正FSRCNN 2×、模型固定、预算拒绝 | [super_resolution.py](../worker/studio_worker/super_resolution.py)、[SuperResolutionControls.vue](../frontend/src/components/SuperResolutionControls.vue)、[R28超分契约](RELEASE-R28-SUPER-RESOLUTION.md) | 已有CPU模型、alpha和资源错误处理，不重做“AI超分接入”。默认输出上限2500万像素，未裁剪2×输入相应最多625万像素；超限拒绝是正确边界，不要求24MP原图全幅2×。 |
| 真实高ISO RAW、方向及完整解码 | [RAW质量与兼容性](R43-RAW-COMPATIBILITY-QUALITY.md)；[Canon基础处理5组](../.run/r43-canon-basic-web-fc10127d-0f44-4cd1-b209-947d0657a316/report.json)；[Canon高低ISO配对6组](../.run/r43-canon-iso-pair-web-b6f38129-4ee6-4e8c-90be-0de925c8f4fc/report.json) | 已有Nikon D90 ISO1600、Canon M5 ISO12800、Canon 5DII ISO6400等。不得照搬R34“没有高ISO RAW/配对”的旧缺口。配对为不同曝光，不是无噪声真值；自然人像画质仍需对应判断。 |
| RAW无缩略图与A/B导出资源冻结 | [无缩略图报告](../.run/r43-raw-no-thumbnail-26d22a09-0f53-4628-8d65-05714fddf081/report.json)；[RAW配方冻结](R43-RAW-RECIPE-FREEZE.md) | Panasonic无缩略图是派生副本，不增加相机来源数。Nikon/Canon各6组HTTP、共20份导出已覆盖裁剪/蒙版/LUT/背景、排队A后改B和外部资源、PNG alpha/JPEG白底及重启。 |
| 保存复用RAW预览 | [预览性能](R43-PREVIEW-PERFORMANCE.md)；[夜景RAW报告](../.run/r43-night-raw-f762764c-34a5-45c8-ac92-f55e128963cf/report.json) | 首预览24.486秒、保存193毫秒的已有实测不能写成“保存仍全量重算”。旧优化6.359→7.250秒已淘汰；没有证据支持新增强制延迟SLO。 |

模型文件[FSRCNN_x2.pb](../worker/models/FSRCNN_x2.pb)既有契约SHA256为
`366b33f0084c7b3f2bf6724f0a2c77bca94fcec9d7b6d72389d330073b380d5c`。

## 3. 第3组：确实存在的失败及最短修复路径

### P1-G3a：亮度降噪保纹理、清晰度噪声/光晕

**失败证据**：[R34视觉记录](../verification/r34-detail/visual-review.json)与[数值记录](../verification/r34-detail/quality.json)：D90 ISO250枝条被平滑、天空颗粒被清晰度增强；singer ISO3200 JPEG毛发/皮肤变软；hat JPEG织物变软、亮边明显。singer经过既往JPEG/Photoshop处理，不可冒充未处理RAW。

较新的[RAW质量记录](R43-RAW-COMPATIBILITY-QUALITY.md)仍报告羽毛细纹变软、粗色噪残留、清晰度增强颗粒，质量未接受；所以这不是仅凭“缺少报告”推测的工作。

**代码落点**：[creative.py](../worker/studio_worker/creative.py)的apply_detail（约264行），必要时联动[rendering.py](../worker/studio_worker/rendering.py)的算子调用；色噪单独在[chroma_denoise.py](../worker/studio_worker/chroma_denoise.py)。前端控件已存在。

**最短路径**：先固定R34三张源图、现有高ISO RAW及既有配对的少量纹理/平滑区ROI，使用当前完整处理链重现0、denoise=.35、clarity=.30。必须整图处理后取ROI，不能先裁图改变滤波半径。只对仍复现的保纹理/光晕缺陷选择一个有限算法改动；不先启动新相机搜集或大模型替换。

**验收与停止条件**：同源同步100%比较，分别记录细纹、蜡感、噪声和亮边；0/关闭应与中性结果像素一致，保存及重启同配方PNG一致，记录实际耗时/峰值RSS/effective quality。若改变旧配方语义，先保证旧配方可复现，再显式版本化新算法。冻结一轮输入/参数/ROI；未通过就报告具体失败，不通过追加样本或改阈值稀释结论。提示“不推荐此场景”可以诚实限定能力，不能单凭文案关闭A08。

### P1-G3b：超分假细节的当前构建复现与条件修复

**失败证据**：同一[R34视觉记录](../verification/r34-detail/visual-review.json)报告FSRCNN在singer噪声区产生卷曲/颗粒结构，hat没有真实细节恢复证据。当时超分是6处原生上下文裁块，不是相机整图性能或当前版本全部失败证明。

**最短路径**：沿用[super_resolution.py](../worker/studio_worker/super_resolution.py)，先对现有1024人像裁块做2048输出，并选一张预算内真实整图，与原图/Bicubic在固定ROI比较；再用现有超预算输入验证拒绝后关闭/裁剪能恢复。当前候选仍有明显假细节时，才修改噪声输入策略或模型处理，不把“换模型”预设为任务。

**验收与停止条件**：真实模型哈希/许可、真正2×尺寸、alpha/ICC、固定ROI假细节、耗时/峰值RSS和资源恢复。已有未变路径可继承R28收据；本次只补当前质量归因和受影响集成。不得扩大预算来制造成功，不以更锐或平均PSNR提升替代质量判断；没有改善则A09对应质量子项保持开放。

### P2：重压缩JPEG候选只作诊断，不升格为新产品门槛

[冻结质量基线](R43-DETAIL-QUALITY-BASELINE.md)中Panasonic受控双次压缩的base35 RMSE仅从4.151743到4.017369（3.24%），没有达到该实验冻结的10%；人工亮度噪声11.897156→8.369087则通过。不能由此推导全部降噪失败，也不能放宽该实验阈值。

[四组候选结果](R43-JPEG-REPAIR-RESULTS.md)为0/4通过全部门槛，细线/低对比纹理受损，未进产品；[NLM后续实验](../.run/r43-jpeg-nlm-881624b8-bc31-4347-820a-14c39986d0be/report.json)平均改善12.56%仍有cropGatesPassed=false，r1c2由3.203926恶化至3.350184，productionIntegrated=false。NLM是开发裁块实验，不能当整图交付。

[scripts/jpeg_repair_candidates.py](../scripts/jpeg_repair_candidates.py)、[verify-r43-jpeg-nlm.py](../scripts/verify-r43-jpeg-nlm.py)保留诊断价值。**原F06/A08/A09没有独立通用JPEG修复承诺；不要求继续穷举候选。** 只有候选确实用于上述增强缺陷时，才沿用其冻结负向检查。现有压缩样片的纹理/光晕问题仍属于增强质量观察，不能删除失败记录。

## 4. 第5组：现有闭环及真正补差

| 总清单中容易被误读为缺失的条目 | 已有具体证据 | 还需做什么 |
|---|---|---|
| 20图/19+1失败、仅重试失败项 | [R35 workflow](../verification/r35-workflow/results.json)9/9 | 复用可靠性证据；3个原始来源生成20文件不证明实拍多样性，但不使故障验证失效。 |
| Worker、导出、ZIP、存储与资源恢复 | [Worker恢复](R43-WORKER-RECOVERY.md)、[导出恢复](R43-EXPORT-RECOVERY.md)、[ZIP/存储恢复](R43-ZIP-STORAGE-RECOVERY.md)、[资源完整性](R43-ARTIFACT-INTEGRITY.md) | 已有提交窗口中断、取消竞态、迟到attempt、计算中断和存储注入；仅在修改相应路径时补验。I/O注入不能改称真实磁盘满。 |
| RAW故障与预览乱序 | [RAW cancel/loss 3组](../.run/r43-raw-cancel-loss-3665a65b-f2a5-4050-83b1-1c0ec38e263a/report.json)、[RAW late cancel 2组](../.run/r43-raw-late-cancel-4070b3c6-4605-4409-a7ce-b9cc92dad18f/report.json)、[预览乱序20组](../.run/r43-filter-preview-order-4c1018aa-8b8f-4761-84b0-6574640202a5/report.json) | 旧句“RAW/JPEG故障及乱序组合未覆盖”不能整体沿用为待实现；先匹配具体check，再决定是否有独有空白。 |
| A14/A17安全和迁移 | [R43交付记录](../verification/R43-DELIVERY.md)约410行：迁移8、安全58、真实HTTP2 | 已有真v1→v4、SQL/外键回滚及3处中断，不重做迁移设施；物理断电不新增为原验收。 |
| 图库与A18按图重算/冻结资源 | [图库与色彩](RELEASE-R43-LIBRARY-COLOR.md)、[批量美颜](R43-BATCH-BEAUTY.md)、[批量调色](R43-BATCH-COLOR.md) | 已有相册/标签/旗标/色标。20图人物草稿18/2待复核、48个独立图层；调色资源冻结及失败项重试已有证据，不重建图库/预设框架。 |
| A16颜色与预览一致性 | [冻结v2容差](R43-A16-COLOR-TOLERANCES-v2.json)、[颜色20/20与oracle报告](../.run/r43-color-6bc1f162-d16c-4bb4-8520-35b0f288e0b8/report.json) | 复用阈值和独立参考；FAST按近似契约、RAW记实际回退。不是从零写颜色测试，更不能重定阈值来过关。 |
| A15键盘/显示/选择 | [键盘可访问性](R43-KEYBOARD-ACCESSIBILITY.md)、[显示与选择](R43-DISPLAY-AND-SELECTION.md)、[R57同构建证据](../verification/R57-EVIDENCE.json) | 既有17组可访问性及6组导出检查、R57五档尺寸有用；截图/CDP模拟不等于真实读屏、系统缩放或U01–U12全部通过。 |

图库/批量实现入口：[LibraryPanel.vue](../frontend/src/components/LibraryPanel.vue)、[batch-beauty.ts](../frontend/src/stores/batch-beauty.ts)、[batch-color.ts](../frontend/src/stores/batch-color.ts)。没有证据支持新增通用任意字体/背景资产预设流水线作为A18前置条件。

### P1-G5：最终构建矩阵及有限受影响流程

这是**验收证据工程任务**，本审计没有在第5组确认新的产品代码缺陷。不能因为某一总表未更新，就判实现不存在。

1. 对原A/U要求建立一次有限矩阵：编号→适用范围→现成报告具体check→源代码/Worker/模型/运行时/配方及输出身份→通过/失败/未测/可继承。不能只填写历史总测试数。JAR相同也不保证外置Worker/模型相同。
2. 先核对依赖和输入摘要，未变的迁移、安全、RAW解码、任务核心等使用对应继承收据；依赖无法核实时才标证据不足并补对应最小检查，不默认重跑全部历史。
3. 待主agent蒙版修复及增强改动收束，按实际变化选择有限链：增强RAW的双模式草稿→保存→重启PNG；超分若改则预算内正例/超限恢复；共用UI则当前选择/草稿/导出及迟到响应隔离。蒙版链直接引用主agent同构建结果。20图故障、迁移和颜色只在相关依赖改变或矩阵有具体空白时补验。
4. A15将五档既定尺寸和U01–U12逐项归属；已有同构建check直接引用，新增检查仅覆盖尚无操作证据的适用项。不得将五张截图写成全部U项通过。

**交付与停止条件**：每条原要求都有明确状态和出处，未测与失败保持可见；新增收据绑定最终实际运行组件；受影响链通过即停止本轮自动化扩张。没有具体失败或独有未覆盖路径，不追加“其他算子×其他格式×其他故障”。本报告不声称已经生成或运行该最终矩阵。

## 5. 必须真人或实体环境确认的项目

| 项目 | 最小真实确认 | 自动化能做的准备及边界 |
|---|---|---|
| M2普通用户独立完成 | 一位未参与实现的普通用户，在轻松模式独立完成既定美化任务、修改参数、撤销、保存/导出；记录是否需要旁人指导及阻断点 | 复用[首用任务包](../.run/r43-creative-first-use-kit-01/report.json)准备输入和记录；代理自演不满足“普通用户独立完成”。若失败修具体阻断点，不扩为无限用户研究。 |
| A08/A09最终自然画质 | 真实评审者检查冻结的增强对照：100%纹理、皮肤蜡感、光晕、超分假细节，逐项接受/拒绝 | 可自动生成同源同尺度对照和指标。现有高ISO RAW可复用，不必重新拍所有机型；如目标高ISO自然人像仍缺适用输入，只补该缺口的授权样本。 |
| A15真实读屏/系统显示 | 在实际支持的Windows环境，用真实读屏器走关键控件/错误/焦点路径；检查系统字号与缩放、浏览器缩放；跨屏只在有相应实体环境时确认 | DOM/ARIA/键盘检查继续复用。CDP DPR、forced-colors或窗口尺寸模拟不得冒充系统实测；实体跨屏未测就如实标记，不新购所有设备做认证。 |
| 其他组独立判断 | 自然人像/多人遮挡、蒙版边缘、逐眼开闭/遮挡标签由相应负责方提供真实评审 | 本报告不展开第1/2/4组开发；已有代理视觉记录可定位问题，不能替代独立用户回执。 |

A16的sRGB数值一致性可以在现有CPU环境自动验证，不因缺专业校色仪而新增校色硬件门槛。物理断电、全品牌相机、所有屏幕/输入设备认证不是本次原始退出要求。

## 6. 蒙版交接及退出判定

**P0外部阻断，归主agent**：[R58像素报告](../.run/r58-hair-repair-ui-4515fcf4-4d22-4b1f-8db5-735add542b2f/pixel-report.json)与[视觉记录](../.run/r58-hair-repair-ui-4515fcf4-4d22-4b1f-8db5-735add542b2f/visual-review.json)：4024×6024原图，alpha改变181,224像素，RGB/笔刷范围外/头部范围外/肩部均未改变；但耳后背景alpha P95约240，固定门槛≤26，发冠仍有折线硬边/细发缺失。5/5执行链通过不关闭F05/A07。主agent可直接沿用固定探针和保护范围，报告不要求重造蒙版工具或另起模型项目。

第1组自然人像/多人遮挡和第4组选片独立标签仍需对应负责人结论，本次聚焦审计不能代替它们的退出签收。即便第3/5组补齐，也不能单独宣布整个M2–M3完成。

**执行优先级**：主agent的P0蒙版阻断并行处理；本范围P1-G3a增强保纹理优先，P1-G3b先复现再决定是否修代码；P1-G5先整理继承关系，最终受影响验证在产品改动结束后一次完成。真人验收准备可并行。P2重压缩候选/无明确SLO的性能探索不阻塞本轮有界任务收束，但不得伪报现有质量失败已解决。

## 7. 本次审计的验证边界

只读核对原方案、质量清单、R57/R58及上文引用的现有源文件/收据。实际核验25/25文件SHA256：R58索引13项、R57 changedInputs 9项、R57同JAR流程/后端/Worker收据3项；另核验默认JAR哈希一致。文件哈希一致证明证据身份，不等于重新运行其检查或全阶段验收。

本轮仅新建本文件；没有修改产品、主README、总清单，没有运行新产品测试/服务、启动桌面/可见浏览器，没有使用goal或子agent；.run只按已知报告路径读取，未递归搜索。本文的视觉失败结论来自明确引用的既有视觉记录，本次未冒充新增人工看图或真实用户收据。
