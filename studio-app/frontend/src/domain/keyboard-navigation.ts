// View navigation never edits a recipe. Active drawing tools keep their own keys.
export function plainNavigation(event: Pick<KeyboardEvent, "altKey" | "ctrlKey" | "metaKey" | "isComposing" | "defaultPrevented">): boolean {
  return !event.altKey && !event.ctrlKey && !event.metaKey && !event.isComposing && !event.defaultPrevented;
}
export function rangeKey(key: string, value: number, min: number, max: number, step: number, reversed = false): number | null {
  if (key === "Home") return min;
  if (key === "End") return max;
  const direction = ({ ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, PageDown: -10, PageUp: 10 } as Record<string, number>)[key];
  if (direction === undefined) return null;
  return Math.max(min, Math.min(max, value + direction * step * (reversed ? -1 : 1)));
}
