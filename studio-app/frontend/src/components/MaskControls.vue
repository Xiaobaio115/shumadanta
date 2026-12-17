<script setup lang="ts">
import { polygonMaskPath } from "../domain/polygon-geometry";
import { isPortraitDetail } from "../domain/portrait-details";
import LipMakeup from "./LipMakeup.vue";
import HairMakeup from "./HairMakeup.vue";
import BrowMakeup from "./BrowMakeup.vue";
import EyeshadowMakeup from "./EyeshadowMakeup.vue";
import { isHairLayer } from "../domain/hair-makeup";
import DetailLoupe from "./DetailLoupe.vue";
import BeautyPresets from "./BeautyPresets.vue";
import FaceDetectionControls from "./FaceDetectionControls.vue";
import SkinRangeControls from "./SkinRangeControls.vue";
import SharedFaceProtection from "./SharedFaceProtection.vue";
import FaceProtectionControls from "./FaceProtectionControls.vue";
import LocalCreativeParams from "./LocalCreativeParams.vue";
import { computed, ref, watch, onBeforeUnmount, onMounted } from "vue";
import { useEditor } from "../stores/editor";
import { useMasks, layerName, layerSummary } from "../stores/masks";
import { colorFields, retouchFields } from "../domain/recipe";
import MaskOverlay from "./MaskOverlay.vue";
import BrushOverlay from "./BrushOverlay.vue";
import BackgroundControls from "./BackgroundControls.vue";
import type { SelectionMask, SubjectClass } from "../api/types";
import { useWorkspace } from "../stores/workspace";
import { useCanvasView } from "../stores/canvas-view";
import { useObjectSelection } from "../stores/object-selection";
import ObjectHintControls from "./ObjectHintControls.vue";
import DraftActions from "./DraftActions.vue";
import type { CreativeLocal, ColorParams, ManualMask, RetouchParams } from "../api/types";
const props = defineProps<{ retouch?: boolean; autoLocate?: boolean; hideBeauty?: boolean; hideAutoMakeup?: boolean; creative?: CreativeLocal["kind"] }>();
const creativeKind = ref<CreativeLocal["kind"]>(props.creative ?? "LOCAL_TINT");
watch(() => props.creative, value => { if(value) creativeKind.value = value; });
const editor = useEditor(), masks = useMasks(), workspace = useWorkspace(), objectSelection = useObjectSelection(), canvasView = useCanvasView();
const subjectClasses: { id: SubjectClass; label: string }[] = [
  { id: "HAIR", label: "头发" },
  { id: "FACE_SKIN", label: "面部皮肤" },
  { id: "BODY_SKIN", label: "身体皮肤" },
  { id: "CLOTHES", label: "衣物" },
  { id: "ACCESSORY", label: "配饰" },
];
const alphaClasses = computed<SubjectClass[]>(() => masks.selected?.mask.kind === "ALPHA" ? masks.selected.mask.classes : []);
function toggleSubjectClass(name: SubjectClass) {
  const current = alphaClasses.value;
  masks.setSubjectClasses(current.includes(name) ? current.filter(item => item !== name) : [...current, name]);
}
const coords: { key: "x1" | "y1" | "x2" | "y2"; label: string }[] = [{ key: "x1", label: "起点 X" }, { key: "y1", label: "起点 Y" }, { key: "x2", label: "终点 X" }, { key: "y2", label: "终点 Y" }];
const fields = computed(() => masks.selected?.kind === "LOCAL_COLOR" ? colorFields : masks.selected?.kind === "LOCAL_EXPOSURE" ? colorFields.slice(0, 1) : []);
const index = computed(() => masks.layers.findIndex(l => l.id === masks.selectedId));
const aspect = computed(() => {
  const p = editor.active?.photo;
  // Mask coordinates are on the same upright grid as the decoded photo.
  return (p?.width || 1) / (p?.height || 1);
});
const brushFields = computed(() => [{ key: "radius", label: "半径", min: masks.brushRadiusMin * 100, max: 50, step: masks.canFineRefineAlpha ? .0001 : .1 }, { key: "hardness", label: "硬度", min: 0, max: 100, step: 1 }, { key: "opacity", label: "不透明度", min: 0, max: 100, step: 1 }] as const);
const localLabel = (key: keyof ColorParams, label: string) => key === "exposureEv" ? "蒙版曝光" : "局部" + (key === "temperatureOffset" ? "色温" : label);
function value(key: keyof ColorParams) { const l = masks.selected; return l?.kind === "LOCAL_COLOR" ? l.params[key] : l?.kind === "LOCAL_EXPOSURE" && key === "exposureEv" ? l.exposureEv : 0; }
function changeRetouch(key: Exclude<keyof RetouchParams, "skinRange" | "sharedProtection">, event: Event) { masks.retouch(key, (event.target as HTMLInputElement).valueAsNumber / 100); }
function changeColor(key: keyof ColorParams, event: Event) { masks.color(key, (event.target as HTMLInputElement).valueAsNumber); }
function coordinate(key: keyof Pick<ManualMask, "x1" | "y1" | "x2" | "y2">, event: Event) {
  masks.change(l => { if (l.mask.kind === "RADIAL" || l.mask.kind === "LINEAR" || l.mask.kind === "PROTECTED_RADIAL") l.mask[key] = (event.target as HTMLInputElement).valueAsNumber / 100; });
}
function brushValue(key: "radius" | "hardness" | "opacity", event: Event) {
  const input = event.target as HTMLInputElement, n = input.valueAsNumber / 100;
  if (!Number.isFinite(n) || n < (key === "radius" ? masks.brushRadiusMin : 0) || n > (key === "radius" ? .5 : 1)) { masks.message = `半径须为${+(masks.brushRadiusMin * 100).toFixed(4)}–50%，硬度与不透明度须为0–100%。`; return; }
  masks.brush[key] = n; masks.message = "";
}
function feather(event: Event) {
  const value = (event.target as HTMLInputElement).valueAsNumber / 100;
  if (!Number.isFinite(value)) return;
  if (masks.selected?.mask.kind === "ALPHA") {
    if (value < 0 || value > .05) { masks.message = "主体蒙版羽化须为 0–5%（原图宽度），本次未写入草稿。"; return; }
    masks.change(l => { if (l.mask.kind === "ALPHA") l.mask.feather = value; });
    return;
  }
  if (masks.selected?.mask.kind === "POLYGON") {
    // The contract rejects >5% instead of silently clamping, so say so and keep
    // the stored value untouched.
    if (value < 0 || value > .05) { masks.message = "套索羽化须为 0–5%（原图短边），本次未写入草稿。"; return; }
    masks.setLassoFeather(value);
    return;
  }
  masks.change(l => { if (l.mask.kind === "RADIAL" || l.mask.kind === "LINEAR" || l.mask.kind === "PROTECTED_RADIAL") l.mask.feather = value; });
}
function polygonPath(mask: SelectionMask) {
  if (mask.kind !== "POLYGON" || mask.points.length < 3) return "";
  return polygonMaskPath(mask);
}
function snapStrength(event: Event) {
  const value = (event.target as HTMLInputElement).valueAsNumber / 100;
  if (Number.isFinite(value)) masks.lasso.tolerance = Math.min(.08, Math.max(0, value));
}
onMounted(() => {
  if (props.autoLocate === false) return;
  if (props.retouch && masks.selected?.kind !== "LOCAL_RETOUCH" && !isPortraitDetail(masks.selected))
    masks.selectedId = masks.layers.find(l => l.kind === "LOCAL_RETOUCH")?.id ?? "";
  masks.locate();
});
onBeforeUnmount(() => { masks.editing = false; });
</script>
<template>
  <section class="mask-controls" :aria-label="props.retouch ? '局部柔肤' : '手动蒙版'">
    <template v-if="props.creative === 'LOCAL_TINT' && !props.hideAutoMakeup"><LipMakeup /><BrowMakeup /><EyeshadowMakeup /><HairMakeup /></template>
    <BeautyPresets v-if="props.retouch && !props.hideBeauty" />
    <h3 v-if="props.retouch">手动柔肤与五官保护</h3>
    <FaceDetectionControls v-if="props.retouch" />
    <p v-if="props.retouch || masks.selected?.kind === 'LOCAL_RETOUCH'" class="mask-hint">手动涂抹皮肤区域，避开眼睛、眉毛和嘴唇；不自动识别皮肤。</p>
    <p class="mask-hint">手动选区 · 在照片上绘制或调整范围。</p>
    <div v-if="props.creative" class="creative-local-entry">
      <label class="mask-field">局部工具<select aria-label="局部创作工具" data-testid="creative-local-kind" v-model="creativeKind"><option value="LOCAL_TINT">手动妆发</option><option value="LOCAL_BLUR">局部模糊</option><option value="LOCAL_HEAL">仿制修补</option></select></label>
      <div class="mask-actions"><button v-for="item in ([['BRUSH','画笔'],['RADIAL','椭圆'],['LINEAR','渐变']] as const)" :key="item[0]" :data-testid="'creative-add-' + item[0]" :aria-label="'添加创作' + item[1]" :disabled="!editor.canEdit || masks.layers.length >= 8" @click="masks.addCreative(creativeKind,item[0])">添加{{ item[1] }}</button></div>
    </div>
    <div v-else-if="props.retouch" class="mask-actions">
      <button :disabled="!editor.canEdit || masks.layers.length >= 8" aria-label="添加柔肤画笔" @click="masks.addRetouch('BRUSH')">添加柔肤画笔</button>
      <button :disabled="!editor.canEdit || masks.layers.length >= 8" aria-label="添加柔肤椭圆" @click="masks.addRetouch('RADIAL')">添加柔肤椭圆</button>
      <button :disabled="!editor.canEdit || masks.layers.length >= 8" aria-label="添加柔肤渐变" @click="masks.addRetouch('LINEAR')">添加柔肤渐变</button>
    </div>
    <div v-else class="mask-actions">
      <button :disabled="!editor.canEdit || masks.layers.length >= 8" aria-label="添加画笔蒙版" @click="masks.add('BRUSH')">添加画笔蒙版</button>
      <button :disabled="!editor.canEdit || masks.layers.length >= 8" @click="masks.add('RADIAL')">添加椭圆蒙版</button>
      <button :disabled="!editor.canEdit || masks.layers.length >= 8" @click="masks.add('LINEAR')">添加线性渐变</button>
      <button :disabled="!editor.canEdit || masks.layers.length >= 8" aria-label="添加智能套索选区" data-testid="add-lasso" @click="masks.addPolygon()">智能套索</button>
    </div>
    <p class="mask-hint" data-testid="mask-capacity">{{ masks.layers.length }}/8 个蒙版 · {{ masks.totalPoints }}/8192 个画笔点</p>
    <p v-if="masks.layers.length >= 8" class="mask-hint">最多8个蒙版，请删除不需要的蒙版后再添加。</p>
    <div class="mask-list" aria-label="蒙版列表">
      <button v-for="(layer, i) in masks.layers" :key="layer.id" :aria-pressed="masks.selectedId === layer.id" :class="{ active: masks.selectedId === layer.id }" :aria-label="'选择' + layerName(layer) + '蒙版 ' + (i + 1)" @click="masks.select(layer.id)">
        <span class="mask-thumbnail" aria-hidden="true">
          <img v-if="editor.active?.originalUrl" :src="editor.active.originalUrl" alt="" draggable="false" />
          <BrushOverlay v-if="layer.mask.kind === 'BRUSH'" :mask="layer.mask" :aspect="aspect" thumbnail />
          <svg v-else-if="layer.mask.kind === 'POLYGON'" class="polygon-thumb" viewBox="0 0 1000 1000" preserveAspectRatio="none" aria-hidden="true"><path :d="polygonPath(layer.mask)" fill-rule="evenodd" fill="#ff9a4d" :fill-opacity="layer.mask.inverted ? .12 : .32" stroke="#fff" stroke-opacity=".85" stroke-width="2" vector-effect="non-scaling-stroke" /></svg>
          <span v-else-if="layer.mask.kind === 'ALPHA'" class="alpha-thumb" aria-hidden="true">AI</span>
          <MaskOverlay v-else :mask="layer.mask" thumbnail />
        </span>
        <span class="mask-list-name">{{ layerName(layer) }} {{ i + 1 }}<small v-if="editor.active?.draft.background.foregroundMaskId === layer.id"> · 保留区域</small></span>
        <small>{{ layer.id === masks.pendingLassoId ? "未完成" : layerSummary(layer) }}</small>
      </button>
    </div>
    <p v-if="masks.pendingLassoId" class="mask-hint" role="status">圈选尚未闭合，暂不写入草稿；按 Esc 可以取消。</p>
    <fieldset v-if="masks.selected" :disabled="!editor.canEdit" class="mask-settings">
      <div class="mask-actions">
        <label><input type="checkbox" :checked="masks.selected.enabled" aria-label="启用当前蒙版" @change="masks.change(l => { l.enabled = !l.enabled })" />{{ masks.selected.kind === 'LOCAL_RETOUCH' ? '启用柔肤' : masks.selected.kind === 'LOCAL_TINT' ? '启用妆发' : masks.selected.kind === 'LOCAL_BLUR' ? '启用模糊' : masks.selected.kind === 'LOCAL_HEAL' ? '启用修补' : '启用调色' }}</label>
        <label v-if="!isHairLayer(masks.selected)"><input type="checkbox" :checked="masks.selected.mask.inverted" aria-label="反选当前蒙版" @change="masks.change(l => { l.mask.inverted = !l.mask.inverted })" />反选</label>
        <button aria-label="删除蒙版" @click="masks.remove">删除蒙版</button>
      </div>
      <div class="mask-actions">
        <button aria-label="复制蒙版" :disabled="masks.selectedId === masks.pendingLassoId || masks.layers.length >= 8" @click="masks.duplicate">复制蒙版</button>
        <button aria-label="上移蒙版" :disabled="masks.selectedId === masks.pendingLassoId || index <= 0" @click="masks.reorder(-1)">上移蒙版</button>
        <button aria-label="下移蒙版" :disabled="masks.selectedId === masks.pendingLassoId || index >= masks.layers.length - 1" @click="masks.reorder(1)">下移蒙版</button>
      </div>
      <template v-if="masks.selected.kind === 'LOCAL_RETOUCH'">
        <h3 v-if="!props.retouch">局部柔肤</h3>
        <DetailLoupe v-if="workspace.mode === 'studio' && editor.active" :key="editor.active.photo.id + ':' + masks.selected.id" :skin="masks.selected" />
        <template v-for="field in retouchFields" :key="field.key">
          <label class="mask-field"><span>{{ field.label }} <small>{{ field.key === 'radius' ? '% 原图短边' : '%' }}</small></span><input type="number" :aria-label="field.label + '数值'" :min="field.min" :max="field.max" :step="field.step" :value="+(masks.selected.params[field.key] * 100).toFixed(4)" @input="changeRetouch(field.key, $event)" /></label>
          <input type="range" :aria-label="field.label" :min="field.min" :max="field.max" :step="field.step" :value="masks.selected.params[field.key] * 100" @input="changeRetouch(field.key, $event)" />
        </template>
        <p class="mask-hint">柔肤半径按原图短边计算，实际半径上限为64像素。细节保护越高，越保留纹理与边缘。参数实时预览，完成范围编辑后查看结果。</p>
      </template>
      <SharedFaceProtection v-if="masks.selected.kind === 'LOCAL_RETOUCH' && workspace.mode === 'studio'" />
      <SkinRangeControls v-if="masks.selected.kind === 'LOCAL_RETOUCH'" />
      <LocalCreativeParams />
      <FaceProtectionControls v-if="masks.selected.mask.kind === 'PROTECTED_RADIAL'" />
      <template v-if="masks.selected.mask.kind === 'BRUSH' || (masks.selected.mask.kind === 'ALPHA' && workspace.mode === 'studio')">
        <div v-if="masks.selected.mask.kind === 'ALPHA'" class="mask-actions" aria-label="模型蒙版修边">
          <button aria-label="移动模型蒙版" :disabled="!masks.canTransformAlpha" :aria-pressed="masks.tool === 'transform' && masks.editing" @click="masks.locate()">移动选区</button>
          <button aria-label="蒙版位置归零" :disabled="!masks.canTransformAlpha || !(masks.selected.mask.offsetX || masks.selected.mask.offsetY)" @click="masks.resetAlphaPosition">位置归零</button>
          <button aria-label="补选模型蒙版" :disabled="!masks.canRefineAlpha" :aria-pressed="masks.tool === 'add' && masks.editing" @click="masks.refineAlpha('add')">补选</button>
          <button aria-label="擦除模型蒙版" :disabled="!masks.canRefineAlpha" :aria-pressed="masks.tool === 'erase' && masks.editing" @click="masks.refineAlpha('erase')">擦除</button>
          <button aria-label="恢复模型范围" :disabled="!masks.canRefineAlpha || !masks.selected.mask.strokes?.length" @click="masks.resetAlpha">恢复模型范围</button>
        </div>
        <template v-if="masks.selected.mask.kind === 'ALPHA'">
          <label v-for="axis in (['offsetX', 'offsetY'] as const)" :key="axis" class="mask-field"><span>{{ axis === 'offsetX' ? '水平位移' : '垂直位移' }} <small>%</small></span><input type="number" :aria-label="axis === 'offsetX' ? '模型蒙版水平位移' : '模型蒙版垂直位移'" min="-100" max="100" step="0.1" :disabled="!masks.canTransformAlpha" :value="+((masks.selected.mask[axis] ?? 0) * 100).toFixed(3)" @change="masks.moveAlphaTo(axis, ($event.target as HTMLInputElement).valueAsNumber / 100)" /></label>
          <template v-if="workspace.mode === 'studio'">
            <label class="mask-field"><span>等比缩放 <small>%</small></span><input type="number" aria-label="模型蒙版等比缩放" min="25" max="400" step="1" :disabled="!masks.canAffineAlpha" :value="+((masks.selected.mask.scale ?? 1) * 100).toFixed(2)" @input="masks.setAlphaAffine('scale', ($event.target as HTMLInputElement).valueAsNumber / 100)" /></label>
            <input type="range" aria-label="模型蒙版缩放滑杆" min="25" max="400" step="1" :disabled="!masks.canAffineAlpha" :value="(masks.selected.mask.scale ?? 1) * 100" @input="masks.setAlphaAffine('scale', ($event.target as HTMLInputElement).valueAsNumber / 100)" />
            <label class="mask-field"><span>顺时针旋转 <small>°</small></span><input type="number" aria-label="模型蒙版旋转" min="-180" max="180" step="1" :disabled="!masks.canAffineAlpha" :value="masks.selected.mask.rotation ?? 0" @input="masks.setAlphaAffine('rotation', ($event.target as HTMLInputElement).valueAsNumber)" /></label>
            <input type="range" aria-label="模型蒙版旋转滑杆" min="-180" max="180" step="1" :disabled="!masks.canAffineAlpha" :value="masks.selected.mask.rotation ?? 0" @input="masks.setAlphaAffine('rotation', ($event.target as HTMLInputElement).valueAsNumber)" />
            <button aria-label="模型蒙版变换归零" :disabled="!masks.canAffineAlpha || !((masks.selected.mask.scale ?? 1) !== 1 || masks.selected.mask.rotation || masks.selected.mask.offsetX || masks.selected.mask.offsetY)" @click="masks.resetAlphaAffine">变换归零</button>
            <p class="mask-hint">围绕原图中心旋转和等比缩放，补选与擦除随选区一起变换。数值实时写入草稿，可撤销；恢复模型范围只清除修边。</p>
          </template>
          <p class="mask-hint">拖动橙色选区可整体移动，方向键微调1像素，Shift加速到10像素。移动的是作用范围，照片内容保持原位；越界部分移回即可恢复。拖动时为快速范围预览，松手后更新精确范围。</p>
        </template>
        <p v-if="masks.selected.mask.kind === 'ALPHA'" class="mask-hint" data-testid="alpha-refine-hint">{{ masks.canRefineAlpha ? (workspace.mode === 'studio' ? '在画布的「蒙版视图」中选择检查底色，补选或擦除后松手即写入草稿。' : '补选或擦除边缘，松手即写入草稿。') : '当前本机服务不支持蒙版修边，请更新服务后重试。' }}</p>
        <div v-if="masks.selected.mask.kind === 'BRUSH'" class="mask-actions brush-tool-picker" aria-label="手动画笔工具">
          <button v-if="masks.selected.mask.kind === 'BRUSH'" aria-label="画笔添加" :aria-pressed="masks.tool === 'add' && masks.editing" @click="masks.locate(); masks.tool = 'add'">画笔添加</button>
          <button v-if="masks.selected.mask.kind === 'BRUSH'" aria-label="橡皮擦" :aria-pressed="masks.tool === 'erase' && masks.editing" @click="masks.locate(); masks.tool = 'erase'">橡皮擦</button>
          <button v-if="masks.selected.mask.kind === 'BRUSH'" aria-label="移动画笔蒙版" :aria-pressed="masks.tool === 'transform' && masks.editing" @click="masks.locate(); masks.tool = 'transform'">移动</button>
        </div>
        <template v-if="masks.selected.mask.kind === 'ALPHA' && workspace.mode === 'studio'">
          <label class="mask-field"><span>画笔半径 <small>原图像素</small></span><input type="number" aria-label="修边画笔原图像素半径" :min="Math.max(1, Math.ceil(masks.sourceShortEdge * .00001))" :max="Math.floor(masks.sourceShortEdge / 2)" step="1" :disabled="!masks.canFineRefineAlpha || !masks.sourceShortEdge" :value="+masks.brushRadiusPixels.toFixed(3)" @change="masks.setBrushRadiusPixels(($event.target as HTMLInputElement).valueAsNumber)" /></label>
          <div v-if="masks.canFineRefineAlpha && masks.sourceShortEdge >= 2" class="mask-actions brush-tool-picker" role="group" aria-label="常用修边半径">
            <button v-for="px in [1, 3, 6, 12]" :key="px" type="button" :disabled="px > masks.sourceShortEdge / 2 || px < masks.sourceShortEdge * .00001" :aria-label="`修边半径 ${px} 像素`" :aria-pressed="Math.abs(masks.brushRadiusPixels - px) < .000001" @click="masks.setBrushRadiusPixels(px)">{{ px }} px</button>
          </div>
          <p class="mask-hint">{{ masks.canFineRefineAlpha ? '建议放大至 100% 以上。画布聚焦后按 [ 或 ] 调整半径，按住 Shift 每次调整 10 像素。' : '更新本机服务后可启用最小1像素的精细修边；已有笔画保持不变。' }}</p>
        </template>
        <template v-for="field in brushFields" :key="field.key">
          <label class="mask-field"><span>{{ field.label }} <small>{{ field.key === 'radius' ? '% 原图短边' : '%' }}</small></span><input type="number" :aria-label="'画笔' + field.label + '数值'" :min="field.min" :max="field.max" :step="field.step" :value="+(masks.brush[field.key] * 100).toFixed(6)" @input="brushValue(field.key, $event)" /></label>
          <input type="range" :aria-label="'画笔' + field.label" :min="field.min" :max="field.max" :step="field.step" :value="masks.brush[field.key] * 100" @input="brushValue(field.key, $event)" />
        </template>
        <p v-if="masks.canFineRefineAlpha && masks.sourceShortEdge" class="mask-hint" data-testid="fine-brush-diameter">笔径 {{ +(masks.brushRadiusPixels * 2).toFixed(3) }} 原图像素 · 仅影响新笔画</p>
        <p v-else class="mask-hint">笔径 {{ +(masks.brush.radius * 200).toFixed(4) }}% · 新笔画使用当前设置</p>
        <button aria-label="撤回最后一笔" :disabled="!masks.selected.mask.strokes?.length || (masks.selected.mask.kind === 'ALPHA' && !masks.canRefineAlpha)" @click="masks.undoStroke">撤回最后一笔</button>
        <p class="mask-hint" data-testid="brush-capacity">{{ masks.selected.mask.strokes?.length ?? 0 }}/64 笔 · {{ masks.pointCount }}/2048 个点 · 每笔最多256点</p>
        <p v-if="(masks.selected.mask.strokes?.length ?? 0) >= 64 || masks.pointCount >= 2048 || masks.totalPoints >= 8192" class="mask-hint">画笔容量已满，请撤回笔画或新建蒙版。</p>
      </template>
      <button class="mask-range-button" :aria-pressed="masks.editing" @click="masks.editRange">{{ masks.editing ? '查看处理结果' : '定位并编辑蒙版' }}</button>
      <p class="mask-hint">{{ masks.editing ? ((masks.selected?.mask.kind === 'ALPHA' ? canvasView.inspectionView.legend : masks.selected?.mask.kind === 'BRUSH' ? canvasView.brushView.legend : '橙色为选区') + ' · 当前显示完整原构图 · Space 平移 · Esc 取消') : '查看处理结果后，可继续调整当前层参数。' }}</p>
      <h3 v-if="fields.length">局部{{ masks.selected.kind === 'LOCAL_COLOR' ? '色彩' : '光线' }}</h3>
      <button v-if="masks.selected.kind === 'LOCAL_EXPOSURE'" aria-label="启用局部色彩" @click="masks.upgradeColor">启用局部色彩</button>
      <template v-for="field in fields" :key="field.key">
        <label class="mask-field"><span>局部{{ field.label }} <small>{{ field.key === 'exposureEv' ? 'EV' : '' }}</small></span><input type="number" :aria-label="localLabel(field.key, field.label) + '数值'" :min="field.min" :max="field.max" :step="field.step" :value="value(field.key)" @input="changeColor(field.key, $event)" /></label>
        <input type="range" :aria-label="localLabel(field.key, field.label)" :min="field.min" :max="field.max" :step="field.step" :value="value(field.key)" @input="changeColor(field.key, $event)" />
      </template>
      <template v-if="masks.selected.mask.kind === 'POLYGON'">
        <div class="mask-actions">
          <button aria-label="重新圈选" data-testid="relasso" @click="masks.editPolygon()">重新圈选</button>
          <button aria-label="切换套索取区反选" @click="masks.invertPolygon()">{{ masks.selected.mask.inverted ? '取消反选' : '只调节选区外' }}</button>
        </div>
        <label class="mask-field"><span>边缘吸附 <small>% 短边 · 0 为关闭</small></span><input type="number" aria-label="套索吸附强度数值" min="0" max="8" step="0.1" :value="+(masks.lasso.tolerance * 100).toFixed(1)" @input="snapStrength" /></label>
        <input type="range" aria-label="套索吸附强度" min="0" max="8" step="0.1" :value="masks.lasso.tolerance * 100" @input="snapStrength" />
        <label class="mask-field"><span>羽化 <small>% 短边</small></span><input type="number" aria-label="套索羽化数值" min="0" max="5" step="any" :value="+(masks.selected.mask.feather * 100).toFixed(5)" @input="feather" /></label>
        <input type="range" aria-label="套索羽化" min="0" max="5" step="0.1" :value="masks.selected.mask.feather * 100" @input="feather" />
        <div v-if="workspace.mode === 'studio'" class="object-refine">
          <div v-if="masks.lassoRadius !== null" class="mask-actions" role="group" aria-label="套索羽化快捷设置">
            <span class="mask-hint" aria-live="polite" data-testid="lasso-radius">原图半径 {{ masks.lassoRadius }} px</span>
            <button v-for="px in [0, 1, 2]" :key="px" type="button" :aria-label="`套索羽化 ${px} 像素`"
              :aria-pressed="masks.lassoRadius === px" :disabled="px > masks.sourceShortEdge * .05"
              @click="masks.setLassoRadius(px)">{{ px ? `${px} px` : '硬边' }}</button>
          </div>
          <p v-if="masks.selected.mask.version === 2 && masks.selected.mask.holes.length && (masks.lassoRadius ?? 0) > 1" class="mask-hint">小孔变浅时，可试试 1 px 或硬边。</p>
          <p class="mask-hint" data-testid="polygon-hole-count">内部空洞：{{ masks.selected.mask.version === 2 ? masks.selected.mask.holes.length : 0 }} 个 · 反选和羽化作用于整个蒙版</p>
          <div class="mask-actions">
            <button aria-label="贴合物体边缘" data-testid="object-refine" :disabled="!objectSelection.canApply" @click="objectSelection.start()">{{ objectSelection.running ? '正在贴合…' : '贴合物体边缘' }}</button>
            <button v-if="objectSelection.running" aria-label="停止物体贴合" data-testid="object-refine-cancel" @click="objectSelection.cancel()">停止</button>
          </div>
          <ObjectHintControls />
          <p class="mask-hint" data-testid="object-refine-hint">专业工具 · 本机 GrabCut · 非 SAM · 不识别物体名称。沿明显颜色/边缘反差贴合一个连通物体及其内部空洞，不包含其他分离物体，不用于透明材质或发丝精细分割。</p>
          <p v-if="objectSelection.message" role="status" class="mask-hint" data-testid="object-refine-message">{{ objectSelection.message }}</p>
          <p v-if="objectSelection.error" role="alert" class="mask-hint object-refine-error" data-testid="object-refine-error">{{ objectSelection.error }}</p>
        </div>
        <p class="mask-hint" data-testid="lasso-hint">拖顶点微调内外轮廓，拖中心同步移动；也可按 Tab 聚焦手柄，用方向键微调 1 个显示画布像素，Shift 加速到 10 像素。重新圈选保留已有空洞，无效轮廓不会提交。吸附只跟随明显反差边缘，不是物体识别。</p>
      </template>
      <template v-else-if="masks.selected.mask.kind === 'ALPHA'">
        <div v-if="workspace.mode === 'studio' && !isHairLayer(masks.selected)" class="alpha-classes" role="group" aria-label="识别内容">
          <button type="button" :aria-pressed="alphaClasses.length === 0" @click="masks.setSubjectClasses([])">全部人像</button>
          <button v-for="item in subjectClasses" :key="item.id" type="button" :aria-pressed="alphaClasses.includes(item.id)" @click="toggleSubjectClass(item.id)">{{ item.label }}</button>
        </div>
        <p v-if="workspace.mode === 'studio' && !isHairLayer(masks.selected)" class="mask-hint">全部人像保留人物整体；也可只保留头发、皮肤、衣物或配饰。类别由同一模型逐像素判断，可多选。</p>
        <label class="mask-field"><span>边缘羽化 <small>% 宽</small></span><input type="number" aria-label="主体蒙版羽化数值" min="0" max="5" step="0.5" :value="+(masks.selected.mask.feather * 100).toFixed(1)" @input="feather" /></label>
        <input type="range" aria-label="主体蒙版羽化" min="0" max="5" step="0.5" :value="masks.selected.mask.feather * 100" @input="feather" />
        <p class="mask-hint" data-testid="alpha-hint">本层由本机模型识别，边缘保留软过渡；自动发色层仅选头发，其他主体层按所选类别处理。专业模式可补选、擦除、拖动范围，并通过上方面板旋转和等比缩放。</p>
      </template>
      <template v-else-if="masks.selected.mask.kind !== 'BRUSH'">
        <label class="mask-field"><span>羽化 <small>%</small></span><input type="number" aria-label="蒙版羽化数值" min="0" max="100" :value="masks.selected.mask.feather * 100" @input="feather" /></label>
        <input type="range" aria-label="蒙版羽化" min="0" max="100" :value="masks.selected.mask.feather * 100" @input="feather" />
        <details class="mask-coordinates"><summary>精确范围 · 原图百分比</summary><div class="mask-coordinate-grid"><label v-for="coord in coords" :key="coord.key">{{ coord.label }}<input type="number" min="0" max="100" step="0.1" :aria-label="'蒙版' + coord.label" :value="Math.round((masks.selected.mask as any)[coord.key] * 10000) / 100" @change="coordinate(coord.key, $event)" /></label></div></details>
      </template>
    </fieldset>
    <DraftActions />
    <p v-if="masks.message" role="status" class="mask-hint">{{ masks.message }}</p>
    <BackgroundControls :history="false" />
    <p v-if="props.retouch" class="mask-hint">一键自然美颜使用本机478点定位与自动肤色取样；五官参数可在自然微调或专业人像面板调整，身体参数需手动对齐锚点。局部瑕疵可使用仿制修补。</p>
    <details class="unavailable-details"><summary>自动蒙版与更多工具</summary><p>人物与发丝的自动识别已提供（AI 主体蒙版，可只保留头发/皮肤/衣物等类别）；天空识别与物体级语义选区仍未提供。套索在专业工作室中可用本机 GrabCut 沿明显边缘贴合（非 SAM，不识别物体名称）。当前也可使用手动画笔、橡皮擦、椭圆和线性渐变。</p></details>
  </section>
</template>
