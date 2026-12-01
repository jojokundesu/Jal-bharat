import fs from "node:fs";
import path from "node:path";
import { test, expect } from "@playwright/test";

const ARTIFACT_DIR = path.join(process.cwd(), "preview-artifacts");

function writeGalleryHtml(): void {
  const cards = [
    {
      file: "01_initial_boot_map.png",
      title: "01 · Initial Boot (All-India Overview)",
      desc: "Progressive river hierarchy (~200 major trunks), crisp HUD, +/− zoom rail, zero blue ink spill.",
    },
    {
      file: "02_search_results_ganga.png",
      title: "02 · Smart Search (“Ganga”)",
      desc: "Single custom clear button, Tier-1 & Vedic matches, crisp badges, zero clipped controls.",
    },
    {
      file: "03_ganga_dossier_half.png",
      title: "03 · Ganga Selected + Half Sheet",
      desc: "Radiant cyan Ganga mainstem halo, clean direct tributaries, cascade breadcrumb & stat strip.",
    },
    {
      file: "04_ganga_dossier_full_scrolled.png",
      title: "04 · Full Dossier + Sparkline & Gloss Links",
      desc: "Expanded sheet with Follow-the-Drop elevation profile, scrubber, and tappable glossary/spotlight spans.",
    },
    {
      file: "05_glossary_spotlight_popup.png",
      title: "05 · Inline Spotlight / Glossary Card",
      desc: "Bottom-docked explanation card over dossier; dismisses cleanly on Android Back.",
    },
    {
      file: "06_river_comparator.png",
      title: "06 · Side-by-Side River Comparator",
      desc: "Consistent CWC course lengths, mapped NWIC channel lengths, and deduplicated transboundary regions.",
    },
    {
      file: "07_quiz_arena_active.png",
      title: "07 · Map Pinpoint Quiz Arena",
      desc: "Labels hidden on map, crisp SVG target badge, Hint / Reveal / Next controls.",
    },
    {
      file: "08_dark_theme_map.png",
      title: "08 · Neon Hydro-Dark Theme",
      desc: "High-contrast dark ocean & basin terrain with luminous cyan/emerald hydrology.",
    },
  ];

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Jal-Bharat Mobile Visual Verification (360×800 Realme 9i)</title>
  <style>
    body { margin: 0; padding: 24px; background: #0b1320; color: #e6f0ff; font-family: system-ui, -apple-system, sans-serif; }
    h1 { margin: 0 0 6px; font-size: 22px; }
    p.sub { margin: 0 0 24px; color: #93a8c4; font-size: 14px; }
    .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(290px, 1fr)); gap: 20px; }
    .card { background: #131f33; border: 1px solid rgba(148,163,184,0.2); border-radius: 14px; padding: 12px; }
    .card h2 { margin: 0 0 4px; font-size: 14px; color: #38bdf8; }
    .card p { margin: 0 0 10px; font-size: 12px; color: #9fb3ce; line-height: 1.4; }
    .card img { width: 100%; height: auto; border-radius: 10px; border: 1px solid rgba(255,255,255,0.1); display: block; }
  </style>
</head>
<body>
  <h1>Jal-Bharat — Mobile Visual Verification Gallery</h1>
  <p class="sub">Captured in real Headless Chromium at 360×800 CSS px (@2x DPR, mobile touch enabled — Realme 9i profile).</p>
  <div class="grid">
    ${cards
      .map(
        (c) => `<article class="card">
      <h2>${c.title}</h2>
      <p>${c.desc}</p>
      <img src="./${c.file}" alt="${c.title}" loading="lazy" />
    </article>`
      )
      .join("\n    ")}
  </div>
</body>
</html>`;

  fs.writeFileSync(path.join(ARTIFACT_DIR, "index.html"), html, "utf8");
}

test.describe("Jal-Bharat Full Behavioral & Visual Mobile Suite (360x800 Touch)", () => {
  test("verifies Capacitor native mode safety, touch gestures, bottom-sheet buttons, all tools, and generates 8 mobile screenshots", async ({
    page,
  }) => {
    fs.mkdirSync(ARTIFACT_DIR, { recursive: true });

    const consoleErrors: string[] = [];
    const failedResponses: Array<{ url: string; status: number }> = [];

    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => consoleErrors.push(String(err)));
    page.on("response", (res) => {
      if (res.status() >= 400) {
        failedResponses.push({ url: res.url(), status: res.status() });
      }
    });

    // Simulate Capacitor Android WebView native bridge so SW skip/unregister logic is exercised
    await page.addInitScript(() => {
      (window as unknown as Record<string, unknown>).Capacitor = {
        isNativePlatform: () => true,
        getPlatform: () => "android",
      };
    });

    await page.goto("./", { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => Boolean(window.__jalBharat), null, { timeout: 25_000 });

    // 1. Boot Overlay hidden, zero SW controller, non-blank multi-color canvases, [hidden] respected
    const bootAudit = await page.evaluate(async () => {
      const bootHidden = document.getElementById("bootOverlay")?.hidden === true;
      const regs = "serviceWorker" in navigator ? await navigator.serviceWorker.getRegistrations() : [];
      const hiddenBroken = Array.from(document.querySelectorAll("[hidden]"))
        .filter((el) => getComputedStyle(el).display !== "none")
        .map((el) => el.id || el.className || el.tagName);

      const closedSheet = document.getElementById("bottomSheet")!;
      const closedSheetPointerEvents = getComputedStyle(closedSheet).pointerEvents;
      const centerHit = document.elementFromPoint(180, 400)?.id;

      // Sample pixel diversity on baseCanvas (must contain ocean + land colors, not solid fill)
      const baseC = document.getElementById("baseCanvas") as HTMLCanvasElement;
      const baseCtx = baseC.getContext("2d")!;
      const baseImg = baseCtx.getImageData(0, 0, baseC.width, baseC.height).data;
      const colorBuckets = new Set<string>();
      for (let i = 0; i < baseImg.length; i += 400) {
        colorBuckets.add(`${baseImg[i] >> 4}_${baseImg[i + 1] >> 4}_${baseImg[i + 2] >> 4}`);
      }

      // Check zero astral-plane missing-glyph emojis in rendered HUD
      const hudHasBrokenEmoji = /[\u{1F000}-\u{1FAFF}]/u.test(document.body.innerText);

      return {
        bootHidden,
        swCount: regs.length,
        hiddenBroken,
        closedSheetPointerEvents,
        centerHit,
        colorBucketCount: colorBuckets.size,
        hudHasBrokenEmoji,
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      };
    });

    expect(bootAudit.bootHidden).toBe(true);
    expect(bootAudit.swCount).toBe(0);
    expect(bootAudit.hiddenBroken).toEqual([]);
    expect(bootAudit.closedSheetPointerEvents).toBe("none");
    expect(bootAudit.centerHit).toBe("dynCanvas");
    expect(bootAudit.colorBucketCount).toBeGreaterThanOrEqual(4);
    expect(bootAudit.hudHasBrokenEmoji).toBe(false);
    expect(bootAudit.scrollWidth).toBeLessThanOrEqual(bootAudit.clientWidth);

    // Screenshot 01: Initial Boot Map
    await page.screenshot({ path: path.join(ARTIFACT_DIR, "01_initial_boot_map.png") });

    // 2. Test + / − Zoom Buttons & Reset View via real touchscreen taps
    const scaleInitial = await page.evaluate(() => window.__jalBharat!.map.getCamera().scale);
    await page.locator("#zoomInBtn").tap();
    await page.waitForTimeout(260);
    const scaleZoomedIn = await page.evaluate(() => window.__jalBharat!.map.getCamera().scale);
    expect(scaleZoomedIn).toBeGreaterThan(scaleInitial * 1.3);

    await page.locator("#zoomOutBtn").tap();
    await page.waitForTimeout(260);
    const scaleZoomedOut = await page.evaluate(() => window.__jalBharat!.map.getCamera().scale);
    expect(scaleZoomedOut).toBeLessThan(scaleZoomedIn);

    await page.locator("#resetViewBtn").tap();
    await page.waitForTimeout(360);

    // 3. Direct Map Tap on Ganga at overview selects Ganga cleanly without nagging disambigPopup!
    const gangaScreen = await page.evaluate(() => {
      const jb = window.__jalBharat!;
      const g = jb.data.hydroIndex.rivers["ganga_river__ganga"];
      const cam = jb.map.getCamera();
      const sz = jb.map.getSize();
      const my = (lat: number) => (180 / Math.PI) * Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
      return {
        sx: sz.width * 0.5 + (g.labelPoint[0] - cam.centerLon) * cam.scale,
        sy: sz.height * 0.5 - (my(g.labelPoint[1]) - my(cam.centerLat)) * cam.scale,
      };
    });
    await page.touchscreen.tap(gangaScreen.sx, gangaScreen.sy);
    await page.waitForTimeout(420);
    await expect(page.locator("#disambigPopup")).toBeHidden();
    await expect(page.locator("#bottomSheet")).toHaveAttribute("data-detent", "peek");
    await expect(page.locator("#sheetHeader")).toContainText("Ganga");

    // Real touchscreen tap on Close (×) button must close sheet (NOT cycle to half!)
    await page.locator("#sheetCloseBtn").tap();
    await expect(page.locator("#bottomSheet")).toHaveAttribute("data-detent", "closed");
    await page.locator("#resetViewBtn").tap();
    await page.waitForTimeout(360);

    // 4. Search "Ganga" -> Screenshot 02 -> Tap first result -> Screenshot 03
    await page.locator("#searchInput").tap();
    await page.locator("#searchInput").fill("Ganga");
    await expect(page.locator("#searchDropdown")).toBeVisible();
    await expect(page.locator("#clearSearchBtn")).toBeVisible();
    await page.screenshot({ path: path.join(ARTIFACT_DIR, "02_search_results_ganga.png") });

    await page.locator("#searchDropdown .sr-item").first().tap();
    await page.waitForTimeout(450);
    await expect(page.locator("#bottomSheet")).toHaveAttribute("data-detent", "half");
    await expect(page.locator("#disambigPopup")).toBeHidden();
    await page.screenshot({ path: path.join(ARTIFACT_DIR, "03_ganga_dossier_half.png") });

    // 5. Real touchscreen tap on Cycle button ("Full ↑") -> Full detent + scroll -> Screenshot 04
    await page.locator("#sheetCycleBtn").tap();
    await expect(page.locator("#bottomSheet")).toHaveAttribute("data-detent", "full");
    await page.evaluate(() => {
      const sc = document.getElementById("sheetScroll");
      if (sc) sc.scrollTop = 210;
    });
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(ARTIFACT_DIR, "04_ganga_dossier_full_scrolled.png") });

    // 6. Tap inline Spotlight / Glossary span -> Screenshot 05 -> Dismiss via Android Back
    const firstEntity = page.locator("#sheetBody .entity-gloss").first();
    await firstEntity.scrollIntoViewIfNeeded();
    await firstEntity.tap();
    await expect(page.locator("#glossPopup")).toBeVisible();
    await page.screenshot({ path: path.join(ARTIFACT_DIR, "05_glossary_spotlight_popup.png") });

    await page.goBack();
    await expect(page.locator("#glossPopup")).toBeHidden();
    await expect(page.locator("#bottomSheet")).toHaveAttribute("data-detent", "full");

    // Next Android Back collapses Full sheet to Peek
    await page.goBack();
    await expect(page.locator("#bottomSheet")).toHaveAttribute("data-detent", "peek");

    // 7. River Comparator -> Screenshot 06
    await page.locator("#compareBtn").tap();
    await expect(page.locator("#comparatorModal")).toBeVisible();
    await expect(page.locator("#comparatorModal")).toContainText("2,525 km");
    await page.screenshot({ path: path.join(ARTIFACT_DIR, "06_river_comparator.png") });
    await page.locator("[data-cmp-close]").tap();
    await expect(page.locator("#comparatorModal")).toBeHidden();

    // Close sheet cleanly before Quiz & Dark Mode screenshots
    await page.locator("#sheetCloseBtn").tap();
    await expect(page.locator("#bottomSheet")).toHaveAttribute("data-detent", "closed");
    await page.locator("#clearSearchBtn").tap();
    await page.locator("#resetViewBtn").tap();
    await page.waitForTimeout(380);

    // 8. Map Pinpoint Quiz Arena -> Screenshot 07
    await page.locator("#quizArenaBtn").tap();
    await expect(page.locator("#quizArenaBar")).toBeVisible();
    await page.locator("[data-qz-hint]").tap();
    await expect(page.locator("#quizArenaBar .qz-hint")).toBeVisible();
    await page.screenshot({ path: path.join(ARTIFACT_DIR, "07_quiz_arena_active.png") });
    await page.locator("[data-qz-exit]").tap();
    await expect(page.locator("#quizArenaBar")).toBeHidden();

    // 9. Neon Hydro-Dark Theme + Basins Overlay -> Screenshot 08
    await page.locator("#themeToggleBtn").tap();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "neon");
    await page.locator('[data-toggle="basins"]').tap();
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(ARTIFACT_DIR, "08_dark_theme_map.png") });

    // Generate HTML visual inspection gallery
    writeGalleryHtml();

    expect(consoleErrors).toEqual([]);
    expect(failedResponses).toEqual([]);
  });
});
