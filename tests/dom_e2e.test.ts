import { describe, it, expect, afterAll } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { preview, PreviewServer } from "vite";
import { JSDOM } from "jsdom";

const ROOT = process.cwd();
const DIST_HTML_PATH = path.join(ROOT, "dist", "index.html");

interface DrawCounters {
  fillRects: number;
  strokes: number;
  fills: number;
  texts: number;
  arcs: number;
  lineTos: number;
}

function createRecordingCanvasContext(counters: DrawCounters): CanvasRenderingContext2D {
  const noop = () => {};
  const grad = { addColorStop: noop };
  return {
    save: noop,
    restore: noop,
    setTransform: noop,
    clearRect: noop,
    fillRect: () => {
      counters.fillRects++;
    },
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: () => {
      counters.lineTos++;
    },
    arc: () => {
      counters.arcs++;
    },
    roundRect: noop,
    fill: () => {
      counters.fills++;
    },
    stroke: () => {
      counters.strokes++;
    },
    setLineDash: noop,
    createRadialGradient: () => grad,
    measureText: (t: string) => ({ width: t.length * 6 }),
    strokeText: noop,
    fillText: () => {
      counters.texts++;
    },
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    lineCap: "round",
    lineJoin: "round",
    font: "",
    textAlign: "left",
    textBaseline: "alphabetic",
  } as unknown as CanvasRenderingContext2D;
}

async function waitForServer(url: string, timeoutMs = 15000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(url);
      if (r.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for preview server at ${url}`);
}

describe("Jal-Bharat Stage 3B: Build Output, Live Vite Preview Network & Mobile DOM/Canvas E2E", () => {
  let previewServer: PreviewServer | null = null;
  const previewPort = 4179;
  const baseUrl = `http://127.0.0.1:${previewPort}/`;

  afterAll(async () => {
    if (previewServer) {
      await previewServer.close();
      previewServer = null;
    }
  });

  it("dist/index.html uses only relative asset paths (./) for GitHub Pages", () => {
    expect(fs.existsSync(DIST_HTML_PATH), "dist/index.html must exist; run npm run build").toBe(true);
    const html = fs.readFileSync(DIST_HTML_PATH, "utf8");
    expect(html).toContain('./assets/');
    expect(html).not.toMatch(/\s(?:src|href)="\/assets\//);
    expect(html).not.toMatch(/\s(?:src|href)="\/maps\//);
    expect(html).not.toMatch(/\s(?:src|href)="\/data\//);
  });

  it("boots cleanly against live vite preview (360x800), avoids forbidden raw layers, renders both canvases, and handles toggles + cascade selection", async () => {
    previewServer = await preview({
      root: ROOT,
      preview: { host: "127.0.0.1", port: previewPort, strictPort: true },
    });
    await waitForServer(baseUrl);

    const rawHtml = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
    const dom = new JSDOM(rawHtml, { url: baseUrl });
    const win = dom.window as unknown as Window & typeof globalThis;

    // Prevent auto-boot until we attach recording canvas + fetch spy
    (win as unknown as Record<string, unknown>).__JAL_BHARAT_NO_AUTO_BOOT__ = true;

    const baseCounters: DrawCounters = {
      fillRects: 0,
      strokes: 0,
      fills: 0,
      texts: 0,
      arcs: 0,
      lineTos: 0,
    };
    const dynCounters: DrawCounters = {
      fillRects: 0,
      strokes: 0,
      fills: 0,
      texts: 0,
      arcs: 0,
      lineTos: 0,
    };

    const baseCanvas = win.document.getElementById("baseCanvas") as HTMLCanvasElement;
    const dynCanvas = win.document.getElementById("dynCanvas") as HTMLCanvasElement;

    Object.defineProperty(baseCanvas, "clientWidth", { value: 360, configurable: true });
    Object.defineProperty(baseCanvas, "clientHeight", { value: 800, configurable: true });
    Object.defineProperty(dynCanvas, "clientWidth", { value: 360, configurable: true });
    Object.defineProperty(dynCanvas, "clientHeight", { value: 800, configurable: true });

    baseCanvas.getContext = (() => createRecordingCanvasContext(baseCounters)) as unknown as typeof baseCanvas.getContext;
    dynCanvas.getContext = (() => createRecordingCanvasContext(dynCounters)) as unknown as typeof dynCanvas.getContext;
    dynCanvas.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 360, height: 800, right: 360, bottom: 800, x: 0, y: 0, toJSON: () => {} }) as DOMRect;

    const requestedUrls: string[] = [];
    const failedUrls: Array<{ url: string; status: number }> = [];
    const realFetch = globalThis.fetch;

    const trackedFetch: typeof fetch = async (input, init) => {
      const rel = typeof input === "string" ? input : input.toString();
      const absUrl = new URL(rel, baseUrl).toString();
      requestedUrls.push(absUrl);
      const res = await realFetch(absUrl, init);
      if (!res.ok) failedUrls.push({ url: absUrl, status: res.status });
      return res;
    };

    // Bind DOM & fetch globals for bootJalBharat
    const prevWindow = globalThis.window;
    const prevDocument = globalThis.document;
    const prevFetch = globalThis.fetch;
    const prevRAF = globalThis.requestAnimationFrame;
    const prevCAF = globalThis.cancelAnimationFrame;

    globalThis.window = win;
    globalThis.document = win.document;
    globalThis.fetch = trackedFetch;
    globalThis.requestAnimationFrame = (cb) => setTimeout(() => cb(performance.now()), 16) as unknown as number;
    globalThis.cancelAnimationFrame = (id) => clearTimeout(id);

    try {
      const { bootJalBharat } = await import("../src/main");
      await bootJalBharat();

      // Wait briefly for initial paint & verify zero failed requests
      expect(failedUrls).toEqual([]);

      // Startup fetches MUST NOT request archived/unoptimized files
      const forbidden = [
        "rivers_lod1.topo.json",
        "river_polygons.topo.json",
        "dams.geo.json",
        "districts_lgd_districts.topo.json",
      ];
      for (const bad of forbidden) {
        expect(requestedUrls.some((u) => u.includes(bad)), `Forbidden startup fetch: ${bad}`).toBe(false);
      }

      // Both #baseCanvas and #dynCanvas produced substantial vector drawings
      expect(baseCounters.fillRects).toBeGreaterThanOrEqual(1);
      expect(baseCounters.fills).toBeGreaterThanOrEqual(30); // States
      expect(baseCounters.strokes).toBeGreaterThanOrEqual(30);
      expect(dynCounters.strokes).toBeGreaterThan(200); // Major rivers + transboundary
      expect(dynCounters.texts).toBeGreaterThan(5); // Priority collision-free labels

      const startupOverlay = win.document.getElementById("startupOverlay")!;
      expect(startupOverlay.classList.contains("hidden")).toBe(true);

      const jb = win.__jalBharat!;
      expect(jb.getStats().totalRivers).toBe(1917);
      expect(jb.getStats().totalRamsar).toBe(103);
      expect(jb.getStats().totalCities).toBeGreaterThanOrEqual(200);
      expect(jb.getStats().totalTransboundary).toBeGreaterThanOrEqual(16);

      // Theme toggle switches data-theme cleanly
      const btnTheme = win.document.getElementById("btnTheme")!;
      btnTheme.click();
      expect(win.document.documentElement.getAttribute("data-theme")).toBe("neon");
      expect(jb.getStats().theme).toBe("neon");

      // Vedic mode toggle
      const btnVedic = win.document.getElementById("btnVedic")!;
      btnVedic.click();
      expect(jb.getStats().toggles.vedicMode).toBe(true);

      // Programmatic selection of Ganga & Sutlej highlights cascade and updates selection bar
      expect(jb.selectRiver("Ganga River", false)).toBe(true);
      const selBar = win.document.getElementById("selectionBar")!;
      expect(selBar.classList.contains("hidden")).toBe(false);
      expect(selBar.textContent).toContain("Ganga (Jahnavi)"); // Vedic name active!
      expect(jb.getStats().cascadeCount).toBeGreaterThan(50);

      expect(jb.selectRiver("Satluj River", false)).toBe(true);
      expect(selBar.textContent).toContain("Shutudri (Sutlej)");
      expect(selBar.textContent).toContain("Langchen Khambab"); // Transboundary origin surfaced!

      // Follow the Drop marker API updates dynamic canvas without errors
      const prevArcs = dynCounters.arcs;
      jb.setDropProgress("satluj_river__indus", 50);
      jb.map.renderNow();
      expect(dynCounters.arcs).toBeGreaterThan(prevArcs);

      // Toggling Dams & Glacial Lakes lazy-loads slim/glacial datasets with 200 OK
      const damsChip = win.document.querySelector<HTMLButtonElement>('.layer-chip[data-layer="dams"]')!;
      const glacialChip = win.document.querySelector<HTMLButtonElement>('.layer-chip[data-layer="glacial"]')!;
      damsChip.click();
      glacialChip.click();
      await new Promise((r) => setTimeout(r, 350));

      expect(requestedUrls.some((u) => u.includes("dams_slim.json"))).toBe(true);
      expect(requestedUrls.some((u) => u.includes("glacial_lakes.topo.json"))).toBe(true);

      // Zooming deep into Ladakh/Andaman triggers LOD1 chunk lazy loading (only intersecting chunks!)
      jb.map.setCamera({ centerLon: 92.75, centerLat: 11.9, scale: 95 });
      await new Promise((r) => setTimeout(r, 350));
      expect(requestedUrls.some((u) => u.includes("lod1_basins/index.json"))).toBe(true);
      expect(requestedUrls.some((u) => u.includes("andaman_nicobar.topo.json"))).toBe(true);

      // Confluence hit-test at Devprayag (78.5989, 30.1463) detects multiple nearby features for disambiguation
      jb.map.setCamera({ centerLon: 78.6, centerLat: 30.15, scale: 60 });
      const { candidates } = jb.map.hitTest(180, 400, 20);
      expect(candidates.length).toBeGreaterThanOrEqual(2);

      // Simulate single-pointer touch pan on dynCanvas
      const camBefore = jb.map.getCamera();
      dynCanvas.dispatchEvent(
        new win.MouseEvent("pointerdown", { clientX: 180, clientY: 400, bubbles: true })
      );
      dynCanvas.dispatchEvent(
        new win.MouseEvent("pointermove", { clientX: 210, clientY: 420, bubbles: true })
      );
      dynCanvas.dispatchEvent(
        new win.MouseEvent("pointerup", { clientX: 210, clientY: 420, bubbles: true })
      );
      const camAfter = jb.map.getCamera();
      expect(camAfter.centerLon).not.toBeCloseTo(camBefore.centerLon, 3);

      expect(failedUrls).toEqual([]);

      // Cleanly destroy map so no background rAF timers outlive test
      jb.map.destroy();
    } finally {
      globalThis.window = prevWindow;
      globalThis.document = prevDocument;
      globalThis.fetch = prevFetch;
      globalThis.requestAnimationFrame = prevRAF;
      globalThis.cancelAnimationFrame = prevCAF;
    }
  });
});
