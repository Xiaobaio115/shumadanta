import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { effectScope, type EffectScope } from "vue";
import { faceLandmarksApi } from "../src/api/face-detection";
import { useCullingFaces } from "../src/composables/useCullingFaces";
import { faceReviewItem, reviewJob } from "./culling-faces.fixture";
let scope: EffectScope;
function setup() {
  scope = effectScope();
  return scope.run(useCullingFaces)!;
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(faceLandmarksApi, "latest").mockResolvedValue(reviewJob());
  vi.spyOn(faceLandmarksApi, "get").mockResolvedValue(reviewJob());
  vi.spyOn(faceLandmarksApi, "create").mockResolvedValue(reviewJob());
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          data: {
            tools: [{ toolId: "FACE_LANDMARKS", availability: "READY" }],
          },
        }),
        { status: 200 },
      ),
    ),
  );
});
afterEach(() => {
  scope?.stop();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
describe("R24 independent culling review lifecycle", () => {
  it("reuses persisted landmarks without editing the culling item", async () => {
    const c = setup(),
      item = faceReviewItem(),
      before = structuredClone(item);
    await c.inspect(item);
    expect(c.state(item)?.status).toBe("ready");
    expect(item).toEqual(before);
    expect(faceLandmarksApi.create).not.toHaveBeenCalled();
    await c.inspect(item);
    expect(faceLandmarksApi.latest).toHaveBeenCalledTimes(2);
    expect(faceLandmarksApi.create).toHaveBeenCalledTimes(1);
  });
  it("creates only when absent and polls actual completion", async () => {
    vi.mocked(faceLandmarksApi.latest).mockResolvedValue(null);
    vi.mocked(faceLandmarksApi.create).mockResolvedValue(reviewJob("QUEUED"));
    const c = setup(),
      item = faceReviewItem(),
      pending = c.inspect(item);
    await vi.advanceTimersByTimeAsync(700);
    await pending;
    expect(c.state(item)?.status).toBe("ready");
    expect(faceLandmarksApi.create).toHaveBeenCalledTimes(1);
    expect(c.busyId.value).toBe("");
  });
  it("keeps one request active and stores results under the right photo", async () => {
    let resolve!: (v: ReturnType<typeof reviewJob>) => void;
    vi.mocked(faceLandmarksApi.latest).mockReturnValue(
      new Promise((r) => (resolve = r)),
    );
    const c = setup(),
      first = faceReviewItem(),
      second = faceReviewItem("p2"),
      pending = c.inspect(first);
    await c.inspect(second);
    expect(faceLandmarksApi.latest).toHaveBeenCalledTimes(1);
    resolve(reviewJob());
    await pending;
    expect(c.state(first)?.status).toBe("ready");
    expect(c.state(second)).toBeUndefined();
  });
  it("stops waiting without cancelling a potentially shared server task", async () => {
    vi.mocked(faceLandmarksApi.latest).mockResolvedValue(reviewJob("RUNNING"));
    const c = setup(),
      item = faceReviewItem(),
      pending = c.inspect(item);
    await vi.advanceTimersByTimeAsync(100);
    c.stop();
    await pending;
    expect(c.state(item)?.status).toBe("stopped");
    expect(c.state(item)?.message).toContain("仍可继续");
    expect(faceLandmarksApi.get).not.toHaveBeenCalled();
    expect(c.busyId.value).toBe("");
  });
  it("ignores a late result after dialog disposal", async () => {
    let resolve!: (v: ReturnType<typeof reviewJob>) => void;
    vi.mocked(faceLandmarksApi.latest).mockReturnValue(
      new Promise((r) => (resolve = r)),
    );
    const c = setup(),
      item = faceReviewItem(),
      pending = c.inspect(item);
    scope.stop();
    resolve(reviewJob());
    await pending;
    expect(c.state(item)?.status).toBe("stopped");
    expect(c.state(item)?.faces).toEqual([]);
  });
  it("does not reuse data when original dimensions or hash change", async () => {
    const c = setup(),
      item = faceReviewItem();
    await c.inspect(item);
    item.analysis!.height = 801;
    expect(c.state(item)).toBeUndefined();
    await c.inspect(item);
    expect(c.state(item)?.status).toBe("error");
  });
  it("does not attach a delayed result to a replaced source", async () => {
    let resolve!: (v: ReturnType<typeof reviewJob>) => void;
    vi.mocked(faceLandmarksApi.latest).mockReturnValue(
      new Promise((r) => (resolve = r)),
    );
    const c = setup(),
      item = faceReviewItem(),
      pending = c.inspect(item);
    item.analysis!.sourceSha256 = "a".repeat(64);
    resolve(reviewJob());
    await pending;
    expect(c.state(item)).toBeUndefined();
    expect(c.busyId.value).toBe("");
  });
  it("stops polling after a bounded wait and permits a retry", async () => {
    vi.mocked(faceLandmarksApi.latest).mockResolvedValue(reviewJob("RUNNING"));
    vi.mocked(faceLandmarksApi.get).mockResolvedValue(reviewJob("RUNNING"));
    const c = setup(),
      item = faceReviewItem(),
      pending = c.inspect(item);
    await vi.advanceTimersByTimeAsync(301000);
    await pending;
    expect(c.state(item)?.status).toBe("error");
    expect(c.state(item)?.message).toContain("超时");
    expect(c.busyId.value).toBe("");
    vi.mocked(faceLandmarksApi.latest).mockResolvedValue(reviewJob());
    await c.inspect(item);
    expect(c.state(item)?.status).toBe("ready");
  });
  it("reuses successful persisted data after a transport failure", async () => {
    vi.mocked(faceLandmarksApi.latest).mockRejectedValueOnce(
      new Error("网络读取失败"),
    );
    const c = setup(),
      item = faceReviewItem();
    await c.inspect(item);
    expect(c.state(item)?.status).toBe("error");
    await c.inspect(item);
    expect(c.state(item)?.status).toBe("ready");
    expect(faceLandmarksApi.create).not.toHaveBeenCalled();
  });
  it("recreates invalid stale landmarks on explicit retry", async () => {
    const invalid = reviewJob();
    invalid.detection!.sourceSha256 = "b".repeat(64);
    vi.mocked(faceLandmarksApi.latest).mockResolvedValue(invalid);
    const c = setup(),
      item = faceReviewItem();
    await c.inspect(item);
    expect(c.state(item)?.refreshRequired).toBe(true);
    await c.inspect(item);
    expect(c.state(item)?.status).toBe("ready");
    expect(faceLandmarksApi.create).toHaveBeenCalledTimes(1);
  });
  it.each(["wrong-photo", "wrong-source", "failed"])(
    "reports %s without manufacturing eye hints",
    async (kind) => {
      const job = reviewJob();
      if (kind === "wrong-photo") job.photoId = "other";
      if (kind === "wrong-source") job.detection!.sourceSha256 = "1".repeat(64);
      if (kind === "failed") job.state = "FAILED";
      vi.mocked(faceLandmarksApi.latest).mockResolvedValue(job);
      vi.mocked(faceLandmarksApi.create).mockResolvedValue(job);
      const c = setup(),
        item = faceReviewItem();
      await c.inspect(item);
      expect(c.state(item)?.status).toBe("error");
      expect(c.state(item)?.faces).toEqual([]);
    },
  );
  it("reports an unavailable model without creating work", async () => {
    vi.mocked(faceLandmarksApi.latest).mockResolvedValue(null);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ data: { tools: [] } }), {
          status: 200,
        }),
      ),
    );
    const c = setup(),
      item = faceReviewItem();
    await c.inspect(item);
    expect(c.state(item)?.message).toContain("不可用");
    expect(faceLandmarksApi.create).not.toHaveBeenCalled();
  });
  it("keeps skipped and truncated candidates visible even if no mesh is usable", async () => {
    const job = reviewJob();
    job.detection!.faces = [];
    job.detection!.skippedFaces = 20;
    job.detection!.truncated = true;
    vi.mocked(faceLandmarksApi.latest).mockResolvedValue(job);
    const c = setup(),
      item = faceReviewItem();
    await c.inspect(item);
    expect(c.state(item)).toMatchObject({
      status: "ready",
      skipped: 20,
      truncated: true,
      faces: [],
    });
  });

  it.each(["latest", "capabilities", "create"])(
    "retains an explicit recheck after a %s failure instead of accepting old landmarks",
    async (failure) => {
      // Each capability read has its own response body, as on the wire.
      vi.mocked(fetch).mockImplementation(
        async () =>
          new Response(
            JSON.stringify({
              data: {
                tools: [{ toolId: "FACE_LANDMARKS", availability: "READY" }],
              },
            }),
            { status: 200 },
          ),
      );
      const c = setup(),
        item = faceReviewItem();
      item.decision = "KEEP";
      const before = structuredClone(item);
      await c.inspect(item);
      expect(c.state(item)?.status).toBe("ready");
      expect(faceLandmarksApi.create).not.toHaveBeenCalled();

      if (failure === "latest")
        vi.mocked(faceLandmarksApi.latest).mockRejectedValueOnce(
          new Error("read failed"),
        );
      if (failure === "capabilities")
        vi.mocked(fetch).mockRejectedValueOnce(new Error("service offline"));
      if (failure === "create")
        vi.mocked(faceLandmarksApi.create).mockRejectedValueOnce(
          new Error("create failed"),
        );
      await c.inspect(item);
      expect(c.state(item)?.status).toBe("error");
      const attempts = vi.mocked(faceLandmarksApi.create).mock.calls.length;
      const replacement = reviewJob();
      replacement.detection!.faces = [];
      vi.mocked(faceLandmarksApi.create).mockResolvedValueOnce(replacement);

      // Latest still returns the old successful record. Retry must request new work.
      await c.inspect(item);
      expect(faceLandmarksApi.create).toHaveBeenCalledTimes(attempts + 1);
      expect(c.state(item)).toMatchObject({ status: "ready", faces: [] });
      expect(item).toEqual(before);
    },
  );

  it("retains a recheck stopped before creation and ignores its late read", async () => {
    const c = setup(),
      item = faceReviewItem();
    item.decision = "SKIP";
    const before = structuredClone(item);
    await c.inspect(item);
    let resolve!: (value: ReturnType<typeof reviewJob>) => void;
    vi.mocked(faceLandmarksApi.latest).mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const waiting = c.inspect(item);
    c.stop();
    expect(c.state(item)?.status).toBe("stopped");
    await c.inspect(item);
    expect(faceLandmarksApi.create).toHaveBeenCalledTimes(1);
    const accepted = JSON.parse(JSON.stringify(c.state(item)));
    resolve(reviewJob());
    await waiting;
    expect(c.state(item)).toEqual(accepted);
    expect(c.busyId.value).toBe("");
    expect(item).toEqual(before);
  });

  it.each(["transport", "stop"])(
    "reuses acknowledged recheck work after %s without creating another task",
    async (interruption) => {
      const c = setup(),
        item = faceReviewItem();
      item.decision = "SKIP";
      const before = structuredClone(item);
      await c.inspect(item);
      vi.mocked(faceLandmarksApi.create).mockResolvedValueOnce(
        reviewJob("RUNNING"),
      );
      if (interruption === "transport")
        vi.mocked(faceLandmarksApi.get).mockRejectedValueOnce(
          new Error("poll failed"),
        );
      const waiting = c.inspect(item);
      await vi.advanceTimersByTimeAsync(interruption === "stop" ? 100 : 700);
      if (interruption === "stop") c.stop();
      await waiting;
      expect(c.state(item)?.status).toBe(
        interruption === "stop" ? "stopped" : "error",
      );
      await c.inspect(item);
      expect(c.state(item)?.status).toBe("ready");
      expect(faceLandmarksApi.create).toHaveBeenCalledTimes(1);
      expect(item).toEqual(before);
    },
  );
});
