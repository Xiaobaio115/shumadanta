import { defineConfig } from "@playwright/test";
import base from "./playwright.config";
// All HTTP is intercepted by test fixtures. This server never uses port 8080.
export default defineConfig({ ...base, outputDir: "verification/r3/browser-artifacts", reporter: [["list"], ["json", { outputFile: "verification/r3/browser-results.json" }]] });
