# M1 实施合同

2026-11-23：用户已授权开始开发。本文件约束第一阶段可运行版本，完整规划仍见 outputs/project-plan；未实现的能力必须明确标记。

## 目录职责
- 主 Agent：contracts、根启动/环境脚本、集成验证、运行说明与规划状态。
- A：backend、database/migrations；Java17 / Spring Boot3.5.16 / SQLite，唯一数据库写入方。
- B：frontend；Vue3+TypeScript+Pinia+Vue Router，新首页和双模式共用编辑状态。
- C：worker；Python CPU 图像引擎、RAW、真实缩略图/预览/导出，独立子进程与租约心跳。

## 本次完整闭环
创建项目→1–20张真实 JPEG/PNG/RAW 导入→异步解码/缩略图→选图→v2基础调色/裁剪/90°旋转/翻转→草稿预览→保存不可变版本→撤销/恢复→固定版本批量导出 JPEG/PNG。
RAW 解码依赖 rawpy；没有实拍样本时必须标记未完成相机兼容性验收。生成式AI、磨皮/塑形/抠图、曲线/HSL/图层、100%瓦片等本次未实现部分明确不可用。不得用CSS滤镜或纯色占位冒充已生成图像。

## 基线约束
- 现有 schema.sql 完整作为001，实际追加002以支持 recipe_version2、photo_organization/导入分组，不能覆盖v1历史。
- 002重建表在离线维护连接完成，保留触发器/外键/旧数据，校验 foreign_key_check/integrity_check。
- 所有编辑使用 outputs/project-plan/02-数据库与接口.md 的 recipe v2；M1只实现一个 BASIC_COLOR@1 节点和 framing。其他字段保留空/默认；非默认未支持功能返回错误，不能忽略。
- 默认 pipelineVersion=dual-v2，decode.profileId=raw-linear-srgb-v1，decoderVersion=cpu-m1；原始 source 由服务生成。
- BASIC_COLOR参数：exposureEv[-5,5]；temperatureOffset/tint/contrast/highlights/shadows/saturation[-1,1]，默认0。
- framing：crop归一化且不越界，先裁剪、顺时针rotateQuarterTurns0..3，再flipX/flipY。
- 预览参数和导出参数通过同一Python引擎；最长边1600预览，完整分辨率导出，8bit sRGB，PNG保留透明，JPEG显式白底。
- 星标/收藏有独立version，不更改图像历史；编辑/历史使用If-Match乐观锁。
- 模式切换不丢草稿、选图、选集或任务；保存/跳历史前禁止静默覆盖草稿。
- 所有API正常为 {data, requestId}，错误为 {error:{code,message,retryable,details},requestId}。请求体camelCase。
- Java监听127.0.0.1:8080；Vite127.0.0.1:5173代理/api与/internal禁止前端访问；生产Java托管前端静态文件，hash路由。
- 会话bootstrap返回nonce；外部写请求头X-Studio-Nonce；Host/Origin限本机端口，内部Bearer token独立，不返回浏览器。
- STUDIO_DATA_DIR指定数据目录；STUDIO_WORKER_TOKEN由启动器随机生成并传给Java及Python；开发者直接启动未设置token应明确提示不可领取任务，不输出凭证。
- worker任务包含job{id,type,photoId,revisionId,request},attemptId,leaseToken,deadline,input{storageKey,...},outputPrefix；仅使用data下安全storageKey。
- worker登记/claim/heartbeat/complete/fail/cancelled按02文档路由；输出{role,tempKey,sha256,size,mime,width,height}，INGEST元数据通过metrics.metadata传回。具体对象字段由A在backend/API.md冻结，B/C以该文件和代码为准。
- 同时一个重计算任务；心跳5秒，租约30秒，最多3次；重启/过期回收，取消与完成竞争正确处理；Python不访问SQLite。

## 验证责任
A：真实SQLite迁移/版本分支/乐观锁/导出快照/任务租约/路径与Origin校验测试。
B：typecheck+生产build；真实接口使用、不伪造成功；画布/窗口适配/错误状态。
C：像素结果/透明度/尺寸/EXIF/路径限制/不支持算子测试，断开worker错误清晰。
主 Agent：真实HTTP导入→预览→编辑历史→导出并检查输出像素，浏览器联调与多尺寸截图，统一README和启动停止脚本。
