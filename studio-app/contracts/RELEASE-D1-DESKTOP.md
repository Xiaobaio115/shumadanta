# D1 桌面封装契约（Tauri 2 + 本机服务）

目标：把已经通过 R1–R13 验收的本机 Web 应用封装成一个可以在 Windows 上双击安装、双击启动、关闭后不残留进程、卸载后仍保留作品的桌面软件。D1 不改变任何修图算法与业务语义，只替换"启动方式"和"照片入口"。

## 交付物

| 交付物 | 路径 | 说明 |
|---|---|---|
| 桌面主程序 | `src-tauri/target/release/digital-tart-desktop.exe` | 免安装直接运行（需要同目录 `resources/`） |
| 安装器 | `src-tauri/target/release/bundle/nsis/数码蛋挞_0.1.0_x64-setup.exe` | NSIS，按当前用户安装，无需管理员 |
| 运行时清单 | `src-tauri/resources/runtime/manifest.json` | Python / JRE / worker / JAR 的来源与体积 |
| 启动页 | `frontend/public/splash.html` | 内置资源，先于后端就绪显示 |

## 运行架构

1. Tauri 窗口先加载内置 `splash.html`，显示启动进度。
2. Rust 侧启动 Java 后端（`--server.port=17890 --server.address=127.0.0.1`）与 Python worker，二者都指向同一个 `STUDIO_DATA_DIR` 与同一枚 `STUDIO_WORKER_TOKEN`。
3. 轮询 `/api/v1/system/health`，`status=UP` 后把窗口导航到 `http://localhost:17890/`。
4. 之后的界面与浏览器版本完全一致：同一个 SPA、同一套 API、同一份 SQLite。

端口固定为 `17890`，只绑定 `127.0.0.1`。启动前先尝试 `TcpListener::bind`，被占用时直接给出中文提示，不静默换端口（避免旧进程与新进程抢同一份数据目录）。

### 路径约定

| 用途 | 路径 |
|---|---|
| 安装目录 | `%LOCALAPPDATA%\Programs\数码蛋挞`（NSIS currentUser） |
| 程序资源 | `<安装目录>\backend`、`<安装目录>\worker`、`<安装目录>\runtime` |
| 用户数据 | `%LOCALAPPDATA%\cn.digitaltart.studio\data` |
| 运行日志 | `%LOCALAPPDATA%\cn.digitaltart.studio\logs\backend.log`、`worker.log` |
| Python 字节码 | `%LOCALAPPDATA%\cn.digitaltart.studio\data\cache\pycache` |

用户数据永远不写进安装目录：卸载程序删除程序文件时不会碰到作品与编辑记录。

### Windows 路径坑

Tauri 在 Windows 上返回带 `\\?\` 前缀的扩展长度路径，Java 启动器无法用它打开 `-jar`。`plain()` 统一剥离前缀，`resolve_jar / resolve_worker / resolve_python / resolve_java` 四处都会先归一化再判断文件是否存在。

## 进程生命周期

- Java 与 worker 都加入同一个 Windows Job Object，主进程异常退出时由内核兜底清理。
- 正常退出时对子进程调用 `terminate_tree`（`taskkill /T /F`），连带清理 worker 派生的子进程。
- 后台每 2 秒检查一次子进程；任一个退出就弹出中文提示并退出应用，避免留下一个"界面还在但引擎已死"的假界面。
- 后端 120 秒内没有进入健康状态时，回收子进程并把日志尾部贴进错误提示。

## 原生照片入口

三个入口共用一条导入链路，不存在第二套业务：

| 入口 | 实现 |
|---|---|
| 顶部「打开照片」按钮 | `plugin-dialog` 选择文件 → `import_paths` |
| `Ctrl+O` | 同上传 |
| 拖入窗口 | `getCurrentWebview().onDragDropEvent` → 同上传 |

`import_paths`（Rust）只做两件事：读取本机文件、以 multipart 调用既有 `POST /api/v1/projects/{id}/imports`。它不解析图片、不复制业务逻辑、不绕过幂等键。

- 每次 1–20 张，单文件上限 100 MB，扩展名白名单与前端一致（JPEG/PNG/DNG/CR2/CR3/NEF/NRW/ARW/SRF/SR2/RAF/RW2/ORF/PEF/SRW/RAW）。
- 落点项目：当前打开的项目；没有当前项目时复用最近一个名为「桌面导入」的项目，只有当它不存在时才新建。

### 远程页面的 ACL

界面运行在 `http://localhost:17890`，属于 Tauri 的"远程来源"，因此自定义命令必须显式授权：

- `src-tauri/permissions/desktop.toml` 声明 `allow-desktop-commands`，允许 `desktop_info` 与 `import_paths`。
- `src-tauri/capabilities/default.json` 引用该权限，并把 `remote.urls` 限定为 `http://localhost:17890/*`。

漏掉这一步的表现是全部 UI 正常、只在点「打开照片」时报 `Command import_paths not allowed by ACL`。

## 安装与卸载

- NSIS，`installMode: currentUser`，不需要管理员权限，语言为简体中文与 English。
- 安装目录里包含 `backend/`、`worker/`、`runtime/`、主程序与 `uninstall.exe`。
- 卸载删除程序目录；`%LOCALAPPDATA%\cn.digitaltart.studio\data` 保留。
- Python 以 `PYTHONDONTWRITEBYTECODE=1` 运行，不再向安装目录写 `__pycache__`，否则卸载会留下无法删除的残留目录。

## 诚实的边界

- 只交付 Windows x64；没有 macOS/Linux 构建，也没有代码签名证书，首次运行可能出现 SmartScreen 提示。
- 没有自动更新通道（`__TAURI_BUNDLE_TYPE` 未写入时 updater 不工作），升级方式是安装新的安装包覆盖。
- 端口固定 `17890`，同时运行两份数码蛋挞会得到明确的端口占用提示，而不是并行运行。
- 安装器首次构建需要联网获取 NSIS 工具链；已构建好的安装器本身完全离线可用。
- D1 只解决"装得上、打得开、照片进得来、关得干净、卸载不丢作品"，不代表 M3 语义分割或 M4/M5 能力已经完成。

## 验收

- 安装到自定义目录后，`backend/`、`worker/`、`runtime/` 与源资源逐字节一致。
- 从安装目录启动后 `/api/v1/system/health` 返回 `UP`、`workerOnline=true`、`databaseVersion=3`。
- 已有项目与照片在重启、卸载、重装后仍然存在。
- 关闭应用后没有残留的 java / worker 进程，`17890` 释放。
- 「打开照片」「Ctrl+O」「拖入」三条入口都能真实导入并生成缩略图。
