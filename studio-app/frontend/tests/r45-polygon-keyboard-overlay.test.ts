import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { setImmediate } from "node:timers/promises";
import { parse, compileScript } from "@vue/compiler-sfc";
import ts from "typescript";
import * as vue from "vue";
import { createPinia, disposePinia, setActivePinia } from "pinia";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Job, PolygonMask } from "../src/api/types";
import { api } from "../src/api/client";
import { useEditor } from "../src/stores/editor";
import { useMasks } from "../src/stores/masks";
import { useWorkspace } from "../src/stores/workspace";
import { clone, recipeHash } from "../src/domain/recipe";
import { photoFixture } from "./face-detection.fixture";
import * as localEdge from "../src/domain/local-edge";
import * as selection from "../src/domain/smart-selection";
import * as polygon from "../src/domain/polygon-geometry";
import * as validation from "../src/domain/mask-validation";
import * as keyboard from "../src/domain/keyboard-navigation";
import * as polygonKeyboard from "../src/domain/polygon-keyboard";
import * as transform from "../src/domain/overlay-transform";

// Same compiled-SFC renderer as lasso-keyboard, with bubbling, focus and real
// editor/masks stores so history assertions exercise the production edit path.
const script = compileScript(parse(readFileSync(fileURLToPath(new URL("../src/components/PolygonSelectionOverlay.vue", import.meta.url)), "utf8")).descriptor,
  { id: "r45-polygon-keyboard", inlineTemplate: true, templateOptions: { compilerOptions: { hoistStatic: false } } });
const code = ts.transpileModule(script.content, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const modules: Record<string, unknown> = { vue, "../domain/smart-selection": selection, "../domain/local-edge": localEdge, "../domain/polygon-geometry": polygon,
  "../domain/mask-validation": validation, "../domain/keyboard-navigation": keyboard, "../domain/polygon-keyboard": polygonKeyboard, "../domain/overlay-transform": transform };
const output = { exports: {} as { default: vue.Component } };
new Function("require", "module", "exports", code)((name: string) => {
  if (!(name in modules)) throw new Error("Unexpected dependency: " + name); return modules[name];
}, output, output.exports);
type Handler = (event: any) => void;
let activeElement: MemoryNode | null;
let dimensions: {width: number; height: number};
class MemoryNode {
  children: MemoryNode[] = []; parent: MemoryNode | null = null; props: Record<string, any> = {}; text = "";
  captures = new Set<number>();
  constructor(public type: string) { vue.markRaw(this); }
  contains(node: MemoryNode | null): boolean { return node === this || this.children.some(child => child.contains(node)); }
  closest(selector: string): MemoryNode | null {
    if (selector === ".canvas-stage") return this.type === "stage" ? this : this.parent?.closest(selector) ?? null;
    if (["input","textarea","select","dialog","editable","textbox"].includes(this.type)) return this;
    return this.parent?.closest(selector) ?? null;
  }
  getBoundingClientRect() { return { x:0, y:0, left:0, top:0, ...dimensions }; }
  focus() { activeElement = this; this.props.onFocus?.({ target:this, currentTarget:this }); }
  setPointerCapture(id: number) { this.captures.add(id); }
  hasPointerCapture(id: number) { return this.captures.has(id); }
  releasePointerCapture(id: number) { this.captures.delete(id); }
}
const renderer = vue.createRenderer<MemoryNode, MemoryNode>({
  createElement: type => new MemoryNode(type), createText: text => Object.assign(new MemoryNode("text"), {text}),
  createComment: () => new MemoryNode("comment"), setText: (node,text) => { node.text=text; },
  setElementText: (node,text) => { node.text=text; node.children=[]; }, patchProp: (node,key,_old,value) => { node.props[key]=value; },
  insert: (node,parent,anchor) => { node.parent=parent; const index=anchor ? parent.children.indexOf(anchor) : -1;
    if(index<0) parent.children.push(node); else parent.children.splice(index,0,node); },
  remove: node => { if(node.parent) node.parent.children.splice(node.parent.children.indexOf(node),1); node.parent=null; },
  parentNode: node => node.parent, nextSibling: node => node.parent?.children[node.parent.children.indexOf(node)+1] ?? null,
});
let app: vue.App | undefined, pinia: ReturnType<typeof createPinia>, root: MemoryNode;
let exposed: any;
let state: { drawing:boolean; panning:boolean; revision:string; showOverlay:boolean; showHandles:boolean; selectedHole:number|null; externalControls:boolean };
const events = new Map<string, Set<Handler>>(), globalKey = vi.fn(), update = vi.fn(), commit = vi.fn(), cancel = vi.fn();
const sample = (version:1|2=2): PolygonMask => {
  const points: polygon.PolygonRing = [[.1,.1],[.9,.1],[.9,.9],[.1,.9]];
  return version===1 ? {kind:"POLYGON",version,inverted:false,feather:.02,points}
    : {kind:"POLYGON",version,inverted:false,feather:.02,points,holes:[[[.4,.4],[.6,.4],[.6,.6],[.4,.6]]]};
};
function all(node=root): MemoryNode[] { return [node,...node.children.flatMap(child => all(child))]; }
const svg = () => all().find(node => node.type === "svg")!;
const handle = (attribute:string, value:unknown) => all().find(node => node.props[attribute] === value)!;
const outer = () => handle("data-vertex",0);
const inner = () => handle("data-hole-vertex","0:0");
const mover = () => handle("data-testid","polygon-move");
const status = () => all().find(node => node.props.role === "status")!;
const fill = () => all().find(node => node.props.class?.includes("polygon-fill"))!;
const draft = () => clone(useEditor().active!.draft);
const selected = () => clone(useMasks().selected!.mask) as PolygonMask;
function key(target:MemoryNode, key="ArrowRight", flags:Record<string,unknown>={}) {
  const event = { target, currentTarget:target, key, code:key===" " ? "Space" : key, shiftKey:false, altKey:false, ctrlKey:false, metaKey:false,
    isComposing:false, repeat:false, defaultPrevented:false, stopped:false, immediate:false,
    preventDefault:vi.fn(function(this:any) { this.defaultPrevented=true; }),
    stopPropagation:vi.fn(function(this:any) { this.stopped=true; }),
    stopImmediatePropagation:vi.fn(function(this:any) { this.stopped=true; this.immediate=true; }), ...flags };
  for (let node:MemoryNode|null=target; node; node=node.parent) {
    event.currentTarget=node; node.props.onKeydown?.(event); if(event.stopped) break;
  }
  if(!event.stopped) for(const listener of events.get("keydown") ?? []) { listener(event); if(event.immediate) break; }
  return event;
}
function pointer(x=.5,y=.5) { return {clientX:x*dimensions.width,clientY:y*dimensions.height,pointerId:7,button:0,preventDefault:vi.fn(),stopPropagation:vi.fn()}; }
function child(type:string,parent=root) { const node=new MemoryNode(type); node.parent=parent; parent.children.push(node); return node; }
async function mount(mask=sample(), extras:Partial<typeof state>={}) {
  const fixture=photoFixture(); fixture.revision.recipe.localAdjustments=[{ id:"polygon", kind:"LOCAL_EXPOSURE", version:1, enabled:true, exposureEv:.5, mask:clone(mask) }];
  vi.spyOn(api,"photo").mockResolvedValue(clone(fixture.photo));
  vi.spyOn(api,"revisions").mockResolvedValue({items:[clone(fixture.revision)]});
  await useEditor().open("p1"); const masks=useMasks(); masks.selectedId="polygon"; masks.editing=true;
  state=vue.reactive({drawing:false,panning:false,revision:"initial",showOverlay:true,showHandles:true,selectedHole:null,externalControls:false,...extras});
  app=renderer.createApp({setup:()=>()=>vue.h(output.exports.default, {
    ref:(value:unknown)=>{exposed=value;}, mask:masks.selected?.mask, imageUrl:"", tolerance:0, ...state, autoClose:useWorkspace().mode === "creative",
    revision:state.revision+":"+useEditor().active!.generation,
    onUpdate:(points:polygon.PolygonRing,holes?:polygon.PolygonRing[])=>{update(points,holes); masks.setPolygon(points,holes);},
    onCommit:commit, onCancel:cancel,
  })}); app.mount(root); await vue.nextTick();
}
beforeEach(() => {
  vi.useFakeTimers(); vi.clearAllMocks(); events.clear(); dimensions={width:600,height:400}; activeElement=null; root=new MemoryNode("stage");
  pinia=createPinia(); setActivePinia(pinia); const storage=new Map<string,string>();
  vi.stubGlobal("localStorage", {getItem:(key:string)=>storage.get(key)??null,setItem:(key:string,value:string)=>storage.set(key,value),removeItem:(key:string)=>storage.delete(key)});
  vi.stubGlobal("fetch",vi.fn().mockRejectedValue(new Error("Unexpected network")));
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("window", { innerWidth:1200,innerHeight:800,
    addEventListener:(name:string,listener:Handler)=>{const list=events.get(name)??new Set<Handler>(); list.add(listener);events.set(name,list);},
    removeEventListener:(name:string,listener:Handler)=>events.get(name)?.delete(listener) });
  vi.stubGlobal("document",{get activeElement(){return activeElement;}});
  events.set("keydown",new Set([globalKey]));
  useWorkspace().projectId="project"; useWorkspace().mode="studio";
  vi.spyOn(api,"cancel").mockResolvedValue({} as Job);
  vi.spyOn(api,"draft").mockResolvedValue({jobId:"preview",renderKey:"preview",revisionId:"p1-r0",previewQuality:"FAST"});
  vi.spyOn(api,"preview").mockResolvedValue({jobId:"preview",renderKey:"preview",revisionId:"p1-r0",previewQuality:"EXACT"});
});
afterEach(async () => {
  app?.unmount(); app=undefined;
  for(const doc of Object.values(useEditor().documents)) if(doc.dirty) await recipeHash(doc.draft);
  await setImmediate(); disposePinia(pinia); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers();
});

describe("R45 polygon keyboard component and production draft history", () => {
  it("exposes named outer/inner/move handles and brief focus guidance without editing", async () => {
    await mount(); const before=draft(), handles=all().filter(node=>node.type==="circle");
    expect(handles).toHaveLength(9);
    expect(outer().props["aria-label"]).toBe("外轮廓顶点 1"); expect(inner().props["aria-label"]).toBe("内轮廓 1 顶点 1");
    expect(mover().props["aria-label"]).toBe("整体移动选区");
    for(const node of handles) {
      expect(node.props).toMatchObject({tabindex:0,role:"button","aria-disabled":false});
      expect(node.props["aria-keyshortcuts"]).toContain("Shift+ArrowRight");
      expect(all().find(n=>n.props.id===node.props["aria-describedby"])?.text).toContain("显示画布像素");
      node.focus(); await vue.nextTick(); expect(status().text.length).toBeLessThan(45);
    }
    expect(status().props).toMatchObject({"aria-live":"polite","aria-atomic":"true"});
    expect(draft()).toEqual(before); expect(update).not.toHaveBeenCalled(); expect(useEditor().canUndoDraft).toBe(false);
  });
  it.each([1,2] as const)("v%s: each valid key is one undoable edit and focus survives rerender/undo/redo", async version => {
    await mount(sample(version)); const editor=useEditor(), before=draft(), node=outer(); node.focus();
    const event=key(node); await vue.nextTick(); const once=draft();
    expect(event.preventDefault).toHaveBeenCalledOnce(); expect(event.stopPropagation).toHaveBeenCalledOnce(); expect(globalKey).not.toHaveBeenCalled();
    expect(selected().points[0]![0]).toBeCloseTo(.1+1/600); expect(activeElement).toBe(node); expect(outer()).toBe(node);
    key(node,"ArrowDown",{shiftKey:true,repeat:true}); await vue.nextTick(); const twice=draft();
    expect(selected().points[0]![1]).toBeCloseTo(.1+10/400); expect(update).toHaveBeenCalledTimes(2);
    editor.undoDraft(); await vue.nextTick(); expect(draft()).toEqual(once);
    editor.undoDraft(); await vue.nextTick(); expect(draft()).toEqual(before); expect(editor.canUndoDraft).toBe(false);
    editor.redoDraft(); editor.redoDraft(); await vue.nextTick(); expect(draft()).toEqual(twice); expect(activeElement).toBe(node);
    expect(selected().version).toBe(version); expect(commit).not.toHaveBeenCalled();
  });
  it("edits an inner vertex and translates every ring without losing the hole", async () => {
    await mount(); const before=selected(); key(inner(),"ArrowLeft",{shiftKey:true}); await vue.nextTick();
    const edited=selected(); expect(edited.points).toEqual(before.points);
    expect(edited.version===2 && edited.holes[0]![0]![0]).toBeCloseTo(.4-10/600);
    key(mover(),"ArrowDown"); await vue.nextTick(); const moved=selected();
    const rings=(mask:PolygonMask)=>[mask.points,...(mask.version===2?mask.holes:[])];
    rings(moved).forEach((ring,r)=>ring.forEach((p,i)=>{expect(p[0]).toBe(rings(edited)[r]![i]![0]);expect(p[1]-rings(edited)[r]![i]![1]).toBeCloseTo(1/400);}));
    expect(validation.maskError(moved)).toBe(""); expect(fill().props["fill-rule"]).toBe("evenodd"); expect(fill().props.d.match(/M/g)).toHaveLength(2);
  });
  it("reads resized display dimensions afresh without source-pixel or DPR scaling", async () => {
    await mount(); dimensions={width:1200,height:800}; key(outer()); await vue.nextTick();
    expect(selected().points[0]![0]).toBeCloseTo(.1+1/1200);
    dimensions={width:300,height:200}; key(outer(),"ArrowDown",{shiftKey:true}); await vue.nextTick();
    expect(selected().points[0]![1]).toBeCloseTo(.1+10/200);
  });
  it("clamps whole movement, then preserves redo on a blocked move and pointer click", async () => {
    const source=sample(); source.points=[[.001,.1],[.801,.1],[.801,.9],[.001,.9]];
    await mount(source); key(mover(),"ArrowLeft",{shiftKey:true}); await vue.nextTick(); const boundary=draft();
    expect(selected().points[0]![0]).toBe(0); expect(status().text).toContain("边界");
    key(mover()); await vue.nextTick(); const moved=draft(); useEditor().undoDraft(); await vue.nextTick();
    expect(draft()).toEqual(boundary); update.mockClear(); mover().focus();
    key(mover(),"ArrowLeft"); mover().props.onPointerdown(pointer()); svg().props.onPointerup(pointer()); await vue.nextTick();
    expect(update).not.toHaveBeenCalled(); expect(draft()).toEqual(boundary); expect(useEditor().canRedoDraft).toBe(true);
    useEditor().redoDraft(); await vue.nextTick(); expect(draft()).toEqual(moved);
  });
  it.each(["outer","hole"])("rejects an invalid %s vertex, leaves fill and redo intact, and announces it", async target => {
    const source=sample(); if(source.version===2) source.holes[0]=[[.101,.4],[.6,.4],[.6,.6],[.101,.6]];
    await mount(source); key(mover(),"ArrowDown"); await vue.nextTick(); const future=draft();
    useEditor().undoDraft(); await vue.nextTick(); const before=draft(), path=fill().props.d; update.mockClear();
    key(target==="outer"?outer():inner(), target==="outer"?"ArrowRight":"ArrowLeft",{shiftKey:true}); await vue.nextTick();
    expect(update).not.toHaveBeenCalled(); expect(draft()).toEqual(before); expect(fill().props.d).toBe(path); expect(status().text).toContain("未提交");
    expect(useEditor().canRedoDraft).toBe(true); useEditor().redoDraft(); expect(draft()).toEqual(future);
  });
  it("rejects a v1 self-intersection and out-of-bounds vertex without history", async () => {
    const source:PolygonMask={...sample(1),points:[[.01,.1],[.02,.1],[.02,.2],[.01,.2]]};
    await mount(source); dimensions={width:100,height:100}; const before=draft();
    key(outer(),"ArrowRight",{shiftKey:true}); await vue.nextTick(); expect(status().text).toContain("未提交");
    key(outer(),"ArrowLeft",{shiftKey:true}); await vue.nextTick(); expect(status().text).toContain("未提交");
    expect(draft()).toEqual(before); expect(update).not.toHaveBeenCalled(); expect(useEditor().canUndoDraft).toBe(false);
  });
  it.each(["altKey","ctrlKey","metaKey","isComposing","defaultPrevented"])("does not consume %s arrows", async flag => {
    await mount(); const before=draft(), event=key(inner(),"ArrowRight",{[flag]:true});
    expect(event.preventDefault).not.toHaveBeenCalled(); expect(event.stopPropagation).not.toHaveBeenCalled(); expect(globalKey).toHaveBeenCalledOnce();
    expect(update).not.toHaveBeenCalled(); expect(draft()).toEqual(before);
  });
  it.each(["Enter","Escape","Tab"," ","z"])("editing leaves %s available for existing handlers", async name => {
    await mount(); const before=draft(), event=key(outer(),name);
    expect(event.preventDefault).not.toHaveBeenCalled(); expect(event.stopPropagation).not.toHaveBeenCalled(); expect(update).not.toHaveBeenCalled(); expect(draft()).toEqual(before);
  });
  it.each(["input","textarea","select","dialog","editable","textbox"])("ignores keys inside a %s even beneath a handle", async type => {
    await mount(); const control=child(type,outer()), event=key(control);
    expect(event.preventDefault).not.toHaveBeenCalled(); expect(update).not.toHaveBeenCalled(); expect(useEditor().canUndoDraft).toBe(false);
  });
  it("leaves arrows on the stage and unrelated controls untouched", async () => {
    await mount(); for(const node of [root,svg(),child("button"),new MemoryNode("other-canvas")]) expect(key(node).preventDefault).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });
  it("disables handles while panning and never mixes keyboard edits into a pointer gesture", async () => {
    await mount(); outer().props.onPointerdown(pointer(.1,.1));
    expect(key(outer()).preventDefault).not.toHaveBeenCalled(); expect(update).not.toHaveBeenCalled();
    svg().props.onPointerup(pointer(.1,.1)); state.panning=true; await vue.nextTick();
    expect(outer().props).toMatchObject({tabindex:-1,"aria-disabled":true}); expect(key(outer()).preventDefault).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled(); state.panning=false; await vue.nextTick();
    key(outer()); expect(update).toHaveBeenCalledOnce();
  });
  it("retains mouse drag behavior after keyboard edits and avoids click-only commits", async () => {
    await mount(); key(inner()); await vue.nextTick(); update.mockClear(); const before=draft();
    inner().props.onPointerdown(pointer(.4+1/600,.4)); svg().props.onPointerup(pointer(.4+1/600,.4));
    expect(update).not.toHaveBeenCalled(); expect(draft()).toEqual(before);
    inner().props.onPointerdown(pointer(.4+1/600,.4)); svg().props.onPointermove(pointer(.35,.4));
    expect(update).not.toHaveBeenCalled(); svg().props.onPointerup(pointer(.35,.4)); await vue.nextTick();
    expect(update).toHaveBeenCalledOnce(); expect(selected().version===2 && (selected() as Extract<PolygonMask,{version:2}>).holes[0]![0]).toEqual([.35,.4]);
    useEditor().undoDraft(); await vue.nextTick(); expect(draft()).toEqual(before);
  });
  it("removes professional handles and guidance in easy mode without changing shared geometry", async () => {
    await mount(); inner().focus(); await vue.nextTick(); const before=draft(); useWorkspace().mode="creative"; await vue.nextTick();
    expect(all().filter(node=>node.type==="circle")).toHaveLength(0); expect(status().props.hidden).toBe(true); expect(fill().props.d.match(/M/g)).toHaveLength(2);
    expect(draft()).toEqual(before); useWorkspace().mode="studio"; await vue.nextTick(); expect(inner()).toBeDefined(); expect(useEditor().canUndoDraft).toBe(false);
  });
  it("drawing hides handles and retains the canvas Enter/Escape workflow", async () => {
    await mount(sample(1),{drawing:true}); expect(all().filter(node=>node.type==="circle")).toHaveLength(0);
    for(const [x,y] of [[.2,.2],[.7,.2],[.5,.7]]) { svg().props.onPointerdown(pointer(x,y)); svg().props.onPointerup(pointer(x,y)); }
    await vue.nextTick(); key(root,"Enter"); expect(commit).toHaveBeenCalledExactlyOnceWith([[.2,.2],[.7,.2],[.5,.7]]);
    key(root,"Escape"); expect(cancel).toHaveBeenCalledOnce(); expect(update).not.toHaveBeenCalled(); expect(useEditor().canUndoDraft).toBe(false);
  });
  it("reports unavailable frame without emitting an edit and cleans up listeners", async () => {
    await mount(); dimensions.width=0; key(mover()); await vue.nextTick(); expect(status().text).toContain("画布尺寸"); expect(update).not.toHaveBeenCalled();
    app!.unmount(); app=undefined; expect(events.get("keydown")?.size).toBe(1); expect(events.get("resize")?.size).toBe(0); expect(events.get("blur")?.size).toBe(0);
  });
});


describe("R53 detached canvas controls and contour inspection", () => {
  it("hides handles without losing holes, fill, draft or undo history and restores keyboard editing", async () => {
    await mount(); const before=draft();
    state.showHandles=false; await vue.nextTick();
    expect(all().filter(n=>n.type==="circle")).toHaveLength(0);
    expect(all().filter(n=>n.props["data-hole"]!==undefined)).toHaveLength(1);
    expect(fill()).toBeDefined(); expect(draft()).toEqual(before); expect(useEditor().canUndoDraft).toBe(false);
    state.showHandles=true; await vue.nextTick(); expect(all().filter(n=>n.type==="circle")).toHaveLength(9);
    key(inner()); await vue.nextTick(); expect(update).toHaveBeenCalledOnce(); expect(useEditor().canUndoDraft).toBe(true);
  });
  it("hiding handles cancels a captured vertex drag without committing it", async () => {
    await mount(); const before=draft(); outer().props.onPointerdown(pointer(.1,.1));
    svg().props.onPointermove(pointer(.15,.15)); state.showHandles=false; await vue.nextTick();
    svg().props.onPointerup(pointer(.15,.15)); await vue.nextTick();
    expect(update).not.toHaveBeenCalled(); expect(draft()).toEqual(before); expect(svg().captures.size).toBe(0);
  });
  it("external controls close a complete polygon while keeping actionable buttons off the image", async () => {
    await mount(sample(1),{drawing:true,externalControls:true}); expect(exposed.canFinish).toBe(false);
    for(const [x,y] of [[.1,.1],[.9,.1],[.5,.9]]) { svg().props.onPointerdown(pointer(x,y)); svg().props.onPointerup(pointer(x,y)); }
    await vue.nextTick(); expect(exposed.canFinish).toBe(true);
    expect(all().filter(n=>n.type==="button")).toHaveLength(0);
    expect(all().filter(n=>n.props.role==="status")).toHaveLength(0);
    exposed.finish(); await vue.nextTick(); expect(commit).toHaveBeenCalledWith([[.1,.1],[.9,.1],[.5,.9]]);
    expect(exposed.canFinish).toBe(false); expect(update).not.toHaveBeenCalled();
  });
  it("external cancel discards only unfinished drawing", async () => {
    await mount(sample(1),{drawing:true,externalControls:true}); const before=draft();
    svg().props.onPointerdown(pointer(.1,.1)); svg().props.onPointerup(pointer(.1,.1));
    exposed.cancel(); await vue.nextTick();
    expect(cancel).toHaveBeenCalledOnce(); expect(exposed.canFinish).toBe(false);
    expect(commit).not.toHaveBeenCalled(); expect(draft()).toEqual(before);
  });
});


describe("R54 explicit polygon hole repair", () => {
  const square = (x:number,y:number,size:number):polygon.PolygonRing => [[x,y],[x+size,y],[x+size,y+size],[x,y+size]];
  const twoHoles = ():PolygonMask => ({...sample(), version:2, holes:[square(.2,.2,.15),square(.6,.6,.15)]});
  const target = (index=0) => ({photoId:useEditor().active!.photo.id,layerId:useMasks().selectedId,index,mask:selected()});
  it("inspects one ring with overlay and handles hidden without touching draft or history", async () => {
    await mount(twoHoles(),{showHandles:false,showOverlay:false}); const before=draft();
    state.selectedHole=1; await vue.nextTick();
    expect(all().filter(n=>n.props["data-selected"]==="true").map(n=>n.props["data-hole"])).toEqual([1]);
    expect(all().filter(n=>n.type==="circle")).toHaveLength(0); expect(fill()).toBeUndefined();
    expect(handle("data-testid","polygon-hole-locator").props.style).toEqual({left:"67.5%",top:"67.5%"});
    expect(draft()).toEqual(before); expect(useEditor().canUndoDraft).toBe(false);
    state.drawing=true; await vue.nextTick(); expect(all().filter(n=>n.props["data-selected"]==="true")).toHaveLength(0);
  });
  it.each([false,true])("removes exactly one hole, preserving all parameters and one-step history (inverted=%s)", async inverted => {
    const mask=twoHoles(); mask.inverted=inverted; await mount(mask); const before=draft(), request=target(1);
    expect(useMasks().fillPolygonHole(request)).toBe(true); await vue.nextTick();
    const after=draft(), expected=clone(before); (expected.localAdjustments[0]!.mask as any).holes.splice(1,1);
    expect(after).toEqual(expected); expect(request.mask).toEqual(mask);
    expect(useMasks().message).toContain(inverted?"不再受蒙版影响":"已填补内轮廓 2");
    expect(useMasks().fillPolygonHole(request)).toBe(false);
    useEditor().undoDraft(); await vue.nextTick(); expect(draft()).toEqual(before); expect(useEditor().canUndoDraft).toBe(false);
    useEditor().redoDraft(); await vue.nextTick(); expect(draft()).toEqual(after);
  });
  it("permits an explicit last-hole fill but keeps the automatic hole-loss guard", async () => {
    await mount(); const before=draft();
    expect(useMasks().setPolygonById("polygon", selected().points, [])).toBe(false);
    expect(draft()).toEqual(before); expect(useEditor().canUndoDraft).toBe(false);
    expect(useMasks().fillPolygonHole(target())).toBe(true); await vue.nextTick();
    expect(selected()).toMatchObject({version:2,holes:[]}); expect(fill().props.d.match(/M/g)).toHaveLength(1);
    useEditor().undoDraft(); await vue.nextTick(); expect(draft()).toEqual(before);
  });
  it("rejects a stale geometry snapshot even when the index is still valid and preserves redo", async () => {
    await mount(twoHoles()); const stale=target(); key(outer()); await vue.nextTick(); const after=draft();
    expect(useMasks().fillPolygonHole(stale)).toBe(false); expect(draft()).toEqual(after);
    const moved=target(); useEditor().undoDraft(); await vue.nextTick(); const before=draft();
    expect(useMasks().fillPolygonHole(moved)).toBe(false); expect(draft()).toEqual(before); expect(useEditor().canRedoDraft).toBe(true);
  });
  it.each([-1,2,.5,NaN,Infinity])("rejects invalid hole index %s without a history entry", async index => {
    await mount(twoHoles()); const before=draft();
    expect(useMasks().fillPolygonHole(target(index))).toBe(false); expect(draft()).toEqual(before); expect(useEditor().canUndoDraft).toBe(false);
  });
  it.each(["photo","layer","mask","easy","not-editing","lasso","read-only"]) ("rejects unavailable or stale context: %s", async kind => {
    await mount(twoHoles()); const request=target(), editor=useEditor(), masks=useMasks();
    if(kind==="photo") request.photoId="other-photo";
    if(kind==="layer") request.layerId="other-layer";
    if(kind==="mask") request.mask.feather=.1;
    if(kind==="easy") useWorkspace().mode="creative";
    if(kind==="not-editing") masks.editing=false;
    if(kind==="lasso") masks.editPolygon();
    if(kind==="read-only") editor.active!.busy=true;
    const before=draft(); expect(masks.fillPolygonHole(request)).toBe(false); expect(draft()).toEqual(before); expect(editor.canUndoDraft).toBe(false);
  });
  it("replaces a stale handle hint with the explicit hole repair result", async () => {
    await mount(); key(outer()); await vue.nextTick(); expect(status().text).not.toBe("");
    expect(useMasks().fillPolygonHole(target())).toBe(true); await vue.nextTick(); expect(status().text).toBe("");
    expect(useMasks().message).toContain("已填补");
  });
});
