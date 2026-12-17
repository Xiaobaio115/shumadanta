import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { build } from "esbuild";
import { parse, compileScript } from "@vue/compiler-sfc";
import { chromium, type Browser } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fixture from "./fixtures/alpha-fine-worker.json";

// Real SFC + real Canvas2D. The memory renderer in r42 stubs all canvas transforms,
// so it cannot catch browser edge coverage disagreeing with Worker pixel centres.
let browser: Browser, bundle: string;
const frontend = fileURLToPath(new URL("..", import.meta.url));
beforeAll(async () => {
  const script = compileScript(parse(readFileSync(resolve(frontend, "src/components/AlphaMaskOverlay.vue"), "utf8")).descriptor,
    { id: "alpha-fine-contract", inlineTemplate: true });
  const result = await build({
    stdin: { contents: `
      import { createApp, h, reactive, nextTick } from 'vue';
      import Overlay from 'overlay-under-test';
      import { defaultRecipe } from './src/domain/recipe';
      globalThis.mountOverlay = (input) => {
        const image = (alpha, rgb) => {
          const canvas = document.createElement('canvas'); canvas.width = 20; canvas.height = 12;
          const ctx = canvas.getContext('2d'), data = ctx.createImageData(20, 12);
          for(let i=0;i<240;i++) data.data.set([...rgb,alpha[i]],4*i);
          ctx.putImageData(data,0,0); return canvas.toDataURL();
        };
        globalThis.guideUrl = image(input.seed,[0,0,0]);
        const props = reactive({ mask: input.mask, baseMask: input.mask, photoId:'photo', version:1,
          basisId:'basis', recipe:defaultRecipe(), sourceUrl:image(Array(240).fill(255),[40,100,180]),
          showOverlay:true, aspect:20/12, inspection:input.view, sourceWidth:20, sourceHeight:12, fine:false });
        createApp({render:()=>h(Overlay,props)}).mount('#app');
        globalThis.changeOverlay = async patch => {Object.assign(props,patch);await nextTick();};
      };`, resolveDir: frontend, loader: "ts" },
    bundle: true, write: false, format: "iife", platform: "browser",
    define: { "process.env.NODE_ENV": '"test"' },
    plugins: [{ name: "real-overlay", setup(build) {
      build.onResolve({ filter: /^overlay-under-test$/ }, () => ({ path: "overlay", namespace: "overlay" }));
      build.onLoad({ filter: /.*/, namespace: "overlay" }, () => ({ contents: script.content, loader: "ts", resolveDir: resolve(frontend, "src/components") }));
      build.onResolve({ filter: /api\/client$/ }, () => ({ path: "api", namespace: "stub-api" }));
      build.onLoad({ filter: /.*/, namespace: "stub-api" }, () => ({ contents: `
        let draftHash;
        export const artifactUrl=()=>globalThis.guideUrl;
        export const api={
          draft:async (_p,_v,_b,_r,hash)=>{draftHash=hash;return {revisionId:'basis',draftHash:hash,previewQuality:'EXACT',jobId:'job',renderKey:'render'};},
          job:async ()=>({photoId:'photo',revisionId:'basis',state:'SUCCEEDED',request:{renderKey:'render',draftHash},artifacts:[{role:'PREVIEW',mime:'image/png',id:'guide'}]})
        };`, loader: "js" }));
    } }],
  });
  bundle = result.outputFiles[0]!.text;
  // Reuse installed Chrome when Playwright's private headless binary is absent.
  // Every launch is headless; this test never starts a visible desktop/browser.
  browser = await chromium.launch({ headless: true, ...(existsSync(chromium.executablePath()) ? {} : { channel: "chrome" }) });
}, 30000);
afterAll(async () => { await browser?.close(); });

const views = ["matte", "overlay", "on-white", "on-gray", "on-black"] as const;
function expectedPixel(weight: number, inverted: boolean, view: typeof views[number]) {
  const a = inverted ? 1-weight : weight;
  if(view === "matte") {const v=Math.round(a*255);return [v,v,v,255];}
  if(view === "overlay") return [255,167,79,Math.round(a*112)];
  const bg=view === "on-white" ? 255 : view === "on-gray" ? 128 : 0;
  const linear=(v:number)=>v/255<=.04045 ? v/255/12.92 : ((v/255+.055)/1.055)**2.4;
  return [...[40,100,180].map(v=>{const c=linear(v)*a+linear(bg)*(1-a);return Math.round(255*(c<=.0031308?c*12.92:1.055*c**(1/2.4)-.055));}),255];
}

describe("fine alpha viewport follows Worker sampling instead of Canvas edge coverage", () => {
  it.each(views)("keeps rotated edges consistent in %s, full/cropped viewport and inversion", async view => {
    const page = await browser.newPage({ viewport: { width: 100, height: 100 } });
    try {
      // Give recipeHash a secure origin without starting any HTTP server.
      await page.route("http://localhost/**", route => route.fulfill({ contentType: "text/html", body: `
        <style>body{margin:0}.canvas-stage{position:relative;width:20px;height:12px;overflow:hidden}
        #app{position:relative;width:20px;height:12px}.brush-overlay{position:absolute;width:20px;height:12px}</style>
        <div class="canvas-stage"><div id="app"></div></div>` }));
      await page.goto("http://localhost/alpha-contract");
      await page.addScriptTag({ content: bundle });
      const sample = fixture.cases[0]!;
      await page.evaluate(({sample,view}) => (globalThis as any).mountOverlay({...sample,view}), {sample,view});
      const read = (selector: string) => page.locator(selector).evaluate((node) => {
        const canvas=node as HTMLCanvasElement;
        return { pixels:Array.from(canvas.getContext("2d")!.getImageData(0,0,canvas.width,canvas.height).data),
          rect:canvas.dataset.sourceRect, exact:canvas.dataset.pixelExact };
      });
      const base='[data-testid="alpha-overlay"]', fine='[data-testid="alpha-fine-overlay"]';
      await page.waitForFunction(() => document.querySelector('[data-testid="alpha-overlay"]')?.getAttribute('data-ready') === 'true');
      // Two animation frames let the component finish its scheduled paint.
      const settle = () => page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
      await settle();
      const normal = await read(base);
      if(view === "matte") expect(normal.pixels[(1*20+6)*4]).toBe(0);
      await page.evaluate(() => (globalThis as any).changeOverlay({fine:true}));
      await settle();
      const detailed = await read(fine);
      expect(detailed.exact).toBe("true");
      // Canvas readback unpremultiplies overlay RGB; compare alpha for that view.
      const channels=(pixels:number[])=>view === "overlay" ? pixels.filter((_,i)=>i%4===3) : pixels;
      const expected=sample.weights.flatMap(w=>expectedPixel(w,false,view));
      expect(channels(normal.pixels)).toEqual(channels(expected));
      expect(channels(detailed.pixels)).toEqual(channels(expected));
      await page.evaluate(async () => {
        const stage=document.querySelector('.canvas-stage') as HTMLElement;
        stage.style.width='9px';stage.style.height='7px';
        const app=document.querySelector('#app') as HTMLElement;app.style.left='-4px';app.style.top='-1px';
        await (globalThis as any).changeOverlay({viewKey:'panned'});
      });
      await settle();
      const cropped=await read(fine);
      expect(cropped.rect).toBe('[4,1,9,7]');
      const crop=(pixels:number[])=>Array.from({length:7},(_,y)=>pixels.slice(((y+1)*20+4)*4,((y+1)*20+13)*4)).flat();
      expect(channels(cropped.pixels)).toEqual(channels(crop(expected)));
      await page.evaluate(mask=>(globalThis as any).changeOverlay({mask:{...mask,inverted:true}}),sample.mask);
      await settle();
      expect(channels((await read(fine)).pixels)).toEqual(channels(crop(sample.weights.flatMap(w=>expectedPixel(w,true,view)))));
      // Reuse the same neutral guide when an existing transform changes.
      const turned=fixture.cases[1]!;
      await page.evaluate(mask=>(globalThis as any).changeOverlay({mask}),turned.mask);
      await settle();
      expect(channels((await read(fine)).pixels)).toEqual(channels(crop(turned.weights.flatMap(w=>expectedPixel(w,false,view)))));
    } finally { await page.close(); }
  }, 15000);
});
