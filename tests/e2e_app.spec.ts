import { test, expect } from "@playwright/test";

test.describe("Jal-Bharat Stage 3C Mobile App E2E (360x800 Realme 9i)", () => {
  test("mobile HUD has zero horizontal overflow/clipping and supports full dossier, glossary, search, comparator, quiz & back nav", async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => consoleErrors.push(String(err)));

    await page.goto("./");
    await page.waitForFunction(() => Boolean(window.__jalBharat), null, { timeout: 25000 });

    // Verify Row 1 fits cleanly inside 0..360px with zero clipping or horizontal scroll
    const row1Fit = await page.evaluate(() => {
      const vw = document.documentElement.clientWidth;
      const docOverflow = document.documentElement.scrollWidth > vw;
      const row1 = document.querySelector(".hud-row1")!;
      const rects = Array.from(row1.children).map((el) => {
        const r = el.getBoundingClientRect();
        return { right: r.right, left: r.left, width: r.width };
      });
      return { vw, docOverflow, rects };
    });
    expect(row1Fit.docOverflow).toBe(false);
    for (const r of row1Fit.rects) {
      expect(r.left).toBeGreaterThanOrEqual(0);
      expect(r.right).toBeLessThanOrEqual(row1Fit.vw + 0.5);
      expect(r.width).toBeGreaterThan(20);
    }

    // Search "Yarlung" -> opens searchDropdown -> jump to Brahmaputra/Yarlung Tsangpo
    const searchInput = page.locator("#searchInput");
    await searchInput.fill("Yarlung");
    await expect(page.locator("#searchDropdown")).toBeVisible();
    await page.locator("#searchDropdown .sr-item").first().click();
    await expect(page.locator("#bottomSheet")).toHaveAttribute("data-detent", "half");
    await expect(page.locator("#sheetBody")).toContainText("Outside-India Origin & Journey");

    // Search "Ganga" -> open Tier-1 dossier -> verify sparkline, bold & glossary
    await searchInput.fill("Ganga");
    await expect(page.locator("#searchDropdown")).toBeVisible();
    await page.locator("#searchDropdown .sr-item").first().click();
    await expect(page.locator("#sheetBody .elev-svg")).toBeVisible();
    await expect(page.locator("#sheetBody")).not.toContainText("**");

    // Tap glossary/spotlight term -> opens #glossPopup -> Android back closes popup first
    await page.locator("#sheetBody .entity-gloss").first().click();
    await expect(page.locator("#glossPopup")).toBeVisible();
    await page.goBack();
    await expect(page.locator("#glossPopup")).toBeHidden();

    // Android back collapses half/full sheet to peek
    await page.goBack();
    await expect(page.locator("#bottomSheet")).toHaveAttribute("data-detent", "peek");

    // Exam Mode toggle pins Exam Vault
    await page.locator("#examModeBtn").click();
    await expect(page.locator("#sheetBody .exam-collapse-story")).toBeVisible();

    // Comparator opens cleanly
    await page.locator("#compareBtn").click();
    await expect(page.locator("#comparatorModal")).toBeVisible();
    await page.locator("[data-cmp-close]").click();
    await expect(page.locator("#comparatorModal")).toBeHidden();

    // Map Quiz Arena opens & exits cleanly
    await page.locator("#quizArenaBtn").click();
    await expect(page.locator("#quizArenaBar")).toBeVisible();
    await page.locator("[data-qz-exit]").click();
    await expect(page.locator("#quizArenaBar")).toBeHidden();

    // Manifest & Service Worker reachable without 404
    const manifestRes = await page.request.get("./manifest.webmanifest");
    expect(manifestRes.status()).toBe(200);
    const swRes = await page.request.get("./sw.js");
    expect(swRes.status()).toBe(200);

    expect(consoleErrors).toEqual([]);
  });
});
