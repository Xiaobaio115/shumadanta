from pathlib import Path

p = Path("frontend/src/components/PhotoCanvas.vue")
t = p.read_text(encoding="utf-8")
old = 'const geometricMask = computed(() => { const mask = maskDraft.value ?? masks.selected?.mask; return mask && mask.kind !== "BRUSH" && mask.kind !== "POLYGON" ? mask : null; });'
new = 'const geometricMask = computed(() => { const mask = maskDraft.value ?? masks.selected?.mask; return mask && mask.kind !== "BRUSH" && mask.kind !== "POLYGON" && mask.kind !== "ALPHA" ? mask : null; });'
assert old in t
t = t.replace(old, new, 1)

old2 = '''  if (mask.kind === "POLYGON") return;'''
new2 = '''  if (mask.kind === "POLYGON" || mask.kind === "ALPHA") return;'''
assert old2 in t
t = t.replace(old2, new2, 1)

old3 = 'const next = source.kind === "POLYGON" ? null : source.kind === "BRUSH" ? moveBrush(source, drag, end) : transformedMask(source, drag, end, drag.handle);'
new3 = 'const next = source.kind === "POLYGON" || source.kind === "ALPHA" ? null : source.kind === "BRUSH" ? moveBrush(source, drag, end) : transformedMask(source, drag, end, drag.handle);'
assert old3 in t
t = t.replace(old3, new3, 1)
p.write_text(t, encoding="utf-8")

p = Path("frontend/src/domain/skin-range.ts")
t = p.read_text(encoding="utf-8")
old4 = '''    sampleX: mask.kind === "BRUSH" ? .5 : mask.x1 + (mask.x2-mask.x1)*.3,
    sampleY: mask.kind === "BRUSH" ? .5 : mask.y1 + (mask.y2-mask.y1)*.62,'''
new4 = '''    sampleX: mask.kind === "BRUSH" || mask.kind === "ALPHA" ? .5 : mask.x1 + (mask.x2-mask.x1)*.3,
    sampleY: mask.kind === "BRUSH" || mask.kind === "ALPHA" ? .5 : mask.y1 + (mask.y2-mask.y1)*.62,'''
assert old4 in t
t = t.replace(old4, new4, 1)
p.write_text(t, encoding="utf-8")

p = Path("frontend/src/components/MaskControls.vue")
t = p.read_text(encoding="utf-8")
old5 = '''      <template v-else-if="masks.selected.mask.kind !== 'BRUSH'">'''
new5 = '''      <template v-else-if="masks.selected.mask.kind === 'ALPHA'">
        <label class="mask-field"><span>边缘羽化 <small>% 宽</small></span><input type="number" aria-label="主体蒙版羽化数值" min="0" max="5" step="0.5" :value="+(masks.selected.mask.feather * 100).toFixed(1)" @input="feather" /></label>
        <input type="range" aria-label="主体蒙版羽化" min="0" max="5" step="0.5" :value="masks.selected.mask.feather * 100" @input="feather" />
        <p class="mask-hint" data-testid="alpha-hint">本层由本机语义分割模型逐像素生成：背景为0、人物（含发丝）为1，边缘是模型给出的软过渡。可在「手动背景」里选透明或纯色背景。没有几何控制点可拖动。</p>
      </template>
      <template v-else-if="masks.selected.mask.kind !== 'BRUSH'">'''
assert old5 in t
t = t.replace(old5, new5, 1)
old6 = ':value="Math.round(masks.selected.mask[coord.key] * 10000) / 100"'
new6 = ':value="Math.round((masks.selected.mask as any)[coord.key] * 10000) / 100"'
assert old6 in t
t = t.replace(old6, new6, 1)
p.write_text(t, encoding="utf-8")
print("ok")
