import {beforeEach,afterEach,describe,it,expect,vi} from "vitest";
import {createPinia,setActivePinia,disposePinia} from "pinia";
import {setImmediate} from "node:timers/promises";
import {api} from "../src/api/client";
import {useEditor} from "../src/stores/editor";
import {useWorkspace} from "../src/stores/workspace";
import {useMasks} from "../src/stores/masks";
import {useImageBackground} from "../src/stores/image-background";
import {useUi} from "../src/stores/ui";
import {clone,recipeHash} from "../src/domain/recipe";
import {backgroundError} from "../src/domain/mask-validation";
import {photoFixture} from "./face-detection.fixture";
import type {Job,Capabilities,ImportResult,BackgroundSource} from "../src/api/types";
let pinia:ReturnType<typeof createPinia>;
const source:BackgroundSource={photoId:"bg",blobId:"blob",displayName:"海边.png",thumbnailArtifactId:"thumb"};
beforeEach(async()=>{
  vi.useFakeTimers();pinia=createPinia();setActivePinia(pinia);const storage=new Map();
  vi.stubGlobal("localStorage",{getItem:(k:string)=>storage.get(k)??null,setItem:(k:string,v:string)=>storage.set(k,v),removeItem:(k:string)=>storage.delete(k)});
  const ws=useWorkspace();ws.projectId="project";ws.capabilities={tools:[{toolId:"IMAGE_BACKGROUND",availability:"READY"}]} as Capabilities;
  vi.spyOn(api,"photo").mockImplementation(async id=>clone(photoFixture(id).photo));
  vi.spyOn(api,"revisions").mockImplementation(async id=>({items:[clone(photoFixture(id).revision)]}));
  vi.spyOn(api,"cancel").mockResolvedValue({} as Job);vi.spyOn(useUi(),"ask").mockResolvedValue("apply");
  vi.spyOn(api,"backgroundSources").mockResolvedValue({items:[source]});
  await useEditor().open("p1");useMasks().add("BRUSH");await useImageBackground().refresh();
});
afterEach(async()=>{for(const doc of Object.values(useEditor().documents))if(doc.dirty)await recipeHash(doc.draft);await setImmediate();disposePinia(pinia);vi.restoreAllMocks();vi.unstubAllGlobals();vi.useRealTimers();});
describe("image background drafts",()=>{
  it("selects immediately, repositions, restores with undo/redo and keeps source unchanged",()=>{
    const editor=useEditor(),background=useImageBackground(),mask=useMasks().selectedId;
    background.select(source,mask);expect(editor.active!.draft.background).toEqual({mode:"IMAGE",foregroundMaskId:mask,backgroundBlobId:"blob",positionX:.5,positionY:.5});
    background.position("positionX",.9);expect((editor.active!.draft.background as {positionX:number}).positionX).toBe(.9);
    editor.undoDraft();expect((editor.active!.draft.background as {positionX:number}).positionX).toBe(.5);editor.redoDraft();expect((editor.active!.draft.background as {positionX:number}).positionX).toBe(.9);
    background.position("positionY",Number.NaN);expect(useMasks().message).not.toBe("");
    useMasks().removeById(mask);expect(editor.active!.draft.background.mode).toBe("KEEP");editor.undoDraft();expect(editor.active!.draft.background.mode).toBe("IMAGE");
    expect(source.blobId).toBe("blob");
  });
  it("rejects missing sources, unavailable service and unknown masks",()=>{
    const background=useImageBackground(),mask=useMasks().selectedId;
    background.select({...source,blobId:"foreign"},mask);expect(useEditor().active!.draft.background.mode).toBe("KEEP");
    background.select(source,"missing");expect(useEditor().active!.draft.background.mode).toBe("KEEP");
    useWorkspace().capabilities=null;background.select(source,mask);expect(useEditor().active!.draft.background.mode).toBe("KEEP");
  });
  it("imports and applies decoded background without switching photo",async()=>{
    vi.spyOn(useWorkspace(),"importFiles").mockResolvedValue({photoIds:["bg"],rejected:[]} as unknown as ImportResult);
    await useImageBackground().importFile(new File(["x"],"海边.png"),useMasks().selectedId);
    expect(useWorkspace().photoId).toBe("p1");expect(useEditor().active!.draft.background.mode).toBe("IMAGE");
  });
  it.each(["edit","navigate","unmount"])("does not overwrite a draft after delayed import: %s",async(change)=>{
    let finish!:(value:ImportResult)=>void;vi.spyOn(useWorkspace(),"importFiles").mockImplementation(()=>new Promise(resolve=>{finish=resolve;}));
    const editor=useEditor(),background=useImageBackground();const pending=background.importFile(new File(["x"],"background.png"),useMasks().selectedId);
    if(change==="edit")editor.color("exposureEv",.7);else if(change==="navigate")await editor.open("p2");else background.cancelPending();
    finish({photoIds:["bg"],rejected:[]} as unknown as ImportResult);await pending;
    expect(editor.documents.p1!.draft.background.mode).toBe("KEEP");
    if(change==="navigate")expect(background.message).toBe("");else expect(background.message).toContain("未替换背景");
  });
  it("does not expose stale project source lists",async()=>{
    let finish!:(value:{items:BackgroundSource[]})=>void;vi.mocked(api.backgroundSources).mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
    const background=useImageBackground(),pending=background.refresh();useWorkspace().projectId="other";await background.refresh();
    finish({items:[{...source,blobId:"stale"}]});await pending;expect(background.sources.some(s=>s.blobId==="stale")).toBe(false);
  });
  it("rejects RAW import and strict malformed IMAGE settings",async()=>{
    const background=useImageBackground();const upload=vi.spyOn(useWorkspace(),"importFiles");await background.importFile(new File(["x"],"a.arw"),useMasks().selectedId);expect(upload).not.toHaveBeenCalled();
    const valid={mode:"IMAGE",foregroundMaskId:useMasks().selectedId,backgroundBlobId:"blob",positionX:.5,positionY:.5};
    expect(backgroundError(valid,useMasks().layers)).toBe("");
    for(const patch of [{positionX:true},{positionY:Infinity},{backgroundBlobId:"../path"},{positionX:undefined},{color:"#000000"}])expect(backgroundError({...valid,...patch},useMasks().layers)).not.toBe("");
  });
});
