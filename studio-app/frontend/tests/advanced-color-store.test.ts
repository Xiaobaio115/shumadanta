import {beforeEach,afterEach,describe,it,expect,vi} from "vitest";
import {createPinia,setActivePinia,disposePinia} from "pinia";
import {setImmediate} from "node:timers/promises";
import {api} from "../src/api/client";
import {useEditor} from "../src/stores/editor";
import {useWorkspace} from "../src/stores/workspace";
import {useUi} from "../src/stores/ui";
import {clone,recipeHash} from "../src/domain/recipe";
import {defaultAdvancedColor} from "../src/domain/advanced-color";
import {photoFixture} from "./face-detection.fixture";
import type {Job} from "../src/api/types";
let pinia:ReturnType<typeof createPinia>;
beforeEach(async()=>{
  vi.useFakeTimers();pinia=createPinia();setActivePinia(pinia);const storage=new Map();
  vi.stubGlobal("localStorage",{getItem:(k:string)=>storage.get(k)??null,setItem:(k:string,v:string)=>storage.set(k,v),removeItem:(k:string)=>storage.delete(k)});
  useWorkspace().projectId="project";useWorkspace().mode="studio";useWorkspace().capabilities={tools:[{toolId:"ADVANCED_COLOR",availability:"READY",implementationState:"IMPLEMENTED",reason:""}],worker:{}};
  vi.spyOn(api,"photo").mockImplementation(async id=>clone(photoFixture(id).photo));
  vi.spyOn(api,"revisions").mockImplementation(async id=>({items:[clone(photoFixture(id).revision)]}));
  vi.spyOn(api,"cancel").mockResolvedValue({} as Job);
  vi.spyOn(useUi(),"ask").mockResolvedValue("apply");
  await useEditor().open("p1");
});
afterEach(async()=>{for(const doc of Object.values(useEditor().documents))if(doc.dirty)await recipeHash(doc.draft);await setImmediate();disposePinia(pinia);vi.restoreAllMocks();vi.unstubAllGlobals();vi.useRealTimers();});
describe("advanced color shared drafts",()=>{
  it("copies every color parameter, preserves framing and supports undo/redo",async()=>{
    const e=useEditor();e.update(r=>{r.advancedColor=defaultAdvancedColor();r.advancedColor.grain=.3;r.advancedColor.curves.red[2]=.7;r.colorNodes[0]!.params.exposureEv=.5;r.framing.flipX=true;});
    const source=clone(e.active!.draft);await e.batchColor(["p1","p2"]);await e.open("p2");
    expect(e.active!.draft.advancedColor).toEqual(source.advancedColor);expect(e.active!.draft.colorNodes).toEqual(source.colorNodes);expect(e.active!.draft.framing.flipX).toBe(false);
    e.undoDraft();expect(e.active!.draft.advancedColor).toBeUndefined();expect(e.active!.dirty).toBe(false);
    e.redoDraft();expect(e.active!.draft.advancedColor).toEqual(source.advancedColor);
    e.update(r=>{r.advancedColor!.grain=.9});expect(e.documents.p1!.draft.advancedColor!.grain).toBe(.3);
  });
  it("copies a basic-only source by clearing advanced settings and skips dirty targets",async()=>{
    const e=useEditor();await e.open("p2");const doc=e.active!;doc.base.advancedColor=defaultAdvancedColor();doc.base.advancedColor.grain=.2;doc.draft=clone(doc.base);
    await e.open("p3");e.color("contrast",.5);const dirty=clone(e.active!.draft);
    await e.open("p1");await e.batchColor(["p1","p2","p3"]);
    expect(e.documents.p2!.draft.advancedColor).toBeUndefined();expect(e.documents.p3!.draft).toEqual(dirty);
    await e.open("p2");e.undoDraft();expect(e.active!.draft.advancedColor!.grain).toBe(.2);
  });
  it("requests exact preview for enabled advanced color and retains settings across modes",async()=>{
    const e=useEditor();e.update(r=>{r.advancedColor=defaultAdvancedColor();r.advancedColor.grain=.2});
    await recipeHash(e.active!.draft);await setImmediate();expect(e.active!.requestedPreviewQuality).toBe("EXACT");
    const draft=e.active!.draft;useWorkspace().setMode("creative");useWorkspace().setMode("studio");expect(e.active!.draft).toBe(draft);
    e.update(r=>{r.advancedColor!.enabled=false});await recipeHash(e.active!.draft);await setImmediate();expect(e.active!.requestedPreviewQuality).toBe("FAST");
  });
});
