export const batchDownloadUrl = (id: string) =>
  "/api/v1/export-batches/" + encodeURIComponent(id) + "/download";
export const batchDownloadName = (id: string) =>
  "digitaltart-export-" + id.replace(/[^a-zA-Z0-9_-]/g, "_") + ".zip";

// The browser streams the archive to its download manager. Never buffer the
// archive with fetch/Blob: a batch may contain many full-resolution images.
export function requestBatchDownload(id: string) {
  const anchor = document.createElement("a");
  anchor.href = batchDownloadUrl(id);
  anchor.download = batchDownloadName(id);
  document.body.append(anchor);
  try {
    anchor.click();
  } finally {
    anchor.remove();
  }
}
