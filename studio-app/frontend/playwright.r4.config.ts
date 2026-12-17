import { defineConfig } from "@playwright/test";
import base from "./playwright.config";
// Inherits the isolated fixture port and unchanged global worker settings.
export default defineConfig({
  ...base,
  outputDir: "verification/r4/browser-artifacts",
  reporter: [["list"], ["json", { outputFile: "verification/r4/browser-results.json" }]],
});
