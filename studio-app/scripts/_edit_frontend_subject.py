from pathlib import Path

# 1) types.ts: AlphaMask
p = Path("frontend/src/api/types.ts")
t = p.read_text(encoding="utf-8")
old = "export type SelectionMask = ManualMask | BrushMask | PolygonMask;"
new = '''/** Model-produced subject/hair matte. `classes: []` means the whole subject. */
export interface AlphaMask {
  kind: "ALPHA";
  version: 1;
  inverted: boolean;
  feather: number;
  classes: ("HAIR" | "BODY_SKIN" | "FACE_SKIN" | "CLOTHES" | "ACCESSORY")[];
}
export type SelectionMask = ManualMask | BrushMask | PolygonMask | AlphaMask;'''
assert old in t
p.write_text(t.replace(old, new, 1), encoding="utf-8")

# 2) mask-validation.ts: ALPHA branch
p = Path("frontend/src/domain/mask-validation.ts")
t = p.read_text(encoding="utf-8")
anchor = '''  if (value.kind === "POLYGON") {'''
block = '''  if (value.kind === "ALPHA") {
    if (!exact(value, ["kind", "version", "inverted", "feather", "classes"]) || value.version !== 1 || !range(value.feather, 0, .05))
      return "AI 主体蒙版格式不正确：羽化须为0–5%。";
    const names = ["HAIR", "BODY_SKIN", "FACE_SKIN", "CLOTHES", "ACCESSORY"];
    if (!Array.isArray(value.classes) || value.classes.length > names.length || value.classes.some(n => !names.includes(n as string)))
      return "AI 主体蒙版的类别无效。";
    return "";
  }
'''
assert anchor in t
t = t.replace(anchor, block + anchor, 1)
p.write_text(t, encoding="utf-8")

# 3) masks.ts: name + addSubject
p = Path("frontend/src/stores/masks.ts")
t = p.read_text(encoding="utf-8")
old = 'export const maskName = (mask: SelectionMask) => mask.kind === "BRUSH" ? "画笔" : mask.kind === "POLYGON" ? "套索选区" : mask.kind === "PROTECTED_RADIAL" ? "五官保护" : mask.kind === "RADIAL" ? "椭圆" : "线性渐变";'
new = 'export const maskName = (mask: SelectionMask) => mask.kind === "BRUSH" ? "画笔" : mask.kind === "POLYGON" ? "套索选区" : mask.kind === "ALPHA" ? "AI 主体" : mask.kind === "PROTECTED_RADIAL" ? "五官保护" : mask.kind === "RADIAL" ? "椭圆" : "线性渐变";'
assert old in t
t = t.replace(old, new, 1)

anchor2 = '''  function dropPendingLasso() {'''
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
    message.value = "已按语义识别人像主体（含发丝边缘），预览由本机模型计算；识别失败或没有人物时会明确提示。";
    return id;
  }
'''
assert anchor2 in t
t = t.replace(anchor2, subject + anchor2, 1)

# expose in store return: find "    addRetouch," or "    addPolygon,"
if "    addPolygon," in t:
    t = t.replace("    addPolygon,", "    addPolygon,\n    addSubject,", 1)
else:
    raise SystemExit("return list anchor missing")
p.write_text(t, encoding="utf-8")
print("frontend patched")
