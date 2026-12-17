# Agent A · R1 后端交付与验证

本轮交付日期：2026-11-25（Asia/Shanghai）。批次 ZIP 接口、API 文档和 Java 验证已完成；本交接完成后冻结 backend 写入，由主 Agent 接管全量构建及集成。下方 M1 内容为历史记录，不代表本轮运行命令、测试数或产物。

## R1 最终测试结果

最终执行目录：C:/Users/lqpp/Desktop/数码蛋挞/studio-app/backend。

~~~powershell
& 'C:/Users/lqpp/.m2/wrapper/dists/apache-maven-3.9.16-bin/5grr65jo27hi51sujmtcldfovl/apache-maven-3.9.16/bin/mvn.cmd' -B test
~~~

最终结果：**BUILD SUCCESS；29 项测试，0 failures、0 errors、0 skipped**。完成于 **2026-11-25T19:58:02+08:00**，Maven 总耗时 **19.553 s**。新增 ZIP 测试 11 项，原有 18 项全部保留通过，包括主 Agent 的 3 项蒙版测试。最终结果来自已授权的沙箱外同一 Maven test 命令；本机沙箱 Java/classpath 访问故障及早期测试夹具错误不计为通过，修正后已执行此完整测试集。

| 测试类 | Tests | Failures | Errors | Skipped | 耗时（秒） |
|---|---:|---:|---:|---:|---:|
| BackendIntegrationTest | 8 | 0 | 0 | 0 | 3.030 |
| BatchDownloadIntegrationTest | 11 | 0 | 0 | 0 | 7.992 |
| HttpIntegrationTest | 4 | 0 | 0 | 0 | 0.484 |
| MigrationIntegrationTest | 3 | 0 | 0 | 0 | 0.279 |
| RecipeMaskTest | 3 | 0 | 0 | 0 | 0.024 |
| 合计 | 29 | 0 | 0 | 0 | — |

报告目录：

~~~text
C:/Users/lqpp/Desktop/数码蛋挞/studio-app/backend/target/surefire-reports/
~~~

每个测试类均有 cn.digitaltart.studio.<类名>.txt 与 TEST-cn.digitaltart.studio.<类名>.xml；新增 ZIP 套件的完整报告为：

~~~text
C:/Users/lqpp/Desktop/数码蛋挞/studio-app/backend/target/surefire-reports/cn.digitaltart.studio.BatchDownloadIntegrationTest.txt
C:/Users/lqpp/Desktop/数码蛋挞/studio-app/backend/target/surefire-reports/TEST-cn.digitaltart.studio.BatchDownloadIntegrationTest.xml
~~~

持久交接证据：verification/r1/maven-test-results.json，包含最终命令、结果、全部用例名、报告 SHA-256、本轮交付文件 SHA-256 与保留产物校验。target 报告会被主线后续测试覆盖，JSON 保留本轮验收信息。

## R1 行为和验证覆盖

GET /api/v1/export-batches/{id}/download 返回成功 EXPORT 原字节和 manifest.json。未完成优先返回 409 BATCH_NOT_READY；全部终态且无成功产物返回 409 NO_SUCCESSFUL_EXPORTS；部分失败或取消时可下载成功项。不存在的批次为 404；缺失产物或登记哈希/大小不符在返回 ZIP 之前以 410 报错。

- 11 项新测试使用真实 SQLite、磁盘 PNG/JPEG 产物及真实控制器/过滤器；实际解包 ZIP、落盘并逐项比较 SHA-256、大小及原字节。
- 覆盖四种非终态、全失败、全取消、部分失败、manifest 所有项、JPEG 保真、相同原片名、重复下载 ZIP 字节一致。
- 覆盖 20 个危险/冲突名称，包括路径穿越、Windows 设备名、大小写/Unicode/截断碰撞及 manifest.json 名称冲突；校验清单不泄露绝对路径、storageKey、token 或自由文本错误详情。
- 捕获数据库锁内不可变快照后，再执行重试、重命名和当前版本变更，旧快照仍生成相同 ZIP；新请求看到重试状态，待重试成功后可下载。
- 覆盖缺失文件、同长度篡改、存储路径穿越及准备失败清理；模拟客户端断开验证临时 ZIP 清理。
- 原生 GET 沿用本机 Host/Origin/Sec-Fetch-Site/路径边界；无新增 HEAD 接口，不要求 GET 携带 nonce 或 worker token；原写请求鉴权保留。

逐产物以 64 KiB 缓冲复制并增量计算哈希，先写 data/tmp/batch-downloads/<随机ID>.zip，完成全部校验后流式发送磁盘 ZIP。不会把整批高分辨率产物装入内存，不会重新渲染。临时 ZIP 在成功、准备失败和连接中断时清理；强制终止进程可能留下文件，当前没有自动清理策略。临时磁盘必须容纳整个 ZIP。

## 本轮变更和冻结边界

本轮只写 backend，未修改 database/migrations、frontend、worker、scripts、contracts 或根 verification，未向其他聊天发消息。交付文件：

1. src/main/java/cn/digitaltart/studio/BatchDownloads.java：快照、状态判定、安全名称、磁盘 ZIP、manifest 和哈希校验。
2. src/main/java/cn/digitaltart/studio/ApiController.java：批次下载 GET、下载响应头和流式发送/清理。
3. src/test/java/cn/digitaltart/studio/BatchDownloadIntegrationTest.java：11 项真实解包/哈希及边界测试。
4. API.md：R1 接口、响应字段、错误码、快照、命名及流式/磁盘行为。
5. VALIDATION.md：本轮结果与冻结交接，保留 M1 历史记录。
6. verification/r1/maven-test-results.json：可复核的 R1 测试和文件哈希证据。

本轮只运行 Maven test，未运行 clean、package 或 verify，未启动或操作 8080。MockMvc 不监听网络端口。最终 Maven test 后仅补充文档和交接 JSON，Java 实现及测试源码未再变更。

既有 target/studio-backend-0.1.0.jar 在本轮前后 SHA-256 相同：

~~~text
44ad8b0167042ef0cbb610e352cb7128bf0d407bd12437907ed389cbb636efb0
~~~

该 JAR 未由本轮重新构建，不包含本轮 ZIP 交付保证；主 Agent 需执行全量构建后集成。主 Agent 蒙版扩展文件在本轮前后哈希相同：

~~~text
src/main/java/cn/digitaltart/studio/Recipe.java
3a20af52710371418f052620c79df919745f53ebf1f704787ba4b29fbcb5d9e2
src/test/java/cn/digitaltart/studio/RecipeMaskTest.java
37fd018506362b5c6f0e88411d340a5522f3ef73184e41cae21cdfa0b77f87af
~~~

本报告验证 Java/SQLite/磁盘文件及 MockMvc，不声明本轮真实 Python/网络/浏览器全链路通过。新 ZIP 测试使用合成 12×8 图像，20 项命名测试不等于 24MP 性能测试。真实 worker、原生浏览器下载、24MP 吞吐/内存和全量构建由主 Agent 的集成流程继续验证。**本交接完成后 backend 写入冻结。**

---

## M1 历史记录（以下为原报告，不是 R1 结果）

验证日期：2026-11-25，Asia/Shanghai。本轮后端职责已完成；完整桌面产品的浏览器交互与安装包由主 Agent 汇总验收。

### 已完成范围

Java 17 / Spring Boot 3.5.16 / SQLite 后端及 001、002 迁移，项目创建、JPEG/PNG/RAW 导入任务、照片筛选、收藏星标、v2 草稿预览、不可变历史分支、固定版本批量导出、worker 租约及取消重试、localhost 鉴权、产物下载和启动文件恢复。所有更改位于 backend 与 database/migrations；未修改其他 Agent 的前端、worker 或共享合同。

001 与原始 outputs/project-plan/schema.sql 的 SHA256 均为：

~~~text
3ec86cecaefb572a3cd91e71f59aa5135d48dd95504c3ac85200c21863e92314
~~~

### 最终 Java 验证

在 backend 目录运行 mvn -B verify，结果 BUILD SUCCESS；15 项测试通过，0 失败、0 错误、0 跳过。报告在 target/surefire-reports。

| 测试类 | 数量 | 实际覆盖 |
|---|---:|---|
| BackendIntegrationTest | 8 | 真实 SQLite/文件，历史分支与乐观锁、草稿隔离、固定导出快照、组织版本、取消与完成冲突、过期租约、三次重试上限、完成幂等、路径/配方/跨照片约束、导出格式与尺寸、数据库重开后的运行/取消恢复、导入幂等 |
| HttpIntegrationTest | 4 | MockMvc 经过真实控制器与过滤器；bootstrap/nonce/CORS/Host/Origin、独立 worker token、真实能力状态、歧义和编码路径、405/415 错误封装、multipart、ETag、缺失/过时版本、真实 PNG 流及缺失文件 410 |
| MigrationIntegrationTest | 3 | 带旧数据 v1→v2、原 JSON/哈希/父子/当前版本保留、备份、不可变触发器/复合外键、故意损坏外键导致迁移回滚并释放锁、缺失文件标记和孤立文件隔离 |

最终可运行包：target/studio-backend-0.1.0.jar

~~~text
SHA256 4b8941907de414aff150279dbfdbcf8fff42683bf27eec1ca056f498d8255948
~~~

### 最终 Java ↔ Python 真实 HTTP 验证

使用项目 .venv 的 Python 运行 scripts/smoke_http.py，启动真实 JAR 与现有 studio_worker 子进程，完成后停止自己的进程。最终报告：

~~~text
target/http-smoke-028186ae/report.json
status=PASS
checks=109
jobs=11
artifactChecks=14
uniqueArtifacts=13
~~~

样片为合成 96×64 RGBA 梯度（只作像素测试），以及项目共享 astronaut.png 和由 coffee.png 编码的 JPEG。源样片未修改；生成文件和下载结果在该报告同级 downloads 目录。11 个终态任务包括：3 个成功 INGEST、1 个成功草稿 PREVIEW、6 个成功 EXPORT，以及 1 个损坏图片 INGEST 按预期 FAILED。另验证了启动 worker 前的排队取消和重试。14 次下载校验包含重启后重复下载一次已登记产物。

实际通过的关键行为：

- multipart 同 key 同内容重放返回同一次导入，不重复照片。
- 无 worker token、路径参数和百分号编码路径不能访问内部任务接口；重复 JSON 键返回 400。
- THUMBNAIL/PROXY/PREVIEW/EXPORT 都由真实 Python 编码，下载内容的 SHA256、大小、实际尺寸和 ICC 均校验通过。
- 草稿使用 +1EV、中央半尺寸裁剪、顺时针旋转一次、水平翻转；输出为 32×48，与独立实现的线性 sRGB 曝光和构图计算逐通道误差不超过 1。
- 草稿不新增正式版本；保存、撤销、重新编辑后两个分支同时保留。
- 提交导出后切换历史并新建 -1EV 分支；PNG 导出仍匹配原 +1EV 版本，保留 alpha。JPEG 为 RGB 白底，压缩后与独立白底合成预期的平均通道误差小于 4。
- 未裁剪导出保持源分辨率；收藏/星标不改变图像历史版本。
- 损坏图片任务明确 FAILED，照片不会标 READY。
- Java 实际停止再启动后 nonce 改变、三个历史版本仍在、已有产物可下载，所有源 SHA256 不变。

本机沙箱曾使 Java 路径访问及测试编译 classpath 解析失败；上述最终结果来自已授权的沙箱外相同命令，未关闭安全验证或改用假图像。

### 集成交接

- 接口对象与响应冻结在 API.md；启动方式与恢复规则见 README.md。
- Java/Python 共用绝对 STUDIO_DATA_DIR 和随机 STUDIO_WORKER_TOKEN；先启动 Java，后启动 worker。完整重启由主启动器先停止旧 worker 进程树。
- 业务入口 127.0.0.1:8080，开发前端 127.0.0.1:5173；生产静态前端拷贝/资源路径由主 Agent 的打包脚本负责，本后端不自行构建前端。
- 完整浏览器交互、多尺寸视觉、桌面壳与安装包不属于这份后端报告的通过范围。

### 明确边界

RAW 实拍相机兼容性、24MP 吞吐量和大型图库性能尚未验收。生成式 AI、GPU、人像精修、曲线/HSL、局部蒙版/图层、100%瓦片和 SSE 不在 M1。旧 v1 原样保留但不可重新渲染；预览任务暂无持久缓存复用。旧 tmp attempt 文件保留，没有自动磁盘配额清理；正式目录的孤立文件仅隔离、不删除。
