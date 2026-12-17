import type { Recipe } from "../api/types";
import { advancedColorError } from "./advanced-color";
import { clone, colorFields } from "./recipe";
export interface ColorPreset { version: 1; kind: "DIGITALTART_COLOR"; name: string; colorNodes: Recipe["colorNodes"]; advancedColor: Recipe["advancedColor"] | null }
const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==="object"&&!Array.isArray(v);
const exact=(v:unknown,keys:string[]):v is Record<string,unknown>=>object(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
export function parseColorPreset(text:string):ColorPreset {
  if(new TextEncoder().encode(text).length>1024*1024)throw new Error("调色预设不能超过1 MiB。");
  let p:unknown;try{p=JSON.parse(text);}catch{throw new Error("调色预设不是有效JSON。");}
  const fail=()=>{throw new Error("调色预设格式无效或包含不支持的参数。");};
  if(!exact(p,["version","kind","name","colorNodes","advancedColor"])||p.version!==1||p.kind!=="DIGITALTART_COLOR"||typeof p.name!=="string"||Array.from(p.name).length<1||Array.from(p.name).length>80||!Array.isArray(p.colorNodes)||p.colorNodes.length>1)return fail();
  for(const n of p.colorNodes) {
    if(!exact(n,["id","kind","version","enabled","params"])||typeof n.id!=="string"||!n.id.trim()||Array.from(n.id).length>100||n.kind!=="BASIC_COLOR"||n.version!==1||typeof n.enabled!=="boolean"||!exact(n.params,colorFields.map(f=>f.key)))return fail();
    const params=n.params;if(colorFields.some(f=>typeof params[f.key]!=="number"||!Number.isFinite(params[f.key])||(params[f.key] as number)<f.min||(params[f.key] as number)>f.max))return fail();
  }
  if(p.advancedColor!==null&&advancedColorError(p.advancedColor))return fail();
  return clone(p) as unknown as ColorPreset;
}
export function colorPreset(recipe:Recipe,name:string):ColorPreset {
  return parseColorPreset(JSON.stringify({version:1,kind:"DIGITALTART_COLOR",name,colorNodes:recipe.colorNodes,advancedColor:recipe.advancedColor??null}));
}
export function applyColorPreset(recipe:Recipe,preset:ColorPreset):void {
  const checked=parseColorPreset(JSON.stringify(preset));recipe.colorNodes=clone(checked.colorNodes);
  if(checked.advancedColor)recipe.advancedColor=clone(checked.advancedColor);else delete recipe.advancedColor;
}
