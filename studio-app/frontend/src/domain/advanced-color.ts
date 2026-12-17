import type { AdvancedColor, CubeLut, CurveChannel, HslBand, GradingZone } from "../api/types";
export const channels: { key: CurveChannel; label: string }[] = [{ key: "master", label: "RGB总曲线" }, { key: "red", label: "红色通道" }, { key: "green", label: "绿色通道" }, { key: "blue", label: "蓝色通道" }];
export const bands: { key: HslBand; label: string; color: string }[] = [
  {key:"red",label:"红",color:"#df5e5e"},{key:"orange",label:"橙",color:"#d99a54"},{key:"yellow",label:"黄",color:"#c8bc57"},{key:"green",label:"绿",color:"#64b574"},
  {key:"aqua",label:"青",color:"#56bfc0"},{key:"blue",label:"蓝",color:"#608acf"},{key:"purple",label:"紫",color:"#946acf"},{key:"magenta",label:"洋红",color:"#c9659b"}];
export const zones: { key: GradingZone; label: string }[] = [{ key: "shadows", label: "阴影" }, { key: "midtones", label: "中间调" }, { key: "highlights", label: "高光" }];
export function defaultAdvancedColor(): AdvancedColor {
  return { version: 1, enabled: true,
    curves: Object.fromEntries(channels.map(c => [c.key, [0,.25,.5,.75,1]])) as AdvancedColor["curves"],
    hsl: Object.fromEntries(bands.map(b => [b.key, {hue:0,saturation:0,lightness:0}])) as AdvancedColor["hsl"],
    grading: Object.fromEntries(zones.map(z => [z.key, {hue:0,saturation:0,luminance:0}])) as AdvancedColor["grading"],
    lut: null, vignette: 0, grain: 0, grainSeed: 0 };
}
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const exact = (v: unknown, keys: string[]): v is Record<string, unknown> => object(v) && Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v,k));
const number = (v: unknown, lo: number, hi: number): v is number => typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi;
const integer = (v: unknown, lo: number, hi: number) => number(v,lo,hi) && Number.isInteger(v);
export function advancedColorError(v: unknown): string {
  const error = "专业调色数据无效，含缺失、未知或越界参数。";
  if (!exact(v,Object.keys(defaultAdvancedColor())) || v.version !== 1 || typeof v.enabled !== "boolean") return error;
  if (!exact(v.curves,channels.map(c=>c.key)) || !Object.values(v.curves).every(c=>Array.isArray(c)&&c.length===5&&c.every(x=>number(x,0,1)))) return error;
  if (!exact(v.hsl,bands.map(b=>b.key)) || !Object.values(v.hsl).every(b=>exact(b,["hue","saturation","lightness"])&&Object.values(b).every(x=>number(x,-1,1)))) return error;
  if (!exact(v.grading,zones.map(z=>z.key)) || !Object.values(v.grading).every(g=>exact(g,["hue","saturation","luminance"])&&number(g.hue,0,360)&&number(g.saturation,0,1)&&number(g.luminance,-.25,.25))) return error;
  if (!number(v.vignette,-1,1)||!number(v.grain,0,1)||!integer(v.grainSeed,0,2147483647)) return error;
  if(v.lut!==null) {
    const l=v.lut;
    if(!exact(l,["size","title","amount","data"])||!integer(l.size,2,17)||typeof l.title!=="string"||Array.from(l.title).length<1||Array.from(l.title).length>80||!number(l.amount,0,1)||!Array.isArray(l.data)||l.data.length!==(l.size as number)**3||!l.data.every(row=>Array.isArray(row)&&row.length===3&&row.every(x=>number(x,0,1)))) return error;
  }
  return "";
}
/** Strict .cube subset: 3D, red-fastest, optional unit domain, no input/output shaper. */
export function parseCube(text: string, filename = "本地 LUT"): CubeLut {
  if (new TextEncoder().encode(text).length > 1024*1024) throw new Error("LUT文件不能超过1 MiB。");
  let size: number | undefined, title = Array.from(filename).slice(0,80).join("") || "本地 LUT";
  const seen = new Set<string>(), data: [number,number,number][] = [];
  const scalar = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
  for (const raw of text.replace(/^\uFEFF/,"").split(/\r?\n/)) {
    const line=raw.trim(); if(!line||line.startsWith("#")) continue;
    const titleMatch=/^TITLE\s+"([^"\r\n]{1,})"\s*(?:#.*)?$/.exec(line);
    if(titleMatch) { if(seen.has("TITLE")||data.length) throw new Error("LUT标题重复或顺序无效。"); seen.add("TITLE");title=titleMatch[1]!;continue; }
    const parts=line.split("#")[0]!.trim().split(/\s+/), key=parts[0]!;
    if(["LUT_3D_SIZE","DOMAIN_MIN","DOMAIN_MAX"].includes(key)) {
      if(seen.has(key)||data.length) throw new Error("LUT头部重复或出现在数据之后。"); seen.add(key);
      if(key==="LUT_3D_SIZE") { if(parts.length!==2||!/^\d+$/.test(parts[1]!)||!integer(Number(parts[1]),2,17))throw new Error("支持2–17阶3D LUT。");size=Number(parts[1]); }
      else { const target=key==="DOMAIN_MIN"?0:1;if(parts.length!==4||parts.slice(1).some(v=>!scalar.test(v)||Number(v)!==target))throw new Error("仅支持0–1输入域的LUT。"); }
      continue;
    }
    if(size===undefined||parts.length!==3||parts.some(v=>!scalar.test(v)||!number(Number(v),0,1)))throw new Error("LUT含未知关键字或无效RGB数据；仅支持标准3D .cube。");
    data.push(parts.map(Number) as [number,number,number]);if(data.length>size**3)throw new Error("LUT数据行过多。");
  }
  const lut={size:size??0,title,amount:1,data};const p=defaultAdvancedColor();p.lut=lut;
  if(advancedColorError(p))throw new Error("LUT数据数量、名称或格式无效。"); return lut;
}
