import { parseColorPreset, type ColorPreset } from "./color-preset";
export interface FrozenColorPreset {
  version: 1; preset: ColorPreset; contentSha256: string; fileSha256: string | null;
  lutSha256: string | null; origin: "CURRENT" | "FILE"; fileName: string | null;
}
async function sha(text: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
}
export async function freezeColorPreset(text: string, origin: "CURRENT" | "FILE", fileName?: string): Promise<FrozenColorPreset> {
  const preset = parseColorPreset(text);
  return { version: 1, preset, origin, fileName: origin === "FILE" ? (fileName || "调色预设.json").slice(0, 180) : null,
    contentSha256: await sha(JSON.stringify(preset)), fileSha256: origin === "FILE" ? await sha(text) : null,
    lutSha256: preset.advancedColor?.lut ? await sha(JSON.stringify(preset.advancedColor.lut)) : null };
}
/** Only self-contained numeric presets are supported; file paths and remote resource references are rejected by the parser. */
export async function verifyFrozenColorPreset(value: FrozenColorPreset): Promise<ColorPreset> {
  if (!value || value.version !== 1 || !["CURRENT", "FILE"].includes(value.origin)) throw new Error("批次预设版本无效，请重新载入预设。");
  const preset = parseColorPreset(JSON.stringify(value.preset));
  const digest = await sha(JSON.stringify(preset));
  const lutDigest = preset.advancedColor?.lut ? await sha(JSON.stringify(preset.advancedColor.lut)) : null;
  if (digest !== value.contentSha256 || lutDigest !== value.lutSha256 ||
      (value.origin === "FILE" && (typeof value.fileName !== "string" || !/^[a-f0-9]{64}$/.test(value.fileSha256 || ""))) ||
      (value.origin === "CURRENT" && (value.fileSha256 !== null || value.fileName !== null)))
    throw new Error("批次预设或 LUT 内容校验失败，未继续应用，请重新载入预设。");
  return preset;
}
