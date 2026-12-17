import { describe, expect, it } from "vitest";
import { alphaGuideRecipe } from "../src/domain/alpha-refine";
import { defaultRecipe, clone } from "../src/domain/recipe";
import type { AlphaMask } from "../src/api/types";

describe("independent alpha guide", () => {
  it("uses the original frame and model while leaving the user draft untouched", () => {
    const recipe=defaultRecipe(); recipe.source={photoId:"p",originalSha256:"sha",orientation:6};
    recipe.colorNodes[0]!.params.exposureEv=2;
    recipe.framing.rotateQuarterTurns=1; recipe.framing.crop={x:.2,y:.3,width:.5,height:.5};
    const mask:AlphaMask={kind:"ALPHA",version:2,classes:["HAIR"],feather:.02,inverted:true,strokes:[{mode:"ERASE",radius:.1,hardness:1,opacity:1,points:[[.5,.5]]}]};
    recipe.localAdjustments=[{id:"hair",kind:"LOCAL_EXPOSURE",version:1,enabled:false,exposureEv:3,mask}];
    const before=clone(recipe), guide=alphaGuideRecipe(recipe,mask);
    expect(guide.source).toEqual(recipe.source); expect(guide.framing).toEqual(defaultRecipe().framing);
    expect(guide.localAdjustments[0]!.mask).toEqual({kind:"ALPHA",version:1,classes:["HAIR"],feather:.02,inverted:false});
    expect(guide.background).toEqual({mode:"TRANSPARENT",foregroundMaskId:"alpha-guide",backgroundBlobId:null});
    expect(recipe).toEqual(before);
    (guide.localAdjustments[0]!.mask as AlphaMask).classes.push("CLOTHES");
    expect(mask.classes).toEqual(["HAIR"]);
  });
  it("does not request another model preview when only repair strokes or inversion change", () => {
    const mask:AlphaMask={kind:"ALPHA",version:1,classes:[],feather:0,inverted:false};
    const before=alphaGuideRecipe(defaultRecipe(),mask);
    mask.version=2;mask.inverted=true;mask.strokes=[{mode:"ADD",radius:.1,hardness:.5,opacity:.5,points:[[.1,.2]]}];
    expect(alphaGuideRecipe(defaultRecipe(),mask)).toEqual(before);
    mask.feather=.02;expect(alphaGuideRecipe(defaultRecipe(),mask)).not.toEqual(before);
  });
});
