# R44 · 智能选区内部孔洞

日期：2026-12-05。范围：阶段2–3复杂非人主体中的一个具体功能子项；不等同于整个阶段验收。

## 使用行为

在专业工作室粗圈物体后执行“贴合物体”，对有清楚边界的圆环、杯把等单个连通物体保留内部空洞。红色覆盖、蒙版缩略图、顶点调整、整体移动、羽化、反选、草稿、历史、预览和导出共用同一组内外轮廓。局部调色不应影响孔洞内像素；透明背景导出应将孔洞排除。

专业模式显示孔洞数量并允许编辑内轮廓顶点。轻松模式保留已有孔洞，继续使用简化操作；不默认展开专业顶点与全部参数。原有实时草稿、撤销重做和历史保存继续沿用。

重新贴合已有孔洞的选区若返回完全没有孔洞，前端保留原选区并提示；不静默将原孔洞填满。非法移动或顶点调整不会提交。

## 协议与兼容

旧公开请求保持：

```json
{"version":"grabcut-object-v1","points":[[0.1,0.1],[0.9,0.1],[0.9,0.9],[0.1,0.9]]}
```

新公开请求：

```json
{"analysisVersion":"grabcut-object-v2","points":[[0.1,0.1],[0.9,0.1],[0.9,0.9],[0.1,0.9]]}
```

Worker内部ANALYZE请求两版均使用analysisVersion。响应继续使用version；v2必须有holes数组，可以为空。结果与租约请求版本、输入点数、照片、hash和尺寸绑定。分析不直接创建编辑历史。

旧POLYGON v1结构与渲染保持原行为，不能携带holes。新蒙版：

```json
{
  "kind":"POLYGON","version":2,"inverted":false,"feather":0,
  "points":[[0.1,0.1],[0.9,0.1],[0.9,0.9],[0.1,0.9]],
  "holes":[[[0.35,0.35],[0.65,0.35],[0.65,0.65],[0.35,0.65]]]
}
```

每条轮廓3–256点，最多16个孔洞，合计最多1024点；有限归一化坐标0–1，单轮廓面积至少1e-6。v2轮廓不可自交、折返或退化；孔洞严格位于外轮廓内，不得触边、相交、重叠或嵌套。几何epsilon=1e-12；相邻零边用hypot<=epsilon，相邻折返用abs(cross)<=epsilon且dot<0。粗圈输入面积保留至少1e-4门槛。新增严格拓扑规则不追溯到旧v1蒙版。

## 图像处理与边界

v1继续历史的外轮廓算法。v2以本地CPU GrabCut或原有不透明主体alpha分支产生二值前景，通过层级轮廓取最大根外轮廓及其直接内部孔洞；孔洞内的独立小岛不并入主体。大图小选区继续使用有背景上下文的局部裁切，全部轮廓再映射到原图坐标。

v2保留3×3开运算去除前景噪声，不执行旧版可能封孔的5×5闭运算。轮廓面积小于4个工作像素的孔视作栅格噪声；更大孔洞必须保留。通过多档轮廓近似寻找满足预算和拓扑的结果，每条近似轮廓面积偏差限制8%。无法安全满足时返回OBJECT_SELECTION_TOO_COMPLEX，不补成实心选区。areaRatio使用选中外轮廓面积减去保留孔洞面积，再除以原图参考面积。

栅格化独立闭合每条轮廓，采用even-odd覆盖、2×2固定子像素采样和有限分块；羽化后再对完整蒙版反选，避免在孔洞间产生伪连接边或分块接缝。

此能力仍是边缘驱动的单物体轮廓，不是语义分割、多外轮廓集合、发丝抠图或透明材质alpha抠图。低反差、极细连接、微孔和重遮挡仍需手动调整与更多实拍验收。

## 验证入口

- Worker：scripts/verify-r44-worker.py，结果写入独立.run/r44-worker-*目录。
- 前后端全量与独立JAR：scripts/verify-r43-reliability.mjs --full-web --native-config。
- 真实HTTP：scripts/verify-r44-selection-holes-api.mjs <构建report.json>。
- 最终本轮证据与限制见verification/R44-DELIVERY.md及R44-EVIDENCE.json。

## 当前验收状态（2026-12-05）

最终网页JAR为`f49414394e1eaf80f9d7a30fa44efb7ed91ab2d4bef7fd8c914650b487fba4c8`，[发布选择4/4](../.run/r44-web-release-67a31c09-0817-4948-b263-e698dc281b96/report.json)已更新[本地启动指针](../releases/current-web-build.json)。[最终构建](../.run/r43-reliability-38088dc3-0b51-4e28-a2ca-f82e58c1b185/report.json)前端2087/2087（93文件）、typecheck/Vite/隔离JAR通过；后端1361按95项精确输入继承8a687完整回执，Worker2810沿用未变回执，两者均未重跑全量。

同一最终JAR的[真实HTTP8/8](../.run/r44-selection-holes-api-34fffd1e-968b-4846-9f92-dcfc2d109c32/report.json)、[真实无头UI7/7](../.run/r44-selection-holes-ui-b509b755-23e6-41d9-96d8-199183eff0a7/report.json)与[HTTP夹具键鼠回归8/8](../.run/r43-lasso-keyboard-f62d15db-0fea-4830-abd5-4bc7b73e4207/report.json)通过。H07实际命中触边孔洞专用错误且revision不变。鼠标闭合/取消使用操作栏`@pointerdown.stop`修复并增加2项鼠标回归；共享贴合任务以`pointsKey`判断stale-create取消归属，`geometryKey`继续守护完整草稿新鲜度，新增3项测试，旧代码red1失败/43跳过、修复green44通过。

[135项构建前后输入](../.run/r44-final-inputs-fe0bd515-adff-4671-ad2c-dfff39e52ac2/report.json)集合与SHA全部一致；[归档3/3](../.run/r44-web-release-67a31c09-0817-4948-b263-e698dc281b96/archive-check.json)确认已选/测试JAR以及51项classes、8项static对应。两者各保留证据限制，不宣称node_modules审计或可复现构建。[最终3张截图](../.run/r44-selection-holes-ui-b509b755-23e6-41d9-96d8-199183eff0a7/visual-review.json)由主agent Codex复核；轻松图等待新预览，仅作布局证据，独立人工回执0。

8bff选择、旧12f5候选/旧HTTP/历史7项核对及原始失败均保留历史范围。回执、哈希和实现边界见[R44交付记录](../verification/R44-DELIVERY.md)与[证据索引](../verification/R44-EVIDENCE.json)。**五类质量门槛继续开放，阶段2、3未整体验收，阶段4未开始。**下一步补许可实拍与普通用户观察、发丝/透明材质/非人主体边缘对照、跨相机高ISO/压缩对照、独立闭眼阅片及A/U矩阵剩余显示/读屏/可靠性/安全/颜色回执。

<details>
<summary>此前12f5候选验收状态原记录（历史快照，不代表当前状态）</summary>

## 当前验收状态（2026-12-05）

真实HTTP验收已完成 **8/8（H01–H08）**，使用候选JAR `12f5f57bf8d09d30d830ce2cf43487f0debd4aa995cea45d740396eea69b0147`。本轮文档更新仅核对既有回执，不重新启动服务。[HTTP原始报告](../.run/r44-selection-holes-api-cad43b1b-51f0-461c-917d-115b85128abe/report.json) SHA-256：`54a8dcc058aa1216c2d11586814af0a5018ec8dfaa541c3c95ae8ead1d068367`；结束时间2026-12-05 19:40:49.924（Asia/Shanghai）。

合成2400×1800圆环返回1个内部孔洞，外轮廓16点、内轮廓52点，净面积比0.003922，IoU 0.9711605281。v1兼容、v2保存/局部调色、透明PNG、内外轮廓共同移动、反选、非法请求拒绝和重启恢复均通过脚本断言；重启后5条历史保持，4份冻结导出逐像素一致。H07的非法触边样本实际由最小面积校验返回400并保持当前版本，此条不单独证明触边专用校验分支。详见[交付记录](../verification/R44-DELIVERY.md)与[证据索引](../verification/R44-EVIDENCE.json)。

**浏览器由主agent处理中，当前仍未验收。**候选未发布，当前网页仍为 `f707b384cf9b8703bbc9e57b98bb12aa8b39cfa9984310f3b39b0e2edcc34fca`，发布指针未变。阶段2、3尚未整体通过，阶段4未启动，独立人工回执0。首次HTTP启动失败、两次审核超时及其他失败回执保留历史状态；合成几何通过不关闭复杂实拍、发丝或透明材质质量门槛。

</details>
