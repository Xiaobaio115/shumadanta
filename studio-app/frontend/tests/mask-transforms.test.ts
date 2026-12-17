import { describe, expect, it } from "vitest";
import type { ManualMask } from "../src/api/types";
import {
  drawnMask,
  transformedMask,
  validMask,
  type MaskHandle,
  type MaskPoint,
} from "../src/domain/masks";

const origin: MaskPoint = { x: 0, y: 0 };
const radial: ManualMask = {
  kind: "RADIAL",
  x1: 0.2,
  y1: 0.3,
  x2: 0.7,
  y2: 0.8,
  feather: 0.37,
  inverted: true,
};
const linear: ManualMask = {
  ...radial,
  kind: "LINEAR",
  x1: 0.8,
  y1: 0.7,
  x2: 0.2,
  y2: 0.3,
};
const radialHandles: MaskHandle[] = [
  "nw",
  "n",
  "ne",
  "e",
  "se",
  "s",
  "sw",
  "w",
];

function expectCoordinates(
  mask: ManualMask | null,
  [x1, y1, x2, y2]: [number, number, number, number],
) {
  expect(mask).not.toBeNull();
  expect(validMask(mask!)).toBe(true);
  expect(mask!.x1).toBeCloseTo(x1, 12);
  expect(mask!.y1).toBeCloseTo(y1, 12);
  expect(mask!.x2).toBeCloseTo(x2, 12);
  expect(mask!.y2).toBeCloseTo(y2, 12);
}

function expectRigidTranslation(before: ManualMask, after: ManualMask | null) {
  expect(after).not.toBeNull();
  expect(validMask(after!)).toBe(true);
  expect(after!.x2 - after!.x1).toBeCloseTo(before.x2 - before.x1, 12);
  expect(after!.y2 - after!.y1).toBeCloseTo(before.y2 - before.y1, 12);
  expect(after!.x1 - before.x1).toBeCloseTo(after!.x2 - before.x2, 12);
  expect(after!.y1 - before.y1).toBeCloseTo(after!.y2 - before.y2, 12);
}

describe("mask movement in full-original normalized coordinates", () => {
  it("uses pointer displacement without snapping the mask to the pointer", () => {
    const next = transformedMask(
      radial,
      { x: 0.43, y: 0.56 },
      { x: 0.53, y: 0.51 },
      "move",
    );
    expectCoordinates(next, [0.3, 0.25, 0.8, 0.75]);
    expectRigidTranslation(radial, next);
  });

  it.each([
    ["lower left", { x: -4, y: 5 }, [0, 0.5, 0.5, 1]],
    ["upper right", { x: 4, y: -5 }, [0.5, 0, 1, 0.5]],
  ] as const)(
    "clamps radial movement at the %s while preserving dimensions",
    (_, end, expected) => {
      const next = transformedMask(radial, origin, end, "move");
      expectCoordinates(next, [...expected]);
      expectRigidTranslation(radial, next);
    },
  );

  it.each([
    ["positive", { x: 5, y: 5 }, [1, 1, 0.4, 0.6]],
    ["negative", { x: -5, y: -5 }, [0.6, 0.4, 0, 0]],
    ["mixed", { x: -5, y: 5 }, [0.6, 1, 0, 0.6]],
  ] as const)(
    "preserves negative-direction line orientation at %s limits",
    (_, end, expected) => {
      const next = transformedMask(linear, origin, end, "move");
      expectCoordinates(next, [...expected]);
      expectRigidTranslation(linear, next);
    },
  );

  it("clamps each axis independently for a line whose endpoints have opposite axis ordering", () => {
    const mask = { ...linear, y1: 0.3, y2: 0.7 };
    const next = transformedMask(mask, origin, { x: 4, y: -4 }, "move");
    expectCoordinates(next, [1, 0, 0.4, 0.4]);
    expectRigidTranslation(mask, next);
  });

  it("allows movement along the free axis when the other spans the entire image", () => {
    const mask = { ...linear, x1: 1, x2: 0 };
    const next = transformedMask(mask, origin, { x: 8, y: 0.1 }, "move");
    expectCoordinates(next, [1, 0.8, 0, 0.4]);
    expectRigidTranslation(mask, next);
  });
});

describe("radial resizing", () => {
  it.each([
    ["nw", [0.3, 0.25, 0.7, 0.8]],
    ["n", [0.2, 0.25, 0.7, 0.8]],
    ["ne", [0.2, 0.25, 0.8, 0.8]],
    ["e", [0.2, 0.3, 0.8, 0.8]],
    ["se", [0.2, 0.3, 0.8, 0.75]],
    ["s", [0.2, 0.3, 0.7, 0.75]],
    ["sw", [0.3, 0.3, 0.7, 0.75]],
    ["w", [0.3, 0.3, 0.7, 0.8]],
  ] as const)(
    "moves only the %s sides and anchors the opposite sides",
    (handle, expected) => {
      const next = transformedMask(
        radial,
        { x: 0.43, y: 0.56 },
        { x: 0.53, y: 0.51 },
        handle,
      );
      expectCoordinates(next, [...expected]);
    },
  );

  it.each(radialHandles)(
    "keeps %s within image bounds and never crosses its opposite side",
    (handle) => {
      const inward = {
        x: handle.includes("w") ? 10 : -10,
        y: handle.includes("n") ? 10 : -10,
      };
      const minimum = transformedMask(radial, origin, inward, handle);
      expectCoordinates(minimum, [
        handle.includes("w") ? 0.69 : 0.2,
        handle.includes("n") ? 0.79 : 0.3,
        handle.includes("e") ? 0.21 : 0.7,
        handle.includes("s") ? 0.31 : 0.8,
      ]);
      expect(minimum!.x2 - minimum!.x1).toBeGreaterThanOrEqual(0.01 - 1e-12);
      expect(minimum!.y2 - minimum!.y1).toBeGreaterThanOrEqual(0.01 - 1e-12);

      const maximum = transformedMask(
        radial,
        origin,
        { x: -inward.x, y: -inward.y },
        handle,
      );
      expectCoordinates(maximum, [
        handle.includes("w") ? 0 : 0.2,
        handle.includes("n") ? 0 : 0.3,
        handle.includes("e") ? 1 : 0.7,
        handle.includes("s") ? 1 : 0.8,
      ]);
    },
  );

  it("does not produce out-of-range coordinates at minimum sizes accepted by validMask's tolerance", () => {
    const nearZero = {
      ...radial,
      x1: 0,
      y1: 0,
      x2: 0.01 - 5e-13,
      y2: 0.01 - 5e-13,
    };
    const nearOne = {
      ...radial,
      x1: 0.99 + 5e-13,
      y1: 0.99 + 5e-13,
      x2: 1,
      y2: 1,
    };
    expectCoordinates(transformedMask(nearZero, origin, { x: 1, y: 1 }, "nw"), [
      0,
      0,
      nearZero.x2,
      nearZero.y2,
    ]);
    expectCoordinates(
      transformedMask(nearOne, origin, { x: -1, y: -1 }, "se"),
      [nearOne.x1, nearOne.y1, 1, 1],
    );
    expect(transformedMask(nearZero, origin, origin, "nw")).toEqual(nearZero);
    expect(transformedMask(nearOne, origin, origin, "se")).toEqual(nearOne);
  });
});

describe("linear endpoints", () => {
  it.each([
    ["start", [0.9, 0.65, 0.2, 0.3]],
    ["end", [0.8, 0.7, 0.3, 0.25]],
  ] as const)(
    "moves %s by the pointer delta and keeps the other endpoint fixed",
    (handle, expected) => {
      expectCoordinates(
        transformedMask(
          linear,
          { x: 0.43, y: 0.56 },
          { x: 0.53, y: 0.51 },
          handle,
        ),
        [...expected],
      );
    },
  );

  it.each([
    ["start", { x: -5, y: 5 }, [0, 1, 0.2, 0.3]],
    ["start", { x: 5, y: -5 }, [1, 0, 0.2, 0.3]],
    ["end", { x: -5, y: 5 }, [0.8, 0.7, 0, 1]],
    ["end", { x: 5, y: -5 }, [0.8, 0.7, 1, 0]],
  ] as const)(
    "clamps the %s endpoint at both image boundaries (%j)",
    (handle, end, expected) => {
      expectCoordinates(transformedMask(linear, origin, end, handle), [
        ...expected,
      ]);
    },
  );

  it.each(["start", "end"] as const)(
    "rejects coincident and too-close %s endpoints, but accepts a distance of 0.01",
    (handle) => {
      const mask: ManualMask = { ...linear, x1: 0, y1: 0, x2: 0.5, y2: 0 };
      const delta = handle === "start" ? 0.5 : -0.5;
      const direction = handle === "start" ? -1 : 1;
      expect(
        transformedMask(mask, origin, { x: delta, y: 0 }, handle),
      ).toBeNull();
      expect(
        transformedMask(
          mask,
          origin,
          { x: delta + direction * 0.009, y: 0 },
          handle,
        ),
      ).toBeNull();
      const minimum = transformedMask(
        mask,
        origin,
        { x: delta + direction * 0.01, y: 0 },
        handle,
      );
      expect(minimum).not.toBeNull();
      expect(
        Math.hypot(minimum!.x2 - minimum!.x1, minimum!.y2 - minimum!.y1),
      ).toBeCloseTo(0.01, 12);
    },
  );

  it("measures the minimum distance diagonally, without imposing a minimum on each axis", () => {
    const mask = { ...linear, x1: 0, y1: 0 };
    expectCoordinates(
      transformedMask(mask, { x: 0.2, y: 0.3 }, { x: 0.006, y: 0.008 }, "end"),
      [0, 0, 0.006, 0.008],
    );
    expect(
      transformedMask(mask, { x: 0.2, y: 0.3 }, { x: 0.006, y: 0.007 }, "end"),
    ).toBeNull();
  });

  it("rejects a line that becomes degenerate only after endpoint clamping", () => {
    const mask = { ...linear, x1: 0, y1: 0 };
    expect(transformedMask(mask, origin, { x: -5, y: -5 }, "end")).toBeNull();
  });
});

describe("drawing compatibility and baseline stability", () => {
  it.each([radial, linear])(
    "keeps existing absolute drawing semantics for $kind",
    (mask) => {
      const start = { x: 0.9, y: 0.8 };
      const end = { x: 0.1, y: 0.2 };
      const next = transformedMask(mask, start, end, "draw");
      expect(next).toEqual(drawnMask(mask, start, end));
      expectCoordinates(
        next,
        mask.kind === "RADIAL" ? [0.1, 0.2, 0.9, 0.8] : [0.9, 0.8, 0.1, 0.2],
      );
      expect(transformedMask(mask, origin, origin, "draw")).toBeNull();
      expect(
        transformedMask(mask, origin, { x: 1.1, y: 1 }, "draw"),
      ).toBeNull();
    },
  );

  it.each([
    ...["move" as const, ...radialHandles].map((handle) => ({
      mask: radial,
      handle,
    })),
    ...(["move", "start", "end"] as const).map((handle) => ({
      mask: linear,
      handle,
    })),
  ])(
    "returns to the unchanged baseline after $mask.kind/$handle previews and cancellation",
    ({ mask, handle }) => {
      const baseline = Object.freeze({ ...mask, extra: "preserved metadata" });
      const snapshot = { ...baseline };
      const start = Object.freeze({ x: 0.43, y: 0.56 });
      const end = Object.freeze({ x: 0.48, y: 0.58 });
      const first = transformedMask(baseline, start, end, handle);
      expect(first).not.toBeNull();
      expect(first).not.toBe(baseline);
      expect(first).toMatchObject({
        feather: 0.37,
        inverted: true,
        extra: "preserved metadata",
      });
      for (let i = 0; i < 10; i++) {
        transformedMask(baseline, start, { x: 8, y: -8 }, handle);
        expect(transformedMask(baseline, start, end, handle)).toEqual(first);
        expect(transformedMask(baseline, start, start, handle)).toEqual(
          baseline,
        );
      }
      expect(baseline).toEqual(snapshot);
      expect(start).toEqual({ x: 0.43, y: 0.56 });
      expect(end).toEqual({ x: 0.48, y: 0.58 });
    },
  );

  it("re-enters smoothly after an out-of-bounds pointer reverses toward the image", () => {
    const start = { x: 0.43, y: 0.56 };
    expectCoordinates(
      transformedMask(radial, start, { x: 1.43, y: 0.56 }, "move"),
      [0.5, 0.3, 1, 0.8],
    );
    expectCoordinates(
      transformedMask(radial, start, { x: 0.78, y: 0.56 }, "move"),
      [0.5, 0.3, 1, 0.8],
    );
    expectCoordinates(
      transformedMask(radial, start, { x: 0.68, y: 0.56 }, "move"),
      [0.45, 0.3, 0.95, 0.8],
    );
    expect(transformedMask(radial, start, start, "move")).toEqual(radial);
  });

  it("preserves frozen drawing inputs and additional mask fields", () => {
    const mask = Object.freeze({ ...radial, extra: "metadata" });
    const start = Object.freeze({ x: 0.9, y: 0.8 });
    const end = Object.freeze({ x: 0.1, y: 0.2 });
    expect(transformedMask(mask, start, end, "draw")).toEqual({
      ...mask,
      x1: 0.1,
      y1: 0.2,
      x2: 0.9,
      y2: 0.8,
    });
  });
});

describe("invalid transformation inputs", () => {
  it.each(["draw", "move", ...radialHandles, "start", "end"] as const)(
    "rejects nonfinite pointer coordinates for %s",
    (handle) => {
      const mask = handle === "start" || handle === "end" ? linear : radial;
      for (const value of [
        Number.NaN,
        Number.POSITIVE_INFINITY,
        Number.NEGATIVE_INFINITY,
      ]) {
        for (const point of [
          { x: value, y: 0.5 },
          { x: 0.5, y: value },
        ]) {
          expect(transformedMask(mask, point, origin, handle)).toBeNull();
          expect(transformedMask(mask, origin, point, handle)).toBeNull();
        }
      }
    },
  );

  it("rejects invalid baseline geometry, metadata, and nonfinite mask values", () => {
    const invalidMasks = [
      ...(["x1", "y1", "x2", "y2", "feather"] as const).flatMap((key) =>
        [
          Number.NaN,
          Number.POSITIVE_INFINITY,
          Number.NEGATIVE_INFINITY,
          -0.1,
          1.1,
        ].map((value) => ({ ...radial, [key]: value })),
      ),
      { ...radial, x1: 0.8 },
      { ...radial, x2: radial.x1 },
      { ...radial, y2: radial.y1 },
      { ...linear, x2: linear.x1, y2: linear.y1 },
      { ...radial, kind: "UNKNOWN" } as unknown as ManualMask,
      { ...radial, inverted: 1 } as unknown as ManualMask,
    ];
    for (const mask of invalidMasks) {
      for (const handle of ["draw", "move", "nw", "start"] as const) {
        expect(
          transformedMask(mask, origin, { x: 0.1, y: 0.1 }, handle),
        ).toBeNull();
      }
    }
  });

  it("rejects finite inputs whose subtraction overflows", () => {
    const start = { x: -Number.MAX_VALUE, y: 0 };
    const end = { x: Number.MAX_VALUE, y: 0 };
    expect(transformedMask(radial, start, end, "move")).toBeNull();
    expect(
      transformedMask(radial, { x: 0, y: start.x }, { x: 0, y: end.x }, "s"),
    ).toBeNull();
  });

  it("rejects handles that do not apply to the mask kind and unknown handles", () => {
    for (const handle of radialHandles) {
      expect(transformedMask(linear, origin, origin, handle)).toBeNull();
    }
    for (const handle of ["start", "end"] as const) {
      expect(transformedMask(radial, origin, origin, handle)).toBeNull();
    }
    expect(
      transformedMask(radial, origin, origin, "unknown" as MaskHandle),
    ).toBeNull();
  });
});
