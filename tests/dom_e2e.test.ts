import { describe, it, expect, afterAll } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { preview, PreviewServer } from "vite";
import { JSDOM } from "jsdom";

const ROOT = process.cwd();
const DIST_HTML_PATH = path.join(ROOT, "dist", "index.html");

interface DrawCounters {
  fillRects: number;
  drawImages: number;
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
    drawImage: () => {
      counters.drawImages++;
    },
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

describe("Jal-Bharat Stage 3C: Live Vite Preview, Mobile HUD, Dossiers, RichText, Search, Quiz & Lazy Layers", () => {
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
    expect(html).toContain("./assets/");
    expect(html).not.toMatch(/\s(?:src|href)="\/assets\//);
    expect(html).not.toMatch(/\s(?:src|href)="\/maps\//);
    expect(html).not.toMatch(/\s(?:src|href)="\/data\//);
  });

  it("boots cleanly against live vite preview (360x800), avoids forbidden layers, renders dossiers, search, glossary, comparator & quiz", async () => {
    previewServer = await preview({
      root: ROOT,
      preview: { host: "127.0.0.1", port: previewPort, strictPort: true },
    });
    await waitForServer(baseUrl);

    const rawHtml = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
    const dom = new JSDOM(rawHtml, { url: baseUrl });
    const win = dom.window as unknown as Window & typeof globalThis;

    (win as unknown as Record<string, unknown>).__JAL_BHARAT_NO_AUTO_BOOT__ = true;

    const baseCounters: DrawCounters = {
      fillRects: 0,
      drawImages: 0,
      strokes: 0,
      fills: 0,
      texts: 0,
      arcs: 0,
      lineTos: 0,
    };
    const dynCounters: DrawCounters = {
      fillRects: 0,
      drawImages: 0,
      strokes: 0,
      fills: 0,
      texts: 0,
      arcs: 0,
      lineTos: 0,
    };

    const mapCanvas = win.document.getElementById("mapCanvas") as HTMLCanvasElement;
    const offscreenBase = win.document.createElement("canvas");
    const mapStage = win.document.getElementById("mapStage") as HTMLElement;

    Object.defineProperty(mapStage, "clientWidth", { value: 360, configurable: true });
    Object.defineProperty(mapStage, "clientHeight", { value: 800, configurable: true });
    mapStage.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 360, height: 800, right: 360, bottom: 800, x: 0, y: 0, toJSON: () => {} }) as DOMRect;
    Object.defineProperty(mapCanvas, "clientWidth", { value: 360, configurable: true });
    Object.defineProperty(mapCanvas, "clientHeight", { value: 800, configurable: true });

    offscreenBase.getContext = (() => createRecordingCanvasContext(baseCounters)) as unknown as typeof offscreenBase.getContext;
    mapCanvas.getContext = (() => createRecordingCanvasContext(dynCounters)) as unknown as typeof mapCanvas.getContext;
    mapCanvas.getBoundingClientRect = () =>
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
      const jb = await bootJalBharat({ offscreenCanvas: offscreenBase });

      expect(failedUrls).toEqual([]);
      expect(win.document.getElementById("bootOverlay")).toBeNull();
      expect(win.document.querySelectorAll("canvas").length).toBe(1);

      const forbidden = [
        "rivers_lod1.topo.json",
        "river_polygons.topo.json",
        "dams.geo.json",
        "districts_lgd_districts.topo.json",
      ];
      for (const bad of forbidden) {
        expect(requestedUrls.some((u) => u.includes(bad)), `Forbidden startup fetch: ${bad}`).toBe(false);
      }

      // Offscreen base cache + single visible #mapCanvas produced batched vector drawings
      expect(baseCounters.fillRects).toBeGreaterThanOrEqual(1);
      expect(baseCounters.fills).toBeGreaterThanOrEqual(30);
      expect(dynCounters.drawImages).toBeGreaterThanOrEqual(1);
      expect(dynCounters.strokes).toBeGreaterThanOrEqual(3);
      expect(dynCounters.strokes).toBeLessThan(80);
      expect(dynCounters.texts).toBeGreaterThan(5);
      expect(jb.map.getDebugStats().riversCount).toBeGreaterThan(500);

      expect(jb.getStats().totalRivers).toBe(1917);
      expect(jb.getStats().totalRamsar).toBe(103);
      expect(jb.getStats().totalTransboundary).toBeGreaterThanOrEqual(16);

      // Verify sanitized Ramsar district fields across loaded sites
      for (const site of jb.data.ramsarSites) {
        expect(site.district).not.toMatch(/kannadakarnataka|mandyakarnataka|indoremadhya/i);
      }

      // Theme toggle
      win.document.getElementById("themeToggleBtn")!.click();
      expect(win.document.documentElement.getAttribute("data-theme")).toBe("neon");

      // Vedic mode toggle + select Ganga -> full 12-section dossier + sparkline + no stray **
      const vedicBtn = win.document.querySelector<HTMLButtonElement>('[data-toggle="vedicMode"]')!;
      vedicBtn.click();
      expect(jb.selectRiver("Ganga River", false)).toBe(true);

      const sheetEl = win.document.getElementById("bottomSheet")!;
      const sheetBody = win.document.getElementById("sheetBody")!;
      expect(sheetEl.dataset.detent).toBe("peek");
      expect(sheetBody.textContent).toContain("Follow-the-Drop");
      expect(sheetBody.textContent).toContain("Outside-India Origin & Journey");
      expect(sheetBody.textContent).not.toContain("**");
      expect(sheetBody.querySelector(".elev-svg")).not.toBeNull();
      expect(sheetBody.querySelectorAll(".term-gloss").length).toBeGreaterThan(0);
      expect(sheetBody.querySelectorAll(".entity-gloss").length).toBeGreaterThan(0);

      // Cycle sheet Peek -> Half -> Full and verify Android Back collapses sheet to Peek
      const cycleBtn = win.document.getElementById("sheetCycleBtn") as HTMLButtonElement;
      cycleBtn.click();
      expect(sheetEl.dataset.detent).toBe("half");
      cycleBtn.click();
      expect(sheetEl.dataset.detent).toBe("full");

      // Tapping an entity-gloss opens #glossPopup; popstate closes #glossPopup first, then sheet!
      const spotEl = sheetBody.querySelector<HTMLElement>(".entity-gloss")!;
      spotEl.click();
      const glossPopup = win.document.getElementById("glossPopup")!;
      expect(glossPopup.hidden).toBe(false);

      win.dispatchEvent(new win.PopStateEvent("popstate"));
      expect(glossPopup.hidden).toBe(true);
      win.dispatchEvent(new win.PopStateEvent("popstate"));
      expect(sheetEl.dataset.detent).toBe("peek");

      // Exam Mode pins Section 12 Exam Vault above collapsed storytelling
      const examBtn = win.document.getElementById("examModeBtn")!;
      examBtn.click();
      expect(sheetBody.querySelector(".exam-collapse-story")).not.toBeNull();

      // Search for transboundary foreign name ("Yarlung") and Ramsar ("Wular")
      const yarlungHits = jb.search.runQuery("Yarlung");
      expect(yarlungHits.length).toBeGreaterThan(0);
      const wularHits = jb.search.runQuery("Wular");
      expect(wularHits.some((m) => m.title.toLowerCase().includes("wular"))).toBe(true);
      jb.search.close(true);

      // Comparator opens and compares two rivers
      win.document.getElementById("compareBtn")!.click();
      const cmpModal = win.document.getElementById("comparatorModal")!;
      expect(cmpModal.hidden).toBe(false);
      expect(cmpModal.textContent).toContain("River Comparator");
      win.dispatchEvent(new win.PopStateEvent("popstate"));
      expect(cmpModal.hidden).toBe(true);

      // Map Pinpoint Quiz starts, hides labels, and exits cleanly
      win.document.getElementById("quizArenaBtn")!.click();
      expect(jb.quiz.isActive()).toBe(true);
      expect(win.document.getElementById("quizArenaBar")!.hidden).toBe(false);
      jb.quiz.stop(true);
      expect(jb.quiz.isActive()).toBe(false);

      // Sutlej drop progress via interactive scrubber slider + micro-quiz interaction
      expect(jb.selectRiver("Satluj River", false)).toBe(true);
      expect(sheetBody.textContent).toContain("Shutudri");
      expect(sheetBody.textContent).toContain("Langchen Khambab");
      const scrubber = sheetBody.querySelector<HTMLInputElement>(".drop-scrubber")!;
      scrubber.value = "55";
      scrubber.dispatchEvent(new win.Event("input", { bubbles: true }));
      expect(sheetBody.textContent).toContain("Bhakra");
      const prevArcs = dynCounters.arcs;
      jb.map.renderNow();
      expect(dynCounters.arcs).toBeGreaterThan(prevArcs);

      // Click micro-quiz answer option inside Exam Vault
      const mqOpt = sheetBody.querySelector<HTMLButtonElement>(".mq-opt[data-opt-idx='1']")!;
      mqOpt.click();
      expect(mqOpt.classList.contains("is-correct")).toBe(true);
      expect(sheetBody.querySelector<HTMLElement>(".mq-exp")!.hidden).toBe(false);

      // Cascade breadcrumb: select Chambal -> verify ancestor chips -> jump to Ganga
      expect(jb.selectRiver("Chambal River", false)).toBe(true);
      const cascadeBar = win.document.getElementById("cascadeBar")!;
      expect(cascadeBar.hidden).toBe(false);
      expect(cascadeBar.textContent).toContain("Yamuna");
      expect(cascadeBar.textContent).toContain("Ganga");
      const gangaCrumb = cascadeBar.querySelector<HTMLButtonElement>(
        '[data-crumb-key="ganga_river__ganga"]'
      )!;
      gangaCrumb.click();
      expect(win.document.getElementById("sheetHeader")!.textContent).toContain("Ganga");

      // Wular Lake Tier-1 Ramsar POI dossier via search click
      const wularItem = jb.search.runQuery("Wular Lake")[0];
      expect(wularItem).toBeDefined();
      const srFirstBtn = win.document.querySelector<HTMLButtonElement>("#searchDropdown .sr-item")!;
      srFirstBtn.click();
      expect(win.document.getElementById("sheetHeader")!.textContent).toContain("Wular Lake");
      expect(sheetBody.textContent).toContain("Mahapadmasaras");

      // Stage 3D-2 verification across 3 North India dossiers (Ganga, Sutlej, Ghaggar-Hakra) + Chand Baori POI
      // Turn Exam Mode off so full 12-section dossier renders inline
      examBtn.click();
      for (const riverKey of ["ganga_river__ganga", "satluj_river__indus", "ghagghar__indus"]) {
        expect(jb.selectRiver(riverKey, false)).toBe(true);
        expect(sheetBody.textContent).not.toContain("**");
        const entities = sheetBody.querySelectorAll<HTMLElement>(".entity-gloss");
        const terms = sheetBody.querySelectorAll<HTMLElement>(".term-gloss");
        expect(entities.length).toBeGreaterThanOrEqual(8);
        expect(terms.length).toBeGreaterThanOrEqual(8);

        entities[0].click();
        expect(glossPopup.hidden).toBe(false);
        expect(glossPopup.querySelector(".gloss-title")!.textContent!.trim().length).toBeGreaterThan(2);
        expect(glossPopup.querySelector(".gloss-body")!.textContent!.trim().length).toBeGreaterThan(25);
        expect(glossPopup.textContent).not.toContain("**");
        win.dispatchEvent(new win.PopStateEvent("popstate"));
        expect(glossPopup.hidden).toBe(true);

        terms[0].click();
        expect(glossPopup.hidden).toBe(false);
        expect(glossPopup.querySelector(".gloss-title")!.textContent!.trim().length).toBeGreaterThan(2);
        expect(glossPopup.querySelector(".gloss-body")!.textContent!.trim().length).toBeGreaterThan(25);
        expect(glossPopup.textContent).toContain("Indian Example:");
        win.dispatchEvent(new win.PopStateEvent("popstate"));
        expect(glossPopup.hidden).toBe(true);
      }

      // Non-Ramsar Tier-1 POI search & selection ("Chand Baori")
      const baoriMatches = jb.search.runQuery("Chand Baori");
      expect(baoriMatches.length).toBeGreaterThan(0);
      win.document.querySelector<HTMLButtonElement>("#searchDropdown .sr-item")!.click();
      expect(win.document.getElementById("sheetHeader")!.textContent).toContain("Chand Baori");
      expect(sheetBody.querySelectorAll(".entity-gloss, .term-gloss").length).toBeGreaterThanOrEqual(10);

      // Study Progress & Backup modal opens and exports JSON
      win.document.getElementById("backupBtn")!.click();
      const backupModal = win.document.getElementById("backupModal")!;
      expect(backupModal.hidden).toBe(false);
      expect(backupModal.textContent).toContain("Study Progress & Backup");
      win.dispatchEvent(new win.PopStateEvent("popstate"));
      expect(backupModal.hidden).toBe(true);

      // Lazy loading Dams, Glacial Lakes & LOD1 chunks works with 200 OK + decoded Dam dossier
      win.document.querySelector<HTMLButtonElement>('[data-toggle="dams"]')!.click();
      win.document.querySelector<HTMLButtonElement>('[data-toggle="glacial"]')!.click();
      await new Promise((r) => setTimeout(r, 350));
      expect(requestedUrls.some((u) => u.includes("dams_slim.json"))).toBe(true);
      expect(requestedUrls.some((u) => u.includes("glacial_lakes.topo.json"))).toBe(true);
      const sampleDam = jb.map.getDams().find((d) => d.ty === "TE" || d.ty === "PG");
      expect(sampleDam).toBeDefined();
      jb.map.selectTarget({ kind: "dam", dam: sampleDam! });
      expect(sheetBody.textContent).toMatch(/Earthen Dam|Gravity Dam/);

      jb.map.setCamera({ centerLon: 92.75, centerLat: 11.9, scale: 95 });
      await new Promise((r) => setTimeout(r, 350));
      expect(requestedUrls.some((u) => u.includes("lod1_basins/index.json"))).toBe(true);
      expect(requestedUrls.some((u) => u.includes("andaman_nicobar.topo.json"))).toBe(true);

      // Devprayag multi-hit test
      jb.map.setCamera({ centerLon: 78.6, centerLat: 30.15, scale: 60 });
      const { candidates } = jb.map.hitTest(180, 400, 20);
      expect(candidates.length).toBeGreaterThanOrEqual(2);

      // Clean up
      jb.destroy();
      expect(failedUrls).toEqual([]);
    } finally {
      globalThis.window = prevWindow;
      globalThis.document = prevDocument;
      globalThis.fetch = prevFetch;
      globalThis.requestAnimationFrame = prevRAF;
      globalThis.cancelAnimationFrame = prevCAF;
    }
  });
});
