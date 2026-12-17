import { beforeEach, afterEach, describe, it, expect, vi } from "vitest";
import { effectScope, type EffectScope } from "vue";
import { createPinia, setActivePinia, disposePinia } from "pinia";
import { useColorLooks } from "../src/composables/useColorLooks";
import { useEditor, type EditorDocument } from "../src/stores/editor";
import { useWorkspace } from "../src/stores/workspace";
import * as colorTools from "../src/domain/color-tools";
import * as recipeTools from "../src/domain/recipe";
import { clone, defaultRecipe, zeroColor } from "../src/domain/recipe";
import { api } from "../src/api/client";
import type { Photo, Recipe } from "../src/api/types";

let pinia: ReturnType<typeof createPinia>, scope: EffectScope;
let editor: ReturnType<typeof useEditor>,
  workspace: ReturnType<typeof useWorkspace>;
let panel: ReturnType<typeof useColorLooks>;
const suggested: colorTools.ColorSuggestion = {
  algorithm: "luma-rules-v1",
  params: { ...zeroColor(), exposureEv: 0.25, shadows: 0.1 },
  reasons: ["阴影较多"],
  warnings: ["请自行判断是否符合拍摄意图。"],
  stats: {
    validPixels: 100,
    medianLuminance: 0.1,
    shadowFraction: 0.4,
    highlightFraction: 0.01,
  },
};
function document(id: string, recipe = defaultRecipe()): EditorDocument {
  const photo: Photo = {
    id,
    photoId: id,
    projectId: "project",
    displayName: `${id}.png`,
    importState: "READY",
    format: "PNG",
    isRaw: false,
    width: 1000,
    height: 1500,
    orientation: 1,
    metadata: {},
    currentRevisionId: `${id}-r0`,
    version: 1,
    organization: { favorite: false, rating: 0, version: 1 },
    thumbnailArtifactId: `${id}-thumb`,
    previewQuality: "EXACT",
    previewArtifactId: `${id}-proxy`,
    processingState: "READY",
    createdAt: "2026-11-25T00:00:00Z",
  };
  return {
    photo,
    history: [
      {
        id: `${id}-r0`,
        photoId: id,
        parentId: null,
        seq: 0,
        recipeVersion: 2,
        recipe: clone(recipe),
        recipeHash: "base",
        label: "原图",
        createdAt: photo.createdAt,
      },
    ],
    basisId: `${id}-r0`,
    base: clone(recipe),
    draft: clone(recipe),
    hash: "",
    dirty: false,
    busy: false,
    previewUrl: `/api/v1/artifacts/${id}-edited/content`,
    originalUrl: `/api/v1/artifacts/${id}-original/content`,
    originalPreviewGeneration: 0,
    originalPreviewState: "",
    originalPreviewError: "",
    draftPreviewQuality: "FAST",
    previewQuality: "EXACT",
    requestedPreviewQuality: "EXACT",
    previewFraming: JSON.stringify(recipe.framing),
    previewGeneration: 0,
    previewState: "",
    previewError: "",
    conflict: false,
    storageError: false,
    generation: 0,
    cropEditing: false,
  };
}
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("localStorage", {
    getItem: () => null,
    setItem: vi.fn(),
    removeItem: vi.fn(),
  });
  vi.spyOn(recipeTools, "recipeHash").mockResolvedValue("draft-hash");
  vi.spyOn(api, "preview").mockResolvedValue({
    previewQuality: "EXACT", jobId: "saved-preview",
    revisionId: "p1-r0",
    renderKey: "saved",
  });
  vi.spyOn(api, "cancel").mockResolvedValue(
    {} as Awaited<ReturnType<typeof api.cancel>>,
  );
  pinia = createPinia();
  setActivePinia(pinia);
  editor = useEditor();
  workspace = useWorkspace();
  workspace.projectId = "project";
  workspace.photoId = "p1";
  editor.documents.p1 = document("p1");
  editor.documents.p2 = document("p2");
  scope = effectScope();
  panel = scope.run(() => useColorLooks())!;
});
afterEach(async () => {
  await Promise.resolve(); // Let draft persistence install its cancellable timer before disposal.
  scope.stop();
  disposePinia(pinia);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function seedOtherEdits(recipe: Recipe) {
  recipe.framing = {
    crop: { x: 0.1, y: 0.2, width: 0.8, height: 0.6 },
    rotateQuarterTurns: 1,
    flipX: true,
    flipY: false,
  };
  recipe.localAdjustments = [
    {
      id: "preserved-mask",
      kind: "LOCAL_EXPOSURE",
      version: 1,
      enabled: true,
      exposureEv: 0.4,
      mask: {
        kind: "RADIAL",
        x1: 0.2,
        y1: 0.3,
        x2: 0.7,
        y2: 0.8,
        feather: 0.5,
        inverted: false,
      },
    },
  ];
}
function expectedParams(baseline: Recipe, id: string, strength = 100) {
  return colorTools.blendColor(
    baseline.colorNodes[0]?.params ?? zeroColor(),
    colorTools.colorPresets.find((preset) => preset.id === id)!.params,
    strength / 100,
  );
}
function withoutColor(recipe: Recipe) {
  return { ...clone(recipe), colorNodes: [] };
}

describe("immediate shared-draft presets", () => {
  it("immediately edits the draft and debounces real preview requests without saving a version", async () => {
    const doc = editor.active!,
      before = clone(doc.draft),
      history = clone(doc.history);
    const update = vi.spyOn(editor, "update");
    const save = vi.spyOn(api, "save");
    const draft = vi.spyOn(api, "draft").mockResolvedValue({
      previewQuality: "FAST", jobId: "draft-preview",
      revisionId: doc.basisId,
      draftHash: "draft-hash",
      renderKey: "draft",
    });
    panel.selectPreset("warm");
    expect(doc.draft.colorNodes[0]!.params).toEqual(
      expectedParams(before, "warm"),
    );
    expect(doc.dirty).toBe(true);
    expect(update).toHaveBeenCalledTimes(1);
    expect(panel.isLivePreset.value).toBe(true);
    await vi.advanceTimersByTimeAsync(200);
    panel.strength.value = 80;
    await vi.advanceTimersByTimeAsync(200);
    panel.strength.value = 25;
    const finalRecipe = clone(doc.draft);
    expect(doc.draft.colorNodes[0]!.params).toEqual(
      expectedParams(before, "warm", 25),
    );
    await vi.advanceTimersByTimeAsync(449);
    expect(draft).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(draft).toHaveBeenCalledTimes(1);
    expect(draft).toHaveBeenCalledWith(
      "p1",
      1,
      "p1-r0",
      finalRecipe,
      "draft-hash",
      expect.any(AbortSignal),
      "FAST",
    );
    expect(save).not.toHaveBeenCalled();
    expect(doc.history).toEqual(history);
    expect(panel.candidate.value?.id).toBe("warm");
    expect(panel.applyDisabledReason.value).toBe("");
    panel.apply();
    panel.apply();
    panel.selectPreset("warm");
    expect(update).toHaveBeenCalledTimes(3);
  });

  it("uses one baseline across repeated strength and preset switches, preserving framing and masks", () => {
    const doc = editor.active!;
    doc.draft.colorNodes[0]!.id = "existing-color-id";
    doc.draft.colorNodes[0]!.enabled = false;
    doc.draft.colorNodes[0]!.params = {
      ...zeroColor(),
      exposureEv: 1.2,
      tint: 0.2,
    };
    seedOtherEdits(doc.draft);
    doc.dirty = true;
    const before = clone(doc.draft),
      history = clone(doc.history);
    panel.selectPreset("warm");
    panel.strength.value = 80;
    panel.strength.value = 25;
    panel.selectPreset("cool");
    expect(panel.strength.value).toBe(25);
    expect(doc.draft.colorNodes[0]!.params).toEqual(
      expectedParams(before, "cool", 25),
    );
    panel.selectPreset("warm");
    expect(doc.draft.colorNodes[0]).toEqual({
      ...before.colorNodes[0],
      enabled: true,
      params: expectedParams(before, "warm", 25),
    });
    expect(withoutColor(doc.draft)).toEqual(withoutColor(before));
    expect(panel.candidate.value!.snapshot.recipe).toEqual(before);
    expect(doc.history).toEqual(history);
  });

  it.each(["enabled", "disabled", "missing", "multiple"])(
    "zero strength exactly restores %s baseline color nodes, including precision and enabled flags",
    async (state) => {
      const doc = editor.active!;
      doc.draft.colorNodes[0]!.params.exposureEv = 0.123456;
      if (state === "disabled") doc.draft.colorNodes[0]!.enabled = false;
      if (state === "multiple")
        doc.draft.colorNodes.push({
          ...clone(doc.draft.colorNodes[0]!),
          id: "extra-disabled",
          enabled: false,
        });
      if (state === "missing") doc.draft.colorNodes = [];
      seedOtherEdits(doc.draft);
      doc.base = clone(doc.draft);
      const before = clone(doc.draft),
        history = clone(doc.history),
        update = vi.spyOn(editor, "update");
      panel.selectPreset("warm");
      expect(doc.draft).not.toEqual(before);
      panel.strength.value = 0;
      expect(doc.draft).toEqual(before);
      expect(doc.dirty).toBe(false);
      expect(update).toHaveBeenCalledTimes(2);
      expect(panel.candidate.value?.id).toBe("warm");
      panel.selectPreset("cool");
      expect(panel.strength.value).toBe(0);
      panel.apply();
      panel.undoPreset();
      expect(update).toHaveBeenCalledTimes(2);
      expect(doc.draft).toEqual(before);
      expect(doc.history).toEqual(history);
      expect(panel.candidate.value).toBeUndefined();
      await Promise.resolve();
      expect(api.preview).toHaveBeenCalledWith("p1", "p1-r0");
    },
  );

  it.each(["disabled", "missing"])(
    "undo restores a dirty %s baseline without erasing prior unrelated edits",
    (state) => {
      const doc = editor.active!;
      seedOtherEdits(doc.draft);
      if (state === "disabled") doc.draft.colorNodes[0]!.enabled = false;
      else doc.draft.colorNodes = [];
      doc.dirty = true;
      const before = clone(doc.draft),
        update = vi.spyOn(editor, "update");
      panel.selectPreset("mono");
      panel.strength.value = 30;
      panel.undoPreset();
      expect(doc.draft).toEqual(before);
      expect(doc.dirty).toBe(true);
      expect(panel.candidate.value).toBeUndefined();
      expect(update).toHaveBeenCalledTimes(3);
      panel.undoPreset();
      expect(update).toHaveBeenCalledTimes(3);
    },
  );

  it.each(["clear", "dispose"])(
    "%s retains the live draft and a reopened panel captures a fresh baseline",
    (action) => {
      panel.selectPreset("cool");
      panel.strength.value = 40;
      const applied = clone(editor.active!.draft);
      if (action === "clear") panel.clear();
      else {
        scope.stop();
        scope = effectScope();
        panel = scope.run(() => useColorLooks())!;
      }
      expect(panel.candidate.value).toBeUndefined();
      expect(editor.active!.draft).toEqual(applied);
      panel.selectPreset("warm");
      expect(panel.strength.value).toBe(100);
      expect(panel.candidate.value!.snapshot.recipe).toEqual(applied);
      panel.undoPreset();
      expect(editor.active!.draft).toEqual(applied);
    },
  );

  it.each([NaN, Infinity, -1, 101])(
    "invalid strength %s retains the last valid effect and allows undo",
    (invalid) => {
      const baseline = clone(editor.active!.draft);
      panel.selectPreset("warm");
      panel.strength.value = 40;
      const lastValid = clone(editor.active!.draft),
        update = vi.spyOn(editor, "update");
      panel.strength.value = invalid;
      panel.apply();
      expect(update).not.toHaveBeenCalled();
      expect(editor.active!.draft).toEqual(lastValid);
      expect(panel.applyDisabledReason.value).toContain("有效强度");
      expect(
        panel.differences.value.every(
          (field) => field.after === undefined && field.delta === undefined,
        ),
      ).toBe(true);
      panel.strength.value = 25;
      expect(editor.active!.draft.colorNodes[0]!.params).toEqual(
        expectedParams(baseline, "warm", 25),
      );
      panel.strength.value = invalid;
      panel.undoPreset();
      expect(editor.active!.draft).toEqual(baseline);
    },
  );

  it("preview/hash metadata updates do not end the live session", async () => {
    const doc = editor.active!,
      before = clone(doc.draft);
    panel.selectPreset("soft");
    await Promise.resolve();
    doc.previewUrl = "/api/v1/artifacts/new-preview/content";
    doc.previewState = "预览已完成";
    doc.previewError = "";
    doc.hash = "new-render-hash";
    doc.ticket = {
      previewQuality: "EXACT", jobId: "job-1",
      revisionId: doc.basisId,
      renderKey: "render",
      draftHash: doc.hash,
    };
    doc.storageError = true;
    expect(panel.candidate.value?.id).toBe("soft");
    panel.strength.value = 50;
    expect(doc.draft.colorNodes[0]!.params).toEqual(
      expectedParams(before, "soft", 50),
    );
    expect(panel.candidate.value?.id).toBe("soft");
  });

  it.each([
    "color",
    "framing",
    "mask",
    "generation",
    "history",
    "photo",
    "version",
    "conflict",
    "busy",
    "mode",
    "recovery",
    "replacement",
    "original",
  ])(
    "%s changes end the live session; old strength/apply/undo never writes back",
    (change) => {
      panel.selectPreset("natural");
      const doc = editor.active!;
      if (change === "color") editor.color("exposureEv", 0.7);
      if (change === "framing") doc.draft.framing.flipX = true;
      if (change === "mask") editor.update((recipe) => seedOtherEdits(recipe));
      if (change === "generation") doc.generation++;
      if (change === "history") doc.basisId = "other-revision";
      if (change === "photo") {
        workspace.photoId = "p2";
        workspace.photoId = "p1";
      }
      if (change === "version") doc.photo.version++;
      if (change === "conflict") {
        doc.conflict = true;
        doc.conflict = false;
      }
      if (change === "busy") {
        doc.busy = true;
        doc.busy = false;
      }
      if (change === "mode") {
        workspace.setMode("creative");
        workspace.setMode("studio");
      }
      if (change === "recovery")
        doc.recovery = {
          projectId: "project",
          photoId: "p1",
          basisRevisionId: doc.basisId,
          draftHash: "old",
          recipe: clone(doc.draft),
          savedAt: "2026-11-25T00:00:00Z",
        };
      if (change === "replacement") editor.documents.p1 = document("p1");
      if (change === "original")
        doc.originalUrl = "/api/v1/artifacts/replaced-original/content";
      expect(panel.candidate.value).toBeUndefined();
      const current = clone(editor.active!.draft),
        update = vi.spyOn(editor, "update");
      panel.strength.value = 0;
      panel.apply();
      panel.undoPreset();
      expect(update).not.toHaveBeenCalled();
      expect(editor.active!.draft).toEqual(current);
    },
  );

  it("a save attempt ends the session even when saving fails; old undo cannot overwrite the draft", async () => {
    panel.selectPreset("warm");
    const applied = clone(editor.active!.draft);
    vi.spyOn(api, "save").mockRejectedValue(new Error("暂时无法保存"));
    const saving = editor.save();
    expect(panel.candidate.value).toBeUndefined();
    expect(await saving).toBe(false);
    const update = vi.spyOn(editor, "update");
    panel.undoPreset();
    panel.strength.value = 0;
    expect(editor.active!.draft).toEqual(applied);
    expect(update).not.toHaveBeenCalled();
    panel.selectPreset("cool");
    panel.undoPreset();
    expect(editor.active!.draft).toEqual(applied);
  });
});

describe("explicit rule-analysis candidates", () => {
  it("only analyzes originalUrl and applies once after confirmation, preserving unrelated edits", async () => {
    const doc = editor.active!;
    doc.draft.colorNodes[0]!.params.saturation = 0.4;
    seedOtherEdits(doc.draft);
    doc.dirty = true;
    const before = clone(doc.draft),
      history = clone(doc.history),
      update = vi.spyOn(editor, "update");
    const analyze = vi
      .spyOn(colorTools, "suggestColorFromImage")
      .mockResolvedValue(suggested);
    await panel.analyze();
    expect(analyze).toHaveBeenCalledWith(
      doc.originalUrl,
      expect.any(AbortSignal),
    );
    expect(panel.candidate.value?.suggestion).toEqual(suggested);
    expect(panel.isLivePreset.value).toBe(false);
    panel.strength.value = 40;
    expect(doc.draft).toEqual(before);
    expect(update).not.toHaveBeenCalled();
    expect(panel.differences.value).toHaveLength(7);
    panel.apply();
    panel.apply();
    expect(update).toHaveBeenCalledTimes(1);
    expect(doc.draft.colorNodes[0]!.params).toEqual(
      colorTools.blendColor(
        before.colorNodes[0]!.params,
        suggested.params,
        0.4,
      ),
    );
    expect(withoutColor(doc.draft)).toEqual(withoutColor(before));
    expect(doc.history).toEqual(history);
    expect(panel.candidate.value).toBeUndefined();
  });

  it.each(["enabled", "disabled", "missing"])(
    "analysis at zero strength is a strict no-op for %s nodes",
    async (state) => {
      const doc = editor.active!;
      if (state === "disabled") doc.draft.colorNodes[0]!.enabled = false;
      if (state === "missing") doc.draft.colorNodes = [];
      doc.base = clone(doc.draft);
      const before = clone(doc),
        update = vi.spyOn(editor, "update");
      vi.spyOn(colorTools, "suggestColorFromImage").mockResolvedValue(
        suggested,
      );
      await panel.analyze();
      panel.strength.value = 0;
      panel.apply();
      expect(update).not.toHaveBeenCalled();
      expect(clone(doc)).toEqual(before);
      expect(panel.status.value).toContain("未修改草稿");
    },
  );

  it.each(["cancel", "switch", "edit", "dispose", "mode", "conflict"])(
    "discards an uncancellable late analysis result after %s",
    async (action) => {
      const task = deferred<colorTools.ColorSuggestion>();
      const analyze = vi
        .spyOn(colorTools, "suggestColorFromImage")
        .mockReturnValue(task.promise);
      const run = panel.analyze();
      expect(panel.analyzing.value).toBe(true);
      const signal = analyze.mock.calls[0]![1]!;
      if (action === "cancel") panel.clear("已取消分析");
      if (action === "switch") {
        workspace.photoId = "p2";
        workspace.photoId = "p1";
      }
      if (action === "edit")
        editor.active!.draft.colorNodes[0]!.params.contrast = 0.2;
      if (action === "dispose") scope.stop();
      if (action === "mode") workspace.setMode("creative");
      if (action === "conflict") editor.active!.conflict = true;
      expect(signal.aborted).toBe(true);
      task.resolve(suggested);
      await run;
      expect(panel.candidate.value).toBeUndefined();
      expect(panel.analyzing.value).toBe(false);
    },
  );

  it("starting/cancelling analysis retains the last live preset and rejects stale failures", async () => {
    panel.selectPreset("warm");
    panel.strength.value = 25;
    const applied = clone(editor.active!.draft),
      task = deferred<colorTools.ColorSuggestion>();
    vi.spyOn(colorTools, "suggestColorFromImage").mockReturnValue(task.promise);
    const run = panel.analyze();
    expect(editor.active!.draft).toEqual(applied);
    panel.clear();
    panel.undoPreset();
    expect(editor.active!.draft).toEqual(applied);
    panel.selectPreset("cool");
    expect(panel.candidate.value!.snapshot.recipe).toEqual(applied);
    const latest = clone(editor.active!.draft);
    task.reject(new Error("stale failure"));
    await run;
    expect(panel.candidate.value?.id).toBe("cool");
    expect(panel.error.value).toBe("");
    expect(editor.active!.draft).toEqual(latest);
  });

  it("reports analysis errors and disables analysis until the original is available", async () => {
    const analyze = vi
      .spyOn(colorTools, "suggestColorFromImage")
      .mockRejectedValue(new Error("原图加载失败"));
    await panel.analyze();
    expect(panel.error.value).toBe("原图加载失败");
    expect(panel.candidate.value).toBeUndefined();
    editor.active!.originalUrl = "";
    expect(panel.analysisDisabledReason.value).toContain("原始预览尚未就绪");
    await panel.analyze();
    expect(analyze).toHaveBeenCalledTimes(1);
    workspace.photoId = "p2";
    expect(panel.error.value).toBe("");
  });

  it("does not dirty the draft when analysis recommends the existing enabled parameters", async () => {
    vi.spyOn(colorTools, "suggestColorFromImage").mockResolvedValue({
      ...suggested,
      params: zeroColor(),
    });
    const before = clone(editor.active!),
      update = vi.spyOn(editor, "update");
    await panel.analyze();
    panel.strength.value = 40;
    panel.apply();
    expect(update).not.toHaveBeenCalled();
    expect(clone(editor.active!)).toEqual(before);
    expect(panel.status.value).toContain("未修改草稿");
  });

  it("blocks analysis and presets while local recovery awaits a decision", async () => {
    const doc = editor.active!;
    doc.recovery = {
      projectId: "project",
      photoId: "p1",
      basisRevisionId: doc.basisId,
      draftHash: "old",
      recipe: clone(doc.draft),
      savedAt: "2026-11-25T00:00:00Z",
    };
    const analyze = vi.spyOn(colorTools, "suggestColorFromImage");
    panel.selectPreset("mono");
    await panel.analyze();
    expect(panel.candidate.value).toBeUndefined();
    expect(analyze).not.toHaveBeenCalled();
    expect(panel.blockedReason.value).toContain("恢复");
  });
});
