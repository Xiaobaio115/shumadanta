# 数码蛋挞 · M1 后端

本模块负责项目、照片资源、不可变编辑历史、导出任务和本机 worker 调度。图像像素由 Python worker 计算；Java 是 SQLite 的唯一写入方。接口定义见 [API.md](API.md)，验证证据见 [VALIDATION.md](VALIDATION.md)。

## 运行

要求 Java 17、Maven 3.6.3+。项目固定 Spring Boot 3.5.16 和 sqlite-jdbc 3.54.1.0。以下命令在本目录运行：

~~~powershell
mvn verify
$env:STUDIO_DATA_DIR = [IO.Path]::GetFullPath('../data')
[IO.Directory]::CreateDirectory($env:STUDIO_DATA_DIR) | Out-Null
$tokenBytes = New-Object byte[] 32
$rng = [Security.Cryptography.RandomNumberGenerator]::Create()
$rng.GetBytes($tokenBytes)
$rng.Dispose()
$env:STUDIO_WORKER_TOKEN = [Convert]::ToBase64String($tokenBytes)
java -jar target/studio-backend-0.1.0.jar
~~~

开发时可运行 StudioApplication.main，或 mvn spring-boot:run。服务只绑定 127.0.0.1:8080。STUDIO_DATA_DIR 默认 ./data（相对启动目录），集成启动器应始终传绝对路径。Java 与 Python 必须继承同一数据目录和同一个随机 worker token；凭证不能进入浏览器或源码。缺少 token 时业务接口仍可查看，内部 worker 接口明确返回 503。

前端开发访问 127.0.0.1:5173 并代理 /api；Host/Origin 允许 localhost/127.0.0.1 的 8080、5173 两端口。生产静态文件复制到 classpath:/static 或由主启动器传 spring.web.resources.static-locations。后端 JAR 当前不自动构建、拷贝 frontend/dist；这一步由主 Agent 的统一打包负责。hash 路由无需 SPA 服务端路由回退。

## 代码结构

- ApiController / WorkerController：浏览器与内部 worker HTTP 协议。
- LocalSecurity / Errors：localhost 校验、会话 nonce、独立 Bearer token、统一错误。
- Catalog / Recipe：资源、筛选、组织标记、严格 v2 配方、历史分支、固定版本导出。
- Jobs：单任务调度、优先级、租约、取消、重试与完成登记。
- Database：连接串行化、事务、数据库锁、001/002 迁移和完整性校验。
- Store / StorageRecovery：受控 storageKey、文件校验、缺失标记及孤立文件隔离。

## 数据与恢复

001 与 outputs/project-plan/schema.sql 的原始字节一致。首次启动先创建 v1，再应用 002；现有 v1 会在 backups/pre-v2-UUID.db 生成一致性备份。002 在关闭外键检查后开启维护事务，重建 edit_revision，保留旧 JSON 原文、哈希、父子关系、当前版本和不可变触发器，增加 organization/import 分组；提交前执行 foreign_key_check 与 integrity_check。v1 合法旧 JSON 不被强行升级；新 v2 必须含匹配的 schemaVersion。

迁移失败回滚并释放连接/进程锁。每个数据目录只允许一个 Java 后端持有 backend.lock。SQLite 使用 WAL、busy_timeout；正常业务写操作统一 BEGIN IMMEDIATE。编辑和组织使用独立乐观锁，版本冲突返回 409，缺少 If-Match 返回 428。

worker 心跳 5 秒、租约 30 秒；异常最多尝试 3 次，退避 2/10 秒。取消与完成在数据库事务内串行检查；旧 attempt 提交被拒绝。后端重启回收运行中租约；CANCEL_REQUESTED 直接转 CANCELLED。主启动器重启整套服务时应先停止旧 worker 进程树，避免旧进程尚未退出时启动第二套计算进程。

产物先在 tmp/jobId/attemptId 生成，Java 验证角色、路径、SHA256、字节数、图像格式与头部尺寸后移入正式 renders/exports，再登记数据库。导出格式与完整分辨率构图尺寸必须匹配固定版本。此处结构检查不等于 Java 再执行完整像素解码；实际编码由 worker 负责。

启动时检查已登记文件是否存在，缺失标记 MISSING；originals/renders/exports 中未登记文件保留到 quarantine/orphans/UUID/ 下。这样中断事务遗留文件可以恢复检查，不会直接删除源文件。tmp 里的旧 attempt 文件保留；M1 尚未实现定期磁盘配额清理，集成层应提供后续清理策略。

## 验证

~~~powershell
mvn verify
$env:PYTHONUTF8 = '1'
& '../.venv/Scripts/python.exe' scripts/smoke_http.py
~~~

smoke_http.py 要求已安装 worker 的依赖、已构建 JAR，以及项目共享 assets/samples。它在 backend/target/http-smoke-UUID 中生成独立数据库、日志和图像，只启动和停止自己创建的后台 Java/Python 进程。8080 被占用时拒绝执行；不会接管其他实例。任务使用真实 HTTP 与真实 CPU 图像计算，结果保存在 report.json。

当前 Windows Codex 沙箱曾导致 Maven 测试编译器无法读取同目录应用类，以及 Java 真实路径访问失败；相同命令在已授权的沙箱外运行通过。普通本机终端无需额外配置，也不需要修改应用的安全校验。

## M1 边界

支持 BASIC_COLOR@1 七参数、裁剪/旋转/翻转、PNG/JPEG 预览与导出。v1 历史可读，但 M1 不重新渲染 v1。RAW 解码器可登记，实际相机兼容性仍待实拍样本验收。无生成式 AI、GPU、人像精修、曲线/HSL、局部蒙版/图层、SSE、100%瓦片；接口能力状态不会把它们标记为已完成。

每次预览都会生成新任务，尚无持久预览缓存复用。列表分页保证游标顺序，但当前过滤包含逐照片状态查询，尚未做大型图库性能验收。API 面向本机受控工作目录；不承诺抵御其他本机恶意进程在校验期间替换文件的完整 OS 隔离。
