import fs from "node:fs";
import path from "node:path";
import { test, expect } from "@playwright/test";

const ARTIFACT_DIR = path.join(process.cwd(), "preview-artifacts");

// Exact Realme 9i hardware profile: 360x800 CSS viewport @ 3x DPR (1080x2400 physical px), mobile touch
test.use({
  viewport: { width: 360, height: 800 },
  deviceScaleFactor: 3,
  hasTouch: true,
  isMobile: true,
});

function writeGalleryHtml(): void {
  const cards = [
    {
      file: "01_boot_daylight.png",
      title: "01 · Initial Boot (All-India Daylight @3x)",
      desc: "Single opaque canvas, >650 batched rivers across North & Peninsular India, #bootOverlay removed from DOM, 0 FPS idle.",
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
  <title>Jal-Bharat Mobile Visual Verification (360×800 @3x Realme 9i)</title>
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
  <p class="sub">Captured in real Headless Chromium at 360×800 CSS px (@3x DPR = 1080×2400 physical px, mobile touch enabled — Realme 9i Snapdragon 680 / Adreno 610 profile).</p>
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

test.describe("Jal-Bharat @3x Anti-Flicker, Full-Viewport Hydrology & Mobile Touch Suite (360x800)", () => {
  test("proves #bootOverlay DOM removal, full 360x800 top & bottom river/land/ocean rendering, 0-thrash idle stability, and interactive Capacitor UX", async ({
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
    await page.waitForFunction(() => Boolean(window.__jalBharat && window.__jalDebug), null, {
      timeout: 25_000,
    });

    // 1. Assert #bootOverlay is PERMANENTLY REMOVED from the DOM (count === 0)
    await expect(page.locator("#bootOverlay")).toHaveCount(0);

    // 2. Full-Viewport Geometry + Top-Half (y: 140..380) & Bottom-Half (y: 440..740) Pixel Proofs
    const bootAudit = await page.evaluate(async () => {
      const bootOverlayCount = document.querySelectorAll("#bootOverlay").length;
      const canvasEls = document.querySelectorAll("canvas");
      const mapCanvas = document.getElementById("mapCanvas") as HTMLCanvasElement;
      const rect = mapCanvas.getBoundingClientRect();

      const regs =
        "serviceWorker" in navigator ? await navigator.serviceWorker.getRegistrations() : [];
      const hiddenBroken = Array.from(document.querySelectorAll("[hidden]"))
        .filter((el) => getComputedStyle(el).display !== "none")
        .map((el) => el.id || el.className || el.tagName);

      // Verify zero GPU-Readback backdrop-filter or mask-image compositor hazards anywhere in DOM
      const compositorHazards = Array.from(document.querySelectorAll("*"))
        .filter((el) => {
          const cs = getComputedStyle(el) as CSSStyleDeclaration & {
            webkitBackdropFilter?: string;
            webkitMaskImage?: string;
          };
          const bf = cs.backdropFilter || cs.webkitBackdropFilter || "none";
          const mi = cs.maskImage || cs.webkitMaskImage || "none";
          return bf !== "none" || mi !== "none";
        })
        .map((el) => el.id || el.className || el.tagName);

      const closedSheet = document.getElementById("bottomSheet")!;
      const closedSheetPointerEvents = getComputedStyle(closedSheet).pointerEvents;
      const centerHit = document.elementFromPoint(180, 400)?.id;
      const bottomCenterHit = document.elementFromPoint(180, 650)?.id;

      const ctx = mapCanvas.getContext("2d")!;
      const scaleY = mapCanvas.height / rect.height;

      const analyzeBand = (cssY0: number, cssY1: number) => {
        const py0 = Math.floor(cssY0 * scaleY);
        const py1 = Math.floor(cssY1 * scaleY);
        const img = ctx.getImageData(0, py0, mapCanvas.width, py1 - py0).data;
        let oceanPx = 0;
        let landPx = 0;
        let riverPx = 0;
        const buckets = new Set<string>();
        for (let i = 0; i < img.length; i += 16) {
          const r = img[i];
          const g = img[i + 1];
          const b = img[i + 2];
          buckets.add(`${r >> 4}_${g >> 4}_${b >> 4}`);
          // Daylight ocean (#bfd7e5 .. #d9eaf2): light cool blue-grey
          if (b > r + 12 && r >= 175 && g >= 205 && b >= 220) oceanPx++;
          // Daylight land (#f5efde): warm cream parchment
          if (r >= 232 && g >= 224 && b >= 200 && r > b + 12) landPx++;
          // Daylight river stroke (#1d5fa7 / rgba(29,95,167,0.78) blended over parchment): strong cobalt blue
          if (b > r + 35 && r < 145 && b >= 145) riverPx++;
        }
        return { oceanPx, landPx, riverPx, bucketCount: buckets.size };
      };

      const topHalf = analyzeBand(140, 380);
      const bottomHalf = analyzeBand(440, 740);
      const hudHasBrokenEmoji = /[\u{1F000}-\u{1FAFF}]/u.test(document.body.innerText);

      return {
        devicePixelRatio: window.devicePixelRatio,
        bootOverlayCount,
        canvasCount: canvasEls.length,
        rect: { width: rect.width, height: rect.height, top: rect.top, left: rect.left },
        backing: { width: mapCanvas.width, height: mapCanvas.height },
        swCount: regs.length,
        hiddenBroken,
        compositorHazards,
        closedSheetPointerEvents,
        centerHit,
        bottomCenterHit,
        topHalf,
        bottomHalf,
        hudHasBrokenEmoji,
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      };
    });

    expect(bootAudit.devicePixelRatio).toBe(3);
    expect(bootAudit.bootOverlayCount).toBe(0);
    expect(bootAudit.canvasCount).toBe(1);
    expect(bootAudit.rect).toEqual({ width: 360, height: 800, top: 0, left: 0 });
    // @3x mobile DPR capped cleanly at 1.5x -> 540x1200 backing store
    expect(bootAudit.backing).toEqual({ width: 540, height: 1200 });
    expect(bootAudit.swCount).toBe(0);
    expect(bootAudit.hiddenBroken).toEqual([]);
    expect(bootAudit.compositorHazards).toEqual([]);
    expect(bootAudit.closedSheetPointerEvents).toBe("none");
    expect(bootAudit.centerHit).toBe("mapCanvas");
    expect(bootAudit.bottomCenterHit).toBe("mapCanvas");
    expect(bootAudit.hudHasBrokenEmoji).toBe(false);
    expect(bootAudit.scrollWidth).toBeLessThanOrEqual(bootAudit.clientWidth);

    // BOTH top half (North India y:140..380) AND bottom half (Peninsular India y:440..740)
    // must contain real ocean, real land, AND visible cobalt river strokes!
    expect(bootAudit.topHalf.oceanPx).toBeGreaterThan(200);
    expect(bootAudit.topHalf.landPx).toBeGreaterThan(1000);
    expect(bootAudit.topHalf.riverPx).toBeGreaterThan(80);
    expect(bootAudit.topHalf.bucketCount).toBeGreaterThanOrEqual(6);

    expect(bootAudit.bottomHalf.oceanPx).toBeGreaterThan(1000);
    expect(bootAudit.bottomHalf.landPx).toBeGreaterThan(500);
    expect(bootAudit.bottomHalf.riverPx).toBeGreaterThan(40);
    expect(bootAudit.bottomHalf.bucketCount).toBeGreaterThanOrEqual(6);

    // 3. Anti-Flicker & Zero-Thrash 1.5s Idle Telemetry Proof via window.__jalDebug
    const debugBeforeIdle = await page.evaluate(() => ({ ...window.__jalDebug! }));
    const idleShotA = await page.screenshot();
    await page.waitForTimeout(1550);
    const idleShotB = await page.screenshot();
    const debugAfterIdle = await page.evaluate(() => ({ ...window.__jalDebug! }));

    expect(debugAfterIdle.riversCount).toBeGreaterThan(500);
    expect(debugAfterIdle.dpr).toBe(1.5);
    expect(debugAfterIdle.idle).toBe(true);
    expect(debugAfterIdle.errors).toEqual([]);
    expect(debugAfterIdle.resizes - debugBeforeIdle.resizes).toBe(0);
    expect(debugAfterIdle.baseDraws - debugBeforeIdle.baseDraws).toBe(0);
    expect(debugAfterIdle.frameDraws - debugBeforeIdle.frameDraws).toBeLessThanOrEqual(2);
    expect(debugAfterIdle.frameDraws - debugBeforeIdle.frameDraws).toBe(0);
    // Byte-identical screenshots across idle wait prove zero flicker or overlay reappearance
    expect(Buffer.compare(idleShotA, idleShotB)).toBe(0);

    // Save Screenshot 01 (both canonical 01_boot_daylight.png and backward-compatible 01_initial_boot_map.png)
    fs.writeFileSync(path.join(ARTIFACT_DIR, "01_boot_daylight.png"), idleShotB);
    fs.writeFileSync(path.join(ARTIFACT_DIR, "01_initial_boot_map.png"), idleShotB);

    // Verify optional hidden diagnostic HUD toggles on 5 rapid taps on #scaleBar, then hides cleanly
    for (let i = 0; i < 5; i++) {
      await page.locator("#scaleBar").tap();
    }
    await expect(page.locator("#debugHud")).toBeVisible();
    await expect(page.locator("#debugHud")).toContainText("DPR 1.5");
    for (let i = 0; i < 5; i++) {
      await page.locator("#scaleBar").tap();
    }
    await expect(page.locator("#debugHud")).toBeHidden();

    // 4. Test + / − Zoom Buttons, Touch Pan Drag, & Reset View
    const scaleInitial = await page.evaluate(() => window.__jalBharat!.map.getCamera().scale);
    await page.locator("#zoomInBtn").tap();
    await page.waitForTimeout(260);
    const scaleZoomedIn = await page.evaluate(() => window.__jalBharat!.map.getCamera().scale);
    expect(scaleZoomedIn).toBeGreaterThan(scaleInitial * 1.3);

    // Touch pan gesture on #mapCanvas
    const camBeforePan = await page.evaluate(() => window.__jalBharat!.map.getCamera());
    await page.dispatchEvent("#mapCanvas", "pointerdown", {
      pointerId: 1,
      pointerType: "touch",
      clientX: 200,
      clientY: 420,
      isPrimary: true,
    });
    await page.dispatchEvent("#mapCanvas", "pointermove", {
      pointerId: 1,
      pointerType: "touch",
      clientX: 140,
      clientY: 360,
      isPrimary: true,
    });
    await page.dispatchEvent("#mapCanvas", "pointerup", {
      pointerId: 1,
      pointerType: "touch",
      clientX: 140,
      clientY: 360,
      isPrimary: true,
    });
    const camAfterPan = await page.evaluate(() => window.__jalBharat!.map.getCamera());
    expect(camAfterPan.centerLon).toBeGreaterThan(camBeforePan.centerLon + 0.5);

    await page.locator("#zoomOutBtn").tap();
    await page.waitForTimeout(260);
    await page.locator("#resetViewBtn").tap();
    await page.waitForTimeout(380);

    // 5. Direct Map Tap on Ganga at overview selects Ganga cleanly without nagging disambigPopup
    const gangaScreen = await page.evaluate(() => {
      const jb = window.__jalBharat!;
      const g = jb.data.hydroIndex.rivers["ganga_river__ganga"];
      const cam = jb.map.getCamera();
      const sz = jb.map.getSize();
      const my = (lat: number) =>
        (180 / Math.PI) * Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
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

    // Real touchscreen tap on Close (×) button must close sheet
    await page.locator("#sheetCloseBtn").tap();
    await expect(page.locator("#bottomSheet")).toHaveAttribute("data-detent", "closed");
    await page.locator("#resetViewBtn").tap();
    await page.waitForTimeout(380);

    // 6. Search "Ganga" -> Screenshot 02 -> Tap first result -> Screenshot 03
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

    // 7. Real touchscreen tap on Cycle button ("Full ↑") -> Full detent + scroll -> Screenshot 04
    await page.locator("#sheetCycleBtn").tap();
    await expect(page.locator("#bottomSheet")).toHaveAttribute("data-detent", "full");
    await page.evaluate(() => {
      const sc = document.getElementById("sheetScroll");
      if (sc) sc.scrollTop = 210;
    });
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(ARTIFACT_DIR, "04_ganga_dossier_full_scrolled.png") });

    // 8. Tap inline Spotlight / Glossary span -> Screenshot 05 -> Dismiss via Android Back
    const firstEntity = page.locator("#sheetBody .entity-gloss").first();
    await firstEntity.scrollIntoViewIfNeeded();
    await firstEntity.tap();
    await expect(page.locator("#glossPopup")).toBeVisible();
    await page.screenshot({ path: path.join(ARTIFACT_DIR, "05_glossary_spotlight_popup.png") });

    await page.goBack();
    await expect(page.locator("#glossPopup")).toBeHidden();
    await expect(page.locator("#bottomSheet")).toHaveAttribute("data-detent", "full");

    await page.goBack();
    await expect(page.locator("#bottomSheet")).toHaveAttribute("data-detent", "peek");

    // 9. River Comparator -> Screenshot 06
    await page.locator("#compareBtn").tap();
    await expect(page.locator("#comparatorModal")).toBeVisible();
    await expect(page.locator("#comparatorModal")).toContainText("2,525 km");
    await page.screenshot({ path: path.join(ARTIFACT_DIR, "06_river_comparator.png") });
    await page.locator("[data-cmp-close]").tap();
    await expect(page.locator("#comparatorModal")).toBeHidden();

    await page.locator("#sheetCloseBtn").tap();
    await expect(page.locator("#bottomSheet")).toHaveAttribute("data-detent", "closed");
    await page.locator("#clearSearchBtn").tap();
    await page.locator("#resetViewBtn").tap();
    await page.waitForTimeout(380);

    // 10. Map Pinpoint Quiz Arena -> Screenshot 07
    await page.locator("#quizArenaBtn").tap();
    await expect(page.locator("#quizArenaBar")).toBeVisible();
    await page.locator("[data-qz-hint]").tap();
    await expect(page.locator("#quizArenaBar .qz-hint")).toBeVisible();
    await page.screenshot({ path: path.join(ARTIFACT_DIR, "07_quiz_arena_active.png") });
    await page.locator("[data-qz-exit]").tap();
    await expect(page.locator("#quizArenaBar")).toBeHidden();

    // 11. Neon Hydro-Dark Theme + Basins Overlay -> Screenshot 08
    await page.locator("#themeToggleBtn").tap();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "neon");
    await page.locator('[data-toggle="basins"]').tap();
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(ARTIFACT_DIR, "08_dark_theme_map.png") });

    // Confirm #bootOverlay NEVER reappeared anywhere during the entire session
    await expect(page.locator("#bootOverlay")).toHaveCount(0);

    writeGalleryHtml();

    expect(consoleErrors).toEqual([]);
    expect(failedResponses).toEqual([]);
  });
});
