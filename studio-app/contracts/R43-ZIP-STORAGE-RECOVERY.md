# R43 ZIP 生成中断与存储恢复

日期：2026-12-03。网页包 `cd24191af8e68056…`。本轮修复并完成ZIP存储恢复子项；阶段2、3仍开放。

## 问题与最终行为

批量下载先在 `tmp/batch-downloads/<UUID>.zip` 完整生成并验证压缩包，再提交HTTP响应头。原实现能够在正常结束、写入异常、客户端传输断开时删除临时ZIP，但后端被强制终止时 `finally` 无法执行；启动恢复也没有处理该目录，导致残留不断占用空间。

现在由启动恢复在数据库独占锁持有期间调用清理。仅处理该专用目录的直接子文件：符合生成器UUID命名、非符号链接的普通ZIP、且没有登记在 `file_blob` 中。没有递归删除；已登记文件、其他名称、目录、Worker暂存文件和正式产物保留。遇到文件被占用或删除失败，记录清理/延后数量并继续恢复；下次启动重新尝试。

修改位置：[下载临时包恢复](../backend/src/main/java/cn/digitaltart/studio/BatchDownloads.java) · [启动接入](../backend/src/main/java/cn/digitaltart/studio/StorageRecovery.java) · [回归测试](../backend/src/test/java/cn/digitaltart/studio/BatchDownloadIntegrationTest.java)

## 实际验收

| 场景 | 已观察结果 |
|---|---|
| Z01 真实导入/导出 | 固定随机种子4000×3000 RGB噪声图经真实CPU Worker处理；PNG产物36,054,392字节，ZIP为36,065,976字节；CRC、manifest、产物SHA校验通过 |
| Z02 下载目录不可用 | 只在隔离数据中用普通文件阻塞临时目录；HTTP500/STORAGE_ERROR，不发Content-Disposition；恢复目录后直接下载，ZIP哈希与对照一致 |
| Z03 ZIP生成中断 | 观察到临时文件写出2,653,760字节；验证无ZIP结束记录、尚未发送HTTP头；按PID和创建时间确认自建后端身份后终止，连接ECONNRESET，残留文件真实存在 |
| Z04 重启恢复 | 新进程启动清理该残留；未知文件保留，原图/预览/导出哈希不变；不运行Worker、不重做导出，原任务/产物ID保持，重新下载ZIP字节完全一致 |

对照、存储恢复后、崩溃恢复后ZIP的SHA-256均为 `86302c0559f55f81a569ff6342d6ea7c4574066fd6d970e96ab40746b38078b5`。

后端新增5项回归：真实数据库重开后清理且保留未知/已登记/嵌套/Worker文件；目录不可用后恢复；首次写入失败；已写80字节后的磁盘满异常；占用文件本次跳过、下次恢复。后两类I/O异常在测试边界注入，绝不填满宿主磁盘。下载集成测试16/16、后端全量1264/1264、前端1850/1850、启动9/9通过。

## 范围与保留记录

本轮未修改前端和Worker；内嵌网页静态文件与上一版逐字节相同。未运行浏览器。固定噪声图只证明存储/下载流程，不增加实拍人像、RAW或图像质量证据。没有模拟物理磁盘耗尽、断电或硬件损坏。前次PNG降噪计算中断、ZIP传输中断报告继续保留原构建范围。

首次定向构建遇到沙箱Java路径读取问题，0项测试执行；按正常权限流程重跑后，测试准备阶段的Mockito调用意外触发真实删除，出现1项测试错误。已将故障注入改为匹配器方式，完整新构建1264项通过。这两份失败报告均保留，不累计通过数、不当作产品完成证据。

所有进程停止、端口释放，正式data、旧target/dist、Worker字节码保持。并发1；不用goal模式，不启动桌面或浏览器。

## 证据与复跑

- [4组真实服务报告](../.run/r43-zip-storage-c6cf41c6-c3de-4778-816f-a10cb7a6304c/report.json)
- [完整构建与回归](../.run/r43-reliability-3d710938-0fb8-4b09-8a51-c8990cd53b98/report.json)
- [网页启动验证](../.run/r43-runtime-f070d79d-8b70-4e7f-aeea-0dd6d618bea1/report.json)
- [源码对应](../.run/r43-zip-startup-closure-01/build-correspondence.json)
- [本轮收据](../.run/r43-zip-startup-closure-01/execution-status.json)
- [沙箱失败记录](../.run/r43-reliability-e6d2221f-719f-4df1-a13b-84683b909d1c/report.json)
- [测试准备错误记录](../.run/r43-reliability-74ca8b2b-66b0-4761-99ee-ea6f9d749aa6/report.json)
- [先前EXPORT恢复](R43-EXPORT-RECOVERY.md)
- [剩余阶段门槛](NEXT-M2-M3-QUALITY-CLOSURE.md)

```powershell
node scripts/verify-r43-reliability.mjs --full-web --native-config
node scripts/verify-r43-zip-storage.mjs .run/r43-reliability-3d710938-0fb8-4b09-8a51-c8990cd53b98/report.json
```

第一条创建新的隔离构建报告；验证将来的源码时，第二条应使用第一条实际返回的报告路径。上面的固定路径复验本次已冻结构建。
