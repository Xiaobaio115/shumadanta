import { defineConfig } from "@playwright/test";
import { mkdirSync, mkdtempSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const frontend = dirname(fileURLToPath(import.meta.url));
const runs = resolve(frontend, "../.run");
mkdirSync(runs, { recursive: true });
// The runner and its worker share one unique evidence directory. A caller can
// create it first to also redirect TEMP/TMP and PWTEST_CACHE_DIR before startup.
const runDir = process.env.R38_UI_RUN_DIR
  ? resolve(process.env.R38_UI_RUN_DIR)
  : mkdtempSync(join(runs, `r38-ui-${Date.now()}-`));
if (dirname(runDir).toLowerCase() !== runs.toLowerCase() || !/^r38-ui-[\w-]+$/.test(basename(runDir)))
  throw new Error("R38_UI_RUN_DIR must be a unique studio-app/.run/r38-ui-* directory");
mkdirSync(runDir, { recursive: true });
process.env.R38_UI_RUN_DIR = runDir;
const temp = join(runDir, "tmp");
mkdirSync(temp, { recursive: true });
process.env.TEMP = temp;
process.env.TMP = temp;
process.env.TMPDIR = temp;
process.env.PWTEST_CACHE_DIR = join(runDir, "playwright-cache");
if (process.argv.some(arg => /^--(headed|debug|ui)(=|$)/.test(arg)) || (process.env.PWDEBUG && process.env.PWDEBUG !== "0"))
  throw new Error("R38 is headless only; headed, debug and UI modes are forbidden");

// configFile:false prevents inheriting the product's proxy to the real :8080
// service. This server cannot forward API requests, even if a fixture is missed.
const serverSource = `
  (async () => {
  const { createServer } = await import('vite');
  const { default: vue } = await import('@vitejs/plugin-vue');
  const server = await createServer({
    configFile: false, root: process.cwd(), base: './',
    cacheDir: process.env.R38_UI_RUN_DIR + '/vite-cache',
    plugins: [vue(), { name: 'r38-http-fixtures-only', configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url?.startsWith('/api/')) {
          res.statusCode = 503;
          res.end('R38 requires an HTTP fixture; real services are disabled');
        } else next();
      });
    } }],
    server: { host: '127.0.0.1', port: 15173, strictPort: true, open: false, proxy: {} }
  });
  await server.listen();
  })().catch(error => { console.error(error); process.exitCode = 1; });
`;
const encoded = Buffer.from(serverSource).toString("base64");
export default defineConfig({
  testDir: "./tests/browser",
  testMatch: "r38-portrait-handoff.spec.ts",
  timeout: 45_000,
  expect: { timeout: 8_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: true,
  outputDir: join(runDir, "test-results"),
  metadata: { evidenceScope: "HTTP fixtures and UI state only; no backend pixel/export certification", runDir },
  use: {
    baseURL: "http://127.0.0.1:15173",
    browserName: "chromium",
    channel: "msedge",
    headless: true,
    launchOptions: { headless: true, channel: "msedge" },
    viewport: { width: 1440, height: 1000 },
    serviceWorkers: "block",
    screenshot: "off",
    trace: "off",
    video: "off",
  },
  reporter: [["list"], ["json", { outputFile: join(runDir, "results.json") }]],
  webServer: {
    command: `node --input-type=module -e "eval(Buffer.from('${encoded}', 'base64').toString())"`,
    cwd: frontend,
    url: "http://127.0.0.1:15173",
    reuseExistingServer: false,
    timeout: 30_000,
    stdout: "pipe",
    stderr: "pipe",
  },
});

