from pathlib import Path
p = Path("worker/studio_worker/recipe.py")
t = p.read_text(encoding="utf-8")
anchor = '''    if isinstance(mask, dict) and mask.get("kind") == "BRUSH":'''
block = '''    if isinstance(mask, dict) and mask.get("kind") == "ALPHA":
        required = {"kind", "version", "inverted", "feather", "classes"}
        fields(mask, required)
        if (set(mask) != required or type(mask["version"]) is not int or mask["version"] != 1
                or type(mask["inverted"]) is not bool):
            raise WorkerError("INVALID_LOCAL_ADJUSTMENT")
        number(mask["feather"], 0, .05)
        classes = mask["classes"]
        if not isinstance(classes, list) or len(classes) > len(SEGMENT_CLASSES):
            raise WorkerError("INVALID_LOCAL_ADJUSTMENT")
        for name in classes:
            if not isinstance(name, str) or name.strip().upper() not in SEGMENT_CLASSES:
                raise WorkerError("INVALID_LOCAL_ADJUSTMENT")
        return 0
'''
assert anchor in t
t = t.replace(anchor, block + anchor, 1)
head = 'PARAMS = {"exposureEv": 0'
assert head in t
t = t.replace(head, 'SEGMENT_CLASSES = ("HAIR", "BODY_SKIN", "FACE_SKIN", "CLOTHES", "ACCESSORY")\n' + head, 1)
p.write_text(t, encoding="utf-8")
print("ok")
