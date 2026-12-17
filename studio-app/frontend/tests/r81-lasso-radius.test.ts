import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { createPinia, setActivePinia, disposePinia } from "pinia";
import { reactive } from "vue";
import { defaultRecipe } from "../src/domain/recipe";
import { useMasks } from "../src/stores/masks";

const state = vi.hoisted(() => ({ editor: null as any, workspace: null as any }));
vi.mock("../src/stores/editor", () => ({ useEditor: () => state.editor }));
vi.mock("../src/stores/workspace", () => ({ useWorkspace: () => state.workspace }));
let pinia: ReturnType<typeof createPinia>;
beforeEach(() => {
  pinia = createPinia(); setActivePinia(pinia);
  state.workspace = reactive({ mode: "studio", photoId: "p1" });
  state.editor = reactive({ canEdit: true,
    active: { draft: defaultRecipe(), photo: { width: 600, height: 400 }, basisId: "r0", originalUrl: "photo" },
    update: vi.fn((edit: any) => { edit(state.editor.active.draft); return true; }) });
  const m = useMasks(); m.addPolygon();
  m.setPolygon([[.1,.1],[.9,.1],[.9,.9],[.1,.9]],[[[.3,.3],[.5,.3],[.5,.5],[.3,.5]]]);
  state.editor.update.mockClear();
});
afterEach(() => disposePinia(pinia));
it.each([[600,400,0],[600,400,1],[4024,6024,2],[6024,4024,1],[41,55,2]])("resolves %i × %i to a %i px radius without changing polygon geometry or gesture defaults", (width,height,px) => {
  const m = useMasks(); state.editor.active.photo = {width,height};
  const before = JSON.parse(JSON.stringify(m.selected!.mask)); expect(before.holes).toHaveLength(1);
  expect(m.lassoRadius).toBe(Math.ceil(.02*Math.min(width,height)));
  m.setLassoRadius(px);m.setLassoRadius(px);
  const mask=JSON.parse(JSON.stringify(m.selected!.mask));
  expect(mask).toEqual({...before,feather:px/Math.min(width,height)});
  expect(Math.ceil(mask.feather*Math.min(width,height))).toBe(px);
  expect(m.lassoRadius).toBe(px);expect(m.drawingSettings.feather).toBe(.02);
  expect(state.editor.update).toHaveBeenCalledTimes(1);
});
it("does not replace an equivalent one-pixel radius on small photos", () => {
  const m=useMasks();state.editor.active.photo.width=20;
  expect(m.lassoRadius).toBe(1);m.setLassoRadius(1);expect(state.editor.update).not.toHaveBeenCalled();
  m.setLassoRadius(0);m.setLassoRadius(1);expect(m.selected!.mask).toMatchObject({feather:.05});
});
it("ignores invalid, unavailable, or out-of-range shortcuts", () => {
  const m=useMasks();for(const px of [NaN,Infinity,-1,.5,21,8])m.setLassoRadius(px);
  state.editor.active.photo.width=25;m.setLassoRadius(2);
  state.editor.active.photo=null;expect(m.lassoRadius).toBeNull();m.setLassoRadius(0);
  expect(state.editor.update).not.toHaveBeenCalled();
});
it("guards creative mode, read-only sessions and non-polygon masks", () => {
  const m=useMasks();state.workspace.mode="creative";m.setLassoRadius(1);
  state.workspace.mode="studio";state.editor.canEdit=false;m.setLassoRadius(1);
  expect(state.editor.update).not.toHaveBeenCalled();state.editor.canEdit=true;
  m.add("BRUSH");state.editor.update.mockClear();m.setLassoRadius(1);
  expect(m.lassoRadius).toBeNull();expect(state.editor.update).not.toHaveBeenCalled();
});
