import type {
  Project,
  BackgroundSource,
  Photo,
  Revision,
  Organization,
  OrganizationPatch,
  Album,
  Recipe,
  PreviewTicket,
  PreviewQuality,
  Job,
  ExportBatch,
  ImportResult,
  Health,
  Capabilities,
} from "./types";
export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public retryable = false,
    public requestId?: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}
let nonce = "";
let bootstrap: Promise<string> | undefined;
async function getNonce() {
  if (nonce) return nonce;
  bootstrap ??= request<{ nonce: string }>("/system/bootstrap")
    .then((r) => {
      if (!r || typeof r.nonce !== "string" || !r.nonce.trim())
        throw new ApiError(200, "INVALID_RESPONSE", "会话初始化响应异常，请重试。");
      return (nonce = r.nonce);
    })
    .finally(() => {
      bootstrap = undefined;
    });
  return bootstrap;
}

// A caller may stop waiting without cancelling initialization shared by other requests.
function waitForNonce(signal?: AbortSignal | null): Promise<string> {
  signal?.throwIfAborted();
  const pending = getNonce();
  if (!signal) return pending;
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    pending.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

export async function request<T>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const method = (options.method ?? "GET").toUpperCase();
  const needsNonce = method !== "GET" && method !== "HEAD";
  const baseHeaders = new Headers(options.headers);
  if (options.body && !(options.body instanceof FormData) && !baseHeaders.has("Content-Type"))
    baseHeaders.set("Content-Type", "application/json");
  const replayable = !(typeof ReadableStream !== "undefined" && options.body instanceof ReadableStream);
  for (let attempt = 0; ; attempt++) {
    options.signal?.throwIfAborted();
    const sentNonce = needsNonce ? await waitForNonce(options.signal) : "";
    options.signal?.throwIfAborted();
    const headers = new Headers(baseHeaders);
    if (needsNonce) headers.set("X-Studio-Nonce", sentNonce);
    let response: Response;
    try {
      response = await fetch("/api/v1" + path, { ...options, headers });
    } catch (e) {
      options.signal?.throwIfAborted();
      if (e instanceof Error && e.name === "AbortError") throw e;
      // A lost response may have committed a write. Never replay transport failures.
      throw new ApiError(0, "OFFLINE", "无法连接本机服务，请启动后端后重试。", true);
    }
    const envelope = await response.json().catch(() => null);
    options.signal?.throwIfAborted();
    if (!response.ok || !envelope || typeof envelope !== "object" || !("data" in envelope)) {
      if (needsNonce && response.status === 403 && envelope?.error?.code === "NONCE_REQUIRED") {
        // LocalSecurity rejects this before the business handler. Only this rejection
        // can be replayed safely, once, preserving the body and concurrency/idempotency headers.
        // An older request must not invalidate a nonce another request already refreshed.
        if (nonce === sentNonce) nonce = "";
        if (attempt === 0 && replayable) continue;
      }
      throw new ApiError(
        response.status,
        envelope?.error?.code ?? "INVALID_RESPONSE",
        envelope?.error?.message ?? "服务响应异常，请检查本机服务。",
        envelope?.error?.retryable,
        envelope?.requestId,
      );
    }
    return envelope.data as T;
  }
}
const body = (value: unknown) => JSON.stringify(value);
const match = (version: number) => ({ "If-Match": `"${version}"` });
export const artifactUrl = (id: string | null | undefined) =>
  id ? `/api/v1/artifacts/${encodeURIComponent(id)}/content` : "";
export const api = {
  backgroundSources: (id: string) => request<{items: BackgroundSource[]}>(`/projects/${encodeURIComponent(id)}/background-sources`),
  health: () => request<Health>("/system/health"),
  capabilities: () => request<Capabilities>("/system/capabilities"),
  projects: () => request<{ items: Project[] }>("/projects"),
  createProject: (name: string) =>
    request<Project>("/projects", { method: "POST", body: body({ name }) }),
  photos: (id: string, query: Record<string, string>, signal?: AbortSignal) =>
    request<{ items: Photo[]; nextCursor: string | null }>(
      `/projects/${id}/photos?${new URLSearchParams(query)}`,
      { signal },
    ),
  photo: (id: string, signal?: AbortSignal) => request<Photo>(`/photos/${id}`, { signal }),
  revisions: (id: string, signal?: AbortSignal) =>
    request<{ items: Revision[] }>(`/photos/${id}/revisions`, { signal }),
  import: (id: string, files: File[], key: string, groupName: string) => {
    const form = new FormData();
    files.forEach((f) => form.append("files", f));
    form.append("groupName", groupName);
    return request<ImportResult>(`/projects/${id}/imports`, {
      method: "POST",
      headers: { "Idempotency-Key": key },
      body: form,
    });
  },
  organize: (id: string, version: number, patch: OrganizationPatch) =>
    request<Organization>(`/photos/${id}/organization`, {
      method: "PATCH",
      headers: match(version),
      body: body(patch),
    }),
  albums: (id: string) => request<{items: Album[]}>(`/projects/${id}/albums`),
  createAlbum: (id: string, name: string) => request<Album>(`/projects/${id}/albums`, {method: "POST", body: body({name})}),
  updateAlbum: (project: string, album: Album, patch: {name: string} | {archived: true}) =>
    request<{id: string; version: number}>(`/projects/${project}/albums/${album.id}`, {method: "PATCH", headers: match(album.version), body: body(patch)}),
  organizeBatch: (project: string, targets: {photoId: string; version: number}[], patch: OrganizationPatch) =>
    request<{items: {photoId: string; organization: Organization}[]}>(`/projects/${project}/organization-batches`, {method: "POST", body: body({targets, patch})}),
  save: (
    id: string,
    version: number,
    parentId: string,
    recipe: Recipe,
    label: string,
    faceLandmarksJobId?: string,
  ) =>
    request<{ photo: Photo; revision: Revision }>(`/photos/${id}/revisions`, {
      method: "POST",
      headers: match(version),
      body: body({ parentId, recipe, label, faceLandmarksJobId }),
    }),
  move: (id: string, version: number, revisionId: string) =>
    request<{ photo: Photo }>(`/photos/${id}/current-revision`, {
      method: "PUT",
      headers: match(version),
      body: body({ revisionId }),
    }),
  draft: (
    id: string,
    version: number,
    basisRevisionId: string,
    recipe: Recipe,
    draftHash: string,
    signal?: AbortSignal,
    previewQuality: PreviewQuality = "EXACT",
    faceLandmarksJobId?: string,
    detailRegion?: { x: number; y: number },
  ) =>
    request<PreviewTicket>(`/photos/${id}/draft-previews`, {
      method: "POST",
      headers: match(version),
      body: body({ basisRevisionId, recipe, draftHash, maxEdge: detailRegion ? 256 : 1600, previewQuality, faceLandmarksJobId, detailRegion }),
      signal,
    }),
  preview: (id: string, revisionId: string, previewQuality: PreviewQuality = "EXACT") =>
    request<PreviewTicket>(`/photos/${id}/previews`, {
      method: "POST",
      body: body({ revisionId, maxEdge: 1600, previewQuality }),
    }),
  job: (id: string, signal?: AbortSignal) => request<Job>(`/jobs/${id}`, { signal }),
  cancel: (id: string) =>
    request<Job>(`/jobs/${id}/cancel`, { method: "POST" }),
  retry: (id: string) => request<Job>(`/jobs/${id}/retry`, { method: "POST" }),
  export: (
    projectId: string,
    items: { photoId: string; revisionId: string }[],
    format: "JPEG" | "PNG",
    quality: number,
    key: string,
  ) =>
    request<ExportBatch>("/export-batches", {
      method: "POST",
      headers: { "Idempotency-Key": key },
      body: body({ projectId, items, options: { format, quality } }),
    }),
  batch: (id: string) => request<ExportBatch>(`/export-batches/${id}`),
};
