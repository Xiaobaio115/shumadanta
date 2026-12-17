from pathlib import Path
p = Path("frontend/src/stores/masks.ts")
t = p.read_text(encoding="utf-8")
old = 'export const maskName = (mask: SelectionMask) => mask.kind === "BRUSH" ? "画笔" : mask.kind === "POLYGON" ? "套索选区" : mask.kind === "PROTECTED_RADIAL" ? "五官保护" : mask.kind === "RADIAL" ? "椭圆" : "线性渐变";'
new = 'export const maskName = (mask: SelectionMask) => mask.kind === "BRUSH" ? "画笔" : mask.kind === "POLYGON" ? "套索选区" : mask.kind === "ALPHA" ? "AI 主体" : mask.kind === "PROTECTED_RADIAL" ? "五官保护" : mask.kind === "RADIAL" ? "椭圆" : "线性渐变";'
assert old in t
t = t.replace(old, new, 1)

anchor2 = '  function dropPendingLasso() {'
subject = '''  /** M3: real semantic subject matte produced by the local CPU model at render time. */
  function addSubject(classes: ("HAIR" | "BODY_SKIN" | "FACE_SKIN" | "CLOTHES" | "ACCESSORY")[] = []) {
    if (!editor.canEdit) return "";
    if (layers.value.length >= 8) { message.value = "最多8个蒙版，请删除不需要的蒙版后再添加。"; return ""; }
    const id = "subject-" + crypto.randomUUID();
    const layer: LocalAdjustment = {
      id, kind: "LOCAL_EXPOSURE", version: 1, enabled: true, exposureEv: 0,
      mask: { kind: "ALPHA", version: 1, inverted: false, feather: .01, classes },
    };
    const error = localLayersError([...layers.value, layer]);
    if (error) { message.value = error; return ""; }
    if (!editor.update(r => r.localAdjustments.push(layer))) return "";
    selectedId.value = id; editing.value = false; sampling.value = false;
    message.value = "已按语义识别人像主体（含发丝边缘），预览由本机模型计算；识别失败或画面中没有人物时会明确提示。";
    return id;
  }
'''
assert anchor2 in t
t = t.replace(anchor2, subject + anchor2, 1)

old_ret = "addPolygon, setPolygon"
assert old_ret in t
t = t.replace(old_ret, "addPolygon, addSubject, setPolygon", 1)
p.write_text(t, encoding="utf-8")
print("ok")
