import { test, expect } from "@playwright/test";

test.describe("Jal-Bharat Stage 3B/3C Mobile Map Engine (360x800)", () => {
  test("boots cleanly with zero console/network errors, skips forbidden layers, renders non-blank canvases, and supports toggles + cascade", async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    const failedResponses: Array<{ url: string; status: number }> = [];
    const requestedUrls: string[] = [];

    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });
    page.on("pageerror", (err) => {
      consoleErrors.push(String(err));
    });
    page.on("request", (req) => {
      requestedUrls.push(req.url());
    });
    page.on("response", (res) => {
      if (res.status() >= 400) {
        failedResponses.push({ url: res.url(), status: res.status() });
      }
    });

    await page.goto("./");

    // Wait for loading toast to clear & initial data bundle to load
    await page.waitForFunction(() => Boolean(window.__jalBharat), null, { timeout: 25000 });

    expect(consoleErrors).toEqual([]);
    expect(failedResponses).toEqual([]);

    const forbidden = [
      "rivers_lod1.topo.json",
      "river_polygons.topo.json",
      "dams.geo.json",
      "districts_lgd_districts.topo.json",
    ];
    for (const file of forbidden) {
      expect(requestedUrls.some((u) => u.includes(file))).toBe(false);
    }

    const pixelStats = await page.evaluate(() => {
      const sampleNonBlank = (id: string) => {
        const c = document.getElementById(id) as HTMLCanvasElement;
        const ctx = c.getContext("2d")!;
        const data = ctx.getImageData(0, 0, c.width, c.height).data;
        let nonZero = 0;
        for (let i = 3; i < data.length; i += 16) {
          if (data[i] > 0) nonZero++;
        }
        return { w: c.width, h: c.height, nonZero };
      };
      return {
        base: sampleNonBlank("baseCanvas"),
        dyn: sampleNonBlank("dynCanvas"),
      };
    });

    expect(pixelStats.base.w).toBeGreaterThanOrEqual(360);
    expect(pixelStats.base.nonZero).toBeGreaterThan(100);
    expect(pixelStats.dyn.nonZero).toBeGreaterThan(25);

    // Theme & Vedic & Dams toggles
    await expect(page.locator("html")).toHaveAttribute("data-theme", "daylight");
    await page.locator("#themeToggleBtn").click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "neon");

    await page.locator('[data-toggle="vedicMode"]').click();
    await expect(page.locator('[data-toggle="vedicMode"]')).toHaveClass(/is-active/);
    await page.locator('[data-toggle="dams"]').click();
    await expect(page.locator('[data-toggle="dams"]')).toHaveClass(/is-active/);

    // Selection of Ganga & Sutlej opens bottomSheet with cascade
    const gangaOk = await page.evaluate(() => window.__jalBharat?.selectRiver("Ganga River", true));
    expect(gangaOk).toBe(true);
    await expect(page.locator("#bottomSheet")).toHaveAttribute("data-detent", "peek");
    await expect(page.locator("#sheetHeader")).toContainText("Ganga");

    const sutlejOk = await page.evaluate(() =>
      window.__jalBharat?.selectRiver("Satluj River", true)
    );
    expect(sutlejOk).toBe(true);
    await expect(page.locator("#sheetBody")).toContainText("Langchen Khambab");

    expect(consoleErrors).toEqual([]);
    expect(failedResponses).toEqual([]);
  });
});
