import { describe, expect, it } from "vitest";
import { detailError } from "../src/domain/creative";
import { normalizeEditableRecipe } from "../src/domain/reshape";
import { defaultRecipe, recipeHash } from "../src/domain/recipe";
const option = { method: "CHROMA_LOCAL_V1" as const, amount: .75 };
describe("versioned colour denoise", () => {
  it.each([0,.75,1])("preserves explicit amount %s without changing defaults", async amount => {
    const old=defaultRecipe(); const hash=await recipeHash(old);
    expect(old.detail.colorDenoise).toBeUndefined();
    const r=defaultRecipe();r.detail.colorDenoise={...option,amount};
    expect(detailError(r.detail)).toBe("");
    normalizeEditableRecipe(r); expect(r.detail.colorDenoise).toEqual({...option,amount});
    expect(await recipeHash(r)).not.toBe(hash);
    expect(await recipeHash(old)).toBe(hash);
  });
  it.each([null,true,0,[],{}, {amount:0},{method:"CHROMA_LOCAL_V1"}, {...option,method:"CHROMA_LOCAL_V2"},{...option,extra:0},
    ...[null,false,".5",-.01,1.01,NaN,Infinity].map(amount=>({...option,amount}))])("rejects invalid value %j", value => {
    expect(detailError({colorDenoise:value})).not.toBe("");
  });
});
