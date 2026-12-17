import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia, disposePinia } from "pinia";
import { reactive } from "vue";
import { defaultRecipe } from "../src/domain/recipe";
import {
  atLassoStart,
  buildEdgeMap,
  closesOnRelease,
  movePolygon,
  polygonArea,
  polygonError,
  simplifyPath,
  snapPoint,
} from "../src/domain/smart-selection";
import { localLayersError, maskError, maskPointCount } from "../src/domain/mask-validation";
import { useMasks } from "../src/stores/masks";

const state = vi.hoisted(() => ({ editor: null as any, workspace: null as any }));
vi.mock("../src/stores/editor", () => ({ useEditor: () => state.editor }));
vi.mock("../src/stores/workspace", () => ({ useWorkspace: () => state.workspace }));

describe("smart selection geometry", () => {
describe("lasso gesture semantics", () => {
  it.each([[800, 400], [400, 800], [2400, 1200]])("uses a round screen-sized close target in a %d x %d frame", (width, height) => {
    const frame = { width, height };
    const hit = (dx: number, dy: number, input: "click" | "drag") =>
      atLassoStart({ x: .5 + dx / width, y: .5 + dy / height }, [.5, .5], frame, input);
    expect(hit(0, 4, "click")).toBe(true);
    expect(hit(4, 4, "click")).toBe(false);
    expect(hit(8, 0, "click")).toBe(false);
    expect(hit(1, 1, "drag")).toBe(true);
    expect(hit(0, 4, "drag")).toBe(false);
  });

  it("closes the polygon when the pointer really dragged", () => {
    expect(closesOnRelease(0.32, false)).toBe(true);
    expect(closesOnRelease(0.02, false)).toBe(true);
  });

  it("keeps click-to-click polygons open and always closes in easy mode", () => {
    expect(closesOnRelease(0.002, false)).toBe(false);
    expect(closesOnRelease(0, false)).toBe(false);
    expect(closesOnRelease(0, true)).toBe(true);
  });
});

  it("computes polygon area and rejects degenerate selections", () => {
    expect(polygonArea([[0, 0], [1, 0], [1, 1], [0, 1]])).toBeCloseTo(1);
    expect(polygonError([[0, 0], [1, 0], [1, 1]])).toBe("");
    expect(polygonError([[0, 0], [1, 1]])).toContain("3个顶点");
    expect(polygonError([[0.2, 0.2], [0.4, 0.4], [0.6, 0.6]])).toContain("面积过小");
    expect(polygonError([[0, 0], [1.2, 0], [1, 1]])).toContain("照片范围内");
  });

  it("simplifies a dense freehand path without moving the shape", () => {
    const circle: [number, number][] = Array.from({ length: 400 }, (_, i) => {
      const angle = (i / 400) * Math.PI * 2;
      return [0.5 + Math.cos(angle) * 0.3, 0.5 + Math.sin(angle) * 0.3];
    });
    const simplified = simplifyPath(circle);
    expect(simplified.length).toBeGreaterThan(3);
    expect(simplified.length).toBeLessThanOrEqual(256);
    expect(polygonArea(simplified)).toBeGreaterThan(0.25);
    expect(polygonArea(simplified)).toBeLessThan(0.3);
  });

  it("keeps a moved selection inside the image", () => {
    const moved = movePolygon([[0.1, 0.1], [0.4, 0.1], [0.4, 0.4]], 1, 1);
    expect(moved.every(([x, y]) => x <= 1 && y <= 1)).toBe(true);
    expect(moved[0]).toEqual([0.7, 0.7]);
  });

  it("snaps a rough point onto the nearest strong edge", () => {
    const width = 40, height = 20, pixels = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const value = x < 20 ? 0 : 255, offset = (y * width + x) * 4;
      pixels[offset] = pixels[offset + 1] = pixels[offset + 2] = value; pixels[offset + 3] = 255;
    }
    const map = buildEdgeMap(pixels, width, height);
    const snapped = snapPoint(map, { x: 0.42, y: 0.5 }, 0.08);
    expect(snapped.x).toBeGreaterThan(0.45);
    expect(snapped.x).toBeLessThan(0.56);
    expect(snapped.y).toBeGreaterThan(0.35);
    expect(snapped.y).toBeLessThan(0.65);
    expect(snapPoint(map, { x: 0.1, y: 0.5 }, 0.02).x).toBeCloseTo(0.1, 5);
  });

  it("keeps even subpixel clicks next to a strong edge when snapping is off", () => {
    const map = { width: 24, height: 20, magnitude: new Float32Array(480).fill(1) };
    const pointer = { x: .503, y: .488 };
    expect(snapPoint(map, pointer, 0)).toEqual(pointer);
    expect(snapPoint(map, pointer, .028)).not.toEqual(pointer);
  });

  it("validates polygon masks exactly like the API contract", () => {
    const mask = { kind: "POLYGON", version: 1, inverted: false, feather: 0.02, points: [[0.2, 0.2], [0.8, 0.2], [0.8, 0.8]] } as const;
    expect(maskError(mask)).toBe("");
    expect(maskPointCount(mask as any)).toBe(3);
    expect(maskError({ ...mask, feather: 0.2 })).toContain("羽化");
    expect(maskError({ ...mask, points: [[0.2, 0.2], [0.8, 0.8]] })).toContain("3–256");
    expect(maskError({ ...mask, extra: 1 })).toContain("选区格式");
    expect(localLayersError([{ id: "l", kind: "LOCAL_EXPOSURE", version: 1, enabled: true, exposureEv: 0.5, mask }])).toBe("");
  });
});

describe("lasso store", () => {
  let pinia: ReturnType<typeof createPinia>;
  beforeEach(() => {
    pinia = createPinia();
    setActivePinia(pinia);
    state.editor = reactive({
      canEdit: true,
      active: { draft: defaultRecipe(), basisId: "r0", originalUrl: "original", cropEditing: false },
      update: vi.fn((mutator: any) => { mutator(state.editor.active.draft); return true; }),
    });
    state.workspace = reactive({ photoId: "p1", mode: "studio" });
  });
  afterEach(() => disposePinia(pinia));

  it("creates a polygon layer and enters lasso drawing", () => {
    const masks = useMasks();
    masks.addPolygon();
    expect(masks.selected?.mask.kind).toBe("POLYGON");
    expect(masks.tool).toBe("lasso");
    expect(masks.drawingLasso).toBe(true);
  });

  it("keeps precise studio settings while creative starts with its own forgiving defaults", () => {
    const masks = useMasks();
    masks.addPolygon();
    masks.lasso.tolerance = 0;
    masks.setLassoFeather(.001);
    masks.setPolygon([[.2,.2],[.7,.3],[.5,.7]]);
    state.workspace.mode = "creative";
    expect(masks.drawingSettings.tolerance).toBe(.028);
    masks.addPolygon();
    expect(masks.selected?.mask).toMatchObject({ kind: "POLYGON", feather: .02 });
    expect(state.editor.active.draft.localAdjustments[0].mask.feather).toBe(.001);
    state.workspace.mode = "studio";
    expect(masks.drawingSettings).toEqual({ tolerance: 0, feather: .001 });
  });

  it("commits a drawn polygon and returns to transform editing", () => {
    const masks = useMasks();
    masks.addPolygon();
    masks.setPolygon([[0.1, 0.1], [0.5, 0.1], [0.5, 0.5], [0.1, 0.5]]);
    const mask = masks.selected?.mask;
    expect(mask?.kind).toBe("POLYGON");
    expect(mask && mask.kind === "POLYGON" ? mask.points.length : 0).toBe(4);
    expect(masks.tool).toBe("transform");
    expect(masks.drawingLasso).toBe(false);
  });
});
