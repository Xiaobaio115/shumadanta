import type { Recipe } from "../api/types";
import { clone, zeroColor } from "./recipe";
export const assistantPlans = [
  { id: "NATURAL_BRIGHT", name: "自然提亮", description: "提亮中间调，保留高光层次。", color: { exposureEv: .3, highlights: -.18, shadows: .22 }, detail: { denoise: .1 } },
  { id: "WARM_PORTRAIT", name: "温暖人像", description: "温暖色温、柔和反差，并轻微降噪。", color: { exposureEv: .15, temperatureOffset: .16, contrast: -.06, saturation: .06 }, detail: { denoise: .18 } },
  { id: "CLEAR_DETAIL", name: "清晰细节", description: "基础降噪后增强局部纹理。", color: { contrast: .08, highlights: -.1 }, detail: { denoise: .2, clarity: .35 } },
] as const;
export type AssistantPlanId = typeof assistantPlans[number]["id"];
const labels: Record<string, string> = { exposureEv: "曝光 EV", temperatureOffset: "色温偏移", contrast: "对比度", highlights: "高光", shadows: "阴影", saturation: "饱和度", denoise: "基础降噪", clarity: "清晰度" };
export function planRecipe(source: Recipe, id: AssistantPlanId) {
  const plan = assistantPlans.find(p => p.id === id); if (!plan) throw new Error("请选择已提供的本地规则方案。");
  const recipe = clone(source);
  if (!recipe.colorNodes.length) recipe.colorNodes.push({ id: "color-1", kind: "BASIC_COLOR", version: 1, enabled: true, params: zeroColor() });
  recipe.colorNodes[0]!.enabled = true;
  Object.assign(recipe.colorNodes[0]!.params, plan.color);
  Object.assign(recipe.detail, plan.detail);
  const steps = [...Object.entries(plan.color), ...Object.entries(plan.detail)].map(([key, value]) => ({ key, label: labels[key]!, value }));
  return { recipe, steps, name: plan.name };
}
