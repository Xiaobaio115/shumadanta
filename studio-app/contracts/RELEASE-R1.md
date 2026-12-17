# R1 本机 Web 交付增量 — 2026-11-25

目标：在已通过的实时滤镜、手动局部曝光蒙版与基础编辑上，补齐批量交付体验、性能依据、Windows 启动入口及集成验收。本轮不代表原始完整 M3/AI 产品全部实现。

## 独占修改范围
- A：backend/**；必要时 database/migrations/**。后端批次 ZIP 下载与真实测试，不运行 clean/package，不覆盖主 JAR，不操作8080。
- B：frontend/**。任务中心批次展示与下载、状态/失败恢复，保留现有滤镜实时草稿和蒙版直接操作，不操作8080。
- C：worker/**。24MP 实测、20图串行压力与图像资源稳定性，必要的明确修复，不操作8080。
- 主 Agent：scripts/**、contracts/**、verification/**、根说明、启动入口、outputs/project-plan/**。集成与构建由主 Agent 统一进行。

## A/B 共享接口
现有 GET /api/v1/export-batches/{id} 与 items 格式保持兼容。
新增 GET /api/v1/export-batches/{id}/download：
- 所有 items 对应任务均为终态（SUCCEEDED/FAILED/CANCELLED）且至少一个成功 EXPORT 产物时，返回 application/zip，Content-Disposition attachment，文件名 digitaltart-export-{id}.zip。
- 还有非终态项：HTTP409，error.code=BATCH_NOT_READY。
- 全部终态但没有成功 EXPORT：HTTP409，error.code=NO_SUCCESSFUL_EXPORTS。
- ZIP 含成功原产物的原字节及 manifest.json；无重新渲染，失败不阻断成功文件。文件名唯一、安全，相对 ZIP 根路径；不包含系统绝对路径、token、堆栈等内部数据。每次请求使用稳定快照与原有本机安全约束。
- manifest.json：schemaVersion:1, batchId, createdAt, items:[{photoId,revisionId,outputName,state,sha256?,size?,errorCode?}]。state 与批次状态一致；成功项 sha256/size 与归档原字节一致。文件名必须对应 zip entry，不能冲突 manifest.json。
- Java 测试需覆盖未完成、全失败、部分失败、ZIP 解压/哈希、同名、安全名称与既有本机鉴权约束。

B 任务中心显示每批总数、成功/失败/取消/处理中数、单项原因和重试（复用既有 API）。所有终态且至少一项成功时启用“一键下载 ZIP”，部分失败明确只打包成功项；保留单张下载。ZIP GET可用原生 anchor，状态错误按已知 HTTP 契约解释。刷新恢复已跟踪批次。不得把模拟接口测试表述为真实Java验收。

## C 性能记录
在隔离 worker/.test-data 或 worker/verification 中生成有明确标签的 6000x4000 JPEG/PNG 合成输入，测 INGEST/PREVIEW/EXPORT（含8层局部曝光、裁剪旋转）。记录 wall time、进程树峰值 RSS、源/输出尺寸和hash、运行环境与限制；先完成单张确认内存后再串行20张小/中图验证。不冒充真实相机 RAW 或视觉质量验收。完整 worker 回归由C运行一次。若发现缺陷则局部修复并说明契约影响。

## 主 Agent 交付验收
增加可双击启动/环境检查入口、明确当前能力与未实现项；不自动安装付费服务、不改代理配置、不清理用户数据。整合后做完整构建、真实批次ZIP/清单/下载校验、现有蒙版/滤镜回归；重启默认用户应用。保留每次隔离验收的数据和报告。
