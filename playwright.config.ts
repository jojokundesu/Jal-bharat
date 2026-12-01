import fs from "node:fs";
import { defineConfig } from "@playwright/test";

const useDevServer = process.env.PW_USE_DEV === "1";
const port = useDevServer ? 5173 : 4173;
const baseURL = process.env.PW_BASE_URL || `http://127.0.0.1:${port}`;

const localSparticuzBin = "/tmp/chromium";
const localSparticuzLib = "/tmp/al2023/lib";
const hasLocalSparticuz = fs.existsSync(localSparticuzBin);

const chromiumEnv: Record<string, string> = {};
for (const [k, v] of Object.entries(process.env)) {
  if (typeof v === "string") chromiumEnv[k] = v;
}
if (hasLocalSparticuz && fs.existsSync(localSparticuzLib)) {
  chromiumEnv.LD_LIBRARY_PATH = chromiumEnv.LD_LIBRARY_PATH
    ? `${localSparticuzLib}:${chromiumEnv.LD_LIBRARY_PATH}`
    : localSparticuzLib;
}

export default defineConfig({
  testDir: "./tests",
  testMatch: "**/*.spec.ts",
  timeout: 45_000,
  retries: 0,
  use: {
    baseURL,
    headless: true,
    viewport: { width: 360, height: 800 },
    deviceScaleFactor: 2,
    hasTouch: true,
    isMobile: true,
    launchOptions: {
      ...(hasLocalSparticuz ? { executablePath: localSparticuzBin, env: chromiumEnv } : {}),
      args: [
        "--no-sandbox",
        "--disable-setuid-sandbox",
        "--disable-dev-shm-usage",
        "--disable-gpu",
      ],
    },
  },
  webServer: process.env.PW_SKIP_WEBSERVER
    ? undefined
    : {
        command: useDevServer ? "npm run dev:live" : "npm run preview:live",
        url: baseURL,
        reuseExistingServer: true,
        timeout: 45_000,
      },
});
