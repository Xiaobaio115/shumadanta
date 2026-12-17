# R68 原尺寸检查

在专业工作室的「细节增强」中展开「原尺寸检查」。小图上的取景框按成片位置定位，方向键移动 8 个成片像素，按住 Shift 移动 64 个，回车居中。只有基础或彩色降噪非零时才显示关闭降噪对照。对照不改草稿、版本、撤销栈和主画布。轻松创作共享数值，隐藏检查器。

## 接口与几何

`POST /api/v1/photos/{id}/draft-previews` 继续校验版本、基线、配方哈希与人脸定位。局部请求使用 `previewQuality=EXACT`、`maxEdge=256` 和仅含有限数值 `x,y` 的 `detailRegion`，两轴取值均为闭区间 [0,1]。使用单独的 `detailRegion-v1` 渲染键，禁止保存全图预览时复用局部图。

坐标原点为成片左上角。成片按 EXIF 方向、裁剪旋转和超分计算。每轴长度为 N、归一化坐标为 t 时，起点为 `max(0, min(N-256, floor(t*N)-128))`，裁片长度为 `min(256,N)`。完整渲染后按上述区域输出无缩放 PNG，保留透明度。大图及 2× 仍有全图计算成本。取景底图为当前构图的预览，细节检查以局部 PNG 为准。

后端复核 PNG 尺寸和 `metrics.detailRegion` 的 left、top、width、height、fullWidth、fullHeight。浏览器再检查任务身份、区域、产物与尺寸。过时请求取消，失效图片允许重试，当前照片只缓存最近四个局部引用。设备缩放通过浏览器像素比换算，不能代表实体屏幕校准。

[前端逻辑](../frontend/src/domain/detail-region.ts) · [后端测试](../backend/src/test/java/cn/digitaltart/studio/R68DetailRegionTest.java) · [Worker 测试](../worker/tests/test_r68_detail_region.py) · [网页实测](../verification/R68-DELIVERY.md)
