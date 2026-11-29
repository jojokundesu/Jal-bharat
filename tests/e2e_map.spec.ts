import { test, expect } from "@playwright/test";

test.describe("Jal-Bharat Stage 3B Mobile Map Engine (Realme 9i 360x800)", () => {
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

    // Wait for startup overlay to hide after initial paint
    await expect(page.locator("#startupOverlay")).toBeHidden({ timeout: 25000 });

    // Assert zero console/page errors and zero 404/500 responses
    expect(consoleErrors).toEqual([]);
    expect(failedResponses).toEqual([]);

    // Startup MUST NOT fetch archived/unoptimized raw layers
    const forbidden = [
      "rivers_lod1.topo.json",
      "river_polygons.topo.json",
      "dams.geo.json",
      "districts_lgd_districts.topo.json",
    ];
    for (const file of forbidden) {
      expect(requestedUrls.some((u) => u.includes(file))).toBe(false);
    }

    // Verify both #baseCanvas and #dynCanvas contain non-blank rendered pixels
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

    // Theme toggle switches html[data-theme] cleanly
    await expect(page.locator("html")).toHaveAttribute("data-theme", "daylight");
    await page.locator("#btnTheme").click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "neon");

    // Vedic toggle & Layer toggles respond cleanly
    await page.locator("#btnVedic").click();
    await expect(page.locator("#btnVedic")).toHaveClass(/active/);
    await page.locator('.layer-chip[data-layer="dams"]').click();
    await expect(page.locator('.layer-chip[data-layer="dams"]')).toHaveClass(/active/);

    // Selection of Ganga & Sutlej highlights cascade and updates selection bar
    const gangaOk = await page.evaluate(() => window.__jalBharat?.selectRiver("Ganga River", true));
    expect(gangaOk).toBe(true);
    await expect(page.locator("#selectionBar")).toBeVisible();
    await expect(page.locator("#selectionBar")).toContainText("Ganga");

    const sutlejOk = await page.evaluate(() =>
      window.__jalBharat?.selectRiver("Satluj River", true)
    );
    expect(sutlejOk).toBe(true);
    await expect(page.locator("#selectionBar")).toContainText("Langchen Khambab");

    expect(consoleErrors).toEqual([]);
    expect(failedResponses).toEqual([]);
  });
});
