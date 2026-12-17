# R43 单张图片完整性与预览恢复

日期：2026-12-03。网页包 `93e9d16aae28f189…`。完成F01/F02资源可靠性子项；阶段2、3仍开放。

## 问题与最终行为

原来的 `/api/v1/artifacts/{id}/content` 只检查文件存在。被截断、同长度改写或数据库已标记不可用的图片仍可能返回200；即使损坏在请求范围外，Range仍可能返回206。

现由[ArtifactContent](../backend/src/main/java/cn/digitaltart/studio/ArtifactContent.java)在[HTTP入口](../backend/src/main/java/cn/digitaltart/studio/ApiController.java)发送图片响应头前校验：

- QUARANTINED返回410/ARTIFACT_INTEGRITY_FAILED，非READY返回410/ARTIFACT_MISSING。
- 使用NOFOLLOW_LINKS检查普通文件和登记长度，以64KiB缓冲读取整个文件，检查实际字节数和SHA-256；内存不随原图大小增长，不在接口中解码图片。
- 文件缺失或被目录替代，登记为MISSING并返回410。暂时性读取错误返回500/STORAGE_ERROR且允许重试，不误标文件缺失。
- 长度/内容不一致返回410，不覆盖文件或改写其登记哈希。把同一个文件恢复成原字节后可正常下载。已标为MISSING的产物放回原文件仍拒绝，需要创建新预览任务。
- 正常文件继续由Spring流式返回，保留MIME、附件文件名、HEAD和Range行为；Range前同样校验全文件。

## 实际验收

| 场景 | 本轮结果 |
|---|---|
| A01 真实导入 | PNG、JPEG和已有Nikon RAW经真实CPU Worker导入，获取缩略图与代理图；RAW素材来源收据与原哈希保留 |
| A02 正常下载 | 三种来源各生成预览及PNG/JPEG导出，共15个产物；下载字节等于登记SHA，MIME与文件长度正确，Range与真实HTTP HEAD通过，HEAD无响应体 |
| A03 损坏和恢复 | 逐个截断、同长度改写、损坏文件Range请求，共45次故障响应均410且无下载头；放回原字节后15个文件恢复下载，全部资产哈希保持 |
| A04 缺失预览 | 三种来源各移走预览，410并标MISSING；放回仍拒绝旧状态，经真实任务重新生成新ID。尺寸、模式、解码像素及ICC除创建时间外完全一致；新文件按其自身登记SHA下载 |
| A05 真实重启 | 停止Worker与后端，仅重启后端；原图和产物字节保持，三个旧预览继续MISSING，新预览及其余文件可下载；没有再次运行Worker |

[新增回归](../backend/src/test/java/cn/digitaltart/studio/R43ArtifactIntegrityTest.java)22/22通过，覆盖四种产物角色与PNG/JPEG、截断/同长度改变、状态拒绝、文件替换为目录、缺失再生成、HEAD/Range和范围外损坏。后端全量1286/1286、前端1850/1850、启动入口9/9通过，类型检查与构建通过。

## 比较契约与保留失败

重新生成预览属于新任务。Pillow每个独立任务创建sRGB配置，其ICC头的创建时间可以不同；第二次验收中两张PNG的像素SHA相同，ICC仅offset35不同。最终检查实际解码的尺寸/模式/像素、解析有效的ICC、去掉创建时间字段24–35后的其余全部ICC字节；每个HTTP下载仍与各自完整文件SHA完全一致。恢复同一文件及重启同一产物仍要求完整文件SHA相同，没有放宽传输完整性。

修复前定向128项出现12项失败：11项为真实产品回归，1项为MockMvc HEAD测试契约错误（MockMvc绕过真实容器，不应断言其模拟响应体为空）；后者改为元数据检查，真实HEAD无响应体在A02验证。另保留沙箱类路径导致0项执行、首次live脚本扫描数据库独占锁、第二次live错误要求再生成文件SHA相同三份失败报告。启动脚本漏传构建报告时仅运行了6项夹具检查、未启动服务，原部分报告与原因另存，不计通过。最终结果来自后续完整新运行。

## 范围与下一步

本轮未修改前端或Worker，内嵌UI逐字节保持，不重复浏览器与Worker全量。已有PNG/JPEG/RAW仅增加资源可靠性证据，不增加自然肤质、发丝、透明材质或相机画质覆盖。每次响应需要先完整读文件进行校验；缓冲内存固定，但磁盘I/O随文件大小增加。没有测定并发大图性能，也不声称防御校验结束后外部进程并发改写文件的时序窗口。

缺失预览可重新生成，损坏文件不会静默修补。其他算子中断、任意外部素材资源组合、完整并发/安全/颜色/显示门槛继续按[剩余计划](NEXT-M2-M3-QUALITY-CLOSURE.md)推进。独立真人回执0、闭眼质量未接受，阶段4未开始。

所有自建进程已停止、端口释放；正式data、旧target/dist、Worker源码及字节码保持。并发1、不用goal、不启动桌面或浏览器。

## 证据与复跑

- [真实服务5组](../.run/r43-artifact-content-08a0ddf9-b5bc-4c60-a460-7100852bf74e/report.json)
- [全量构建报告](../.run/r43-reliability-9231b0a0-be91-45d0-b6b9-dc24454dac55/report.json)
- [启动入口9项](../.run/r43-runtime-442d900e-26d6-4488-a236-cf011db02675/report.json)
- [源码对应](../.run/r43-artifact-integrity-closure-01/build-correspondence.json)
- [本轮执行收据](../.run/r43-artifact-integrity-closure-01/execution-status.json)
- [全部失败和部分运行记录](../.run/r43-artifact-integrity-closure-01/retained-attempts.json)
- [原ZIP存储恢复](R43-ZIP-STORAGE-RECOVERY.md)

```powershell
node scripts/verify-r43-reliability.mjs --full-web --native-config
node scripts/verify-r43-artifact-content.mjs .run/r43-reliability-9231b0a0-be91-45d0-b6b9-dc24454dac55/report.json
node scripts/verify-r43-runtime.mjs .run/r43-reliability-9231b0a0-be91-45d0-b6b9-dc24454dac55/report.json
```

第一条创建新构建报告；验收未来源码时，后两条应传入新报告的实际路径。上方固定路径仅复验本次冻结构建。
