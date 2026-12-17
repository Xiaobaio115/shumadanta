# R43 真实 Worker 提交窗口恢复验收

日期：2026-12-03。当前选中网页构建 `b7168046012e25f5076dd97c3b65ea69e4fdf31432c323c38ae03000a21bec16`。新增脚本与证据，产品代码、Worker、数据库结构及交付包均未修改。阶段 2、3 开放，阶段 4 未开始。

## 方法与边界

通过无头 Edge 操作真实网页，隔离后端与未修改的 CPU Worker 使用随机本机端口和独立数据目录。仅本机代理暂扣、丢弃或转发真实 `/complete` 请求/回执；没有伪造服务端结果、注入 store 或写数据库。SQLite 以 `mode=ro` 读取照片、版本、attempt 和 artifact。

使用随项目提供的 CC0 咖啡样片，故障点位于 INGEST 已产生图像输出而尚未提交的窗口。租约为实际 30 秒，等待真实到期；只终止经 PID、创建时间和父子关系校验的本轮进程。完成请求凭据仅存于运行内存，报告保留 attemptId、请求体 SHA 与响应状态。

## 最终结果：7/7 组

| 项目 | 操作与实际结果 |
|---|---|
| W01 | 网页导入产生真实 QUEUED，0 版本、0 发布产物 |
| W02 | Worker 输出就绪后暂扣提交；网页取消成为 CANCEL_REQUESTED，释放后的完成请求获 409；Worker 确认 CANCELLED，无版本/产物 |
| W03 | 网页重试后在提交前终止 Worker；同一 job 真实租约到期后恢复，耗时 33.264 秒；旧 attempt 为 EXPIRED/LEASE_EXPIRED，新 attempt 成功；一张照片一个版本，发布产物全部属于新 attempt |
| W04 | 重放过期 attempt 的真实完成清单，409 STALE_ATTEMPT；已提交账目不变 |
| W05 | 后端完成成功但丢弃回执，Worker 重发相同 body SHA；两次请求均实际得到后端 200；一个成功 attempt、一个版本，各 artifact role 唯一 |
| W06 | 网页请求取消后、Worker 确认前终止 Worker；租约到期恢复为 CANCELLED，没有新 attempt、没有版本/产物 |
| W07 | 真正重启后端和 Worker，等待实际注册及领取任务返回空；账目不变，网页显示两完成两取消，共两个版本 |

W07 的四份已发布图片已按数据库 storage_key 读取并逐文件匹配 SHA256；两张完成照片各一个版本。源图片、前端源码、Worker 源码/字节码、正式 data、backend/target、frontend/dist 均保持不变。页面错误为 0；自有进程清理完成，后端与代理端口释放。专业与轻松布局沿用现有差异。

## 证据与复现

- [最终报告](../.run/r43-worker-recovery-cb5b5889-49f1-4143-a6c0-3a68d5acc7f3/report.json)、[固定运行脚本](../.run/r43-worker-recovery-cb5b5889-49f1-4143-a6c0-3a68d5acc7f3/runner.mjs)、[验收入口](../scripts/verify-r43-worker-recovery.mjs)。
- [重启后的任务截图](../.run/r43-worker-recovery-cb5b5889-49f1-4143-a6c0-3a68d5acc7f3/recovered-task-history.png)、[运行中取消截图](../.run/r43-worker-recovery-cb5b5889-49f1-4143-a6c0-3a68d5acc7f3/running-cancel-acknowledged.png)。
- [产物和源码核对](../.run/r43-worker-recovery-closure-01/publication-audit.json)。
- [首轮中间报告](../.run/r43-worker-recovery-59b3e207-1d3d-4af6-bbf8-a69f5506e795/report.json)保留原验收范围；最终脚本进一步等待 Worker 注册/空 claim 和第二次实际后端 200。两轮不重复计数。

复现入口：`node scripts/verify-r43-worker-recovery.mjs .run/r43-reliability-f17567fb-359a-4e65-851f-bd91305209ba/report.json`。脚本只使用隔离数据、隐藏服务和无头 Edge；本次闭环没有再次执行该验收。

当前构建的任务中心网页7组与本补充7组共14组，启动9项另计。前端1825、相关43、后端1259精确输入继承、Worker2441历史全量沿用原报告；本补充没有重建或重跑全量。

## 未关闭的范围

不能由本报告推断重负载图像计算中途崩溃、全部 EXPORT/ARCHIVE/磁盘故障、多人/RAW/发丝画质或独立人工体验通过。真人回执新增0，闭眼质量仍未接受，阶段2–3整体仍开放。剩余工作只补未覆盖项，不重复已通过场景凑数量。
