import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
import {readBeautyRaster} from "../src/services/beauty-raster";
let image: FakeImage;
class FakeImage {
  naturalWidth=4000; naturalHeight=2000; src="";
  onload:(()=>void)|null=null; onerror:(()=>void)|null=null;
  removeAttribute=vi.fn(); constructor(){image=this;}
}
let canvas: {width:number;height:number;getContext:ReturnType<typeof vi.fn>};
const pixels={width:1600,height:800,data:new Uint8ClampedArray(4)};
const context={drawImage:vi.fn(),getImageData:vi.fn(()=>pixels)};
beforeEach(()=>{
  vi.useFakeTimers();vi.stubGlobal("Image",FakeImage);
  canvas={width:0,height:0,getContext:vi.fn(()=>context)};
  vi.stubGlobal("document",{createElement:vi.fn(()=>canvas)});
});
afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();vi.clearAllMocks();});
describe("bounded original-preview sampling",()=>{
  it("reads sRGB pixels at a bounded size and cleans event handlers",async()=>{
    const controller=new AbortController(),p=readBeautyRaster("/api/v1/artifacts/original/content",controller.signal);
    image.onload!();expect(await p).toBe(pixels);expect([canvas.width,canvas.height]).toEqual([1600,800]);
    expect(canvas.getContext).toHaveBeenCalledWith("2d",{willReadFrequently:true,colorSpace:"srgb"});
    expect(image.removeAttribute).toHaveBeenCalledWith("src");expect(image.onload).toBeNull();expect(image.onerror).toBeNull();expect(vi.getTimerCount()).toBe(0);
  });
  it("resolves fallback and removes the image request when aborted",async()=>{
    const controller=new AbortController(),p=readBeautyRaster("/image",controller.signal);controller.abort();
    expect(await p).toBeNull();expect(context.drawImage).not.toHaveBeenCalled();expect(vi.getTimerCount()).toBe(0);expect(image.removeAttribute).toHaveBeenCalled();
  });
  it("bounds waiting on a stalled image to five seconds",async()=>{
    const p=readBeautyRaster("/image",new AbortController().signal);await vi.advanceTimersByTimeAsync(5000);
    expect(await p).toBeNull();expect(image.onload).toBeNull();expect(vi.getTimerCount()).toBe(0);
  });
  it("falls back on decode and canvas-read errors",async()=>{
    const first=readBeautyRaster("/image",new AbortController().signal);image.onerror!();expect(await first).toBeNull();
    const second=readBeautyRaster("/image",new AbortController().signal);context.getImageData.mockImplementationOnce(()=>{throw Error("tainted");});image.onload!();expect(await second).toBeNull();
  });
  it("does not request an image when the URL is missing or the operation already ended",async()=>{
    const controller=new AbortController();controller.abort();
    expect(await readBeautyRaster("/image",controller.signal)).toBeNull();expect(await readBeautyRaster("",new AbortController().signal)).toBeNull();expect(vi.getTimerCount()).toBe(0);
  });
  it("does not enlarge small previews",async()=>{
    const p=readBeautyRaster("/image",new AbortController().signal);image.naturalWidth=200;image.naturalHeight=300;image.onload!();await p;expect([canvas.width,canvas.height]).toEqual([200,300]);
  });
});
