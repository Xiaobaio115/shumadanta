import { defineConfig } from "@playwright/test";
import { fileURLToPath } from "node:url";
const root = fileURLToPath(new URL("../", import.meta.url));
// Dedicated R8 test server; never reuse or alter default application services.
export default defineConfig({
  testDir: fileURLToPath(new URL("./browser", import.meta.url)), testMatch: "face-detection.spec.ts",
  timeout: 30000, fullyParallel: false, workers: 1,
  outputDir: fileURLToPath(new URL("./.face-results", import.meta.url)), reporter: [["list"]],
  use: { baseURL: "http://127.0.0.1:15178", channel: "msedge", headless: true, viewport: { width: 1440, height: 900 }, trace: "retain-on-failure", screenshot: "only-on-failure" },
  webServer: { command: "npm run dev -- --port 15178", cwd: root, url: "http://127.0.0.1:15178", reuseExistingServer: false, timeout: 30000 },
});
