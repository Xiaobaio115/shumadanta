import { describe, expect, it } from "vitest";
import { localLayersError } from "../src/domain/mask-validation";
import { defaultRetouch } from "../src/domain/recipe";
import type { LocalRetouch } from "../src/api/types";
function layer(): LocalRetouch {
  return { id: "face", kind: "LOCAL_RETOUCH", version: 1, enabled: true,
    params: { ...defaultRetouch(), sharedProtection: {version: 1, enabled: true} },
    mask: {kind: "RADIAL", x1: .1, y1: .1, x2: .8, y2: .9, feather: .3, inverted: false} };
}
describe("R27 shared protection contract", () => {
  it("preserves the optional contract and leaves legacy recipes unmodified", () => {
    const l=layer(), before=structuredClone(l);
    expect(localLayersError([l])).toBe(""); expect(l).toEqual(before);
    l.params.sharedProtection!.enabled=false; expect(localLayersError([l])).toBe("");
    delete l.params.sharedProtection; expect(localLayersError([l])).toBe("");
    expect(l.params).not.toHaveProperty("sharedProtection");
  });
  it.each([null,true,[],{}, {version:2,enabled:true}, {version:true,enabled:true}, {version:1,enabled:1}, {version:1,enabled:false,other:0}])("rejects unsupported persisted settings: %j", bad => {
    const l=layer(); l.enabled=false; l.params.amount=0;
    l.params.sharedProtection=bad as never;
    expect(localLayersError([l])).not.toBe("");
  });
});
