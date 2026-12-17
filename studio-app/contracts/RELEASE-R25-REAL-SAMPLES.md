# R25：真实JPEG容器与美颜失败反馈契约

日期：2026-11-27。本契约补充现有图像导入和人脸美颜流程，不更改配方schema、数据库或已保存版本格式。

## JPEG容器

普通JPEG沿用原行为。被Pillow识别为MPO的文件，只有满足下列全部条件才按JPEG主图处理：MPF含2～16项；第一项是Baseline MP Primary Image且数据偏移为0；其余项全为JPEG Large Thumbnail（VGA Equivalent或Full HD Equivalent）。

只解码第一张主JPEG，不读取或seek附属缩略图。附属缩略图偏移过时不应使有效主图导入失败。元数据记为format=JPEG、containerPolicy=mpf-primary-jpeg、auxiliaryThumbnailsIgnored=附属项数。EXIF方向、ICC、原尺寸和资源预算保持已有约束；主JPEG损坏/截断仍失败。

多视角、全景、视差、未知MP类型、异常主项/索引拒绝为UNSUPPORTED_MULTI_IMAGE。网页提示“此文件包含多个照片视角，暂不支持；请导出需要的单张照片再导入。”不自动选择视角，不把多帧文件当普通照片。本次不扩大APNG等其他容器支持。

## 美颜失败反馈

轻松模式在无成功提示、无错误且非忙碌时显示当前定位消息，使用role=status。无候选提示没有可用人脸；有候选但网格不可用提示候选数量与未取得可靠轮廓。均说明本次未修改照片，并建议换照片或在专业工作室手动选区。

失败不得创建假图层、修改配方或压入撤销历史；切换照片清空上张照片的局部成功提示。已有错误、忙碌与成功状态遵循现有优先级。专业和轻松仍共享照片、草稿、历史及引擎；轻松隐藏选片专业测量读数，专业可展开。

## 验证与限制

新增19项真实编码MPF测试和1项无网格美颜状态回归。最终前端792、Java1100、Worker1982项通过；实拍网页11组通过。测试数量不等于真实人像精修、侧脸五官或闭眼质量已完成。

[本轮交付记录](../verification/R25-DELIVERY.md)、[实拍质量](../verification/R25-QUALITY.md)、[来源](../verification/R25-SOURCES.md)。
