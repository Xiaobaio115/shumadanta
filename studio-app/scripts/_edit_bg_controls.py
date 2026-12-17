from pathlib import Path
p = Path("frontend/src/components/BackgroundControls.vue")
t = p.read_text(encoding="utf-8")

old_fn = 'function createSource() { masks.add("BRUSH"); emit("edit-mask"); }'
new_fn = old_fn + '''
function aiSubject() {
  const id = masks.addSubject();
  if (!id) return;
  source.value = id;
  if (current.value.mode === "KEEP") apply("TRANSPARENT");
}'''
assert old_fn in t
t = t.replace(old_fn, new_fn, 1)

old_btn = '''      <button v-if="!masks.layers.length" aria-label="添加背景画笔选区" @click="createSource">添加画笔保留区域</button>'''
new_btn = '''      <button aria-label="AI 识别主体" :disabled="!editor.canEdit" @click="aiSubject">AI 识别主体（人像 + 发丝）</button>
      <button v-if="!masks.layers.length" aria-label="添加背景画笔选区" @click="createSource">添加画笔保留区域</button>'''
assert old_btn in t
t = t.replace(old_btn, new_btn, 1)

old_details = '<details class="unavailable-details"><summary>AI 自动换背景</summary><p>自动识别人像、发丝分割和生成式背景尚未提供。</p></details>'
new_details = '<details class="unavailable-details"><summary>AI 主体识别说明</summary><p>「AI 识别主体」使用本机 CPU 语义分割模型（MediaPipe Selfie Multiclass），逐像素区分背景、头发、皮肤、衣物并生成软边蒙版，不联网、不上传照片。背景仍只有透明与纯色两种，生成式背景合成尚未提供；主体占画面比例过小或没有人物时会明确提示识别失败。</p></details>'
assert old_details in t
t = t.replace(old_details, new_details, 1)
p.write_text(t, encoding="utf-8")
print("ok")
