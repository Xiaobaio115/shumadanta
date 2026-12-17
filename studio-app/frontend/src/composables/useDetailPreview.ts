import { ref, watch } from "vue";
import { api, artifactUrl } from "../api/client";
import type { Recipe } from "../api/types";
import { detailArtifact, type DetailBox } from "../domain/detail-region";
import { jobFailureReason } from "../domain/export-batches";
import type { Point } from "../domain/overlay-transform";
import { recipeHash } from "../domain/recipe";
import { isTerminal, useTasks } from "../stores/tasks";

interface RegionRequest {
  photoId: string;
  version: number;
  basisRevisionId: string;
  recipe: Recipe;
  proof?: string;
  center: Point;
  bounds: DetailBox;
}
interface RegionPlan {
  delay: number;
  prepare(signal: AbortSignal): RegionRequest | Promise<RegionRequest>;
}

// Each viewer owns its requests. A late ticket may only cancel its own job.
export function useDetailPreview(plan: () => RegionPlan | null) {
  const tasks = useTasks(),
    retry = ref(0);
  const url = ref(""),
    error = ref(""),
    status = ref("");
  // Only keep references to recently rendered PNGs for this photo, never editor tickets or draft data.
  const cache = new Map<string, string>();
  function failedImage() {
    cache.clear();
    url.value = "";
    error.value = "局部图像无法读取，请重试。";
  }
  watch(
    [plan, retry],
    ([request], _, cleanup) => {
      url.value = "";
      error.value = "";
      status.value = "";
      if (!request) return;
      const controller = new AbortController();
      let stale = false,
        pending = "",
        stop: (() => void) | undefined;
      const cancel = (id: string) => {
        void api.cancel(id).catch(() => {});
      };
      const timeout = setTimeout(() => {
        if (pending) cancel(pending);
        pending = "";
        stale = true;
        controller.abort();
        stop?.();
        error.value = "局部预览等待超时，请检查任务状态后重试。";
      }, 180000);
      function fail(message: string) {
        clearTimeout(timeout);
        error.value = message;
      }
      async function load() {
        try {
          const {
            photoId,
            version,
            basisRevisionId,
            recipe,
            proof,
            center,
            bounds,
          } = await request!.prepare(controller.signal);
          if (stale) return;
          const draftHash = await recipeHash(recipe);
          if (stale) return;
          const key = JSON.stringify([
            photoId,
            version,
            basisRevisionId,
            proof,
            draftHash,
            bounds,
          ]);
          const cached = cache.get(key);
          if (cached) {
            clearTimeout(timeout);
            url.value = cached;
            return;
          }
          // Keep the POST alive on teardown so even a late ticket can be cancelled by id.
          const ticket = await api.draft(
            photoId,
            version,
            basisRevisionId,
            recipe,
            draftHash,
            undefined,
            "EXACT",
            proof,
            center,
          );
          if (
            ticket.revisionId !== basisRevisionId ||
            ticket.previewQuality !== "EXACT" ||
            !ticket.jobId ||
            !ticket.renderKey ||
            ticket.draftHash !== draftHash
          )
            throw new Error("局部预览与请求不符，请重试。");
          if (stale) {
            cancel(ticket.jobId);
            return;
          }
          pending = ticket.jobId;
          tasks.add(ticket.jobId);
          stop = watch(
            () => tasks.jobs[ticket.jobId],
            (job) => {
              if (stale || !pending || !job) return;
              if (!isTerminal(job)) {
                status.value =
                  job.state === "RUNNING" ? "正在计算原尺寸局部…" : "正在排队…";
                return;
              }
              pending = "";
              clearTimeout(timeout);
              if (job.state !== "SUCCEEDED")
                return fail(
                  job.state === "CANCELLED"
                    ? "局部预览已取消。"
                    : jobFailureReason(job),
                );
              const id = detailArtifact(
                { photoId, basisRevisionId, draftHash },
                ticket,
                job,
                center,
                bounds,
              );
              if (!id) return fail("局部预览与取景范围不符，请重试。");
              url.value = artifactUrl(id);
              if (cache.size >= 4) cache.delete(cache.keys().next().value!);
              cache.set(key, url.value);
            },
            { immediate: true },
          );
        } catch (e) {
          if (!stale) fail(e instanceof Error ? e.message : "局部预览失败。");
        }
      }
      status.value = "准备局部预览…";
      const timer = setTimeout(load, request.delay);
      cleanup(() => {
        stale = true;
        controller.abort();
        clearTimeout(timer);
        clearTimeout(timeout);
        stop?.();
        if (pending) cancel(pending);
      });
    },
    { immediate: true },
  );
  return { url, error, status, failedImage, retry };
}
