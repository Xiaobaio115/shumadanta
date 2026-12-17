# R11 MediaPipe 与自检样片来源说明

核验日期：2026-11-26。固定 MediaPipe Python 0.10.32；不宣称最新版。固定官方 FaceLandmarker float16/1 bundle 的 URL、大小、实测 SHA256、组件 SHA256、模型卡和自检图记录见同目录 `mediapipe-manifest.json`。

## 模型与软件许可

`face_landmarker.task` 为未修改的官方 bundle。`MEDIAPIPE-LICENSE.txt` 保存官方 v0.10.32 LICENSE 全文，随包保留，不以此说明替代许可原文。三个神经网络组件各有独立的官方模型卡依据：

| bundle 组件 | 官方证据 | 本实现用途 |
| --- | --- | --- |
| face_detector.tflite | face-detector-model-card.pdf；LICENSED UNDER 为 Apache License, Version 2.0 | crop 内部短距人脸检测 |
| face_landmarks_detector.tflite | face-mesh-v2-model-card.pdf 第1页；同上且明确 478 个三维点 | 输出478点，API仅保留原图归一化 x/y |
| face_blendshapes.tflite | face-blendshape-v2-model-card.pdf 第1页；同上 | bundle 附带；本实现关闭 blendshape 输出 |
| geometry_pipeline_metadata_landmarks.binarypb | MediaPipe 项目 Apache-2.0 LICENSE；无单独模型卡 | bundle 附带；本实现关闭变换矩阵输出 |

模型卡来源固定于 Google 官方资产 URL，并对本次取得的 PDF 单独记录 SHA256。模型卡是许可与适用范围的证据，不是本软件在人像修饰任务上的精度保证。Face Mesh V2 主要面向前置相机与 AR；姿态、遮挡、光照、脸部像素和人群覆盖会影响结果。本项目未进行代表性精度或商业质量评估。

YuNet 候选检测继续使用既有 `face_detection_yunet_2023mar.onnx` 和 `YUNET-LICENSE.txt`，其 MIT 许可独立于 MediaPipe。Python wheel 内附第三方许可证应保留；不能把 NumPy、OpenCV、Pillow、Matplotlib 等依赖统称为 Apache-2.0。发布安装依赖时保留各 distribution 的许可文件。

## 自检图

`face-landmarker-selftest.png` 仅来自既有公开验证样片 `verification/r8-model/astronaut.png`，画面人物为 NASA 宇航员 Eileen Collins。原样片由 scikit-image v0.19.3 分发，固定源码 `_fetchers.py` 的 `astronaut()` 文档注明来源为 NASA Great Images database，并说明无已知版权限制、已进入公有领域。manifest 保存该源码 URL、SHA256、行号和原始照片出处。

原图 SHA256：`88431cd9653ccd539741b555fb0a46b61558b301d4110412b5bc28b5e3ea6cb5`。
裁切框（左、上、右、下）：`[132, 28, 314, 211]`；输出 182×183 无损 PNG，66,512 bytes。
裁切图 SHA256：`fd64e5eba1c234ac4c0837189ac607e7b1efb6fa7f5f023194fb377ec07f98eb`。

Credit: NASA / Eileen Collins. Public domain / no known copyright restrictions, as documented by the fixed upstream image source. Used solely as a technical inference self-test. No NASA or subject endorsement is stated or implied. 未加入本机用户照片，也未上传照片。

请随运行包携带本说明、`MEDIAPIPE-LICENSE.txt`、`mediapipe-manifest.json`、三份模型卡、自检图及模型权重；保留既有 YuNet 许可。本说明同时承担自检图来源/署名说明，无需再创建第二份重复的图片署名文件。以上是本次来源核验记录，不是法律意见。

## M3 语义主体/发丝分割模型

`selfie_multiclass_256x256.tflite` 为未修改的 MediaPipe Image Segmenter 官方模型，固定记录于 `mediapipe-manifest.json` 的 `segmentation` 字段。

| 项目 | 记录值 |
| --- | --- |
| 来源 | `https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_multiclass_256x256/float32/latest/selfie_multiclass_256x256.tflite` |
| 大小 | 16,371,837 bytes |
| SHA256 | `c6748b1253a99067ef71f7e26ca71096cd449baefa8f101900ea23016507e0e0` |
| 许可 | Apache-2.0，证据为随包 `MEDIAPIPE-LICENSE.txt` |
| 类别 | 0 background / 1 hair / 2 body-skin / 3 face-skin / 4 clothes / 5 accessory |
| 实测 | 512×512×6 confidence，CPU XNNPACK，首次加载约 0.05s，512×512 推理约 0.10s |

上游路径使用 `/latest`，因此本机只信任固定大小与 SHA256；任何上游替换都会以 `SUBJECT_MODEL_INVALID` 失败，不会被静默使用。模型只处理正在编辑的照片像素，不上传、不保存人脸身份数据。

限制：该模型面向自拍/单人主体，主体过小、多人重叠、强逆光、遮挡或低分辨率时边缘可能不准；输出是逐像素软 alpha，不包含五官、身体部位或背景语义。发丝质量必须用真实商片评审，不能以单张样片推断商业交付质量。识别为空时本软件明确报 `SUBJECT_NOT_FOUND`，不会导出全透明图片冒充成功。
