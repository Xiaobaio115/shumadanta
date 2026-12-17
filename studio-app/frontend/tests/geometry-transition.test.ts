import { describe, expect, it } from "vitest";
import type { GeometryTarget, ManualControlPoint, Recipe, ReshapeFeature } from "../src/api/types";
import { geometryTransitionError } from "../src/domain/geometry-transition";
import { FEATURE_INFO } from "../src/domain/parametric-geometry";
import { defaultRecipe } from "../src/domain/recipe";
import { geometryError } from "../src/domain/reshape";

type Geometry = Recipe["geometry"];
const faces = ["FACE_WIDTH", "JAW_WIDTH", "CHIN_LENGTH", "EYE_WIDTH", "EYE_HEIGHT", "NOSE_WIDTH", "LIP_WIDTH"] as const;
const bodies = ["SHOULDERS", "WAIST", "HIPS", "LIMB"] as const;
const features = [...faces, ...bodies];

function target(feature: ReshapeFeature = "FACE_WIDTH", patch: Partial<GeometryTarget> = {}): GeometryTarget {
  return {
    id: `target-${feature}`, kind: "PAIRED_RESHAPE", version: 1, enabled: true,
    groupId: `group-${feature}`, feature, amount: .6,
    anchors: Array.from({ length: FEATURE_INFO[feature].count }, (_, i): [number, number] =>
      [.4 + (i % 2) * .2, .4 + Math.floor(i / 2) * .2]),
    ...patch,
  };
}

function manual(patch: Partial<ManualControlPoint> = {}): ManualControlPoint {
  return {
    id: "manual-1", kind: "TRANSLATE", version: 1, enabled: true,
    x: .45, y: .5, dx: .02, dy: .01, radius: .2, strength: .6,
    ...patch,
  };
}

function geometry(targets: GeometryTarget[] = [], manualControlPoints: ManualControlPoint[] = []): Geometry {
  return { targets, manualControlPoints };
}

function history(): Geometry {
  return geometry(
    [target(), target("JAW_WIDTH"), target("WAIST"), target("HIPS")],
    [manual(), manual({ id: "manual-2", x: .55 })],
  );
}

// Normal fixtures must satisfy the existing schema; mixed history is valid data.
function transition(previous: Geometry, next: Geometry): string {
  expect(geometryError(previous)).toBe("");
  expect(geometryError(next)).toBe("");
  return geometryTransitionError(previous, next);
}

function freeze<T>(value: T): T {
  if (value && typeof value === "object") {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

describe("R37 mixed geometry classification and both edit directions", () => {
  it("covers exactly seven facial and four body features by mesh", () => {
    expect(Object.keys(FEATURE_INFO).sort()).toEqual([...features].sort());
    expect(faces.every(feature => FEATURE_INFO[feature].mesh.length > 0)).toBe(true);
    expect(bodies.every(feature => FEATURE_INFO[feature].mesh.length === 0)).toBe(true);
  });

  it.each(faces)("rejects %s then manual, and manual then %s", feature => {
    const face = target(feature);
    const point = manual();
    const mixed = geometry([face], [point]);
    expect(transition(geometry([face]), mixed)).not.toBe("");
    expect(transition(geometry([], [point]), mixed)).not.toBe("");
  });

  it.each(faces.flatMap(face => bodies.map(body => ({ face, body }))))(
    "rejects $face and $body in either creation or array order", ({ face, body }) => {
      const facial = target(face);
      const bodily = target(body);
      for (const targets of [[facial, bodily], [bodily, facial]]) {
        const mixed = geometry(targets);
        expect(transition(geometry([facial]), mixed)).not.toBe("");
        expect(transition(geometry([bodily]), mixed)).not.toBe("");
      }
    },
  );

  it.each(faces)("classifies negative %s without trusting a body group prefix", feature => {
    const face = target(feature, { groupId: "body-disguised-face", amount: -.4 });
    expect(transition(geometry([face]), geometry([face], [manual()]))).not.toBe("");
  });

  it.each(bodies)("classifies negative %s without trusting a face group prefix", feature => {
    const face = target();
    const body = target(feature, { groupId: "face-shape-disguised-body", amount: -.4 });
    expect(transition(geometry([face]), geometry([face, body]))).not.toBe("");
  });

  it.each(["dx", "dy"] as const)("treats a manual point with only %s nonzero as active", axis => {
    const face = target();
    const point = manual({ dx: 0, dy: 0, [axis]: -.02 });
    expect(transition(geometry([face]), geometry([face], [point]))).not.toBe("");
  });

  it("does not round tiny nonzero amounts, strength or displacement to zero", () => {
    expect(transition(geometry(), geometry([target("FACE_WIDTH", { amount: 1e-12 })], [manual()]))).not.toBe("");
    expect(transition(geometry(), geometry([target()], [manual({ strength: 1e-12 })]))).not.toBe("");
    expect(transition(geometry(), geometry([target()], [manual({ dx: 1e-12, dy: 0 })]))).not.toBe("");
  });
});

describe("R37 permits every non-mixed next state", () => {
  const cases: [string, Geometry][] = [
    ["empty geometry", geometry()],
    ["face only", geometry(faces.map(feature => target(feature)))],
    ["body only", geometry(bodies.map(feature => target(feature)))],
    ["manual only", geometry([], [manual()])],
    ["body and manual", geometry(bodies.map(feature => target(feature)), [manual()])],
    ["disabled face with body and manual", geometry([target("FACE_WIDTH", { enabled: false }), target("WAIST")], [manual()])],
    ["zero face with body and manual", geometry([target("FACE_WIDTH", { amount: 0 }), target("WAIST")], [manual()])],
    ["face with disabled body", geometry([target(), target("WAIST", { enabled: false })])],
    ["face with zero body", geometry([target(), target("WAIST", { amount: 0 })])],
    ["face with disabled manual", geometry([target()], [manual({ enabled: false })])],
    ["face with zero strength", geometry([target()], [manual({ strength: 0 })])],
    ["face with zero vector", geometry([target()], [manual({ dx: 0, dy: 0 })])],
  ];
  it.each(cases)("allows %s, including when leaving mixed history", (_, next) => {
    expect(transition(geometry(), next)).toBe("");
    expect(transition(history(), next)).toBe("");
  });

  it("allows edits and reordering of an exclusively facial state", () => {
    const previous = geometry([target(), target("JAW_WIDTH")]);
    const next = structuredClone(previous);
    next.targets.reverse();
    next.targets[0]!.amount = -.2;
    expect(transition(previous, next)).toBe("");
  });
});

describe("R37 exempts unchanged and ineffective edits of mixed history", () => {
  it("does not reject mixed history itself or require detection/group ownership proof", () => {
    const previous = history();
    expect(transition(previous, previous)).toBe("");
    expect(transition(previous, structuredClone(previous))).toBe("");
  });

  it("compares field values regardless of object key insertion order", () => {
    const previous = history();
    const next = structuredClone(previous);
    next.targets = next.targets.map(t => ({
      amount: t.amount, anchors: t.anchors, feature: t.feature, groupId: t.groupId,
      enabled: t.enabled, version: t.version, kind: t.kind, id: t.id,
    }));
    next.manualControlPoints = next.manualControlPoints.map(p => ({
      strength: p.strength, radius: p.radius, dy: p.dy, dx: p.dx, y: p.y, x: p.x,
      enabled: p.enabled, version: p.version, kind: p.kind, id: p.id,
    }));
    expect(transition(previous, next)).toBe("");
  });

  it("permits color, recipe metadata and framing edits when geometry stays the same", () => {
    const previous = defaultRecipe();
    previous.geometry = history();
    const next = structuredClone(previous);
    next.colorNodes[0]!.params.exposureEv = .5;
    next.source = { photoId: "history-photo", originalSha256: "a".repeat(64), orientation: 1 };
    next.framing.rotateQuarterTurns = 1;
    expect(transition(previous.geometry, next.geometry)).toBe("");
  });

  const inactiveTargets: [string, Partial<GeometryTarget>, Partial<GeometryTarget>][] = [
    ["disabled target parameters", { enabled: false }, { amount: -.3, anchors: [[.2, .3], [.6, .4]], groupId: "edited-group" }],
    ["zero target parameters", { amount: 0 }, { feature: "NOSE_WIDTH", anchors: [[.3, .3], [.6, .4]], id: "renamed-inactive" }],
    ["enable a zero target", { enabled: false, amount: 0 }, { enabled: true }],
  ];
  it.each(inactiveTargets)("allows %s while history remains mixed", (_, initial, patch) => {
    const previous = history();
    previous.targets.splice(1, 0, target("LIP_WIDTH", initial));
    const next = structuredClone(previous);
    Object.assign(next.targets[1]!, patch);
    expect(transition(previous, next)).toBe("");
  });

  const inactiveManual: [string, Partial<ManualControlPoint>, Partial<ManualControlPoint>][] = [
    ["disabled point parameters", { enabled: false }, { x: .2, y: .3, dx: -.03, dy: .02, radius: .3, strength: .2 }],
    ["zero strength parameters", { strength: 0 }, { x: .3, radius: .3, dx: .04, dy: -.02 }],
    ["zero vector parameters", { dx: 0, dy: 0 }, { x: .3, y: .7, radius: .4, strength: .8 }],
    ["enable a zero strength point", { enabled: false, strength: 0 }, { enabled: true }],
    ["enable a zero vector point", { enabled: false, dx: 0, dy: 0 }, { enabled: true }],
    ["increase strength with a zero vector", { dx: 0, dy: 0, strength: 0 }, { strength: 1 }],
  ];
  it.each(inactiveManual)("allows %s while history remains mixed", (_, initial, patch) => {
    const previous = history();
    previous.manualControlPoints.splice(1, 0, manual({ id: "inactive-manual", ...initial }));
    const next = structuredClone(previous);
    Object.assign(next.manualControlPoints[1]!, patch);
    expect(transition(previous, next)).toBe("");
  });

  it("allows adding, moving and deleting inactive entries without changing active order", () => {
    const previous = history();
    const next = structuredClone(previous);
    next.targets.unshift(target("NOSE_WIDTH", { enabled: false }), target("LIP_WIDTH", { amount: 0 }));
    next.manualControlPoints.splice(1, 0,
      manual({ id: "disabled", enabled: false }),
      manual({ id: "zero-strength", strength: 0 }),
      manual({ id: "zero-vector", dx: 0, dy: 0 }),
    );
    expect(transition(previous, next)).toBe("");
    const reordered = structuredClone(next);
    reordered.targets.push(...reordered.targets.splice(0, 2).reverse());
    reordered.manualControlPoints.unshift(...reordered.manualControlPoints.splice(1, 3).reverse());
    expect(transition(next, reordered)).toBe("");
    expect(transition(reordered, previous)).toBe("");
  });
});

describe("R37 permits removal of effects even when mixed history remains", () => {
  it.each(features)("allows zero, disable or removal of %s", feature => {
    const previous = history();
    previous.targets.push(target(feature, { id: "removable", groupId: "removable-group" }));
    for (const action of ["zero", "disable", "remove"] as const) {
      const next = structuredClone(previous);
      const removable = next.targets[next.targets.length - 1]!;
      if (action === "zero") removable.amount = -0;
      if (action === "disable") removable.enabled = false;
      if (action === "remove") next.targets.pop();
      expect(transition(previous, next)).toBe("");
    }
  });

  it.each(["zero", "disable", "remove", "zero-vector"] as const)("allows manual %s", action => {
    const previous = history();
    const next = structuredClone(previous);
    const point = next.manualControlPoints[0]!;
    if (action === "zero") point.strength = 0;
    if (action === "disable") point.enabled = false;
    if (action === "remove") next.manualControlPoints.shift();
    if (action === "zero-vector") { point.dx = 0; point.dy = -0; }
    expect(transition(previous, next)).toBe("");
  });

  it("allows deletion at the front and middle while retaining active relative order", () => {
    const previous = history();
    const next = structuredClone(previous);
    next.targets.splice(2, 1);
    next.targets.shift();
    next.manualControlPoints.shift();
    expect(transition(previous, next)).toBe("");
  });

  it("ignores other field edits of operations that become inactive in the same transition", () => {
    const previous = history();
    const next = structuredClone(previous);
    Object.assign(next.targets[0]!, { amount: 0, anchors: [[.1, .2], [.3, .4]], groupId: "reset-face" });
    Object.assign(next.targets[2]!, { enabled: false, amount: -.8, feature: "SHOULDERS" });
    Object.assign(next.manualControlPoints[0]!, { dx: 0, dy: 0, x: .2, radius: .3, strength: 1 });
    expect(transition(previous, next)).toBe("");
  });
});

describe("R37 rejects new or altered surviving active operations", () => {
  const targetEdits: [string, Partial<GeometryTarget>][] = [
    ["ID replacement", { id: "replacement" }],
    ["same-ID feature replacement", { feature: "NOSE_WIDTH" }],
    ["same-ID face to body replacement", { feature: "SHOULDERS" }],
    ["groupId disguise", { groupId: "body-disguised-face" }],
    ["amount increase", { amount: .8 }],
    ["nonzero amount reduction", { amount: .2 }],
    ["amount sign reversal", { amount: -.6 }],
    ["first anchor x", { anchors: [[.3, .4], [.6, .4]] }],
    ["first anchor y", { anchors: [[.4, .3], [.6, .4]] }],
    ["second anchor x", { anchors: [[.4, .4], [.7, .4]] }],
    ["second anchor y", { anchors: [[.4, .4], [.6, .5]] }],
    ["anchor order", { anchors: [[.6, .4], [.4, .4]] }],
  ];
  it.each(targetEdits)("rejects target %s in mixed history", (_, patch) => {
    const previous = history();
    const next = structuredClone(previous);
    Object.assign(next.targets[0]!, patch);
    expect(transition(previous, next)).not.toBe("");
  });

  const manualEdits: [string, Partial<ManualControlPoint>][] = [
    ["ID replacement", { id: "replacement" }],
    ["x", { x: .3 }], ["y", { y: .3 }],
    ["dx", { dx: -.02 }], ["dy", { dy: -.01 }],
    ["radius increase", { radius: .3 }], ["radius decrease", { radius: .1 }],
    ["strength increase", { strength: .8 }], ["nonzero strength decrease", { strength: .2 }],
    ["only dx zero", { dx: 0 }], ["only dy zero", { dy: 0 }],
    ["compensating vector/strength edits", { dx: .04, dy: .02, strength: .3 }],
  ];
  it.each(manualEdits)("rejects manual %s in mixed history", (_, patch) => {
    const previous = history();
    const next = structuredClone(previous);
    Object.assign(next.manualControlPoints[0]!, patch);
    expect(transition(previous, next)).not.toBe("");
  });

  it.each(features)("rejects lowering negative %s to a still nonzero amount", feature => {
    const previous = history();
    previous.targets.push(target(feature, { id: "negative", groupId: "negative-group", amount: -.6 }));
    const next = structuredClone(previous);
    next.targets[next.targets.length - 1]!.amount = -.01;
    const error = transition(previous, next);
    expect(error).toContain("归零");
    expect(error).toContain("停用");
    expect(error).toContain("非零强度");
  });

  it.each(["EYE_WIDTH", "EYE_HEIGHT"] as const)("checks the second anchor pair of %s", feature => {
    const previous = history();
    previous.targets.push(target(feature));
    const next = structuredClone(previous);
    next.targets[next.targets.length - 1]!.anchors[3]![1] += .03;
    expect(transition(previous, next)).not.toBe("");
  });

  it.each(["face", "body", "manual"] as const)("rejects newly added %s in mixed history", kind => {
    const previous = history();
    const next = structuredClone(previous);
    if (kind === "face") next.targets.push(target("NOSE_WIDTH"));
    if (kind === "body") next.targets.push(target("SHOULDERS"));
    if (kind === "manual") next.manualControlPoints.push(manual({ id: "manual-3" }));
    expect(transition(previous, next)).not.toBe("");
  });

  it("does not let removing one operation hide modification of another survivor", () => {
    const previous = history();
    const next = structuredClone(previous);
    next.targets.shift();
    next.manualControlPoints.shift();
    next.targets[0]!.amount = .1;
    expect(transition(previous, next)).not.toBe("");
  });

  it("does not match a new ID to a removed operation with identical parameters", () => {
    const previous = history();
    const next = structuredClone(previous);
    const removed = next.manualControlPoints.shift()!;
    next.manualControlPoints.unshift({ ...removed, id: "new-ID" });
    expect(transition(previous, next)).not.toBe("");
  });

  it.each(["targets", "manualControlPoints"] as const)("checks kind and version in %s signatures defensively", collection => {
    // Unknown kinds/versions are schema errors; the policy must not treat their
    // signatures as unchanged either. Do not send these fixtures to the schema helper.
    for (const patch of [{ kind: "FUTURE" }, { version: 2 }]) {
      const previous = history();
      const next = structuredClone(previous);
      Object.assign(next[collection][0]!, patch);
      expect(geometryTransitionError(previous, next)).not.toBe("");
    }
  });

  it("checks anchor array length as well as coordinates", () => {
    const previous = history();
    const next = structuredClone(previous);
    next.targets[0]!.anchors.push([.5, .7]);
    // Also a schema error; compare defensively without pretending this is valid geometry.
    expect(geometryTransitionError(previous, next)).not.toBe("");
  });
});

describe("R37 catches reactivation and preserves active execution order", () => {
  it.each(features)("rejects re-enabling or unzeroing %s", feature => {
    for (const inactive of [{ enabled: false }, { amount: 0 }]) {
      const previous = history();
      previous.targets.push(target(feature, { id: "reactivate", groupId: "reactivate-group", ...inactive }));
      const next = structuredClone(previous);
      Object.assign(next.targets[next.targets.length - 1]!, { enabled: true, amount: .6 });
      expect(transition(previous, next)).not.toBe("");
    }
  });

  it.each([
    { enabled: false }, { strength: 0 }, { dx: 0, dy: 0 },
  ])("rejects reactivating manual %j", inactive => {
    const previous = history();
    previous.manualControlPoints.push(manual({ id: "reactivate", ...inactive }));
    const next = structuredClone(previous);
    Object.assign(next.manualControlPoints[2]!, { enabled: true, strength: .6, dx: .02, dy: .01 });
    expect(transition(previous, next)).not.toBe("");
  });

  const orders: [string, (next: Geometry) => void][] = [
    ["face targets", next => { [next.targets[0], next.targets[1]] = [next.targets[1]!, next.targets[0]!]; }],
    ["body targets", next => { [next.targets[2], next.targets[3]] = [next.targets[3]!, next.targets[2]!]; }],
    ["face and body", next => { [next.targets[0], next.targets[2]] = [next.targets[2]!, next.targets[0]!]; }],
    ["manual points", next => { next.manualControlPoints.reverse(); }],
    ["survivors after deletion", next => { next.targets.shift(); next.targets.reverse(); }],
  ];
  it.each(orders)("rejects reordering %s in mixed history", (_, reorder) => {
    const previous = history();
    const next = structuredClone(previous);
    reorder(next);
    expect(transition(previous, next)).not.toBe("");
  });

  it("keeps target and manual IDs in their separate schema namespaces", () => {
    const previous = history();
    previous.manualControlPoints[0]!.id = previous.targets[0]!.id;
    const next = structuredClone(previous);
    next.targets.shift();
    expect(transition(previous, next)).toBe("");
    next.manualControlPoints[0]!.radius = .3;
    expect(transition(previous, next)).not.toBe("");
  });
});

describe("R37 pure function contract", () => {
  it("never changes either geometry, including nested anchors, on accept or reject", () => {
    const previous = freeze(history());
    const before = structuredClone(previous);
    const allowed = structuredClone(previous);
    allowed.targets.shift();
    const rejected = structuredClone(previous);
    rejected.manualControlPoints[0]!.radius = .3;
    for (const [next, accepts] of [[allowed, true], [rejected, false]] as const) {
      const snapshot = structuredClone(next);
      freeze(next);
      expect(transition(previous, next) === "").toBe(accepts);
      expect(previous).toEqual(before);
      expect(next).toEqual(snapshot);
    }
  });
});
