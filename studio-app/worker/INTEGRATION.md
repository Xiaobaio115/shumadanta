# Agent C · 图像模块交付与集成记录

## R1 本轮验收完成（2026-11-25）

详见 [R1完整报告](verification/R1-ACCEPTANCE.md)，含准确计时/采样口径、环境、超时和资源门槛、全部证据路径与限制。

- 6000×4000 合成JPEG/PNG各4任务 + 20张小/中图各4任务：**88/88任务、110产物通过**，22张原图SHA256/size/mtime/尺寸均不变。两张24MP门槛通过后才开始串行20张。24MP基线进程树采样峰值352.67MiB；串行峰值109.39MiB。
- 真实发现并局部修复Windows Python启动链RSS低估：**生产仅改 `studio_worker/process.py`**，根PID统计改为根+递归后代总RSS，用于既有峰值字段及内存门槛。协议/图像处理/requirements不变。修复后24MP复测8/8成功，峰值354.06MiB；源hash与10个产物解码像素hash和基线一致。
- 完整原131套件只跑一次，**131 passed in 20.58s**（修复前）；新增2项在修复前均复现失败，修复后相关**37 passed in 22.61s**。最终收集133项；没有重新执行完整133套件。
- wall包含真实子进程生命周期及采样竞争，未扣采样开销。RSS仅任务进程树，不含benchmark父进程/采样器内存；20ms为目标sleep，实际最大间隔基线421.515ms/复测299.135ms，可漏短峰。资源预算2GiB，任务超时300秒，进入批处理前验证80%预算及可用RAM门槛；细节见完整报告。
- 合成图不表示真实RAW、人像效果或实时预览质量；24MP八层蒙版预览实测23.8–47.1秒。全程只写worker，不操作8080、默认data或其他Agent目录，不发送聊天消息。
- 本轮结束后冻结worker。主线打包仅取 `studio_worker/**` 运行源码及 `requirements.txt`；不含 `.test-data`、verification、tests、性能脚本或合成输入。

## 既有 M1 记录（以下为历史，R1状态以本节及链接报告为准）


追加实现（2026-11-25）：手动椭圆/线性渐变的局部曝光已纳入配方校验与共用预览/导出处理，见 [契约](../contracts/M3-manual-masks.md)。下文为 M1 交接记录，其中“局部蒙版未实现”是当时状态。

日期：2026-11-25（Asia/Shanghai）。写入范围仅 `studio-app/worker`。本模块完成实现、单元/受控 HTTP/真实子进程验证和共享 PNG 样片验证，供主 Agent 接入。不表示完整产品、真实 Java 业务链路或相机 RAW 兼容性验收通过。

## 交付内容

| 范围 | 已完成行为 |
|---|---|
| 解码 | JPEG/PNG 实际像素、EXIF 1–8 归一、透明度、ICC→sRGB、rawpy/LibRaw 完整 RAW 解码接入 |
| 配方 | 严格 v2 / dual-v2 / cpu-m1，BASIC_COLOR@1 七参数，裁剪/顺时针旋转/翻转 |
| 产物 | 真实 THUMBNAIL/PROXY/PREVIEW/EXPORT，尺寸/哈希清单、8-bit sRGB、PNG 透明/JPEG 白底 |
| 调度 | register/claim/heartbeat/complete/fail/cancelled；一次一个重计算进程；完成清单重试 |
| 可靠性 | 租约看门狗、取消先停进程、断连/401/过期不提交、超时、进程内存限制、启动错误清晰 |
| 存储 | originals 输入完整性校验；仅分配的 attempt 临时目录输出；拒绝路径逃逸/重解析点/硬链接 |
| 运行入口 | `../.venv/Scripts/python.exe -m studio_worker`，运行时检查 `--check`，requirements 固定版本 |

入口、环境变量、像素公式、裁剪取整及限制详见 `README.md`。本次不改 backend/database/frontend/contracts 或工程根启动脚本，不打开 SQLite。

## 实际验证

本机 Windows / Python 3.12.13；Pillow 12.0.0、NumPy 2.3.5、rawpy 0.28.0、LibRaw 0.22.2、requests 2.32.5、psutil 7.1.3、pytest 9.0.1。

2026-11-25 在 worker 目录执行：

```powershell
$env:PYTHONUTF8='1'
& '../.venv/Scripts/python.exe' -m compileall -q studio_worker scripts
& '../.venv/Scripts/python.exe' -m pytest --basetemp='.test-data/final-1' -q --tb=short --maxfail=3
& '../.venv/Scripts/python.exe' -m studio_worker --check
& '../.venv/Scripts/python.exe' scripts/smoke_samples.py
```

结果：**115 passed in 18.41s，无跳过/失败**；compileall 成功；`--check` 成功输出 JPEG/PNG/RAW，RAW 相机验收仍为 UNVERIFIED。重复测试可直接 `pytest -q`，或使用新的专用 basetemp 子目录。

| 测试组 | 数量 | 实际覆盖 |
|---|---:|---|
| 图像与存储 | 80 | 默认像素、+1EV 线性曝光、七参数、alpha、JPEG 白底、EXIF、构图顺序、尺寸、配方拒绝、哈希、ICC/gamma/16-bit PNG/CMYK、损坏/过大图、RAW 适配器/损坏真实解码、路径与链接 |
| 协议与进程 | 15 | 本机受控 HTTP + 真子进程；登记/空任务/领取/心跳/提交；取消先退出；STALE/401/断连；超时/退出；重复清单；完成取消竞争；重登记；CLI |
| 可靠性补充 | 20 | 畸形 claim/heartbeat、阻塞心跳、本地租约、慢速正文总超时及线程释放、超大/压缩/坏 JSON 响应、非 JSON 401、启动失败脱敏、Windows 内存硬上限、父进程强制退出后子进程清理、真实 JPEG EXIF |

受控 HTTP 服务不是 Spring Boot 后端。模拟阻塞解码使用真实 OS 子进程 sleep，测试的仅是生命周期；未伪造 RAW 解码成功。

### 共享真实样片

执行 `scripts/smoke_samples.py`：3 张样片 × INGEST/PREVIEW/PNG EXPORT/JPEG EXPORT，共 **12 个任务、15 个产物**，全部成功。校验实际尺寸、SHA256/size、嵌入 ICC、+1EV 像素变化/均值提高、原图哈希保持。

| 样片 | 归一源尺寸 | 缩略图 | 代理/预览/完整导出 |
|---|---|---|---|
| astronaut.png | 512×512 | 320×320 | 512×512 |
| coffee.png | 600×400 | 320×213 | 600×400 |
| chelsea.png | 451×300 | 320×213 | 451×300 |

本轮详细清单和生成文件保存在 `.test-data/sample-smoke-df91ed7f/report.json`，该目录为忽略的本机验证数据。复制的 `SOURCE-ATTRIBUTION.md` 保留上游署名；共享原图未改动。可用脚本生成新的独立报告，不依赖固定测试目录。

这些小样片只用于像素/编码/协议验证，不能代表专业人像修饰、24MP吞吐量、特定相机 RAW 或生成式 AI 效果。

## 接入要点（供主 Agent / A / B）

1. 启动顺序为 Java → worker，STUDIO_DATA_DIR 和 STUDIO_WORKER_TOKEN 一致。token 不进入前端。内部 HTTP 要返回未压缩 `{data:...}` JSON；当前 worker 发送 `Accept-Encoding: identity`。
2. INGEST request 必须含 `pipelineVersion:dual-v2`。返回 THUMBNAIL/PROXY 两个文件，源尺寸/方向/format/isRaw 放在 `metrics.metadata`，不是独立 metadata 顶层字段。源的 orientation 保留原值，图像已经完成归一。
3. PREVIEW / EXPORT 固定 recipe/source。source.photoId、originalSha256、orientation 与实际源文件吻合；不使用显示文件名去读磁盘。PREVIEW 的 renderKey/draftHash/basisRevisionId 由业务层管理，worker 只执行随任务给定的完整配方，不自行重算/切换版本。
4. outputPrefix 必须严格为 `tmp/{jobId}/{attemptId}/`，ID 是规范 UUID。输出文件仍属 attempt 临时产物，只有 Java `/complete` 验证后才可发布。Python 不写业务库、不修改正式 artifact。
5. 裁剪取整采用左上 floor、右下 ceil 的半开区间；先裁剪再顺时针旋转再翻转。前端选择框及预期导出尺寸应按 README 中同一公式计算。
6. temperatureOffset 是相对暖冷增益，不是 K 值。高光/阴影是亮度区域曝光；所有七参数默认 0。只有 BASIC_COLOR@1 和 framing 可实际执行；不得把未支持工具展示为成功。
7. 无 ICC 的兼容图片按 sRGB 假设；16-bit PNG/无 ICC CMYK 明确拒绝。前端要展示错误原因，不无限轮询或误显示成功。JPEG 预览有压缩损失，不能承诺逐像素等同 PNG 导出。
8. RAW 登记表示解码库已接入，不能将它直接解释为所有机型验收通过。runtime.rawCameraAcceptance=UNVERIFIED；没有相机白平衡会明确失败。
9. Ctrl+C/父进程退出由服务器租约恢复任务，不能伪造用户取消；断连后已经停止的旧 attempt 不会续跑。失败残留 `.part`/临时文件由主应用统一清理，不由 worker 删除其他 attempt。
10. `--check` 不连接 Java，输出的是静态默认 limits。实际运行中的内存上限可能根据可用内存更低；前端应使用登记状态，不将 `--check` 视为任务在线证明。

## 未完成验收与后续责任

- **真实 Java 端到端：待主 Agent 联调。** 本轮检查 `127.0.0.1:8080/api/v1/system/health` 连接失败，backend/target 未发现可运行 JAR；未自行修改/编译 A 的目录。建议主 Agent 完成后验证真实导入→INGEST→草稿 PREVIEW→保存版本→固定版本 EXPORT→Java 产物落盘/历史，以及 cancel/retry/restart。
- **真实相机 RAW：待样本验收。** 需覆盖实际机型、竖图方向、相机 WB、传感器尺寸、解码失败和资源限制；本轮仅合成适配器与真实库拒绝损坏文件。
- **高分辨率与性能：未形成验收数据。** 已验证预检/Windows 内存限制和任务超时，不声称已跑通所有 24MP 原图或实现实时预览。预览仍解码完整源、再缩小，未加入持久图像缓存/瓦片。
- **高级功能：不在 M1。** 生成式 AI、GPU、皮肤/五官、曲线/HSL、局部蒙版、图层、镜头矫正、16-bit 输出、100%瓦片等均未实现。
- **存储隔离边界：** 路径验证面向应用自管的本机目录；不是针对另一个本机恶意进程并发替换目录的完整 OS 沙箱。数据库唯一由 Java 操作。

未改共享合同。以上接口语义与限制已记录在 worker 文档，供主 Agent 汇总工程状态和验收。
