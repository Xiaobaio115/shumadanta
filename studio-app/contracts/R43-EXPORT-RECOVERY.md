# R43 导出恢复与计算中断验收

日期：2026-12-03。**PNG 导出恢复7/7组、计算中断3/3组通过。** 当前网页仍为 `9f43f08b384a33db…`；阶段2、3开放，阶段4未开始。

## 已通过的场景

| 编号 | 操作与实际结果 |
| --- | --- |
| E01 | 真实网页导入并排队PNG导出；未完成无产物，ZIP返回409 BATCH_NOT_READY。 |
| E02 | 在提交窗口取消；迟到完成返回409 CANCEL_REQUESTED，无发布产物，PNG入口隐藏、ZIP禁用。 |
| E03 | 图片已暂存但尚未提交时停止Worker；等待真实30秒租约过期后恢复，仅发布一份，恢复像素与暂存对照一致。 |
| E04 | 旧attempt再次提交返回409 STALE_ATTEMPT，不能覆盖恢复产物和正式版本。 |
| E05 | 服务端已接收完成但回执被中断；相同body重试两次均200，只发布一份结果。 |
| E06 | ZIP实际传输中断：本次接收15973 / 461233字节；临时ZIP清理，重下载字节完全一致。核对CRC、manifest、成员唯一性、图片尺寸、SHA及大小。 |
| E07 | 真正重启隔离后端与Worker后，导出批次、产物及可下载ZIP保持，不重复处理。 |
| C01 | 通过真实网页导入4800×3200压力图，在专业模式保存基础降噪0.5，完成全分辨率PNG对照导出。 |
| C02 | 在DETAIL心跳后观察到计算子进程CPU增长，尚无暂存文件或完成提交；网页取消后子进程退出，任务CANCELLED，无结果发布。 |
| C03 | 网页重试后在实际DETAIL计算期间停止Worker，真实租约过期后恢复；attempt为EXPIRED/SUCCEEDED，原取消任务不自动重跑，只新增一份产物，版本保持。恢复结果与C01逐像素一致。 |

最终7组报告使用当前最终runner快照；3组报告还保存计算模块快照。前一次同样通过的7组作为历史留存，**仅计10个独立场景**。没有通过修改数据库、注入前端store或伪造成功响应产生这些结果；故障网关仅暂停或中断真实HTTP传输。

## 像素一致性和压力图边界

恢复图为4800×3200，15,360,000个像素中 `changedPixels: 0`。复算PNG采用既有 `verify-r37-png-replay.py`：解码RGBA、除创建时间外的ICC和其他PNG元数据必须严格一致，仅允许ICC创建时间字节24–35变化。每个已发布文件仍独立核验SHA与大小；重复下载同一已发布ZIP要求文件字节完全相同。

C03本次恢复用时45889毫秒，包含租约等待与重算；这是一台机器上的观测值，不是性能承诺。压力图是自带CC0咖啡样片放大，不能作为新增独立实拍、相机、RAW、人像或降噪质量样本。

## 保留的失败与修正

1. 最早E02脚本误选“照片导入”行，没有点击取消；已改为按导出批次定位。历史失败截图是异常清理后的状态，不能当作取消通过。
2. 后续E03的跨进程PNG文件SHA相等断言失败。原输出解码像素差0，仅ICC创建时间不同；依据既有契约改用严格像素/ICC比较器，没有降低像素阈值或修改产品。[原失败](../.run/r43-export-recovery-6e42ab4e-cc0b-4460-9ed6-903760298813/report.json) · [ICC诊断](../.run/r43-export-recovery-closure-03/icc-diagnosis.json)
3. 首次计算中断使用3200×2134图，观察窗口时已经开始写 `export.png.part`，脚本主动失败且尚未点击取消；不能视为产品取消失败。放大到4800×3200后确实捕捉到活跃计算、无暂存输出的窗口，C02/C03通过。[窗口失败](../.run/r43-export-compute-6a697e4e-016d-457e-89d9-7f2847bcdfee/report.json)

先前审批超时属于历史，后续获准实跑已完成，当前无待审批阻塞。失败报告和通过前的局部结果保留，不加入通过场景总数。

## 已关闭范围和剩余项

本轮关闭PNG EXPORT的提交窗口恢复、基础降噪CPU计算期间取消/崩溃恢复、旧attempt与回执幂等，以及ZIP**传输期间**断开与重启保持子项。它不证明其他图像算子、RAW/JPEG故障组合、磁盘满、ZIP生成期间中断或全部并发/安全/颜色组合通过。

自然人像/多人遮挡与普通用户观察、复杂发丝/透明材质/非人主体、更广高ISO/重压缩/跨相机实拍、独立闭眼阅片及剩余显示/无障碍/可靠性/安全/颜色门槛继续开放；真人回执为0，闭眼质量未接受。本轮没有新画质改进，阶段4未开始。

只修改验收脚本和文档，未改产品源码、未重新构建；前端1850、后端1259、Worker2441和连接6/启动9的既有记录保留其原运行与构建范围，本轮未重跑全量。正式data、旧target/dist、前端与Worker源码及Worker字节码保持；无页面异常，隐藏服务与无头Edge已停止，随机端口已释放，未启动桌面应用。

## 复跑

在studio-app目录按顺序运行，仍需使用隔离验收所需的执行权限：

```powershell
node scripts/verify-r43-export-recovery.mjs .run/r43-reliability-85d8b66c-b193-4297-be7f-5d49864fe655/report.json
node scripts/verify-r43-export-recovery.mjs .run/r43-reliability-85d8b66c-b193-4297-be7f-5d49864fe655/report.json --compute-interruption
```

- [最终7组报告](../.run/r43-export-recovery-9d48d602-46c9-4f7f-a39e-6ae5a0e39f41/report.json)
- [计算中断3组报告](../.run/r43-export-compute-6fae486c-06f4-4c85-96c4-ebbd0d46dc36/report.json)
- [当前验收runner](../scripts/verify-r43-export-recovery.mjs) · [计算中断模块](../scripts/r43-export-compute-interruption.mjs)
- [专业模式取消状态](../.run/r43-export-recovery-9d48d602-46c9-4f7f-a39e-6ae5a0e39f41/export-cancelled.png) · [轻松模式恢复后下载](../.run/r43-export-recovery-9d48d602-46c9-4f7f-a39e-6ae5a0e39f41/creative-restored-exports.png)
- [计算中断后恢复状态](../.run/r43-export-compute-6fae486c-06f4-4c85-96c4-ebbd0d46dc36/compute-recovered.png)
- [本轮执行收据](../.run/r43-export-recovery-closure-03/execution-status.json)
- [先前通过7组，已由最终脚本复跑覆盖](../.run/r43-export-recovery-f08061be-aae7-43cd-b477-feaa5daec77e/report.json)
- [最早定位失败报告](../.run/r43-export-recovery-e02dd539-5d18-4afd-9bde-b4832f82f514/report.json)
- [历史沙箱启动失败](../.run/r43-export-recovery-5d3a835f-a241-47ab-baf6-4e8c8400c346/report.json)
- [连接恢复修复](R43-CONNECTION-RECOVERY.md) · [INGEST提交恢复](R43-WORKER-RECOVERY.md)
- [阶段剩余项目](NEXT-M2-M3-QUALITY-CLOSURE.md)
