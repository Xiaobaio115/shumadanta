# R43 共用弹窗防误关闭

日期：2026-12-04。阶段2–3的A15交互子项完成，整体阶段继续开放。

## 问题与行为

旧版仅根据click的target是否为dialog来关闭背景。浏览器在从窗口内拖到外面、从背景拖到边框等情况下，也可能把click交给dialog；导入名称、导出选项因此被清空。提交期间在背景按下、任务结束后松开，同样可能关闭结果窗口。

现在分别记录主指针按下和松开，两个位置都必须落在dialog外，且属于同一指针、期间没有锁定变化、取消或窗口失焦，才允许随后的click关闭。dialog自身边框和内容不作为背景。每次点击消耗手势记录；程序触发的零点击次数事件不能复用旧手势。

Esc和关闭按钮仍正常工作，提交锁定时不可关闭；Tab/Shift+Tab循环及关闭后的返焦点保持。没有更改导入、导出、配方、历史和AI算法。专业和轻松模式继续共用草稿，布局保持各自操作密度。

## 验证范围

| 检查 | 结果与边界 |
|---|---|
| 真实Modal组件回归 | 新增13项；有效旧版11失败，修复后13通过；连同导入、导出、键盘定向55通过 |
| 完整前端/构建 | 1873项、84文件；类型检查和隔离网页构建通过 |
| 旧包与新包同组原生交互 | 旧包4/5失败，新包5/5通过；是同一缺陷的多个场景，不能说4个独立缺陷 |
| 鼠标与键盘 | 导入名称/导出质量保留、边框和拖动跨界、锁定期间按下后解锁松开、Tab循环、Esc及返焦点 |
| 双模式 | 调整曝光+0.4EV后开关导出，切至轻松模式仍保留草稿，右侧专业面板与底部分类不同 |
| 触控 | Chromium hasTouch模拟的完整背景tap通过；取消、多指/非主指针等在组件事件测试覆盖，未作物理触屏验收 |
| HTTP业务 | 5组浏览器测试明确复用HTTP夹具并补空相册GET响应；不验证真实CPU处理、真实导入/导出或画质 |
| 启动器 | 隐藏真实Java后端、独立数据、9项通过，未启动Worker、桌面或可见浏览器 |
| 后端/Worker | 后端1286按完全相同输入继承；Worker源码/字节码保持，全量2441保留旧范围 |

初次内存DOM测试因普通模拟节点被Vue代理导致身份比较无效，修正markRaw后重新取得旧版失败记录；最初两次浏览器测试使用的旧HTTP夹具缺少相册GET，补齐后新旧包按相同用例重跑。所有无效/失败记录保留，未算入通过数。

## 证据与复跑

- [构建](../.run/r43-reliability-05cb3c1b-4937-4958-91b2-244033956187/report.json) · [交互](../.run/r43-modal-interaction-0a58fe09-1266-41e6-8259-f3b0688f8cad/report.json) · [旧包](../.run/r43-modal-interaction-8b69d25b-2275-4495-9214-d0dc11c57611/report.json) · [启动](../.run/r43-runtime-01d14f68-e7e2-4ab6-944b-650e5dd9cbc6/report.json)
- [有效修复前组件测试](../.run/r43-modal-interaction-closure-01/before-valid-tests.json) · [定向55项](../.run/r43-modal-interaction-closure-01/targeted-tests.json)
- [执行收据](../.run/r43-modal-interaction-closure-01/execution-status.json) · [源码对应](../.run/r43-modal-interaction-closure-01/build-correspondence.json) · [进程清理](../.run/r43-modal-interaction-closure-01/cleanup-check.json)
- [保留失败记录](../.run/r43-modal-interaction-closure-01/retained-attempts.json) · [阶段剩余项](NEXT-M2-M3-QUALITY-CLOSURE.md)

```powershell
node scripts/verify-r43-modal-interaction.mjs .run/r43-reliability-05cb3c1b-4937-4958-91b2-244033956187/report.json
node scripts/verify-r43-runtime.mjs .run/r43-reliability-05cb3c1b-4937-4958-91b2-244033956187/report.json
```

本轮未增加自然人像、发丝、透明材质、闭眼独立阅片或普通用户试用的通过证据；不能以自动测试数量宣称阶段2–3整体完成。
