#!/usr/bin/env node
import fs from "node:fs";

async function main() {
  if (process.env.CHROMIUM_PATH && fs.existsSync(process.env.CHROMIUM_PATH)) {
    return;
  }
  const sysCandidates = [
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
  ];
  if (sysCandidates.some((p) => fs.existsSync(p))) {
    return;
  }
  if (fs.existsSync("/tmp/chromium") && fs.existsSync("/tmp/al2023/lib")) {
    return;
  }
  process.env.AWS_LAMBDA_JS_RUNTIME ||= "nodejs22.x";
  const mod = await import("@sparticuz/chromium");
  const sparticuz = mod.default ?? mod;
  const execPath = await sparticuz.executablePath();
  console.log(`[setup_chromium] Ready: ${execPath}`);
}

main().catch((err) => {
  console.warn("[setup_chromium] Fallback notice:", err?.message || err);
});
