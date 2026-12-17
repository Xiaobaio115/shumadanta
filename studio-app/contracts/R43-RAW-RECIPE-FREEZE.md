# R43 RAW 组合配方与导出固定验收

日期：2026-12-04。当前包 `dd2fd49a7f2c50744830ce9ee480d0266dcacc956eb9beb0a72c21bc7a0b6619` 保持。状态：**Nikon NEF和Canon M5 CR2的真实HTTP组合验收通过**。阶段2/3仍开放，阶段4未开始。

## 本轮实际通过

[验收脚本](../scripts/verify-r43-raw-recipe-freeze.mjs)在现有网页包上先后运行两个隔离目录，每次仅一个CPU Worker。两份源素材均来自项目已有许可清单；不是新下载的人像质量样本。共12组检查、20份真实导出，Canon五种配方另有1组预检。先前离线3组/7份输出与Nikon配方预检保留，未重跑或并入本轮12组。

|检查|两个RAW运行的结果|
|---|---|
|R01 导入与资源副本|RAW完整导入；同一外部路径的两个不同背景分别保存为独立受管资源，源SHA保持|
|R02 排队冻结|先导出A基准，停止Worker，排入A PNG/JPEG；保存不同裁剪、蒙版、LUT、背景的B并排队；改写外部背景文件|
|R03 独立导出|Worker恢复后A PNG与基准像素差0，B有独立尺寸、像素和背景；A JPEG按冻结recipe完成且格式/命名/下载有效；项目当前版本仍为B|
|R04 透明格式|PNG有透明、不透明和半透明像素；JPEG为RGB，透明区内部白色最小通道255；白底合成RMSE低于预先设定阈值5|
|R05 独立调色对照|去掉LUT、归零局部曝光分别改变真实RAW像素；未用整体差异代替两个算子的独立效果检查|
|R06 服务重启|真实停止/重启后端和Worker；历史及当前指针保持，旧8份导出可下载；重导A和透明版本像素差均为0|

|源素材|A / B输出尺寸|PNG透明 / 半透明像素|JPEG内部白色最小值 / 合成RMSE|去LUT / 去局部曝光变化像素|
|---|---|---|---|---|
| nikon-lights | 3234×2152 / 1435×2156 | 4395912 / 1091112 | 255 / 1.5024 | 2544744 / 2438711 |
| canon-m5 | 3016×4518 / 3012×2010 | 6912188 / 2902720 | 255 / 2.5582 | 6654482 / 6307934 |

所有20份输出均核对下载SHA、响应文件名、尺寸、sRGB ICC和方向标签。尺寸另从LibRaw源尺寸及方向独立推导。不同导出任务的ICC创建时间可能不同，因此比较像素及忽略ICC创建时间的其他profile字节；每份文件的下载必须等于其自身登记SHA，并未要求跨任务文件SHA完全相同。

本轮还修正了验收脚本的Worker重启日志重名问题，每次进程启动拥有唯一日志路径；增加已许可源素材参数，默认Nikon，可选Canon。原脚本和每轮实际执行快照均保留。产品源码没有改动。

## 能关闭与不能关闭的范围

A02/A11中这两份RAW的裁剪/旋转/翻转、画笔局部曝光、内嵌LUT、本地背景组合、队列冻结、受管背景副本、透明导出、文件名/下载及重启已验证。没有覆盖前端交互或新增.cube解析。人工画笔和纯色背景是明确的测试夹具，不能算语义分割、复杂发丝、透明材质或自然人像质量验收。也没有新增跨项目非法背景引用用例。

输出仍为8-bit sRGB，不是16-bit或广色域验收。两份素材不是全相机兼容保证；Canon高ISO素材完成流程不代表降噪画质达标。独立真人试用、闭眼阅片和其他质量门槛继续开放。

## 证据

- [Nikon真实HTTP 6组](../.run/r43-raw-recipe-freeze-b730fe6a-7124-4c7a-be63-cf145dc9558f/report.json)
- [Canon真实HTTP 6组](../.run/r43-raw-recipe-freeze-a1f3c08e-9079-4b62-837e-73b3c19fba9e/report.json)
- [Canon配方预检](../.run/r43-raw-recipe-freeze-0b409d93-e75e-49e6-a88a-fff7bf1bef2c/report.json)
- [源码对应、独立尺寸及文件复核](../.run/r43-raw-recipe-api-closure-01/correspondence.json)
- [本轮执行状态](../.run/r43-raw-recipe-api-closure-01/execution-status.json)
- [原Nikon配方预检](../.run/r43-raw-recipe-freeze-390ad602-1f0b-44a2-b9de-ca0afc9fa069/report.json)
- [前轮离线3组/7份输出](../.run/r43-raw-recipe-offline-1d1c9913-b3e6-4d0e-b609-a948feb9cce2/report.json)
- [历史API启动失败](../.run/r43-raw-recipe-freeze-0ac0b43a-6d6b-40cc-aa01-9064344b02a6/report.json)
- [历史两次审批超时](../.run/r43-raw-recipe-closure-01/permission-attempts.json)
- [本轮修改前的说明](../.run/r43-raw-recipe-api-closure-01/before/contracts/R43-RAW-RECIPE-FREEZE.md)

前轮Java在沙箱路径解析阶段退出，业务检查0项；两次扩展权限审批超时，随后完成无服务CPU渲染。本轮获准执行隐藏服务，补完真实HTTP链；保留失败与离线报告，不将它们改写为成功。

所有自建服务退出并校验端口释放；正式data、旧target/dist、产品源码及Worker字节码保持。单并发、无goal、无桌面或浏览器。未重建、未重跑无关全量。

## 复跑

```powershell
node scripts/verify-r43-raw-recipe-freeze.mjs .run/r43-reliability-22e29bd3-678d-40f1-83e6-b5f6bb7d6b4a/report.json --preflight
node scripts/verify-r43-raw-recipe-freeze.mjs .run/r43-reliability-22e29bd3-678d-40f1-83e6-b5f6bb7d6b4a/report.json
node scripts/verify-r43-raw-recipe-freeze.mjs .run/r43-reliability-22e29bd3-678d-40f1-83e6-b5f6bb7d6b4a/report.json --source=canon-m5 --preflight
node scripts/verify-r43-raw-recipe-freeze.mjs .run/r43-reliability-22e29bd3-678d-40f1-83e6-b5f6bb7d6b4a/report.json --source=canon-m5
```

源码改变后需重新检查构建对应，不能继续引用当前包的通过记录为新实现背书。
