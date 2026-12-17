import type { AlphaMask, Recipe } from "../api/types";
import { clone, defaultRecipe } from "./recipe";

/** Independent, neutral preview used only to read the model's alpha channel. */
export function alphaGuideRecipe(recipe: Recipe, mask: AlphaMask): Recipe {
  const guide = defaultRecipe();
  guide.decode = clone(recipe.decode);
  if (recipe.source) guide.source = clone(recipe.source);
  guide.localAdjustments = [{ id: "alpha-guide", kind: "LOCAL_EXPOSURE", version: 1, enabled: true, exposureEv: 0,
    mask: { kind: "ALPHA", version: 1, inverted: false, feather: mask.feather, classes: [...mask.classes], ...(mask.version === 3 ? { version: 3 as const, offsetX: mask.offsetX!, offsetY: mask.offsetY!, strokes: [] } : {}) } }];
  guide.background = { mode: "TRANSPARENT", foregroundMaskId: "alpha-guide", backgroundBlobId: null };
  return guide;
}
