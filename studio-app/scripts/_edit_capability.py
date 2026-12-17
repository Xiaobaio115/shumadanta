from pathlib import Path
p = Path("backend/src/main/java/cn/digitaltart/studio/ApiController.java")
t = p.read_text(encoding="utf-8")
old_id = '            "AI_BEAUTIFY",\n'
assert old_id in t
t = t.replace(old_id, old_id + '            "SUBJECT_SEGMENT",\n', 1)
old_impl = '"LOCAL_TINT", "LOCAL_BLUR", "LOCAL_HEAL", "DETAIL_ENHANCE", "OVERLAYS")'
new_impl = '"LOCAL_TINT", "LOCAL_BLUR", "LOCAL_HEAL", "DETAIL_ENHANCE", "OVERLAYS", "SUBJECT_SEGMENT")'
assert old_impl in t
t = t.replace(old_impl, new_impl, 1)
p.write_text(t, encoding="utf-8")
print("ok")
