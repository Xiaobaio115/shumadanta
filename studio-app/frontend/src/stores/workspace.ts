import { defineStore } from "pinia";
import { computed, ref, onScopeDispose, watch } from "vue";
import { api, ApiError } from "../api/client";
import type {
  Project,
  Photo,
  Health,
  Capabilities,
  OrganizationPatch,
  Album,
} from "../api/types";
import { storage } from "../domain/storage";
import { useTasks } from "./tasks";
import { useUi } from "./ui";
export type Mode = "creative" | "studio";
interface Recent {
  projectId: string;
  photoId?: string;
  mode: Mode;
  at: string;
}
export const useWorkspace = defineStore("workspace", () => {
  const projects = ref<Project[]>([]),
    photos = ref<Photo[]>([]),
    photoCache = ref<Record<string, Photo>>({});
  const projectId = ref(""),
    photoId = ref(""),
    mode = ref<Mode>(storage.read("mode", "studio"));
  const selection = ref<string[]>([]),
    health = ref<Health | null>(null),
    capabilities = ref<Capabilities | null>(null);
  const loading = ref(false),
    connected = ref(false),
    nextCursor = ref<string | null>(null);
  const albums = ref<Album[]>([]), organizationBusy = ref(false);
  const filters = ref({
    q: "",
    favorite: "",
    minRating: "",
    format: "",
    processingState: "",
    importGroupId: "",
    flag: "", colorLabel: "", tag: "", albumId: "",
    sort: "createdAt",
  });
  const recent = ref<Recent[]>(storage.read("recent", [])),
    importResults = ref<
      { name: string; message: string; failed: boolean; photoId?: string }[]
    >([]);
  const importBusy = ref(false),
    groups = ref<Record<string, { id: string; name: string }[]>>(
      storage.read("groups", {}),
    );
  const currentProject = computed(() =>
    projects.value.find((p) => p.id === projectId.value),
  );
  const selectedPhotos = computed(() =>
    selection.value
      .map((id) => photoCache.value[id])
      .filter((p): p is Photo => !!p),
  );
  const engineState = computed(() => !connected.value || !health.value
    ? "unknown" : health.value.workerOnline ? "online" : "offline");
  const engineLabel = computed(() => engineState.value === "online"
    ? "图像引擎在线" : engineState.value === "offline" ? "图像引擎离线" : "连接状态待确认");
  let connectionRequest = 0, connectionGeneration = 0;
  let connecting: Promise<void> | undefined;
  let projectGeneration = 0, albumQueryVersion = 0, disposed = false;
  let queryVersion = 0,
    queryController: AbortController | undefined,
    initialized = false;
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  let unsubscribe: (() => void) | undefined;
  onScopeDispose(() => {
    disposed = true;
    connectionRequest++;
    connectionGeneration++;
    projectGeneration++;
    queryVersion++;
    albumQueryVersion++;
    loading.value = false;
    clearTimeout(refreshTimer);
    queryController?.abort();
    unsubscribe?.();
  });
  function cache(photo: Photo) {
    photoCache.value[photo.id] = photo;
    const index = photos.value.findIndex((p) => p.id === photo.id);
    if (index >= 0) photos.value[index] = photo;
  }
  function connect(): Promise<void> {
    if (disposed) return Promise.resolve();
    const request = ++connectionRequest, generation = ++connectionGeneration;
    const project = projectId.value, projectVisit = projectGeneration;
    const reloadLibrary = !connected.value;
    const current = () => !disposed && request === connectionRequest;
    const ui = useUi();
    async function establish() {
      try {
        const [status, list, caps] = await Promise.all([
          api.health(), api.projects(), api.capabilities(),
        ]);
        if (!current()) return;
        health.value = status;
        projects.value = list.items;
        capabilities.value = caps;
        connected.value = true;
        const tasks = useTasks();
        if (!initialized) {
          initialized = true;
          unsubscribe = tasks.onUpdate((job) => {
            if (disposed) return;
            if ((job.type === "INGEST" || (job.type === "PREVIEW" && !job.request.draftHash)) &&
                ["SUCCEEDED", "FAILED", "CANCELLED"].includes(job.state)) {
              void api.photo(job.photoId).then((photo) => {
                if (disposed) return;
                cache(photo);
                if (photo.projectId === projectId.value) {
                  clearTimeout(refreshTimer);
                  refreshTimer = setTimeout(() => void loadPhotos(), 120);
                }
              }).catch(() => {});
            }
          });
        }
        tasks.start();
        // Recent thumbnails must not delay connection recovery or task polling.
        void Promise.allSettled(recent.value
          .filter(r => r.photoId && projects.value.some(p => p.id === r.projectId))
          .slice(0, 12).map(async (r) => {
            const cached = photoCache.value[r.photoId!];
            const photo = await api.photo(r.photoId!);
            if (!disposed && generation === connectionGeneration &&
                photoCache.value[r.photoId!] === cached) cache(photo);
          }));
        if (reloadLibrary && project && project === projectId.value && projectVisit === projectGeneration) {
          await Promise.all([loadPhotos(), loadAlbums()]);
        }
      } catch (e) {
        if (!current()) return;
        connected.value = false;
        health.value = null;
        ui.fail(e);
      }
    }
    const promise = establish().finally(() => {
      if (connecting === promise) connecting = undefined;
    });
    connecting = promise;
    return promise;
  }
  async function checkHealth() {
    if (disposed) return;
    // Polling and manual refresh share a reconnect, including its library reload.
    if (connecting) return connecting;
    if (!connected.value) return connect();
    const request = ++connectionRequest;
    const current = () => !disposed && request === connectionRequest;
    try {
      const status = await api.health();
      if (!current()) return;
      health.value = status;
      connected.value = true;
    } catch {
      if (!current()) return;
      connected.value = false;
      health.value = null;
    }
  }
  function setMode(value: Mode) {
    mode.value = value;
    storage.write("mode", value);
  }
  function remember(id = photoId.value) {
    if (!projectId.value) return;
    const record: Recent = {
      projectId: projectId.value,
      ...(id ? { photoId: id } : {}),
      mode: mode.value,
      at: new Date().toISOString(),
    };
    recent.value = [
      record,
      ...recent.value.filter(
        (r) =>
          !(r.projectId === record.projectId && r.photoId === record.photoId),
      ),
    ].slice(0, 40);
    storage.write("recent", recent.value);
  }
  async function openProject(id: string) {
    if (disposed || projectId.value === id) return;
    const generation = ++projectGeneration;
    queryVersion++;
    albumQueryVersion++;
    queryController?.abort();
    loading.value = false;
    projectId.value = id;
    photoId.value = "";
    photos.value = [];
    importResults.value = [];
    albums.value = [];
    selection.value = [];
    nextCursor.value = null;
    filters.value = {
      q: "",
      favorite: "",
      minRating: "",
      format: "",
      processingState: "",
      importGroupId: "",
    flag: "", colorLabel: "", tag: "", albumId: "",
      sort: "createdAt",
    };
    if (id) {
      await loadPhotos();
      if (disposed || generation !== projectGeneration) return;
      await loadAlbums();
      if (!disposed && generation === projectGeneration) remember("");
    }
  }
  async function loadPhotos(append = false, reportError = true) {
    if (disposed || !projectId.value) return false;
    const project = projectId.value, generation = projectGeneration;
    const filterSnapshot = JSON.stringify(filters.value);
    queryController?.abort();
    queryController = new AbortController();
    const version = ++queryVersion;
    // Aborting is only a transport optimization: responses can already be in
    // flight, and filters can change before their debounced reload starts.
    const current = () => !disposed && version === queryVersion &&
      generation === projectGeneration && project === projectId.value &&
      filterSnapshot === JSON.stringify(filters.value);
    loading.value = true;
    const query: Record<string, string> = { limit: "100" };
    Object.entries(filters.value).forEach(([k, v]) => {
      if (v) query[k] = v;
    });
    if (append && nextCursor.value) query.cursor = nextCursor.value;
    try {
      const result = await api.photos(
        project,
        query,
        queryController.signal,
      );
      if (!current()) return false;
      photos.value = append
        ? [
            ...photos.value,
            ...result.items.filter(
              (p) => !photos.value.some((old) => old.id === p.id),
            ),
          ]
        : result.items;
      result.items.forEach((p) => {
        photoCache.value[p.id] = p;
      });
      nextCursor.value = result.nextCursor;
      return true;
    } catch (e) {
      if (reportError && current() && !(e instanceof Error && e.name === "AbortError")) useUi().fail(e);
      return false;
    } finally {
      if (version === queryVersion) loading.value = false;
    }
  }
  let anchor = "";
  let rangeBase: string[] | null = null;
  let rangeOrder = "", rangeAdditive = false, selecting = false;
  // Selection is also replaced by culling, select-all and clear controls.
  watch(selection, () => {
    if (!selecting) { anchor = ""; rangeBase = null; }
  }, { deep: true, flush: "sync" });
  function select(id: string, additive = false, range = false) {
    const order = photos.value.map(photo => photo.id);
    const b = order.indexOf(id);
    // Batch review can open a known photo hidden by the current library filter.
    if (b < 0 && photoCache.value[id]?.projectId !== projectId.value) return;
    let next: string[];
    if (range && b >= 0) {
      if (!anchor && selection.value.includes(photoId.value) && order.includes(photoId.value))
        anchor = photoId.value;
      if (!order.includes(anchor)) anchor = id;
      const orderKey = JSON.stringify(order);
      if (rangeBase === null || rangeOrder !== orderKey || rangeAdditive !== additive) {
        // Shift replaces the visible range. Ctrl/Meta+Shift keeps the original
        // discrete selection; hidden selected photos survive filtering in both cases.
        rangeBase = additive ? [...selection.value] : selection.value.filter(value => !order.includes(value));
        rangeOrder = orderKey;
        rangeAdditive = additive;
      }
      const a = order.indexOf(anchor);
      next = [...new Set([...rangeBase, ...order.slice(Math.min(a, b), Math.max(a, b) + 1)])];
    } else {
      rangeBase = null;
      anchor = id;
      next = additive
        ? selection.value.includes(id) ? selection.value.filter(value => value !== id) : [...selection.value, id]
        : [id];
    }
    selecting = true;
    try { selection.value = next; } finally { selecting = false; }
  }
  async function loadAlbums() {
    const project = projectId.value, generation = projectGeneration;
    if (disposed || !project) return false;
    const version = ++albumQueryVersion;
    const current = () => !disposed && version === albumQueryVersion &&
      generation === projectGeneration && projectId.value === project;
    try {
      const result = await api.albums(project);
      if (!current()) return false;
      albums.value = result.items;
      return true;
    } catch (e) { if (current()) useUi().fail(e); return false; }
  }
  function projectGuard(project = projectId.value) {
    const generation = projectGeneration;
    return () => !disposed && projectId.value === project && generation === projectGeneration;
  }
  async function refreshOrganization(targets: string[], current: () => boolean) {
    let complete = true;
    for (const id of targets) {
      if (!current()) return false;
      try {
        const photo = await api.photo(id);
        if (!current()) return false;
        cache(photo);
      } catch (e) {
        if (!current()) return false;
        complete = false;
        useUi().fail(e);
      }
    }
    if (!current()) return false;
    const photosLoaded = await loadPhotos();
    if (!current()) return false;
    const albumsLoaded = await loadAlbums();
    return current() && complete && photosLoaded && albumsLoaded;
  }
  async function organize(photo: Photo, patch: OrganizationPatch) {
    if (disposed || organizationBusy.value) return;
    const current = projectGuard(projectId.value);
    organizationBusy.value = true;
    try {
      const result = await api.organize(photo.id, photo.organization.version, patch);
      if (current()) {
        cache({ ...(photoCache.value[photo.id] ?? photo), organization: result });
        await loadPhotos();
      }
    } catch (e) {
      if (!current()) return;
      if (e instanceof ApiError && e.status === 409) {
        const refreshed = await refreshOrganization([photo.id], current);
        if (current()) useUi().error = refreshed
          ? "照片整理属性已在其他窗口更新，已刷新，请重新操作。"
          : "照片整理属性已在其他窗口更新，本次未保存，未能完整刷新。请重新加载照片后再操作。";
      } else useUi().fail(e);
    } finally { organizationBusy.value = false; }
  }
  async function organizeSelection(patch: OrganizationPatch) {
    if (disposed || organizationBusy.value) return false;
    const project = projectId.value, current = projectGuard(project);
    const selected = selectedPhotos.value.filter(p => p.projectId === project);
    if (!selected.length || selected.length > 100 || selected.length !== selection.value.length) {
      useUi().error = "请选中当前项目的1–100张照片后整理。"; return false;
    }
    const targets = selected.map(p => ({photoId: p.id, version: p.organization.version}));
    organizationBusy.value = true;
    useUi().notice = "";
    try {
      const result = await api.organizeBatch(project, targets, patch);
      if (current()) {
        for (const item of result.items) {
          const photo = photoCache.value[item.photoId];
          if (photo) cache({...photo, organization: item.organization});
        }
        await loadPhotos();
        if (current()) await loadAlbums();
        if (current()) useUi().notice = `已整理 ${targets.length} 张照片`;
      }
      return true;
    } catch (e) {
      if (!current()) return false;
      if (e instanceof ApiError && e.status === 409) {
        const refreshed = await refreshOrganization(targets.map(t => t.photoId), current);
        if (current()) useUi().error = refreshed
          ? "选中照片已有更新，本批未保存。已刷新，请检查后重新操作。"
          : "选中照片已有更新，本批未保存，未能完整刷新。请重新加载照片后再操作。";
      } else useUi().fail(e);
      return false;
    } finally { organizationBusy.value = false; }
  }
  async function createAlbum(name: string) {
    if (disposed || organizationBusy.value) return false;
    const project = projectId.value, generation = projectGeneration;
    const selectedAlbum = filters.value.albumId;
    const current = () => !disposed && generation === projectGeneration && projectId.value === project;
    organizationBusy.value = true;
    try {
      const album = await api.createAlbum(project, name.trim());
      if (current()) {
        await loadAlbums();
        // A user may navigate or choose another album while the list refreshes.
        if (current() && filters.value.albumId === selectedAlbum) filters.value.albumId = album.id;
      }
      return true;
    } catch (e) { if (current()) useUi().fail(e); return false; }
    finally { organizationBusy.value = false; }
  }
  async function updateAlbum(album: Album, patch: {name: string} | {archived: true}) {
    if (disposed || organizationBusy.value || album.projectId !== projectId.value) return false;
    const project = projectId.value, current = projectGuard(project);
    organizationBusy.value = true;
    try {
      await api.updateAlbum(project, album, patch);
      if (current()) {
        if ("archived" in patch && filters.value.albumId === album.id) filters.value.albumId = "";
        await refreshOrganization(selectedPhotos.value.filter(p => p.projectId === project).map(p => p.id), current);
      }
      return true;
    } catch (e) {
      if (current()) {
        await loadAlbums();
        if (current()) useUi().fail(e);
      }
      return false;
    } finally { organizationBusy.value = false; }
  }
  async function create(name: string) {
    const current = projectGuard();
    const project = await api.createProject(name.trim());
    if (!disposed) {
      projects.value.unshift(project);
      if (current()) await openProject(project.id);
    }
    return project;
  }
  let pendingImport: {
    projectId: string;
    files: File[];
    key: string;
    group: string;
    current: () => boolean;
  } | null = null;
  async function importFiles(files: File[], group: string, retry = false) {
    if (disposed || !projectId.value || importBusy.value) return;
    if (!retry && (files.length < 1 || files.length > 20))
      throw new Error("每次请选择 1–20 张照片。");
    // Only the same visit and immutable input may reuse an uncertain upload's
    // key. A different dialog/project must never retry another batch implicitly.
    if (retry && (!pendingImport || !pendingImport.current() ||
        pendingImport.group !== group || pendingImport.files.length !== files.length ||
        pendingImport.files.some((file, i) => file !== files[i])))
      throw new Error("本次导入的项目或文件已变化，请重新选择照片后导入；原批次可能已接收，请先查看原项目。");
    if (!retry)
      pendingImport = {
        projectId: projectId.value,
        files: [...files],
        key: crypto.randomUUID(),
        group,
        current: projectGuard(),
      };
    if (!pendingImport) return;
    const input = pendingImport;
    importBusy.value = true;
    importResults.value = [];
    useUi().notice = "";
    try {
      const result = await api.import(input.projectId, input.files, input.key, input.group);
      pendingImport = null;
      if (disposed) return result;
      // These records belong to the accepted batch even when its view has gone.
      result.ingestJobIds.forEach((id) => useTasks().add(id));
      const existing = groups.value[input.projectId] ?? [];
      if (!existing.some(group => group.id === result.importGroupId)) {
        groups.value[input.projectId] = [...existing, { id: result.importGroupId, name: input.group }];
        storage.write("groups", groups.value);
      }
      if (!input.current()) return result;
      // The import receipt below owns refresh feedback; avoid a persistent
      // generic connection error alongside an already accepted upload.
      const refreshed = await loadPhotos(false, false);
      if (!input.current()) return result;
      importResults.value = [
        ...result.photoIds.map((id, i) => ({
          // Partial rejection breaks positional correspondence with input files.
          name: photoCache.value[id]?.displayName ??
            (result.rejected.length ? `已接收照片 ${i + 1}` : input.files[i]?.name ?? id),
          photoId: id,
          message: "已接收，等待图像引擎解码。",
          failed: false,
        })),
        ...result.rejected.map((r) => ({
          name: r.name ?? r.filename ?? "文件",
          message: r.message ?? r.reason ?? r.code ?? "未能导入",
          failed: true,
        })),
      ];
      useUi().notice = !result.photoIds.length
        ? "本批未接收照片，请查看逐文件原因。"
        : refreshed ? "导入结果已更新，解码进度可在任务中心查看。"
        : "照片已接收，但图库未能完成刷新；请刷新图库查看，无需重复导入。";
      return result;
    } finally {
      importBusy.value = false;
    }
  }
  return {
    projects,
    photos,
    photoCache,
    projectId,
    photoId,
    mode,
    selection,
    health,
    capabilities,
    loading,
    connected,
    engineState,
    engineLabel,
    nextCursor,
    filters,
    albums, organizationBusy, loadAlbums, createAlbum, updateAlbum, organizeSelection,
    recent,
    importResults,
    importBusy,
    groups,
    currentProject,
    selectedPhotos,
    cache,
    connect,
    checkHealth,
    setMode,
    remember,
    openProject,
    projectGuard,
    loadPhotos,
    select,
    organize,
    create,
    importFiles,
  };
});
