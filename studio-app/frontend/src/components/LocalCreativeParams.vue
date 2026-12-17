<script setup lang="ts">
import { useMasks } from "../stores/masks";
const masks = useMasks();
function number(key: "amount" | "radius" | "sourceOffsetX" | "sourceOffsetY", event: Event) {
  const value = (event.target as HTMLInputElement).valueAsNumber;
  masks.change(l => {
    if ((l.kind === "LOCAL_TINT" || l.kind === "LOCAL_BLUR" || l.kind === "LOCAL_HEAL") && key === "amount") l.params.amount = value;
    if (l.kind === "LOCAL_BLUR" && key === "radius") l.params.radius = value;
    if (l.kind === "LOCAL_HEAL" && (key === "sourceOffsetX" || key === "sourceOffsetY")) l.params[key] = value;
  });
}
function method(event: Event) {
  const value = (event.target as HTMLSelectElement).value;
  if (!["CLONE", "TEXTURE_V1", "BOUNDARY_V1", "TEXTURE_V2", "BOUNDARY_V2"].includes(value)) return;
  masks.change(l => {
    if (l.kind !== "LOCAL_HEAL") return;
    if (value === "CLONE") delete l.params.method;
    else l.params.method = value as "TEXTURE_V1" | "BOUNDARY_V1" | "TEXTURE_V2" | "BOUNDARY_V2";
  });
}
function color(event: Event) { masks.change(l => { if (l.kind === "LOCAL_TINT") l.params.color = (event.target as HTMLInputElement).value; }); }
</script>
<template>
  <div v-if="masks.selected?.kind === 'LOCAL_TINT'" class="creative-parameters">
    <h3>局部妆发参数</h3>
    <label class="mask-field">妆发预设<select aria-label="妆发预设" data-testid="tint-preset" :value="masks.selected.params.color" @change="color"><option value="#70452E">栗棕发色</option><option value="#BA405B">玫瑰唇色</option><option value="#C66F61">暖桃妆容</option><option v-if="!['#70452E','#BA405B','#C66F61'].includes(masks.selected.params.color)" :value="masks.selected.params.color">自定义颜色</option></select></label>
    <label class="mask-field">妆发颜色<input type="color" aria-label="妆发颜色" data-testid="tint-color" :value="masks.selected.params.color" @input="color" /></label>
    <label class="mask-field">妆发强度<input type="number" aria-label="妆发强度" data-testid="tint-amount" min="0" max="1" step=".01" :value="masks.selected.params.amount" @input="number('amount', $event)" /></label>
    <label><input type="checkbox" aria-label="保留亮度" data-testid="tint-preserve-luminance" :checked="masks.selected.params.preserveLuminance" @change="masks.change(l => { if(l.kind === 'LOCAL_TINT') l.params.preserveLuminance = !l.params.preserveLuminance })" />保留亮度</label>
    <p class="mask-hint">在画布上调整当前选区；自动唇色也可分别微调上下唇。颜色和强度实时更新到草稿。</p>
  </div>
  <div v-else-if="masks.selected?.kind === 'LOCAL_BLUR'" class="creative-parameters">
    <h3>局部模糊</h3>
    <label class="mask-field">模糊强度<input type="number" aria-label="模糊强度" data-testid="blur-amount" min="0" max="1" step=".01" :value="masks.selected.params.amount" @input="number('amount', $event)" /></label>
    <label class="mask-field">模糊半径<input type="number" aria-label="模糊半径" data-testid="blur-radius" min=".001" max=".03" step=".001" :value="masks.selected.params.radius" @input="number('radius', $event)" /></label>
    <p class="mask-hint">半径为原图短边的0.001–0.03倍，实际1–64像素。</p>
  </div>
  <div v-else-if="masks.selected?.kind === 'LOCAL_HEAL'" class="creative-parameters">
    <h3>局部修补</h3>
    <label class="mask-field">修补方式<select aria-label="修补方式" data-testid="heal-method" :value="masks.selected.params.method ?? 'CLONE'" @change="method"><option value="CLONE">原样仿制</option><option value="TEXTURE_V2">纹理融合</option><option value="BOUNDARY_V2">周边融合</option><option v-if="masks.selected.params.method === 'TEXTURE_V1'" value="TEXTURE_V1">纹理融合（旧版）</option><option v-if="masks.selected.params.method === 'BOUNDARY_V1'" value="BOUNDARY_V1">周边融合（旧版）</option></select></label>
    <label class="mask-field">修补强度<input type="number" aria-label="修补强度" data-testid="heal-amount" min="0" max="1" step=".01" :value="masks.selected.params.amount" @input="number('amount', $event)" /></label>
    <label class="mask-field">取样偏移 X<input type="number" aria-label="取样偏移 X" data-testid="heal-offset-x" min="-1" max="1" step=".01" :value="masks.selected.params.sourceOffsetX" @input="number('sourceOffsetX', $event)" /></label>
    <label class="mask-field">取样偏移 Y<input type="number" aria-label="取样偏移 Y" data-testid="heal-offset-y" min="-1" max="1" step=".01" :value="masks.selected.params.sourceOffsetY" @input="number('sourceOffsetY', $event)" /></label>
    <p class="mask-hint">明确从目标位置 + 偏移取样，X按原图宽、Y按原图高计算。零偏移保持原样；超出图像取边缘像素。原样仿制复制颜色与细节；纹理融合保留目标的局部色调，仍需选择干净取样区。两者均不是生成式消除。</p>
  </div>
</template>
