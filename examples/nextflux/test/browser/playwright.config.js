import { defineConfig } from "@playwright/test";

// tbx.py exports this receipt only after validating the package in this job.
// A standalone run (including CI outside that job) always builds from source.
const preparePreview = process.env.GITHUB_ACTIONS === "true" && process.env.NEXTFLUX_TBX_PREVIEW
  ? "python3 ../../../../scripts/ci/tbx.py verify-nextflux-preview"
  : "npm --prefix ../.. run build";

export default defineConfig({
  testDir: ".",
  testMatch: ["new-ui-smoke.spec.js", "new-ui-sync.spec.js", "new-ui-hig.spec.js", "new-ui-icons.spec.js", "new-ui-gestures.spec.js", "reading.spec.js", "controls.spec.js", "sidebar-notifications.spec.js", "title-filter.spec.js", "article-navigation.spec.js", "media-compat.spec.js", "startup.spec.js", "packaged-startup.spec.js", "touch-press.spec.js", "gallery-swipe.spec.js", "board.spec.js", "interval-board.spec.js", "today.spec.js", "backlog.spec.js", "visual.spec.js"],
  fullyParallel: true,
  // Each test creates an isolated browser context/page. Use all 4 CI vCPUs and fail fast on systemic breaks.
  workers: process.env.CI ? 4 : 1,
  maxFailures: process.env.CI ? 5 : 0,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  timeout: 30_000,
  expect: { timeout: 10_000 },
  // On CI, failures also become annotations on the check run: the job log and
  // the results artifact are not always reachable for whoever reads the PR.
  reporter: [["list"], ...(process.env.CI ? [["github"]] : []), ["json", { outputFile: "test-results/reading-results.json" }]],
  outputDir: "test-results/artifacts",
  use: {
    baseURL: "http://127.0.0.1:4175",
    browserName: "chromium",
    ...(process.env.NEXTFLUX_CHROMIUM ? { launchOptions: { executablePath: process.env.NEXTFLUX_CHROMIUM } } : {}),
    viewport: { width: 400, height: 900 },
    hasTouch: true,
    deviceScaleFactor: 1,
    serviceWorkers: "block",
    screenshot: "off",
    video: "off",
    trace: "off",
  },
  webServer: [
    {
      command: "npm run serve",
      url: "http://127.0.0.1:4175",
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      // Serve the production entry separately: the fixture server substitutes stores.
      command: "../../node_modules/.bin/vite ../.. --config ../../vite.config.js --host 127.0.0.1 --port 4176 --strictPort",
      url: "http://127.0.0.1:4176",
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: `${preparePreview} && ../../node_modules/.bin/vite preview ../.. --config ../../vite.config.js --host 127.0.0.1 --port 4177 --strictPort`,
      url: "http://127.0.0.1:4177",
      reuseExistingServer: false,
      timeout: 180_000,
    },
  ],
});
