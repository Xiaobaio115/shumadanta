from pathlib import Path
p = Path("frontend/src/components/MaskControls.vue")
t = p.read_text(encoding="utf-8")
old = '''          <MaskOverlay v-else :mask="layer.mask" thumbnail />'''
new = '''          <span v-else-if="layer.mask.kind === 'ALPHA'" class="alpha-thumb" aria-hidden="true">AI</span>
          <MaskOverlay v-else :mask="layer.mask" thumbnail />'''
assert old in t
p.write_text(t.replace(old, new, 1), encoding="utf-8")
print("ok")
