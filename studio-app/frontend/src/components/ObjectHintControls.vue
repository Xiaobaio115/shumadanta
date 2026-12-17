<script setup lang="ts">
import { ref } from "vue";
import { useObjectSelection } from "../stores/object-selection";
const selection = useObjectSelection();
const newX = ref(50), newY = ref(50), precision = ref(false);
function coordinate(event: Event, axis: "x" | "y") {
  const input = event.target as HTMLInputElement, value = input.valueAsNumber;
  const old = selection.selectedHint;
  if (Number.isFinite(value) && value >= 0 && value <= 100) {
    if (old) selection.updateHint(selection.selectedHintIndex, { [axis]: value / 100 });
    else if (axis === "x") newX.value = value;
    else newY.value = value;
  }
  // Restore the actual value after rejected coordinates, even without a reactive change.
  input.value = String(selection.selectedHint ? +(selection.selectedHint[axis] * 100).toFixed(3) : axis === "x" ? newX.value : newY.value);
}
function selectedRadius(event: Event) {
  const input = event.target as HTMLInputElement;
  selection.updateHint(selection.selectedHintIndex, { radius: input.valueAsNumber / 100 });
  if (selection.selectedHint) input.value = String(+(selection.selectedHint.radius * 100).toFixed(3));
}
</script>

<template>
  <details class="object-hint-controls" data-testid="object-hint-controls">
    <summary>修正漏选或多选 <span v-if="selection.hints.length">{{ selection.hints.length }}/32</span></summary>
    <p class="mask-hint">在照片上标记，再贴合边缘。＋保留，−排除；退出标记后可拖动已有点，提示不会直接修改照片。</p>
    <div class="mask-actions" role="group" aria-label="物体贴合提示工具">
      <button type="button" data-testid="object-hint-foreground" :disabled="!selection.canMark" :aria-pressed="selection.hintTool === 'foreground'" @click="selection.setHintTool('foreground')">＋ 保留</button>
      <button type="button" data-testid="object-hint-background" :disabled="!selection.canMark" :aria-pressed="selection.hintTool === 'background'" @click="selection.setHintTool('background')">− 排除</button>
      <button v-if="selection.hintTool" type="button" @click="selection.setHintTool(null)">退出标记</button>
    </div>
    <label class="hint-fine">
      <input type="checkbox" data-testid="object-hint-stroke" :checked="selection.hintStroke" :disabled="!selection.canMark"
        :aria-describedby="selection.hintStroke ? 'object-hint-stroke-help' : undefined" @change="selection.setHintStroke(($event.target as HTMLInputElement).checked)" />
      拖动连续标记
    </label>
    <p v-if="selection.hintStroke" id="object-hint-stroke-help" class="mask-hint">沿漏选或多选区域涂一笔，松开添加提示；Esc 取消。超出32点整笔不添加，可增大半径或分短笔修正。</p>
    <label class="hint-radius">标记半径 <span>{{ +(selection.hintRadius * 100).toFixed(1) }}% 短边</span>
      <input type="range" aria-label="物体提示标记半径" min="0.1" max="5" step="0.1" :disabled="!selection.canMark" :value="selection.hintRadius * 100" @input="selection.setHintRadius(Number(($event.target as HTMLInputElement).value) / 100)" />
    </label>
    <button type="button" class="hint-position-toggle" :aria-expanded="precision" @click="precision = !precision">精确定位与单点修改</button>
    <div v-if="precision" class="hint-position" data-testid="object-hint-position">
      <label>当前标记
        <select aria-label="选择要修改的提示" :disabled="!selection.canMark" :value="selection.selectedHintIndex" @change="selection.selectHint(Number(($event.target as HTMLSelectElement).value))">
          <option :value="-1">新标记</option>
          <option v-for="(hint,index) in selection.hints" :key="index" :value="index">{{ index+1 }} · {{ hint.kind === 'foreground' ? '保留' : '排除' }}</option>
        </select>
      </label>
      <div class="hint-coordinate-row">
        <label>水平 %<input type="number" aria-label="提示水平位置百分比" min="0" max="100" step="0.1" :disabled="!selection.canMark" :value="selection.selectedHint ? +(selection.selectedHint.x * 100).toFixed(3) : newX" @change="coordinate($event,'x')" /></label>
        <label>垂直 %<input type="number" aria-label="提示垂直位置百分比" min="0" max="100" step="0.1" :disabled="!selection.canMark" :value="selection.selectedHint ? +(selection.selectedHint.y * 100).toFixed(3) : newY" @change="coordinate($event,'y')" /></label>
      </div>
      <label v-if="selection.selectedHint" class="hint-radius">当前点半径 · 短边 %
        <input type="number" aria-label="当前提示半径百分比" min="0.1" max="5" step="0.1" :disabled="!selection.canMark" :value="+(selection.selectedHint.radius * 100).toFixed(3)" @change="selectedRadius" />
      </label>
      <button v-if="selection.selectedHint" type="button" :disabled="!selection.canMark" data-testid="object-hint-remove-selected" @click="selection.removeHint(selection.selectedHintIndex)">删除当前提示</button>
      <button v-else type="button" :disabled="!selection.marking" data-testid="object-hint-add-position" @click="selection.addHint(newX/100,newY/100)">按坐标添加{{ selection.hintTool === 'background' ? '排除' : '保留' }}提示</button>
      <p class="mask-hint">左上角为 0%，右下角为 100%。选中画布上的标记后，方向键移动 1 像素，Shift 移动 10 像素，Delete 删除；Esc 取消拖动。</p>
    </div>
    <label v-if="selection.hints.length" class="hint-fine">
      <input type="checkbox" data-testid="object-hint-fine" :checked="selection.fineConnections"
        :disabled="selection.busy || (!selection.fineConnections && !selection.fineHintsAvailable)"
        aria-describedby="object-hint-fine-help"
        @change="selection.setFineConnections(($event.target as HTMLInputElement).checked)" />
      保留细连接
    </label>
    <p v-if="selection.hints.length" id="object-hint-fine-help" class="mask-hint">保留已识别的细窄连接，不会补画缺失部分。复杂边缘仍可能无法贴合。</p>
    <p v-if="selection.hints.length && !selection.fineHintsAvailable" class="mask-hint">细连接服务尚未就绪，可继续使用原有贴合。</p>
    <div v-if="selection.hints.length" class="mask-actions">
      <button type="button" :disabled="selection.busy" data-testid="object-hint-remove-last" @click="selection.removeHint(selection.hints.length - 1)">移除上一点</button>
      <button type="button" :disabled="selection.busy" data-testid="object-hint-clear" @click="selection.clearHints()">清空提示</button>
    </div>
    <p v-if="selection.hintTool" class="mask-hint" role="status">{{ selection.hintStroke ? '拖动涂抹' : '点击添加' }}{{ selection.hintTool === 'foreground' ? '保留' : '排除' }}提示 · Space平移 · Esc退出标记</p>
    <p v-if="!selection.hintsAvailable" class="mask-hint">本机提示服务尚未就绪。仍可使用原有圈选和手动顶点调整。</p>
  </details>
</template>

<style scoped>
.object-hint-controls { border-top: 1px solid var(--border, #393735); margin-top: 10px; padding-top: 9px; }
summary { cursor: pointer; font-size: 12px; line-height: 1.6; }
summary span { float: right; opacity: .65; font-variant-numeric: tabular-nums; }
.hint-radius { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 6px; margin: 9px 0; font-size: 11px; }
.hint-radius span { opacity: .7; }
.hint-radius input { width: 100%; }
.hint-fine { display: flex; align-items: center; gap: 7px; font-size: 12px; margin: 9px 0; }
.hint-fine input { accent-color: #e99b60; }
.hint-position { margin: 9px 0; }
.hint-position label { display:flex; flex-direction:column; gap:5px; margin:8px 0; font-size:11px; min-width:0; }
.hint-position select, .hint-position input { width:100%; min-width:0; }
.hint-coordinate-row { display:grid; grid-template-columns:1fr 1fr; gap:10px; }
button[aria-pressed="true"] { color: #ffb36f; border-color: #e99b60; background: rgba(233,155,96,.12); }
</style>
