import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open } from "@tauri-apps/plugin-dialog";
import type { ImportResult } from "../api/types";

export const NATIVE_IMAGE_EXTENSIONS = [
  "jpg",
  "jpeg",
  "png",
  "dng",
  "cr2",
  "cr3",
  "nef",
  "nrw",
  "arw",
  "srf",
  "sr2",
  "raf",
  "rw2",
  "orf",
  "pef",
  "srw",
  "raw",
];

export function isNativeDesktop(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export function isNativeImagePath(path: string): boolean {
  const extension = path.split(".").pop()?.toLowerCase() ?? "";
  return NATIVE_IMAGE_EXTENSIONS.includes(extension);
}

export async function nativeImport(
  projectId: string,
  paths: string[],
  group = "桌面导入",
): Promise<ImportResult> {
  return invoke<ImportResult>("import_paths", {
    projectId,
    paths,
    group,
    idempotencyKey: crypto.randomUUID(),
  });
}

export async function pickNativeImages(): Promise<string[]> {
  if (!isNativeDesktop()) return [];
  const selected = await open({
    multiple: true,
    directory: false,
    title: "打开照片",
    filters: [{ name: "照片", extensions: NATIVE_IMAGE_EXTENSIONS }],
  });
  if (!selected) return [];
  return Array.isArray(selected) ? (selected as string[]) : [selected as string];
}

export async function subscribeNativeDrop(handlers: {
  onActive: (active: boolean) => void;
  onDrop: (paths: string[]) => void;
}): Promise<() => void> {
  if (!isNativeDesktop()) return () => {};
  const webview = getCurrentWebview();
  return webview.onDragDropEvent((event) => {
    const payload = event.payload as {
      type: "enter" | "over" | "drop" | "leave";
      paths?: string[];
    };
    if (payload.type === "enter" || payload.type === "over") {
      handlers.onActive(true);
    } else if (payload.type === "leave") {
      handlers.onActive(false);
    } else if (payload.type === "drop") {
      handlers.onActive(false);
      handlers.onDrop(payload.paths ?? []);
    }
  });
}

export async function nativeDesktopInfo(): Promise<{
  apiBase: string;
  dataDir: string;
  version: string;
}> {
  return invoke("desktop_info");
}
