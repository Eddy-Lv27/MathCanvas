import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests",
  workers: 1,
  use: {
    channel: "msedge",
    baseURL: "http://127.0.0.1:4173",
    viewport: { width: 1320, height: 840 },
    trace: "retain-on-failure",
  },
  webServer: { command: "npm run preview", url: "http://127.0.0.1:4173", reuseExistingServer: false },
});
