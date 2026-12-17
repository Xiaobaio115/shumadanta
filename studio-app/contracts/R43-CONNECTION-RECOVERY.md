# R43 连接恢复与引擎状态验收

日期：2026-12-03。选中网页构建 `9f43f08b384a33db8c5ce5eb8f2ae2b2252224f0ce186d3e51c8bb424e35a190`。阶段2、3继续开放，阶段4未开始。

## 问题与修复

复查上一轮截图发现引擎已参与任务，但网页还可能显示旧的离线提示；原实现10秒查询间隔本身允许暂时延迟，截图不证明永久故障。代码确认任务中心“刷新状态”只查任务、没有查健康状态；健康/连接请求没有归属保护，未知健康也被当成离线。

本轮统一三种引擎状态，刷新同时查询健康和任务。健康/连接的迟到成功及失败不覆盖最新状态；共享重连只刷新当前同一次访问的项目；释放工作区后不回填、不启动监听。最近照片缓存改为后台补齐，不延误任务更新，且不覆盖已有新缓存。保留项目、选集、筛选、草稿和历史。

## 验证

新增 `frontend/tests/workspace-connection.test.ts` 的25项回归。修复前首批18项中17项失败，最终相关五文件90/90；完整前端1850/1850（82文件）、类型检查、Vite与隔离JAR通过。后端1259继承精确输入；Worker2441为历史全量。二者全量本轮没有重跑。

| 网页检查 | 结果 |
|---|---|
| C01 | 未启动Worker时，真实排队导入和离线说明一致 |
| C02 | 暂扣真实离线健康响应，启动CPU Worker；新在线响应先到，旧响应放回后仍在线 |
| C03 | 手动刷新同时获得真实健康响应和已完成导入任务 |
| C04 | 暂扣旧健康请求，新请求成功后中断旧请求，不退回失联 |
| C05 | 当前健康传输中断时显示连接待确认；重连后曝光0.35、未保存草稿及一个正式版本保持 |
| C06 | 专业深色多面板、轻松浅色底部工具均可用，连接状态与同一草稿共享 |

启动9/9；143份前端产品输入、89份后端输入及8个内嵌网页文件与新包一致。页面异常0，正式data、旧target/dist、Worker源码及字节码保持；隐藏进程已停止，端口释放。未打开桌面版或可见浏览器。

## 证据与边界

- [完整构建](../.run/r43-reliability-85d8b66c-b193-4297-be7f-5d49864fe655/report.json)、[前端测试](../.run/r43-reliability-85d8b66c-b193-4297-be7f-5d49864fe655/frontend-tests.json)、[90项定向回归](../.run/r43-connection-closure-01/final-targeted-tests.json)。
- [网页6组](../.run/r43-connection-recovery-423a7eef-652f-46db-99fb-d10c7d7ed9a6/report.json)、[启动9项](../.run/r43-runtime-14c3ac8d-0721-4f0a-9520-345736ee2d0d/report.json)、[构建对应](../.run/r43-connection-closure-01/build-correspondence.json)。
- [连接待确认截图](../.run/r43-connection-recovery-423a7eef-652f-46db-99fb-d10c7d7ed9a6/service-unconfirmed.png)、[专业模式](../.run/r43-connection-recovery-423a7eef-652f-46db-99fb-d10c7d7ed9a6/studio-connected.png)、[轻松模式](../.run/r43-connection-recovery-423a7eef-652f-46db-99fb-d10c7d7ed9a6/creative-connected.png)。
- [首轮沙箱启动失败](../.run/r43-connection-recovery-b6f71568-55e8-459f-8c6a-46b6c0373723/report.json)保留；Java路径校验受沙箱限制，获准后使用相同产品包在隔离环境完成验收，没有降低产品路径保护。
- [验收脚本](../scripts/verify-r43-connection-recovery.mjs)：传入上面的构建报告路径运行。只延迟真实健康响应或中断传输，不注入应用store或伪造成功。

本轮使用项目自带CC0咖啡样片，仅证明连接工作流。旧版[任务响应7组](R43-TASK-OWNERSHIP.md)和[INGEST提交恢复7组](R43-WORKER-RECOVERY.md)保留原构建范围，未重复计入新包。自然人像、RAW画质、复杂发丝透明度、独立人工回执及全部运行故障仍开放。真人回执新增0，闭眼质量未接受，不能以1850项测试宣称阶段整体完成。
