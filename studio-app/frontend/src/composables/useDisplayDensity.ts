import { onScopeDispose, readonly, ref } from "vue";

// A window can change display density without changing its CSS layout size.
export function useDisplayDensity() {
  const read = () => Number.isFinite(window.devicePixelRatio) && window.devicePixelRatio > 0
    ? window.devicePixelRatio : 1;
  const density = ref(read());
  let query: MediaQueryList | undefined;
  let disposed = false;
  function unbind() { query?.removeEventListener("change", update); query = undefined; }
  function bind() {
    unbind();
    query = window.matchMedia(`(resolution: ${density.value}dppx)`);
    query.addEventListener("change", update);
  }
  function update() {
    if (disposed) return;
    const next = read();
    if (next === density.value) return;
    density.value = next;
    // The old resolution query can fire only once; follow the new resolution too.
    bind();
  }
  bind();
  window.addEventListener("resize", update);
  window.addEventListener("focus", update);
  onScopeDispose(() => {
    disposed = true; unbind();
    window.removeEventListener("resize", update);
    window.removeEventListener("focus", update);
  });
  return readonly(density);
}
