# 开发 Agent B：M1 前端任务

分配日期：2026-11-24。主聊天已授权开发；用户希望能够在本聊天自行启动本任务。收到分工先待命，用户在本聊天说“开始开发”或“继续”后执行下面的完整任务，不再重复需求确认。

## 写入范围
仅 studio-app/frontend。主 Agent 维护根脚本、contracts、共享素材与联调；A维护backend/database，C维护worker。不要覆盖其他目录，不再创建聊天或子Agent。发现协议问题记在frontend/INTEGRATION.md供主Agent处理，不自行改后端协议。

## 必读
1. studio-app/contracts/M1-implementation.md
2. studio-app/backend/API.md（真实接入协议；如随后更新，实施前重读）
3. outputs/project-plan/06-UI重新设计方案.md（用户确认的完整UI规范）
4. outputs/project-plan/02-数据库与接口.md 的配方与跨模式状态部分
5. C:/Users/lqpp/.codex/skills/frontend-skill/SKILL.md（开始应用时告知用户）

## 技术与导航
Vue3 + TypeScript + Pinia + Vue Router + Vite，Lucide统一图标。锁定package-lock.json，提供dev/typecheck/build脚本。Node22.21.0已就绪。开发127.0.0.1:5173，仅代理/api到127.0.0.1:8080；不要暴露/internal。生产采用hash路由，Java提供静态文件。
路由 /、/creative/:projectId?、/studio/:projectId?，query携带photoId。路由之外共用project/photo/editor/selection/task/mode状态。

## 必须实现的真实闭环
- 首页：品牌、双模式入口、用户真实最近项目/照片、创建/导入操作。无项目时展示明确空状态，不捏造项目；公开样片标明样片。
- 导入1–20张真实照片，显示逐文件错误和任务结果，RAW处理等待真实worker。列表、缩略图、当前照片、星标/收藏、搜索和RAW/状态筛选接真实API。
- 专业模式：石墨深色、少量暖金强调；顶部导航、左图库、中央大画布、右折叠编辑区、底部胶片栏和状态条。助手复用右dock标签。不得做成后台卡片拼图。
- 轻松模式：浅色、大画布、底部分类工具、选中工具后展开简明参数。分类按06保留，未实现工具说明原因。模式切换保留同一照片、草稿、选集、历史与任务。
- 基础调色：曝光、色温偏移、色调、对比、高光、阴影、饱和度，与BASIC_COLOR@1完全对应。使用真实草稿预览；防抖、取消过时请求，并用photoId/basisRevisionId/draftHash/renderKey校验结果，晚到响应不能覆盖当前图。
- 构图：可用的归一化裁剪交互、顺时针90°旋转、水平/垂直翻转；与后端framing顺序一致。
- 历史：显式保存、分支历史、撤销/重做/恢复、If-Match冲突提示。不得静默丢弃草稿或在切模式时自动保存。草稿恢复记录包含照片、基线和哈希，基线不符时提示恢复选择。
- 导出：显式保存或提示草稿未提交，1–20张固定revisionId批量导出JPEG/PNG，逐任务状态、取消/重试、真实产物下载。

## 画布重点
中心容器宽高跟随剩余窗口空间，不设固定16:9；照片等比contain，不裁掉肖像。fit、指针中心缩放、拖拽/空格手形、焦点全屏/Escape、原图对比/分割/并排。统一照片与裁剪叠层坐标。原图对比以未编辑PROXY和真实编辑结果为源，几何改变导致不对齐时使用并排并明确说明。100%原分辨率瓦片尚未实现，禁止将1600px代理放大叫原图100%，可标“预览100%”。高级能力不能用CSS滤镜或同图两份冒充完成。
按1920×1080、1440×900、1366×768、1280×720、1024×768以及窄窗口检查：面板收起/抽屉，不出现全页溢出，关键操作可达。1440参考头52、项目36、左224、右304、胶片104、底栏32，画布占剩余空间。

## 未实现能力呈现
人像精修、曲线/HSL、AI追色/换背景/消除/超分、蒙版图层、文字贴纸拼图、云空间/账号等保留清晰分类与可读原因，不伪造结果/进度。AI助手可以真实列出当前可用功能和任务状态；未接语言模型需直说，不声称已理解或处理照片。
所有按钮必须真实动作或明确禁用原因，导入/处理中/失败/worker离线/保存冲突等状态可见。键盘操作、焦点、label与图片alt到位。

## 素材
共享目录 studio-app/assets/samples 提供astronaut.png、coffee.png、chelsea.png及README.md署名；可复制需要的素材到frontend/public/samples并保留署名。不把样片自动变成用户历史。需要样片体验时，用户明确点击后走真实创建/上传API。

## 完成条件
运行npm ci、npm run typecheck、npm run build；给关键跨模式草稿/晚到预览/历史冲突做有意义验证，记录实际通过和受后端/worker未启动阻碍的部分。提交frontend/README.md（如何运行）和frontend/INTEGRATION.md（实现清单/真实接口验证/限制）。报告改动文件与结果，等待主Agent集成。不要冒称完成AI或RAW兼容性验收。
