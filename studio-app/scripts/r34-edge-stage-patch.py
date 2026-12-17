"""Prepare R34 edge patches without changing any live frontend source.
Run: .venv/Scripts/python.exe -B -X utf8 scripts/r34-edge-stage-patch.py
masks.ts is represented ONLY by a single exact replacement and unified diff.
"""
from pathlib import Path
import difflib
import hashlib
import json

ROOT = Path(__file__).resolve().parents[1]
PATCH = ROOT/'.run/r34-edge-patch'
OUT = ROOT/'verification/r34-edge'


def sha_bytes(data):
    return hashlib.sha256(data).hexdigest()


def main():
    PATCH.mkdir(parents=True, exist_ok=True)
    source_manifest = {}
    replacements = {}

    def stage(relative, edits, mirror=False):
        source = ROOT/relative
        raw = source.read_bytes()
        text = raw.decode('utf-8')
        old = text
        for before, after in edits:
            assert text.count(before)==1, (relative, before, text.count(before))
            text = text.replace(before, after)
        source_manifest[relative] = {'originalSha256':sha_bytes(raw),
                                    'proposedSha256':sha_bytes(text.encode('utf-8')),
                                    'mode':'full-mirror' if mirror else 'exact-replacements-only'}
        replacements[relative] = [{'find':a,'replace':b} for a,b in edits]
        diff = ''.join(difflib.unified_diff(old.splitlines(keepends=True),text.splitlines(keepends=True),
                                           fromfile='a/'+relative,tofile='b/'+relative,n=3))
        (PATCH/(source.stem+'.patch')).write_text(diff, encoding='utf-8',newline='')
        if mirror:
            target = PATCH/relative
            target.parent.mkdir(parents=True,exist_ok=True)
            target.write_bytes(text.encode('utf-8'))

    # Do not generate or copy masks.ts: Harvey is working on that store concurrently.
    stage('frontend/src/stores/masks.ts', [
        ('mask: { kind: "ALPHA", version: 1, inverted: false, feather: .01, classes: normalizeSubjectClasses(classes) },',
         'mask: { kind: "ALPHA", version: 1, inverted: false, feather: 0, classes: normalizeSubjectClasses(classes) },')])
    stage('frontend/src/components/EasyBackground.vue', [
        ('自动识别人像和发丝，照片只在本机处理', '自动识别人像主体，照片只在本机处理'),
        ('不用涂蒙版、不用调羽化。光照太暗、人物太小或多人重叠时，边缘可能需要重新抠一次。',
         '自动识别不保证逐根发丝。光照太暗、人物太小或多人重叠时，复杂边缘可切到专业模式手工修边。')], mirror=True)

    insertion = '''  it.each([1, 2, 3, 4] as const)("R34 keeps persisted feather and background for ALPHA v%s", (version) => {
    const oldMask = { kind: "ALPHA", version, inverted: false, feather: .01, classes: [],
      ...(version >= 2 ? { strokes: [] } : {}),
      ...(version >= 3 ? { offsetX: .03, offsetY: -.02 } : {}),
      ...(version === 4 ? { scale: 1.1, rotation: 5 } : {}) } as AlphaMask;
    const oldLayer: LocalExposure = { id: "legacy-subject", kind: "LOCAL_EXPOSURE", version: 1, enabled: true, exposureEv: 0, mask: oldMask };
    state.editor.active.draft.localAdjustments = [oldLayer];
    state.editor.active.draft.background = { mode: "IMAGE", foregroundMaskId: oldLayer.id, backgroundBlobId: "legacy-background", positionX: .9, positionY: .5 };
    const oldJson = JSON.stringify(state.editor.active.draft);
    const masks = useMasks();
    masks.select(oldLayer.id);
    expect(JSON.stringify(state.editor.active.draft)).toBe(oldJson);
    const oldBackground = JSON.stringify(state.editor.active.draft.background);
    const oldLayerJson = JSON.stringify(masks.layers[0]);
    masks.addSubject(["HAIR"]);
    expect(JSON.stringify(masks.layers[0])).toBe(oldLayerJson);
    expect(JSON.stringify(state.editor.active.draft.background)).toBe(oldBackground);
    expect(masks.layers[1]!.mask).toMatchObject({ kind: "ALPHA", feather: 0, classes: ["HAIR"] });
  });
'''
    anchor = '  it("stops at eight layers and refuses when the editor is locked", () => {'
    stage('frontend/tests/subject-mask.test.ts', [
        ('expect(layer.mask).toMatchObject({ kind: "ALPHA", version: 1, inverted: false, feather: .01, classes: [] });',
         'expect(layer.mask).toMatchObject({ kind: "ALPHA", version: 1, inverted: false, feather: 0, classes: [] });'),
        (anchor, insertion+anchor)])
    (PATCH/'source-sha256.json').write_text(json.dumps(source_manifest,ensure_ascii=False,indent=2)+'\n','utf-8')
    (PATCH/'exact-replacements.json').write_text(json.dumps(replacements,ensure_ascii=False,indent=2)+'\n','utf-8')
    # Evaluate the staged deltas in memory with Vitest; no live source file is changed.
    harness = PATCH/'harness'
    harness.mkdir(exist_ok=True)
    config = '''import { defineConfig } from "../../../frontend/node_modules/vitest/config";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
const root = process.cwd().replace(/\\\\/g, "/");
const patchDir = resolve(root, "../.run/r34-edge-patch");
const edits = JSON.parse(readFileSync(resolve(patchDir,"exact-replacements.json"),"utf8"));
const manifest = JSON.parse(readFileSync(resolve(patchDir,"source-sha256.json"),"utf8"));
const digest = (text: string) => createHash("sha256").update(text).digest("hex");
export default defineConfig({
  cacheDir: resolve(patchDir,"harness/vite-cache"),
  plugins: [{ name: "r34-staged-deltas-only", enforce: "pre", transform(code,id) {
    const path = id.split("?")[0]!.replace(/\\\\/g,"/");
    const relative = "frontend/" + path.slice(root.length+1);
    if (!path.startsWith(root+"/") || !edits[relative]) return;
    const raw = readFileSync(path,"utf8");
    if (digest(raw)!==manifest[relative].originalSha256) throw Error("Frozen input changed: "+relative);
    // The pre-transform is expected to receive the unmodified original TypeScript.
    if (code!==raw) throw Error("Unexpected previous transform: "+relative);
    for (const edit of edits[relative]) {
      if (code.split(edit.find).length!==2) throw Error("Ambiguous replacement: "+relative);
      code = code.replace(edit.find, edit.replace);
    }
    return {code,map:null};
  }}],
  test: { include:["tests/subject-mask.test.ts"], environment:"node", clearMocks:true, maxWorkers:1 },
});
'''
    # Config sits one level deeper than the patch root: resolve the existing installation explicitly.
    config = config.replace('../../../frontend/node_modules/vitest/config',str(ROOT/'frontend/node_modules/vitest/dist/config.js').replace('\\','/'))
    (harness/'vitest.config.ts').write_text(config,encoding='utf-8')
    (PATCH/'README.md').write_text('''# R34 edge patch — staged only

Do not replace `frontend/src/stores/masks.ts` from any mirror. No mirror is included.
Apply the single hunk in `masks.patch` (or its exact replacement) to the version
that already contains Harvey's changes. If the whole-file SHA256 differs, review
the new content and apply the unique local hunk; never restore the old full file.

`frontend/src/components/EasyBackground.vue` is the only complete component mirror.
Verify its original SHA256 before copying; if it changed concurrently, merge only
the two text edits from `EasyBackground.patch`.

`subject-mask.test.patch` changes the new-mask expectation to 0 and adds persisted
ALPHA v1/v2/v3/v4 compatibility cases. The fixture helper with feather .01 remains
unchanged deliberately, exercising old recipe support.

No worker/schema/decoder/pipeline version or existing recipe is changed. Existing
.01 masks continue using the existing Gaussian and rendering; there is no blanket
migration, implicit normalization or fallback replacement of a stored value.

Run the isolated in-memory patch harness from `frontend`:

```powershell
node node_modules/vitest/vitest.mjs run --config ../.run/r34-edge-patch/harness/vitest.config.ts --reporter=json --outputFile=../verification/r34-edge/staged-frontend-tests.json
```

The harness hashes source inputs and transforms only this patch in memory. Its
cache lives under this staging directory. It does not apply patches to live source.
See `verification/r34-edge/REVIEW.md` for visual findings and acceptance limits.
''',encoding='utf-8')
    print(json.dumps(source_manifest,ensure_ascii=False,indent=2))

if __name__=='__main__':
    main()
