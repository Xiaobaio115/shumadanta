import type { Recovery } from '../stores/editor';
import { storage } from './storage';

type Snapshot = Recovery & { writer?: string };
const sharedKey = (id: string) => `draft:${id}`;
const copyPrefix = (id: string) => `draft-copy:${encodeURIComponent(id)}:`;
const tabKey = (id: string) => `tart:tab-draft:${id}`;

// Fall back to individual durable copies when the last shared draft was saved.
export function findLocalDraft(id: string): Snapshot | null {
  const shared = storage.read<Snapshot | null>(sharedKey(id), null);
  if (shared) return shared;
  const prefix = `tart:${copyPrefix(id)}`;
  let newest: Snapshot | null = null;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith(prefix)) continue;
      const copy = storage.read<Snapshot | null>(key.slice(5), null);
      if (copy && (!newest || copy.savedAt > newest.savedAt)) newest = copy;
    }
  } catch { /* Storage can be disabled. */ }
  return newest;
}

function matches(a: Snapshot | null, b: Snapshot) {
  return a?.photoId === b.photoId && a.projectId === b.projectId && a.writer === b.writer &&
    a.basisRevisionId === b.basisRevisionId && a.draftHash === b.draftHash &&
    a.faceLandmarksJobId === b.faceLandmarksJobId;
}

export function createDraftStorage() {
  // A duplicate tab gets a new writer even if it inherited sessionStorage.
  const writer = crypto.randomUUID();
  const known = new Map<string, Snapshot>();
  function open(id: string) {
    let record: Snapshot | null = null;
    try { record = JSON.parse(sessionStorage.getItem(tabKey(id)) ?? 'null'); } catch { /* use durable copy */ }
    record ??= findLocalDraft(id);
    if (record) known.set(id, record);
    else known.delete(id);
    return record;
  }
  function removeCopy(id: string, record: Snapshot) {
    if (!record.writer) return;
    const key = copyPrefix(id) + record.writer;
    if (matches(storage.read<Snapshot | null>(key, null), record)) storage.remove(key);
  }
  function write(record: Recovery) {
    const id = record.photoId;
    const next = { ...record, writer };
    const previous = known.get(id);
    const durable = storage.write(copyPrefix(id) + writer, next);
    const shared = storage.write(sharedKey(id), next);
    let tab = false;
    try { sessionStorage.setItem(tabKey(id), JSON.stringify(next)); tab = true; } catch { /* durable recovery still available */ }
    if (durable || shared || tab) known.set(id, next);
    if (durable && previous?.writer && previous.writer !== writer) removeCopy(id, previous);
    return durable || shared;
  }
  function clear(id: string) {
    const record = known.get(id);
    if (record) {
      removeCopy(id, record);
      if (matches(storage.read<Snapshot | null>(sharedKey(id), null), record)) storage.remove(sharedKey(id));
    }
    known.delete(id);
    try { sessionStorage.removeItem(tabKey(id)); } catch { /* storage can be disabled */ }
  }
  return { open, current: (id: string) => known.get(id), write, clear };
}
