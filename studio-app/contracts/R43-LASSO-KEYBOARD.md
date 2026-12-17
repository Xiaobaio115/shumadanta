# R43 智能套索快捷键归属

<!-- R44-MOUSE-REGRESSION -->

## R44 补充：鼠标闭合与取消（2026-12-05）

真实界面验收发现按钮pointerdown被PhotoCanvas捕获，鼠标闭合没有提交轮廓。套索操作栏以`@pointerdown.stop`阻止该事件冒泡，保留原生按钮点击和键盘归属。新增鼠标闭合/取消2项回归：闭合只提交一次，支持撤销/重做；取消只丢弃未闭合轮廓，不新增正式版本。

最终JAR`f49414394e1eaf80…`的[打包网页鼠标/键盘回归8/8](../.run/r43-lasso-keyboard-f62d15db-0fea-4830-abd5-4bc7b73e4207/report.json)使用HTTP夹具；同一JAR的[真实UI7/7](../.run/r44-selection-holes-ui-b509b755-23e6-41d9-96d8-199183eff0a7/report.json)覆盖实际导入、鼠标闭合、贴合孔洞、手修、保存与PNG导出。[首次真实U01失败](../.run/r44-selection-holes-ui-00f8c987-b3aa-4c28-8534-95f241e2c730/report.json)与8bff历史8/8均保留，详见[R44交付记录](../verification/R44-DELIVERY.md)。最终候选另含共享贴合任务竞态修复及3项测试，green44/完整前端2087通过；不能把夹具结果当作真实后端或独立人工验收。

下方R43记录保留当时构建与测试范围。

---

日期：2026-12-04。阶段2–3 A15子项，整体阶段仍开放。

## 问题与行为

未闭合套索的window捕获监听会在焦点位于弹窗、按钮时先截获Enter/Esc。旧包中，在套索“取消”按钮按Enter会提交选区；打开键盘说明后Esc先取消背后选区，弹窗仍在；按钮Enter也被截获。修饰键、组合输入事件等同样可能提交。

现在监听使用冒泡阶段，仅处理所属画布内的事件，尊重已处理状态和输入控件。Enter闭合及Space中断只响应画布或选区SVG；按钮Enter/Space保持原生行为。画布内Esc可以取消，弹窗不受套索影响。Alt/Ctrl/Meta、组合输入和重复事件被忽略；解绑使用相同监听方式。

[产品实现](../frontend/src/components/PolygonSelectionOverlay.vue)没有改变轮廓吸附、图像处理、历史或保存算法。专业保留右侧精细参数，轻松保留底部简化工具；共享草稿字段保持。

## 验证

| 范围 | 结果与边界 |
|---|---|
| 定向组件/套索 | 45/45；新增16项包括修饰键、输入/弹窗/可编辑控件、按钮和画布归属、卸载监听 |
| 完整前端 | 1896/1896、86文件；类型检查及隔离Vite/Maven构建通过 |
| 弹窗 | 原生Esc关闭说明保留未闭合轮廓；Enter关闭按钮不会提交背后选区 |
| 控件 | Enter取消不会写入选区或新增撤销步骤；预览100%按钮键盘正常 |
| 快捷键边界 | Ctrl/Alt/Meta、isComposing、repeat、defaultPrevented为明确事件注入，草稿保持；普通Enter仍闭合 |
| 草稿与模式 | 一次闭合一次撤销/重做，重画Esc保留旧轮廓；跨模式同一草稿、布局不同、未新增正式版本 |
| 相同旧包对照 | 6组旧包5失败，新包6通过；为同一按键归属问题的多个场景，不是5个独立缺陷 |
| 启动 | 隐藏后端、隔离数据，9项通过；结束后退出并释放端口 |
| 后端与Worker | 后端1286项按完整输入相同继承；Worker2441保留旧范围，均未重跑全量 |

网页使用真实打包JAR字节和无头Edge，业务HTTP及图片为明确夹具。未宣称本轮验证真实AI/导出、自然轮廓画质、真人输入法或读屏。组件16项为受控渲染器测试；原生键盘/弹窗另由网页验证。初次定向测试写入路径错误及两次网页测试断言错误已保留；最终新旧包测试输入完全相同。

[构建](../.run/r43-reliability-c7ec9018-f34c-489d-bc8f-643bce0a29f4/report.json) · [网页6组](../.run/r43-lasso-keyboard-af86e78f-58aa-42b7-9945-c7b98ffbf909/report.json) · [旧包](../.run/r43-lasso-keyboard-5e06fb2d-6bf4-4b4a-85cf-658833c12c0b/report.json) · [启动器](../.run/r43-runtime-5b24fc03-2426-4341-97f3-bbc235f2e0a2/report.json) · [过程](../.run/r43-lasso-keyboard-closure-01/retained-attempts.json) · [收据](../.run/r43-lasso-keyboard-closure-01/execution-status.json)

## 仍开放

自然人像/多人遮挡和普通用户观察、复杂发丝/透明材质/非人主体、更广高ISO/压缩/跨相机实拍、独立闭眼阅片与剩余显示/无障碍验收。阶段2、3仍开放；阶段4未开始。
