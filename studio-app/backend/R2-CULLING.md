# R2 本地辅助选片后端交付与验收

## 2026-11-25 21:09 supervisor metrics 修复（当前冻结版本）

主方在隔离运行 .run/release-r2-e2e-0sH3UX 发现 ANALYZE 完成被拒绝：分析子进程返回 analysis/analysisMs/decoderVersion，supervisor 提交前必加 peakRssBytes；Java 白名单及原测试 fixture 漏掉这一既有字段。此前 20:51 的 46 项测试结果保留为历史记录，不能覆盖本次新改动。

仅修改 CullingAnalysis.java 和 CullingIntegrationTest.java：允许可选 peakRssBytes，但必须为 JSON 整数，范围 0..8589934592（含端点，沿用 worker 配置最高 8192 MiB）；拒绝负数、小数、字符串、布尔、null、容器、超范围及超 long 整数、NaN/Infinity。其他未知 metrics 字段仍拒绝。审查 analysis.py、supervisor.py、WorkerController 的完整提交路径，未发现其他缺失字段；既有可选 decodeMs/renderMs/encodeMs/totalMs 保留原有严格数值校验。没有修改 worker、scripts、数据库迁移或隔离运行数据。

ANALYZE 通用测试 fixture 现包含真实 supervisor 的四个 metrics 字段。新增三项回归：内部 WorkerController HTTP 路径携带完整 metrics，从 .98 心跳到 SUCCEEDED，验证持久化、相同完成幂等和变更清单 409；缺省/0/超过 int 的合法 RSS/8 GiB 边界及既有计时兼容；非法 RSS 与未知字段被拒绝且不写分析。HTTP 测试为 MockMvc，不连接 8080。

相关 Java 测试已通过：CullingIntegrationTest 13、CullingGroupingTest 5、BackendIntegrationTest 8、HttpIntegrationTest 4，共 30 项，0 失败/错误/跳过。命令 mvn.cmd -B -Dtest=CullingIntegrationTest,CullingGroupingTest,BackendIntegrationTest,HttpIntegrationTest test；BUILD SUCCESS，耗时 19.466 秒，2026-11-25 21:09:12 +08:00 退出码 0。未运行 clean/package。后端源码与测试重新冻结，Maven 已退出，可由主方正式构建和重跑真实联调。

本次证据：verification/r2/supervisor-metrics-fix/java-tests.json 和同目录 surefire/ 下四份原始报告，包含修改源文件与报告 SHA-256。此前全量报告未覆盖。真实 Python+Java+浏览器复测由主方执行，当前测试不宣称该整链已经恢复。

实现依据：contracts/RELEASE-R2-CULLING.md（2026-11-25）。本文件仅记录 Agent A 的后端交付。Java 是数据库唯一写入者，分析由支持 ANALYZE 的本机 worker 执行；本功能为本地统计辅助，不含人像表情识别。

## 构建窗口与测试结论

2026-11-25 20:51:48 +08:00，完整 Maven test 退出码 0，BUILD SUCCESS：46 tests、0 failures、0 errors、0 skipped；耗时 20.072 秒。此时后端源码、迁移、测试冻结，已在当前会话报告可开始主方集成构建；之后只保存报告和本说明，未再次启动 Maven。

命令：在 backend 目录执行缓存 Maven 3.9.16 的 mvn.cmd -B test。先前 Windows sandbox 中同命令实际出现 Access is denied，随后经批准在沙箱外重跑。最终修正的是测试中的 PREVIEW fixture 必填 revision；全量重跑通过。

证据保存在 verification/r2/java-tests.json 与 verification/r2/surefire/，包含每个 suite 的用例名、数量、原始 Surefire XML、报告 SHA-256 和本次 10 个生产/测试源文件的 SHA-256。本轮没有运行 clean/package，没有连接或操作生产 R1 的 8080 服务。MockMvc 的 Host 头不建立网络连接。

| Suite | 通过数量 |
| --- | ---: |
| BackendIntegrationTest | 8 |
| BatchDownloadIntegrationTest | 11 |
| CullingGroupingTest | 5 |
| CullingIntegrationTest | 10 |
| HttpIntegrationTest | 4 |
| MigrationIntegrationTest | 5 |
| RecipeMaskTest | 3 |
| 合计 | 46 |

## HTTP 接口

已核实既有 ApiController 和前端 client 使用 /api/v1，所有下述路径均以此为前缀。遵循原有 data/requestId 成功 envelope、error 错误 envelope、Cache-Control: no-store 和 LocalSecurity 本机访问/写入 nonce 规则。没有更改共享前端契约字段。

| 方法与路径 | 成功状态 | 请求/结果 |
| --- | --- | --- |
| POST /projects/{projectId}/culling-runs | 201 | 必填 Idempotency-Key；body 为 {photoIds:[...]}；返回完整 run；同键同请求重放也为 201 |
| GET /projects/{projectId}/culling-runs | 200 | 返回 {items:[summary,...]}，最近 20 次 |
| GET /culling-runs/{runId} | 200 | 返回完整 run，包括 items 和 groups |
| PATCH /culling-runs/{runId}/decisions | 200 | {expectedVersion,items:[{photoId,decision}]}；返回更新后的 run |
| POST /jobs/{jobId}/retry | 202 | 沿用现有接口，返回新 job；同一 run item 的 jobId 原子换成新 job |
| POST /jobs/{jobId}/cancel | 200 | 沿用现有接口，返回 job 当前状态 |

创建校验 1–20 张、唯一非空字符串、同项目、READY、原始 blob 可用。输入全部验证后在一个事务内创建 run、全部 ANALYZE jobs 和 items；后续任何写入失败会全部回滚。Idempotency-Key 在 run 表全局唯一；project、照片集合或照片顺序不同都会返回 409 IDEMPOTENCY_CONFLICT。同键同请求返回原 run 当前状态，不再创建 job。

新建 run 必须有在线 ANALYZE worker 且覆盖所选照片对应的 JPEG/PNG/RAW 解码能力，否则返回可重试的 503 ANALYZE_UNAVAILABLE，完全不写 run/job。匹配的既有幂等请求在 worker 离线时仍可取回原 run。能力目录 LOCAL_CULLING 的 implementationState 恒为 IMPLEMENTED，配置与在线 worker 可用时 availability=READY，否则 NOT_CONFIGURED；reason 明确“本地统计辅助，不含人像表情识别”。LOCAL_CULLING 不属于 AI_BEAUTIFY。

## 分析、任务、重试与取消

每个新 run 都创建并执行新的 ANALYZE job，不用历史分析直接标记成功。job.request 精确为 {analysisVersion:'cpu-cull-v1'}，photoId 必填，revisionId 为空。claim 仅向登记 ANALYZE 且拥有对应解码器的 worker 分发。

成功完成要求有效当前 attempt/lease、outputs:[]、metrics.analysisMs 为有限非负数、decoderVersion='cpu-m1'；可选 peakRssBytes 必须为 0..8589934592 的 JSON 整数。analysis 严格匹配共享契约字段和类型：版本、64 位十六进制 source/pixel hash、16 位十六进制 dHash、原图归一尺寸、1..512 且不大于原图的采样尺寸、有限范围指标、48 维 histogram 且每通道总和 1/3（容差 1e-6）、唯一合法 flags。拒绝额外字段、额外产物、未知 flags、NaN/Infinity、伪造 sourceSha256、越界/浮点尺寸及暗部高光占比之和超限。归一尺寸来自 INGEST metadata，不再次根据 EXIF 旋转。

Java 完成时检查磁盘原图为非 symlink 普通文件，校验实际大小和 SHA-256，并在哈希后重新检查 lease。有效完成在同一事务内写 photo_analysis（model_manifest_json='[]'）、run item.analysis_id、attempt 和 job 成功状态。Worker 仍需按共享契约在统计前后验证原图；Java 不重算像素描述量或画质评分。

已有 (photo_id,source_pixel_hash,analysis_version) 的成功分析记录可以在新 job 实际成功后复用，但 canonical analysis 与空模型清单必须一致；同键不同结果返回 409 ANALYSIS_CONFLICT，不覆盖旧分析。相同 attempt、token、完成清单的重复 complete 幂等；修改 metrics/outputs 或旧 lease 提交被拒绝。

可重试失败和 lease 过期继续使用原 job 的 attempt/backoff 机制，达到既有 max_attempts 后 FAILED；过程中 run 保持 RUNNING。手动 retry 仅接受 FAILED/CANCELLED，创建新 job 并原子替换 run item.job_id，保留人工 decision 和 decision version。ANALYZE retry 请求不追加 retryOf，避免破坏严格 worker 请求契约。重复重试旧 job 返回 409 ALREADY_RETRIED，成功 job 返回 409 RETRY_NOT_ALLOWED。手动 retry 可在 worker 离线时排队，待匹配 worker 上线后执行。

取消 QUEUED/RETRY_WAIT 立即变 CANCELLED；取消 RUNNING 先变 CANCEL_REQUESTED，worker 确认或 lease 回收后变 CANCELLED。取消请求出现后即拒绝完成分析，取消任务不会自动重试。由于没有专门 run-cancel 接口，需对目标 items 的当前 jobId 调用已有取消接口。

## 展示、分组与人工决策

CullingItem.previewArtifactId 只查询该照片成功 INGEST 产生且 blob READY 的 PROXY；thumbnailArtifactId 同样取 INGEST THUMBNAIL，缺失时为 null。不会沿用 Catalog.photoView 中可能指向当前正式编辑 PREVIEW 的字段。已通过 originalProxySurvivesEditedFormalPreview 回归测试：保存曝光修改的 revision、完成正式 PREVIEW、确认 Catalog 已切换预览后，选片仍返回原始 PROXY。

groups 仅在所有 item terminal 时生成；只纳入成功分析项，每项恰好一组。全部成功 SUCCEEDED；有成功且有失败/取消 PARTIAL；零成功且有失败 FAILED；全取消 CANCELLED；存在非终态则 RUNNING。completed 计成功数，failed/cancelled 分开计数。

先用 pixel hash + 原图 width/height 构造所有精确重复小组，再按输入序合并满足全成员匹配的相似组，精确组不能拆散。相似条件为双方 lumaStd>=0.02、比例相对差 abs(r1-r2)/max(r1,r2)<=0.05、dHash Hamming<=8、histogram L1<=0.25。不能因 A~B、B~C 而合并不匹配的 A/C。精确组允许整体加入 SIMILAR；未合并单张为 SINGLE。组 ID 从 kind 与按 ID 排序的成员稳定派生；展示顺序和 score 并列推荐使用输入 ordinal/ID。

决策 KEEP/SKIP/UNREVIEWED 独立持久化，不改变照片星级、收藏、编辑 revision 或原图。PATCH 批次 1–20 项、无重复、全部属于 run，事务原子；expectedVersion 不匹配返回 409 VERSION_CONFLICT。version 仅随成功决策 PATCH 增加，分析成功/失败/取消/重试不增加。允许运行中、部分失败或取消的 run 做人工决策；失败项同样可标记。后台不自动接受推荐或跳过其他项。

## 迁移与数据保留

003_local_culling.sql 增加 culling_run、culling_run_item、复合外键所需唯一索引及 ANALYZE 类型触发器。数据库约束绑定 run/project、photo/project、job/photo/project、analysis/photo，拒绝跨照片/项目引用和非 ANALYZE job。现有 photo_analysis 唯一约束保持不变，旧 selection_group 等历史数据保留。

Database 支持 v1→v2→v3；升级 v3 前通过 VACUUM INTO 创建 backups/pre-v3-UUID.db，BEGIN IMMEDIATE 内执行迁移和 foreign_key_check/integrity_check，通过后 COMMIT，失败 ROLLBACK 并保留备份。v1→v2 的备份流程保留，v3 不关闭外键。系统 health.databaseVersion=3。

迁移测试覆盖历史照片/revision、收藏组织、旧 analysis/selection、导出历史保留，以及 v3 注入失败回滚、备份与重新打开恢复。

## 实际变更文件

- database/migrations/003_local_culling.sql
- backend/src/main/java/cn/digitaltart/studio/Culling.java
- backend/src/main/java/cn/digitaltart/studio/CullingAnalysis.java
- backend/src/main/java/cn/digitaltart/studio/CullingController.java
- backend/src/main/java/cn/digitaltart/studio/Database.java
- backend/src/main/java/cn/digitaltart/studio/Jobs.java
- backend/src/main/java/cn/digitaltart/studio/ApiController.java
- backend/src/test/java/cn/digitaltart/studio/CullingGroupingTest.java
- backend/src/test/java/cn/digitaltart/studio/CullingIntegrationTest.java
- backend/src/test/java/cn/digitaltart/studio/MigrationIntegrationTest.java
- backend/R2-CULLING.md
- backend/verification/r2/java-tests.json
- backend/verification/r2/surefire/TEST-cn.digitaltart.studio.*.xml（7 份）

## 验收覆盖与集成边界

真实 Java 测试使用临时 SQLite、真实 PNG 与文件 SHA-256、数据库重新打开和 MockMvc/LocalSecurity；验证原子创建/故障回滚、幂等、每次新 run 新 ANALYZE、分析唯一记录复用、严格负面校验、失败/取消/过期租约、手动与自动重试、组稳定性和完整链匹配、人工决策冲突和重启持久化、原始 PROXY、能力状态和 HTTP 状态。测试通过不等于实际 Python worker 输出质量或真实浏览器整链已通过。

主方待验收：启动独立 R2 后端/worker 并执行 scripts/verify-culling.mjs 与合并后的 R1 回归；真实失败→retry→原 item 更新→完成；真实取消与 worker 离线策略；浏览器刷新/重启恢复、选入编辑器和实际导出；真实 EXIF/ICC/透明/RAW 样本与不同编码重复照片；原图 hash 保持。打包由主方负责。

已知接口注意点：POST create/replay 为 201，现有 retry 为 202、cancel 为 200；离线 create 503 与离线 retry 可排队策略不同；同算法版本同唯一键但结果改变会 409，需要修正 worker 一致性或按契约协调版本，不能静默覆盖；正在取消的 job 要等待 worker 确认/lease 回收才计为取消终态；存在运行项时 groups=[] 属于约定行为。没有已知未修复的后端测试失败。Java 不对本地统计结论作语义识别或真实工作室选片质量保证。
