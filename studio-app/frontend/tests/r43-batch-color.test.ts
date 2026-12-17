import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, disposePinia, setActivePinia } from "pinia";
import { setImmediate } from "node:timers/promises";
import { api } from "../src/api/client";
import { clone, recipeHash } from "../src/domain/recipe";
import { colorPreset } from "../src/domain/color-preset";
import { defaultAdvancedColor } from "../src/domain/advanced-color";
import { freezeColorPreset, verifyFrozenColorPreset } from "../src/domain/frozen-color-preset";
import { useBatchColor } from "../src/stores/batch-color";
import { useEditor } from "../src/stores/editor";
import { useWorkspace } from "../src/stores/workspace";
import { photoFixture } from "./face-detection.fixture";
import type { Job, Photo } from "../src/api/types";
let pinia: ReturnType<typeof createPinia>, saved: Map<string,string>;
function fixture(id:string) {
  const f = photoFixture(id); f.revision.recipe.source!.originalSha256 = Number(id.slice(1)).toString(16).padStart(64,"0");
  f.revision.recipe.framing.crop = {x:.1,y:.1,width:.8,height:.8}; return f;
}
function presetText() {
  const r = clone(fixture("p1").revision.recipe); r.colorNodes[0]!.params.exposureEv=.6;
  r.advancedColor=defaultAdvancedColor(); r.advancedColor.grain=.12;
  r.advancedColor.lut={size:2,title:"Fixture LUT",amount:.65,data:Array.from({length:8},(_,i)=>[(i%2)*.8+.1,(Math.floor(i/2)%2)*.8+.1,Math.floor(i/4)*.8+.1])};
  return JSON.stringify(colorPreset(r,"外部暖调"));
}
function deferred<T>() {let resolve!:(v:T)=>void;const promise=new Promise<T>(r=>{resolve=r});return {promise,resolve};}
async function until(test:()=>boolean) {for(let i=0;i<200&&!test();i++)await setImmediate();expect(test()).toBe(true);}
beforeEach(async()=>{
  vi.useFakeTimers(); pinia=createPinia();setActivePinia(pinia);saved=new Map();
  vi.stubGlobal("localStorage",{getItem:(k:string)=>saved.get(k)??null,setItem:(k:string,v:string)=>saved.set(k,v),removeItem:(k:string)=>saved.delete(k)});
  const ws=useWorkspace();ws.projectId="project";ws.mode="studio";
  ws.capabilities={tools:[{toolId:"ADVANCED_COLOR",availability:"READY",implementationState:"IMPLEMENTED",reason:""}],worker:{}};
  vi.spyOn(api,"photo").mockImplementation(async id=>clone(fixture(id).photo));
  vi.spyOn(api,"revisions").mockImplementation(async id=>({items:[clone(fixture(id).revision)]}));
  vi.spyOn(api,"save").mockRejectedValue(new Error("Batch must stay a draft"));
  vi.spyOn(api,"cancel").mockResolvedValue({} as Job);
  vi.spyOn(api,"preview").mockImplementation(async id=>({jobId:"preview-"+id,revisionId:id+"-r0",renderKey:"preview",previewQuality:"EXACT"}));
  vi.spyOn(api,"draft").mockImplementation(async(id,_v,basisId,_r,hash)=>({jobId:"draft-"+id,revisionId:basisId,draftHash:hash,renderKey:"draft",previewQuality:"EXACT"}));
  await useEditor().open("p1");
});
afterEach(async()=>{for(const doc of Object.values(useEditor().documents))if(doc.dirty)await recipeHash(doc.draft);await setImmediate();disposePinia(pinia);vi.restoreAllMocks();vi.unstubAllGlobals();vi.useRealTimers();});
describe("frozen external preset",()=>{
  it("freezes numeric LUT bytes, file digest and independent parsed data",async()=>{
    const text=presetText(), f=await freezeColorPreset(text,"FILE","warm.json");
    expect(f.contentSha256).toMatch(/^[a-f0-9]{64}$/);expect(f.fileSha256).toBe(f.contentSha256);expect(f.lutSha256).toMatch(/^[a-f0-9]{64}$/);
    const p=await verifyFrozenColorPreset(f);p.advancedColor!.lut!.data[0]![0]=.9;
    expect(f.preset.advancedColor!.lut!.data[0]![0]).toBe(.1);
  });
  it.each(["lut","params","digest"])("rejects modified %s before applying",async kind=>{
    const f=await freezeColorPreset(presetText(),"FILE","x.json");
    if(kind==="lut")f.preset.advancedColor!.lut!.data[0]![0]=.2;
    if(kind==="params")f.preset.colorNodes[0]!.params.exposureEv=2;
    if(kind==="digest")f.contentSha256="0".repeat(64);
    await expect(verifyFrozenColorPreset(f)).rejects.toThrow("校验失败");
  });
  it("rejects paths, URLs, unknown resources and over-size inputs",async()=>{
    const p=JSON.parse(presetText());p.resources=["https://example.test/lut.cube"];
    await expect(freezeColorPreset(JSON.stringify(p),"FILE","x")).rejects.toThrow("格式无效");
    await expect(freezeColorPreset(" ".repeat(1024*1024+1),"FILE","x")).rejects.toThrow("1 MiB");
  });
});
describe("guarded color batching",()=>{
  it("applies 20 independent drafts with an embedded LUT and one undo per target",async()=>{
    const e=useEditor(),before=clone(e.active!.draft),b=useBatchColor();
    await b.start(Array.from({length:20},(_,i)=>"p"+(i+1)),presetText(),"FILE",null,"warm.json");
    expect(b.current!.items.every(i=>i.status==="APPLIED")).toBe(true);expect(api.save).not.toHaveBeenCalled();
    expect(useWorkspace().photoId).toBe("p1");
    for(const i of b.current!.items){const d=e.documents[i.photoId]!;expect(d.draft.framing).toEqual(before.framing);expect(d.draft.source).toEqual(fixture(i.photoId).revision.recipe.source);expect(d.draft.advancedColor!.lut).toEqual(JSON.parse(presetText()).advancedColor.lut);expect(i.draftHash).toBe(await recipeHash(d.draft));}
    e.undoDraft();expect(e.active!.draft).toEqual(before);e.redoDraft();expect(e.active!.draft.advancedColor).toBeDefined();
    e.update(r=>{r.advancedColor!.lut!.data[0]![0]=.8});expect(e.documents.p2!.draft.advancedColor!.lut!.data[0]![0]).toBe(.1);
    expect(b.current!.snapshot.preset.advancedColor!.lut!.data[0]![0]).toBe(.1);
  });
  it("keeps current source draft and freezes it before queueing",async()=>{
    const e=useEditor();e.color("exposureEv",.7);const source=clone(e.active!.draft), b=useBatchColor();
    await b.startCurrent(["p1","p2"]);expect(b.current!.items.map(i=>i.status)).toEqual(["SOURCE","APPLIED"]);
    expect(e.documents.p1!.draft).toEqual(source);expect(e.documents.p2!.draft.colorNodes).toEqual(source.colorNodes);
  });
  it("freezes selection and all baselines, then rejects a later server revision",async()=>{
    const gate=deferred<Photo>();let p1Calls=0;
    vi.mocked(api.photo).mockImplementation(async id=>{if(id==="p1"&&++p1Calls===2)return gate.promise;return clone(fixture(id).photo)});
    const b=useBatchColor(),ids=["p1","p2"],task=b.start(ids,presetText(),"FILE");await until(()=>p1Calls===2);
    expect(useEditor().documents.p2).toBeDefined();ids.push("p3");useWorkspace().selection=["p4"];
    vi.mocked(api.photo).mockImplementation(async id=>{const p=clone(fixture(id).photo);if(id==="p2")p.version++;return p;});
    gate.resolve(fixture("p1").photo);await task;
    expect(b.current!.items.map(i=>i.photoId)).toEqual(["p1","p2"]);expect(b.current!.items.map(i=>i.status)).toEqual(["APPLIED","REVIEW"]);expect(useEditor().documents.p2!.dirty).toBe(false);
  });
  it("preserves local and other-window drafts; retry only touches its selected item",async()=>{
    const e=useEditor();await e.open("p2");e.color("exposureEv",1);const dirty=clone(e.active!.draft);saved.set("tart:draft:p3",JSON.stringify({otherWindow:true}));
    const b=useBatchColor();await b.start(["p1","p2","p3"],presetText(),"FILE");
    expect(b.current!.items.map(i=>i.status)).toEqual(["APPLIED","REVIEW","REVIEW"]);expect(e.documents.p2!.draft).toEqual(dirty);
    const p1=clone(e.documents.p1!.draft);saved.delete("tart:draft:p3");e.documents.p3!.recovery=undefined;
    await b.retry("p3");expect(b.current!.items.map(i=>i.status)).toEqual(["APPLIED","REVIEW","APPLIED"]);expect(e.documents.p1!.draft).toEqual(p1);
  });
  it("continues past one unavailable photo",async()=>{
    vi.mocked(api.photo).mockImplementation(async id=>{if(id==="p2")throw new Error("missing");return fixture(id).photo});
    const b=useBatchColor();await b.start(["p1","p2","p3"],presetText(),"FILE");expect(b.current!.items.map(i=>i.status)).toEqual(["APPLIED","REVIEW","APPLIED"]);
  });
  it("does not add undo for identical parameters",async()=>{
    const e=useEditor(),b=useBatchColor();await b.start(["p1"],JSON.stringify(colorPreset(e.active!.draft,"same")),"FILE");
    expect(b.current!.items[0]!.status).toBe("UNCHANGED");expect(e.canUndoDraft).toBe(false);expect(e.active!.dirty).toBe(false);
  });
  it("stops subsequent items while finishing the current check",async()=>{
    const gate=deferred<Photo>();let calls=0;vi.mocked(api.photo).mockImplementation(async id=>{if(id==="p1"&&++calls===2)return gate.promise;return fixture(id).photo});
    const b=useBatchColor(),task=b.start(["p1","p2"],presetText(),"FILE");await until(()=>calls===2);b.stop();gate.resolve(fixture("p1").photo);await task;
    expect(b.current!.items.map(i=>i.status)).toEqual(["APPLIED","REVIEW"]);expect(useEditor().documents.p2!.dirty).toBe(false);
  });
  it("bounds requests and ignores late responses",async()=>{
    const gate=deferred<Photo>();vi.mocked(api.photo).mockImplementation(async id=>id==="p1"?gate.promise:fixture(id).photo);
    const b=useBatchColor(),task=b.start(["p1","p2"],presetText(),"FILE");await until(()=>vi.mocked(api.photo).mock.calls.length>=2);
    await vi.advanceTimersByTimeAsync(30001);await task;expect(b.current!.items.map(i=>i.status)).toEqual(["REVIEW","APPLIED"]);
    gate.resolve(fixture("p1").photo);await setImmediate();expect(useEditor().documents.p1!.dirty).toBe(false);
  });
  it("project away-and-back never authorizes a late write",async()=>{
    const gate=deferred<Photo>();vi.mocked(api.photo).mockImplementation(async()=>gate.promise);
    const b=useBatchColor(),task=b.start(["p1"],presetText(),"FILE");await until(()=>vi.mocked(api.photo).mock.calls.length>=2);
    useWorkspace().projectId="other";useWorkspace().projectId="project";await task;gate.resolve(fixture("p1").photo);await setImmediate();
    expect(b.current!.items[0]!.status).toBe("REVIEW");expect(useEditor().documents.p1!.dirty).toBe(false);
  });
  it("rejects changing the draft during final server check",async()=>{
    const gate=deferred<Photo>(), entered=deferred<void>();
    let calls=0;
    vi.mocked(api.photo).mockImplementation(async()=>{
      if (++calls !== 2) return fixture("p1").photo;
      entered.resolve();
      return gate.promise;
    });
    const b=useBatchColor(), task=b.start(["p1"],presetText(),"FILE");
    await entered.promise;
    useEditor().color("exposureEv",2);gate.resolve(fixture("p1").photo);await task;
    expect(b.current!.items[0]!.status).toBe("REVIEW");expect(useEditor().active!.draft.colorNodes[0]!.params.exposureEv).toBe(2);
  });
  it("restores receipts without replay and verifies stored LUT on retry",async()=>{
    const b=useBatchColor();saved.set("tart:draft:p1",JSON.stringify({busy:true}));await b.start(["p1"],presetText(),"FILE");
    const record=JSON.parse(saved.get("tart:batch-color:project")!);record.items[0].status="CHECKING";record.snapshot.preset.advancedColor.lut.data[0][0]=.3;
    saved.set("tart:batch-color:project",JSON.stringify(record));disposePinia(pinia);pinia=createPinia();setActivePinia(pinia);useWorkspace().projectId="project";useWorkspace().mode="studio";
    const restored=useBatchColor();expect(restored.current!.items[0]!.status).toBe("REVIEW");vi.mocked(api.photo).mockClear();await restored.retry("p1");
    expect(restored.error).toContain("校验失败");expect(api.photo).not.toHaveBeenCalled();
  });
  it("ignores malformed stored receipts without rendering unsafe preset fields",()=>{
    saved.set("tart:batch-color:project",JSON.stringify({version:1,id:"broken",projectId:"project",createdAt:"today",sourcePhotoId:null,snapshot:{origin:"FILE"},items:[{photoId:"p1",name:"p1",message:"interrupted",status:"CHECKING"}]}));
    const b=useBatchColor();expect(b.current).toBeUndefined();expect(useEditor().active!.dirty).toBe(false);
  });
  it("fails before writes when local receipt cannot be persisted",async()=>{
    vi.stubGlobal("localStorage",{getItem:()=>null,setItem:()=>{throw new Error("quota")},removeItem:()=>{}});
    const b=useBatchColor();await b.start(["p1"],presetText(),"FILE");expect(b.storageError).toBe(true);expect(useEditor().active!.dirty).toBe(false);expect(b.error).toContain("无法保存");
  });
  it.each(["creative","missing-capability","invalid-json","over-limit"])("rejects %s without changing draft",async kind=>{
    const b=useBatchColor(),ws=useWorkspace();if(kind==="creative")ws.mode="creative";if(kind==="missing-capability")ws.capabilities=null;
    await b.start(kind==="over-limit"?Array.from({length:21},(_,i)=>"p"+(i+1)):["p1"],kind==="invalid-json"?"bad":presetText(),"FILE");
    expect(b.error).not.toBe("");expect(useEditor().active!.dirty).toBe(false);
  });
});
