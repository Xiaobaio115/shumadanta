import { computed, onScopeDispose, ref, shallowRef, watch } from "vue";
import { useEditor, type EditorDocument } from "../stores/editor";
import { useWorkspace } from "../stores/workspace";
import {
  blendColor,
  colorPresets,
  suggestColorFromImage,
} from "../domain/color-tools";
import { clone, colorFields, recipeEqual, zeroColor } from "../domain/recipe";
import type { ColorParams, Recipe } from "../api/types";

type Suggestion = Awaited<ReturnType<typeof suggestColorFromImage>>;
interface Snapshot {
  document: EditorDocument;
  photoId: string;
  basisId: string;
  generation: number;
  photoVersion: number;
  originalUrl: string;
  mode: string;
  recipe: Recipe;
  params: ColorParams;
}
interface Candidate {
  id: string;
  name: string;
  description: string;
  target: ColorParams;
  snapshot: Snapshot;
  suggestion?: Suggestion;
}

// Presets write a shared draft from a fixed baseline; analysis remains a candidate.
export function useColorLooks() {
  const editor = useEditor(),
    ws = useWorkspace();
  const candidate = shallowRef<Candidate>();
  const strength = ref(100),
    analyzing = ref(false),
    error = ref(""),
    status = ref("");
  let pending: Snapshot | undefined;
  let liveSnapshot: Snapshot | undefined;
  let writingPreset = false;
  const isLivePreset = computed(
    () => !!candidate.value && !candidate.value.suggestion,
  );
  let controller: AbortController | undefined;
  let request = 0;
  const blockedReason = computed(() => {
    const doc = editor.active;
    if (!doc) return "请先选择一张已完成解码的照片。";
    if (doc.recovery) return "请先确认恢复或放弃本机草稿。";
    if (doc.conflict) return "请先处理版本冲突，再选择调色候选。";
    if (doc.busy) return "正在保存或切换历史，请稍候。";
    if (doc.draft.schemaVersion !== 2) return "当前历史版本不支持调色编辑。";
    if (!editor.canEdit) return "当前照片暂不可编辑。";
    return "";
  });
  const analysisDisabledReason = computed(
    () =>
      blockedReason.value ||
      (!editor.active?.originalUrl
        ? "原始预览尚未就绪，请等待或在画布中重试预览。"
        : analyzing.value
          ? "正在分析原始预览，可随时取消。"
          : ""),
  );

  function snapshot(): Snapshot {
    const doc = editor.active!;
    return {
      document: doc,
      photoId: doc.photo.id,
      basisId: doc.basisId,
      generation: doc.generation,
      photoVersion: doc.photo.version,
      originalUrl: doc.originalUrl,
      mode: ws.mode,
      recipe: clone(doc.draft),
      params: clone(doc.draft.colorNodes[0]?.params ?? zeroColor()),
    };
  }
  function matches(value: Snapshot) {
    const doc = editor.active;
    return (
      !blockedReason.value &&
      doc === value.document &&
      ws.photoId === value.photoId &&
      doc?.basisId === value.basisId &&
      doc.generation === value.generation &&
      doc.photo.id === value.photoId &&
      doc.photo.version === value.photoVersion &&
      doc.originalUrl === value.originalUrl &&
      ws.mode === value.mode &&
      recipeEqual(doc.draft, value.recipe)
    );
  }
  function clear(message = "") {
    request++;
    controller?.abort();
    controller = undefined;
    pending = undefined;
    liveSnapshot = undefined;
    candidate.value = undefined;
    analyzing.value = false;
    error.value = "";
    status.value = message;
  }
  watch(
    () => [
      ws.photoId,
      ws.mode,
      editor.active,
      editor.active?.basisId,
      editor.active?.generation,
      editor.active?.originalUrl,
      blockedReason.value,
      editor.active?.draft,
    ],
    (current, previous) => {
      if (writingPreset) return;
      const value = pending ?? liveSnapshot ?? candidate.value?.snapshot;
      if (value && !matches(value))
        clear(
          isLivePreset.value
            ? "照片或编辑已变化，本次滤镜控制已结束；已有草稿保留。"
            : "照片或编辑已变化，候选已清除，请重新选择。",
        );
      else if (
        !value &&
        current.slice(0, 6).some((entry, index) => entry !== previous[index])
      )
        clear();
    },
    { deep: true, flush: "sync" },
  );
  onScopeDispose(() => clear());

  // Only colorNodes are restored; unrelated edits are never copied from the baseline.
  function writePresetNodes(nodes: Recipe["colorNodes"]) {
    const guard = liveSnapshot;
    if (!guard || !matches(guard)) {
      clear("照片或编辑已变化，本次滤镜控制已结束；已有草稿保留。");
      return false;
    }
    const next = clone(guard.recipe);
    next.colorNodes = clone(nodes);
    if (recipeEqual(editor.active!.draft, next)) return true;
    writingPreset = true;
    try {
      editor.update((recipe) => {
        recipe.colorNodes = clone(nodes);
      });
    } finally {
      writingPreset = false;
    }
    // An update is synchronous and increments generation once. Reject any reentrant
    // external edit/navigation too, instead of adopting it as one of our writes.
    const expected = {
      ...guard,
      generation: guard.generation + 1,
      recipe: next,
    };
    if (!matches(expected)) {
      clear("照片或编辑已变化，本次滤镜控制已结束；已有草稿保留。");
      return false;
    }
    liveSnapshot = expected;
    return true;
  }
  function updateLivePreset() {
    const value = candidate.value;
    if (!value || !isLivePreset.value || !blended.value) return;
    const nodes = clone(value.snapshot.recipe.colorNodes);
    if (strength.value !== 0) {
      const params = clone(blended.value);
      if (nodes[0]) {
        nodes[0].params = params;
        nodes[0].enabled = true;
      } else
        nodes.push({
          id: "color-1",
          kind: "BASIC_COLOR",
          version: 1,
          enabled: true,
          params,
        });
    }
    if (!writePresetNodes(nodes)) return;
    status.value =
      strength.value === 0
        ? "已还原选择滤镜前的调色，其他编辑保留。"
        : "滤镜已写入草稿，预览会自动更新；历史仍需点击「保存版本」。";
  }
  function selectPreset(id: string) {
    if (blockedReason.value || analyzing.value) return;
    const preset = colorPresets.find((item) => item.id === id);
    if (!preset) return;
    const continuing =
      isLivePreset.value && liveSnapshot && matches(liveSnapshot);
    const base = continuing ? candidate.value!.snapshot : snapshot();
    const amount =
      continuing &&
      Number.isFinite(strength.value) &&
      strength.value >= 0 &&
      strength.value <= 100
        ? strength.value
        : 100;
    clear();
    strength.value = amount;
    candidate.value = {
      id: preset.id,
      name: preset.name,
      description: preset.description,
      target: clone(preset.params),
      snapshot: base,
    };
    liveSnapshot = snapshot();
    updateLivePreset();
  }
  function undoPreset() {
    if (!isLivePreset.value || !candidate.value) return;
    if (writePresetNodes(candidate.value.snapshot.recipe.colorNodes))
      clear("已撤销本次滤镜，恢复选择前的调色；其他草稿编辑保留。");
  }
  async function analyze() {
    if (analysisDisabledReason.value) return;
    clear();
    const base = snapshot(),
      sequence = request;
    const task = new AbortController();
    controller = task;
    pending = base;
    analyzing.value = true;
    try {
      const suggestion = await suggestColorFromImage(
        base.originalUrl,
        task.signal,
      );
      if (sequence !== request || task.signal.aborted || !matches(base)) return;
      strength.value = 100;
      candidate.value = {
        id: "rules",
        name: "基础调色建议",
        description: "根据原始预览的亮度分布生成，需自行判断是否适合这张照片。",
        target: clone(suggestion.params),
        snapshot: base,
        suggestion,
      };
    } catch (cause) {
      if (sequence !== request || task.signal.aborted || !matches(base)) return;
      error.value =
        cause instanceof Error ? cause.message : "原图分析失败，请重试。";
    } finally {
      if (sequence === request) {
        analyzing.value = false;
        pending = undefined;
        controller = undefined;
      }
    }
  }
  const blended = computed(() => {
    if (
      !candidate.value ||
      !Number.isFinite(strength.value) ||
      strength.value < 0 ||
      strength.value > 100
    )
      return undefined;
    try {
      return blendColor(
        candidate.value.snapshot.params,
        candidate.value.target,
        strength.value / 100,
      );
    } catch {
      return undefined;
    }
  });
  watch(
    strength,
    () => {
      if (isLivePreset.value) updateLivePreset();
    },
    { flush: "sync" },
  );
  const differences = computed(() =>
    colorFields.map((field) => {
      const before = candidate.value?.snapshot.params[field.key] ?? 0;
      const after = blended.value?.[field.key];
      return {
        ...field,
        before,
        after,
        delta: after === undefined ? undefined : after - before,
      };
    }),
  );
  const applyDisabledReason = computed(() => {
    if (blockedReason.value) return blockedReason.value;
    if (analyzing.value) return "分析完成后才能应用。";
    if (!candidate.value) return "请先选择预设或分析原图。";
    if (!matches(liveSnapshot ?? candidate.value.snapshot))
      return "照片或编辑已变化，请重新选择。";
    if (!blended.value)
      return "请输入 0–100 的有效强度；草稿保留上次有效效果。";
    return "";
  });
  function apply() {
    // Keep the public method compatible; presets have already been written.
    if (isLivePreset.value) {
      updateLivePreset();
      return;
    }
    if (applyDisabledReason.value || !candidate.value || !blended.value) return;
    const params = clone(blended.value);
    const node = candidate.value.snapshot.recipe.colorNodes[0];
    const unchanged =
      strength.value === 0 ||
      (node?.enabled &&
        colorFields.every(
          (field) => node.params[field.key] === params[field.key],
        ));
    // Clear before editor.update, whose synchronous invalidation also clears candidates.
    clear();
    if (unchanged) {
      status.value = "参数未改变，未修改草稿。";
      return;
    }
    editor.update((recipe) => {
      const current = recipe.colorNodes[0];
      if (current) {
        current.params = params;
        current.enabled = true;
      } else
        recipe.colorNodes.push({
          id: "color-1",
          kind: "BASIC_COLOR",
          version: 1,
          enabled: true,
          params,
        });
    });
    status.value = "已应用到草稿，正在生成真实预览；请检查效果并保存版本。";
  }
  return {
    candidate,
    isLivePreset,
    undoPreset,
    strength,
    analyzing,
    error,
    status,
    blockedReason,
    analysisDisabledReason,
    applyDisabledReason,
    differences,
    selectPreset,
    analyze,
    apply,
    clear,
  };
}
