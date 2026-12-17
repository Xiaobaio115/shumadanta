# R43 画布预览恢复

日期：2026-12-03。网页包 `dd2fd49a7f2c5074…`。属于阶段2–3的F01/F02可靠性子项，两个阶段仍开放。

## 问题与最终行为

原来重试只在原图URL为空时请求原图；浏览器报错但仍保留URL时无法恢复。同时原图失败复用结果错误区，重试会使草稿编辑generation失效，照片切换后旧DOM事件也缺少足够身份检查。

- [编辑状态](../frontend/src/stores/editor.ts)：原图使用独立generation、状态与错误。原图票据校验照片文档身份、请求代次、revision和EXACT质量。请求失败、取消或成功却无PREVIEW产物均明确结束等待，并允许再次重试。
- 原图与结果分别调用恢复。恢复原图清除旧URL并请求原始版本，不改变结果草稿；恢复结果只使预览失效，沿用当前草稿和选择的FAST/EXACT质量。两条路径均不调用自动保存，不改变recipe、编辑generation和撤销重做栈。
- [画布](../frontend/src/components/PhotoCanvas.vue)：按钮显式传入恢复目标。img按照片ID和URL绑定身份，并通过当前元素ref确认load/error事件归属；旧照片或已卸载节点的事件不能更新当前画布。加载失败清除该侧已加载标记，避免把不可见图片当成可编辑底图。
- 专业工作区保留右侧参数与蒙版工具，轻松工作区保留底部分类；两者共用同一份草稿和恢复逻辑。

## 验证范围

| 检查 | 实际行为 |
|---|---|
| P01 | 真实PNG与其JPEG转制样本导入，经真实CPU Worker生成预览；二者不是独立人像素材 |
| P02 | 曝光0.65草稿；截断隔离原图预览并以真实GET确认410/ARTIFACT_INTEGRITY_FAILED，再注入当前img error；一次503失败后再次点击恢复，真实新产物加载，结果和草稿保持 |
| P03 | 截断草稿结果并确认410，注入img error；重试真实生成FAST结果，原图和草稿保持 |
| P04 | 保留旧照片DOM handle，切图后向旧节点派发4个load/error事件；新画布无错误，切回保留草稿 |
| P05 | 轻松模式原图恢复仍可用，专业inspector不存在、底部分类存在；切回专业曝光仍为0.65 |
| P06 | 撤销/重做有效，后端正式revision未变化，没有自动提交版本 |

[新增10项状态回归](../frontend/tests/preview-recovery.test.ts)覆盖分侧重试、默认双侧、原图失败/取消/无产物、请求异常、旧票据/旧任务和缺失初始历史。与编辑及预览质量相关测试合计43/43通过；前端全量1860/1860（83文件），类型检查和构建通过。后端1286项按全部后端输入完全相同继承上轮结果；本轮未重跑后端/Worker全量。启动检查9/9通过。

浏览器会复用已解码图片。两次尝试禁用缓存仍没有自然触发img error，因此最终明确使用事件注入，服务端410检查与后续真实Worker重新生成分别验证。不能将此结果写成“自然网络失败浏览器验收”或画质验收。图片恢复没有用静态mock代替。

## 失败与清理

修复前10项期望行为测试均失败，其中包含新增状态字段尚不存在的差异，不能等同10个独立产品缺陷。保留了沙箱路径限制、验收脚本读错曝光字段、两次解码缓存使自然错误事件不出现的失败报告，均不计入最终通过数；失败产物与脚本快照未覆盖。

仅使用隔离数据和隐藏服务/无头浏览器。所有自建进程退出，端口释放；正式data、旧target/dist、Worker源码与字节码保持。独立真人回执0，闭眼质量未接受，其他阶段质量门槛仍按[剩余计划](NEXT-M2-M3-QUALITY-CLOSURE.md)推进。

## 证据与复跑

- [完整构建](../.run/r43-reliability-22e29bd3-678d-40f1-83e6-b5f6bb7d6b4a/report.json)
- [六组网页验收](../.run/r43-preview-recovery-fb3e52f6-62eb-45e2-bb91-40e9651de393/report.json)
- [启动检查](../.run/r43-runtime-41b40aef-d9af-41c4-9613-627efb63c5da/report.json)
- [本轮收据](../.run/r43-preview-recovery-closure-01/execution-status.json)
- [源码对应](../.run/r43-preview-recovery-closure-01/build-correspondence.json)
- [失败与注入说明](../.run/r43-preview-recovery-closure-01/retained-attempts.json)
- [进程和端口复核](../.run/r43-preview-recovery-closure-01/cleanup-check.json)
- [专业模式截图](../.run/r43-preview-recovery-fb3e52f6-62eb-45e2-bb91-40e9651de393/studio-original-recovered.png)
- [轻松模式截图](../.run/r43-preview-recovery-fb3e52f6-62eb-45e2-bb91-40e9651de393/creative-original-recovered.png)

```powershell
node scripts/verify-r43-preview-recovery.mjs .run/r43-reliability-22e29bd3-678d-40f1-83e6-b5f6bb7d6b4a/report.json
node scripts/verify-r43-runtime.mjs .run/r43-reliability-22e29bd3-678d-40f1-83e6-b5f6bb7d6b4a/report.json
```

上述路径只复验本次冻结构建。源码变化后应先生成新构建报告，再传入其实际路径；后端发生变化时不可继承旧测试结果。
