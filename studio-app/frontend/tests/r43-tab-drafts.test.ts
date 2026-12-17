import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDraftStorage, findLocalDraft } from '../src/domain/draft-storage';
import { defaultRecipe } from '../src/domain/recipe';
import type { Recovery } from '../src/stores/editor';

function memoryStorage() {
  const map = new Map<string, string>();
  return { get length() { return map.size; }, key: (i: number) => [...map.keys()][i] ?? null,
    getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => map.set(k,v), removeItem: (k: string) => map.delete(k) };
}
function draft(draftHash: string): Recovery {
  return {projectId:'p',photoId:'photo',basisRevisionId:'r0',recipe:defaultRecipe(),savedAt:'2026-12-02',draftHash};
}
afterEach(() => vi.unstubAllGlobals());
describe('independent photo drafts', () => {
  it.each([true,false])('saving one tab preserves the other durable copy, saved tab wrote last=%s', savedLast => {
    const local = memoryStorage(), tabA = memoryStorage(), tabB = memoryStorage();
    vi.stubGlobal('localStorage', local);
    const a = createDraftStorage(), b = createDraftStorage();
    const edits = [[a,tabA,'a'],[b,tabB,'b']] as const;
    for(const [store,tab,hash] of savedLast ? [...edits].reverse() : edits) {
      vi.stubGlobal('sessionStorage',tab);
      expect(store.write(draft(hash))).toBe(true);
    }
    vi.stubGlobal('sessionStorage',tabA); a.clear('photo');
    expect(findLocalDraft('photo')?.draftHash).toBe('b');
    vi.stubGlobal('sessionStorage',tabB);
    const reloaded = createDraftStorage();
    expect(reloaded.open('photo')?.draftHash).toBe('b');
    reloaded.write({...draft('b2'),basisRevisionId:'r1'});
    reloaded.clear('photo');
    expect(local.length).toBe(0); expect(tabB.length).toBe(0);
  });
  it('recovers a legacy draft and never clears a newer shared snapshot on discard', () => {
    const local = memoryStorage(); vi.stubGlobal('localStorage',local);
    vi.stubGlobal('sessionStorage',memoryStorage());
    local.setItem('tart:draft:photo',JSON.stringify(draft('old')));
    const store=createDraftStorage(); expect(store.open('photo')?.draftHash).toBe('old');
    local.setItem('tart:draft:photo',JSON.stringify(draft('new')));
    store.clear('photo'); expect(findLocalDraft('photo')?.draftHash).toBe('new');
  });
  it('keeps a tab copy for reload but signals failure when durable storage is full', () => {
    vi.stubGlobal('localStorage',{...memoryStorage(),setItem(){ throw new Error('Quota exceeded'); }});
    vi.stubGlobal('sessionStorage',memoryStorage());
    expect(createDraftStorage().write(draft('mine'))).toBe(false);
    expect(createDraftStorage().open('photo')?.draftHash).toBe('mine');
  });
});
