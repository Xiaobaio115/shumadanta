import { defineConfig } from "@playwright/test";
import base from "./playwright.config";
import { createServer } from "node:net";
const testPort = process.env.R5_TEST_PORT ? Number(process.env.R5_TEST_PORT) : await new Promise<number>((resolve, reject) => {
  const server = createServer(); server.once("error", reject);
  server.listen(0, "127.0.0.1", () => { const address = server.address(); if (!address || typeof address === "string") return reject(new Error("Missing test port")); server.close(error => error ? reject(error) : resolve(address.port)); });
});
if (!Number.isInteger(testPort) || testPort < 1024 || testPort > 65535 || testPort === 8080) throw new Error("R5 requires a dedicated non-8080 test port");
// Workers reuse the same ephemeral port chosen by the runner.
process.env.R5_TEST_PORT = String(testPort);
export default defineConfig({
  ...base,
  use: { ...base.use, baseURL: `http://127.0.0.1:${testPort}` },
  outputDir: "verification/r5/browser-artifacts",
  reporter: [["list"], ["json", { outputFile: "verification/r5/browser-results.json" }]],
  webServer: { command: `npm run dev -- --port ${testPort} --strictPort`, url: `http://127.0.0.1:${testPort}`, reuseExistingServer: false, timeout: 30000 },
});
