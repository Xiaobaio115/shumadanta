# R43 图库异步响应与相册筛选修复

日期：2026-12-03。验证并选择构建 `cc971c37586db2bda374e0c16c677a0aff8fd136168c23a618fe63f8e886ef16`。阶段 2、3 仍开放，阶段 4 未开始。

后续整理回执与草稿保护修复已更新当前网页。本报告 1752 项前端、6 组查询网页与 9 项启动检查保留上述构建范围；本轮未重新执行此 6 组查询网页。当前版本见 [网页选择](../verification/R43-WEB-SELECTION.md)。

## 用户可见变化

- 连续查询相册时，较早发出的慢响应不再覆盖较新的列表。
- 从项目 A 切到 B 再回到 A，前一次访问的查询结果不能回填本次图库。
- 创建相册期间改选相册或切换项目，刷新结束后保留新的选择；正常创建仍自动选中新相册。
- 切换筛选后，即使防抖加载尚未开始，旧照片结果和旧分页也不能混入新筛选。
- 旧请求失败不会覆盖当前操作提示；当前有效请求的错误仍可见。关闭项目或销毁状态后不再接纳迟到结果。

专业模式保留深色布局、相册管理、右侧专业参数和胶片栏；轻松模式保留浅色大画布、底部分类和简化控件，共享照片与相册筛选。本轮没有改动两模式的布局，也没有改动后端、Worker、数据库或图像算法。

## 实现与回归

`frontend/src/stores/workspace.ts` 增加项目访问代次、查询顺序和生命周期检查。照片查询固定发起时的项目与筛选；AbortController 用于取消传输，结果提交仍单独检查有效性。创建相册在刷新前后验证项目归属和用户当前选择。

新增 `frontend/tests/workspace-requests.test.ts` 的 12 项回归。修复前 **10 失败、2 通过**，修复后新用例全部通过；连同现有图库整理和键盘导航用例，定向 **35/35**。前端全量 **1752/1752，76 文件**，类型检查、Vite 和隔离 JAR 构建通过。后端 **1259 项继承精确相同输入的报告，本轮未重跑 Java 测试**；Worker 全量 **2441 项保留此前证据，本轮未重跑全量**，本轮网页流程确实运行 Worker 完成导入。

[修复前复现](../.run/r43-library-requests-work/before-tests.json) · [定向回归](../.run/r43-library-requests-work/after-tests.json) · [源码差异](../.run/r43-library-requests-work/workspace.patch) · [构建报告](../.run/r43-reliability-59cc90ac-b86b-47b2-b5bd-bef6f74a1f61/report.json)

## 真实网页验收

使用项目已有 CC0 咖啡样片、两个隔离项目、真实后台与 CPU Worker、无头 Edge。路由拦截只延迟真实 HTTP 响应，不伪造服务载荷；项目和相册操作经 UI 执行，不注入 store 或 Vue 内部状态。

|检查|结果|
|---|---|
|L01 两项目导入与建相册|两个项目均从 UI 导入照片、创建相册|
|L02 用户筛选优先|创建相册的刷新延迟期间改选原相册，放行响应后仍保持选择|
|L03 相册响应倒序|新相册已由新查询显示后，再放行旧列表，新相册仍存在并选中|
|L04 项目切换|创建相册刷新期间转入另一项目，目标筛选保留；创建结果留在原项目|
|L05 两模式与版本|专业与轻松控件区别保留；两张照片的正式版本、完整配方和各 1 条历史未改变|
|L06 服务重启|后台与 Worker 实际重启后相册数据一致，筛选可用，原样片哈希未变|

真实网页 **6/6**，pageErrors 为空；启动器 **9/9**。143 份前端产品输入、89 份后端/夹具/迁移输入与构建一致，8 个内嵌网页文件逐项核验后纳入证据索引。

[网页报告](../.run/r43-library-requests-199ace6d-a7e6-4d6c-9cb1-cf85c2f22e70/report.json) · [启动报告](../.run/r43-runtime-b353b923-1332-4cab-82f0-f9936e8bead6/report.json) · [专业截图](../.run/r43-library-requests-199ace6d-a7e6-4d6c-9cb1-cf85c2f22e70/studio-latest-albums.png) · [轻松截图](../.run/r43-library-requests-199ace6d-a7e6-4d6c-9cb1-cf85c2f22e70/creative-shared-library.png) · [当前版本](../verification/R43-WEB-SELECTION.md)

两张截图已检查布局。专业截图可能处于图库防抖刷新期间，不用截图推断空相册的照片数量；相册列表与选择以真实网页断言为准。

## 证据与范围

正式 `data`、既有 `backend/target` 和 `frontend/dist` 未改；验收期间前端与 Worker 源码保持一致，测试自有进程已停止，启动器端口释放。全程未启动桌面应用或可见浏览器。旧构建、旧清单和历史证据哈希保留，仅更新本轮明确修改的路径。

前两次普通沙箱 Vitest 启动因 esbuild 读取父目录被拒绝，未产生测试结果；获得执行审批后运行成功。这是执行环境限制，不计为产品测试失败，也不伪造不存在的报告。

咖啡样片仅验证图库工作流，不代表人像、RAW、发丝、透明材质画质或独立普通用户验收。闭眼质量结论保持未接受，固定开发集 22 眼中 6 CLOSED、10 OPEN、6 UNKNOWN；强闭眼提示 5/6，OPEN/UNKNOWN 强误提示 0，独立真人回执 0。本轮不关闭阶段 2、3 的整体质量门槛。

## 复现

```powershell
node scripts/verify-r43-library-requests.mjs .run/r43-reliability-59cc90ac-b86b-47b2-b5bd-bef6f74a1f61/report.json
node scripts/verify-r43-runtime.mjs .run/r43-reliability-59cc90ac-b86b-47b2-b5bd-bef6f74a1f61/report.json
```

两项已运行通过。第二项会更新网页选择清单时间；均自动清理自有服务。
