# M2 第一批：基础调色建议与滤镜预设

2026-11-25。承接已通过验收的 M1 双模式编辑器。本批复用 BASIC_COLOR@1、真实预览、草稿、历史和导出，不改数据库或 worker 协议。

## 范围与职责

- 主 Agent：frontend/src/domain/color-tools.ts、frontend/tests/color-tools.test.ts；本合同、scripts/verify-color-tools.mjs、整合构建与验证记录。
- 开发 Agent B：其余 frontend UI/状态接入与自己的界面测试。不要修改上述主 Agent 文件、后台、worker 或根脚本；不要自行启动或关闭现有 8080 服务。
- 本次不增加 AI 模型、上传、GPU、磨皮、自动白平衡或语义识别。其余产品目标继续保留。

## 冻结的前端领域接口

从 domain/color-tools.ts 导入：

```ts
interface ColorPreset {
  id: string;
  name: string;
  description: string;
  params: ColorParams;
}
interface ColorSuggestion {
  algorithm: "luma-rules-v1";
  params: ColorParams;
  reasons: string[];
  warnings: string[];
  stats: {
    validPixels: number;
    medianLuminance: number;
    shadowFraction: number;
    highlightFraction: number;
  };
}
export const colorPresets: readonly ColorPreset[];
export function blendColor(base: ColorParams, target: ColorParams, strength: number): ColorParams;
export function suggestColorFromImage(url: string, signal?: AbortSignal): Promise<ColorSuggestion>;
```

strength 为 0..1。blendColor 返回新对象，不改输入；0 精确保留 base，1 为 target，范围按现有七项参数裁剪。所有非有限输入拒绝。

suggestColorFromImage 使用当前照片的 originalUrl（由真实 worker 提供的原始预览），最长边 512 做有限采样。透明像素不作为黑色统计；空图、加载失败、取消返回明确错误。依据线性 sRGB 亮度分位数输出保守的曝光/高光/阴影建议，其余参数为 0；说明是基于原始预览的规则建议，对夜景/剪影/逆光/艺术曝光可能不合适。不要宣称自动识别人脸或保证提高质量。

## 界面和交互

1. 轻松模式的现有「滤镜」入口启用共享 ColorLooksPanel，专业模式基础调色区复用同一组件（可折叠）。维持现有深色/浅色样式、紧凑专业画布。
2. 五款内置参数预设：自然通透、柔和人像、暖调日光、冷调静谧、黑白光影。显示文字说明和强度，不伪造照片缩略图、AI 状态或滤镜图像。
3. 用户追加交互要求：选择预设、修改强度立即写共享草稿并自动请求真实预览，无需「应用到草稿」。以本次第一次选择前的 colorNodes 为固定基线，切换风格或强度不累加；提供「撤销本次滤镜」。强度 0 完整还原该基线，包括空节点与 disabled 状态；不重置其他草稿编辑。
4. 「分析原图」仍是本地亮度规则建议，显示原因、局限和参数差异；用户确认「应用到草稿」后更新照片，取消分析/候选不改草稿。规则建议不自动冒充预设即时应用。
5. 实时滤镜自己的同步写入更新会话快照；切图、切模式、外部编辑、历史/保存/冲突/恢复使会话失效，已写草稿保留，过期回调不得覆盖新工作。快照包含文档对象、照片、版本、generation、模式、原图预览与完整配方。
6. 收起/完成滤镜保留草稿；只有「保存版本」创建正式历史。重复选择同一风格/强度无重复更新；已有 batchColor 只同步全局调色，不同步位置敏感的蒙版。
7. 保留原节点 ID、裁剪、旋转、翻转和 localAdjustments。待恢复草稿需先由用户恢复或放弃后才能编辑。

## 验收

- 单元：参数强度 0/1/中间值、输入范围、透明背景、全黑全白/低对比/正常曝光、失败与极限输出。
- 浏览器真实服务：两模式入口、选择及强度即时写草稿、固定基线无累加、0 强度还原、撤销本次滤镜、部分强度、保留裁剪、实际预览/保存/导出、重载历史、建议取消和切图不串图。
- 现有 M1 实例继续运行到整合替换时；由主 Agent 统一构建和验收。所有未实现的高级能力继续如实标注。
