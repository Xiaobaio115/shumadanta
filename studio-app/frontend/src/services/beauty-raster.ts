import type { BeautyRaster } from "../domain/beauty-sampling";
/** Read only the already-generated, EXIF-normalized original preview. No new
 * processing job, original-file upload or canvas-framing transform is involved. */
export function readBeautyRaster(url: string, signal: AbortSignal): Promise<BeautyRaster | null> {
  if (!url || signal.aborted || typeof Image === "undefined") return Promise.resolve(null);
  return new Promise(resolve => {
    const image = new Image();
    let settled = false;
    const finish = (value: BeautyRaster | null) => {
      if (settled) return; settled = true;
      clearTimeout(timer); signal.removeEventListener("abort", abort);
      image.onload = null; image.onerror = null; image.removeAttribute("src");
      resolve(value);
    };
    const abort = () => finish(null);
    const timer = setTimeout(abort, 5000);
    signal.addEventListener("abort", abort, {once:true});
    image.onerror = abort;
    image.onload = () => {
      try {
        if (signal.aborted || !image.naturalWidth || !image.naturalHeight) return finish(null);
        const scale = Math.min(1, 1600 / Math.max(image.naturalWidth, image.naturalHeight));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(image.naturalWidth*scale));
        canvas.height = Math.max(1, Math.round(image.naturalHeight*scale));
        const context = canvas.getContext("2d", {willReadFrequently:true, colorSpace:"srgb"});
        if (!context) return finish(null);
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        finish(context.getImageData(0,0,canvas.width,canvas.height));
      } catch { finish(null); }
    };
    image.src = url;
  });
}
