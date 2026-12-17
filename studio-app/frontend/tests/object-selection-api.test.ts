import { afterEach, expect, it, vi } from "vitest";
import { objectSelectionApi } from "../src/api/object-selection";
afterEach(() => vi.unstubAllGlobals());
it("posts a versioned rough polygon with nonce and encoded photo ID", async () => {
  const fetch = vi.fn().mockImplementation(async (url: string) => new Response(JSON.stringify({
    data: url.endsWith("bootstrap") ? { nonce: "object-nonce" } : { jobId: "object-1" },
  }), { status: url.endsWith("bootstrap") ? 200 : 202 }));
  vi.stubGlobal("fetch", fetch);
  const points: [number, number][] = [[.1, .1], [.9, .1], [.5, .9]];
  expect(await objectSelectionApi.create("photo/1", points)).toEqual({ jobId: "object-1" });
  const [url, options] = fetch.mock.calls.find(c => c[0].includes("object-selections"))!;
  expect(url).toBe("/api/v1/photos/photo%2F1/object-selections");
  expect(options.method).toBe("POST");
  expect(JSON.parse(options.body)).toEqual({ analysisVersion: "grabcut-object-v2", points });
  expect(options.headers.get("X-Studio-Nonce")).toBe("object-nonce");
});
it("passes cancellation signals to the encoded polling endpoint", async () => {
  const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ data: { state: "QUEUED" } })));
  vi.stubGlobal("fetch", fetch); const controller = new AbortController();
  await objectSelectionApi.get("p/1", "j/1", controller.signal);
  expect(fetch.mock.calls[0]![0]).toBe("/api/v1/photos/p%2F1/object-selections/j%2F1");
  expect(fetch.mock.calls[0]![1].signal).toBe(controller.signal);
});

it("sends explicit markers only with v3, preserving normalized radius and request signal",async()=>{
  const fetch=vi.fn().mockImplementation(async(url:string)=>new Response(JSON.stringify({data:url.endsWith("bootstrap")?{nonce:"hint-nonce"}:{jobId:"hint-1"}})));
  vi.stubGlobal("fetch",fetch); const signal=new AbortController().signal;
  const points:[number,number][]=[[.1,.1],[.9,.1],[.5,.9]];
  const hints=[{kind:"foreground" as const,x:.5,y:.4,radius:.008},{kind:"background" as const,x:.6,y:.5,radius:.01}];
  await objectSelectionApi.createHinted("photo/1",points,hints,signal);
  const [url,options]=fetch.mock.calls.find(c=>c[0].includes("object-selections"))!;
  expect(url).toBe("/api/v1/photos/photo%2F1/object-selections");
  expect(JSON.parse(options.body)).toEqual({analysisVersion:"grabcut-object-v3",points,hints});
  expect(options.signal).toBe(signal);
});
