# 开发 Agent C：M1 独立图像处理模块

分配日期：2026-11-24。主聊天已授权开发；用户希望能够在本聊天自行启动本任务。收到分工先待命，用户在本聊天说“开始开发”或“继续”后执行下面的完整任务，不再重复需求确认。

## 写入范围
仅 studio-app/worker。主 Agent 维护共享contracts、根启动脚本和联调，A负责backend/database，B负责frontend。不得直接打开/修改SQLite，不修改其他Agent目录，不创建其他聊天或子Agent。需要合同调整记录在worker/INTEGRATION.md，交主Agent协调。

## 必读与环境
读取studio-app/contracts/M1-implementation.md、studio-app/backend/API.md、outputs/project-plan/02-数据库与接口.md、03-模型与推理服务.md。真实任务协议以backend/API.md为准。
项目专用Python3.12.13：studio-app/.venv/Scripts/python.exe；uv可用。主Agent正在安装Pillow12.0.0、NumPy2.3.5、rawpy0.28.0、requests2.32.5、pytest9.0.1、psutil7.1.3；先检查实际安装状态再补依赖，不改全局Python。锁定requirements.txt，必要时拆开发依赖。零云费用、CPU运行，不下载AI权重。
入口统一为：在studio-app/worker执行 ../.venv/Scripts/python.exe -m studio_worker。
环境变量：STUDIO_DATA_DIR、STUDIO_API_URL（默认http://127.0.0.1:8080）、STUDIO_WORKER_TOKEN。token不打印日志，不能传入浏览器；缺失明确报错。

## 真实图像引擎
1. JPEG/PNG用Pillow验证、解码、EXIF方向归一；RGBA透明保留。RAW通过rawpy实际解码，使用相机白平衡/明确sRGB策略，处理LibRaw方向，避免双旋转。元数据报告方向归一后的源宽高、原EXIF orientation1..8、format/isRaw、可选相机/镜头。不把内嵌JPEG当RAW完整解码。
2. INGEST生成真实THUMBNAIL最长边320与PROXY最长边1600。不可放大低分辨率样片；透明预览用PNG，其他可JPEG。
3. PREVIEW与EXPORT调用同一配方引擎：schemaVersion2/pipelineVersion dual-v2/decoderVersion cpu-m1；严格识别BASIC_COLOR@1：exposureEv[-5,5]，temperatureOffset/tint/contrast/highlights/shadows/saturation[-1,1]。明确实现像素语义和算子顺序，曝光采用线性光，保证默认参数不会无故损坏图片。
4. framing先crop（归一化方向归一后的源坐标）、再顺时针90°rotateQuarterTurns、再flipX/flipY；导出维度可推导，裁剪端点和取整固定。顺序与前端合同一致。
5. PREVIEW最长边64–1600；EXPORT完整分辨率JPEG/PNG，JPEG明确白底合成及quality、PNG保留alpha，输出标明8bit sRGB；正确处理已嵌入ICC或明确拒绝不支持色彩情况，避免静默错色。RAW线性数据、gamma及调色顺序文档化。
6. 非默认未支持节点/未知配方版本/非法参数直接错误，不能静默跳过。v1历史暂不渲染，保持明确不支持。

## Worker协议与可靠性
- supervisor登记runtime、真实decoders/capabilities，循环claim；无任务data=null，适度轮询并刷新在线状态。
- 一次只有一个子进程做图像解码/渲染；supervisor独立每5秒heartbeat，租约30秒。不在长解码线程内发心跳。
- 子进程仅拿必要任务和数据路径，不持有HTTP token；supervisor负责完成/失败/取消提交。
- cancelRequested时终止/等待子进程退出，再POST cancelled；旧进程未退出不得领取下一任务。
- 断连、401、STALE_ATTEMPT、租约到期等正确停止子进程，禁止提交过期产物；网络超时有界、重连重登记，退出清理子进程。
- 输出必须写进已获准outputPrefix，以outputs[{role,tempKey,sha256,size,mime,width,height}]提交。INGEST metadata放metrics.metadata。Java负责接收后正式落盘和写数据库。
- 路径解析拒绝绝对路径、..、符号链接/重解析点逃逸；输入文件按合同校验sha256/size；限制最大像素/文件大小/内存，无法承受的大图明确报错。M1可设置保守默认并文档化，不能无限内存分配。
- 进度只报告实际阶段/完成度，不使用虚假定时增长。

## 验证与交付
单元/集成测试至少验证：默认调色、曝光像素改变、alpha不变、裁剪/旋转/翻转和EXIF尺寸、不支持节点、损坏图片/过大图片、路径越界、输出哈希清单。用受控本机HTTP服务测试领取/心跳/取消/过期/断连；真实Java服务可用时联调，其他情况说明尚未跑全链路。
共享样片studio-app/assets/samples用于本地验证，保留署名。没有真实相机RAW样本时明确“解码器已接入，但具体相机RAW尚未验收”，不伪造RAW成功测试。
写worker/README.md（运行/算子语义/资源上限）和worker/INTEGRATION.md（实现/测试/限制），运行pytest和模块启动检查。完成后报告改动路径、实际验证结果，等待主Agent集成。
